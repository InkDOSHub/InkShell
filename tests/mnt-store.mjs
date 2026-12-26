// MNT-STORE: the writable overlay of a /mnt folder (mnt-fs.js overlayFs) keeps its changes in IndexedDB. What was stored
// must read back, or the read must fail: never zeros or the old file in its place.
// Fake IndexedDB (async, a transaction can fail at its commit, a connection can be lost) and fake Web Locks.
// node tests/mnt-store.mjs   (no packages)
const E = 65536, fill = (n, c) => new Uint8Array(n).fill(c);
const dom = (name) => Object.assign(new Error(name), { name });
const res = [];
const check = async (name, f) => {
  let r; try { r = await f(); } catch (e) { r = 'threw ' + (e.code || e.name) + ': ' + e.message; }
  res.push(r === true); console.log((r === true ? 'OK   ' : 'FAIL ') + name + (r === true ? '' : ' -> ' + r));
};
const idb = { data: new Map(), full: '', lost: false, opens: 0, openFail: false };
const range = (r) => (typeof r === 'function' ? r : (k) => k === r);
globalThis.IDBKeyRange = { upperBound: (u) => (k) => k <= u, bound: (a, b) => (k) => k >= a && k <= b };
const connect = () => {
  let dead = false; idb.kill = () => { dead = true; };
  return {
    createObjectStore() {}, close() {},
    transaction() {
      if (dead) throw dom('InvalidStateError');
      const tx = { error: null }, undo = []; let open = 0;
      const end = () => { if (open) return; if (undo.length && idb.full === 'commit') { for (const u of undo) u(); tx.error = dom('QuotaExceededError'); tx.onabort && tx.onabort(); } else tx.oncomplete && tx.oncomplete(); };
      const rq = (f) => { const r = {}; open++; setTimeout(() => { let ok = true; try { r.result = f(); } catch (e) { ok = false; r.error = tx.error = e; } open--; if (ok) r.onsuccess && r.onsuccess(); else { r.onerror && r.onerror(); tx.onabort && tx.onabort(); return; } setTimeout(end, 0); }, 1); return r; };
      tx.objectStore = () => ({
        get: (k) => rq(() => idb.data.get(k)),
        getAllKeys: (q) => rq(() => [...idb.data.keys()].filter(range(q)).sort()),
        put: (v, k) => { const c = v.slice(); return rq(() => { if (idb.full === 'request') throw dom('QuotaExceededError'); const had = idb.data.get(k); undo.push(() => (had ? idb.data.set(k, had) : idb.data.delete(k))); idb.data.set(k, c); }); },
        delete: (q) => rq(() => { for (const k of [...idb.data.keys()].filter(range(q))) idb.data.delete(k); }),
      });
      return tx;
    },
  };
};
const opened = (r) => { if (idb.openFail) return r.onerror(); r.result = connect(); r.onsuccess(); };
globalThis.indexedDB = { open() { idb.opens++; const r = {}; setTimeout(() => opened(r), 1); return r; } };
const held = new Set();
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: (name, a, b) => { held.add(name); return Promise.resolve((b || a)({ name })).finally(() => held.delete(name)); }, query: async () => ({ held: [...held].map((name) => ({ name })), pending: [] }) } } });

const { overlayFs } = await import('../mnt-fs.js');
const base = (n, c) => overlayFs([{ path: 'a', file: Object.assign(new Blob([fill(n, c)]), { lastModified: 1 }) }]);
const put = async (fs, p, off, u8) => { const h = await fs.open(p, { write: true }).catch(() => fs.create(p)); await h.write(off, u8); await h.close(); return h; };
const byte = async (h, off) => { try { return (await h.read(off, 1))[0]; } catch (e) { return e.code; } };

for (const when of ['request', 'commit']) await check(`storage full (error at the ${when}): old and new changes both read back`, async () => {
  const fs = base(100, 1), a = await put(fs, '/a', 0, fill(100, 9));
  idb.full = when; const b = await put(fs, '/b', 0, fill(10, 8)); idb.full = '';
  const x = await byte(a, 0), y = await byte(b, 0); return (x === 9 && y === 8) || `old ${x}, new ${y} (want 9, 8)`;
});
await check('storage full: a block stored before and changed after reads the newer data', async () => {
  const fs = base(100, 1), a = await put(fs, '/a', 0, fill(100, 9));
  idb.full = 'request'; await put(fs, '/a', 0, fill(10, 8)); idb.full = '';
  const x = await byte(a, 0), y = await byte(a, 50); return (x === 8 && y === 9) || `${x}, ${y} (want 8, 9)`;
});
await check('connection lost (iOS, page in the background): it connects again', async () => {
  const fs = base(100, 1), a = await put(fs, '/a', 0, fill(100, 9)); idb.kill();
  const x = await byte(a, 0); return x === 9 || `read ${x} (want 9)`;
});
await check('stored data gone (site data cleared): the read fails, no old bytes', async () => {
  const fs = base(100, 1), a = await put(fs, '/a', 0, fill(100, 9)); idb.data.clear();
  const x = await byte(a, 0); return x === 'EIO' || `read ${x} (want EIO)`;
});
const real = Date.now, daysAgo = async (n, f) => { Date.now = () => real() - n * 864e5; try { return await f(); } finally { Date.now = real; } };
await check('a tab open for 2 days keeps its changes when a second tab starts', async () => {
  const [fs, a] = await daysAgo(2, async () => { const f = base(100, 1); return [f, await put(f, '/a', 0, fill(100, 9))]; });
  await put(base(1, 1), '/z', 0, fill(1, 1)); await new Promise((r) => setTimeout(r, 30));
  const x = await byte(a, 0); return (!!fs && x === 9) || `read ${x} (want 9)`;
});
await check('changes of a closed tab older than a day are deleted, newer ones stay', async () => {
  const id = (n) => String(real() - n * 864e5).padStart(13, '0') + ':gone' + n + ':o1:0';
  const two = id(2), half = id(0.5); idb.data.set(two, fill(E, 1)); idb.data.set(half, fill(E, 1));
  await put(base(1, 1), '/z', 0, fill(1, 1)); await new Promise((r) => setTimeout(r, 30));
  return (!idb.data.has(two) && idb.data.has(half)) || `2 days: ${idb.data.has(two)}, half a day: ${idb.data.has(half)} (want false, true)`;
});
const stored = () => [...idb.data.keys()].map((k) => k.split(':').slice(2).join(':')); // file:block, without the tab's session
await check('blocks of 64 KB, one entry each; a deleted new file leaves nothing behind', async () => {
  idb.data.clear(); const fs = base(100, 1); await put(fs, '/b', 0, fill(E + 1, 2)); await put(fs, '/c', 0, fill(1, 3));
  const before = stored(); await fs.remove('/b', false); const after = stored();
  const blocks = before.map((k) => k.split(':')[1]).join();
  return (fs.storage() === 'indexeddb' && blocks === '0,1,0' && after.join() === before[2]) || `${before} -> ${after}`;
});
await check('8 MB of changes are stored without waiting for a close', async () => {
  idb.data.clear(); const fs = base(1, 1), h = await fs.create('/b');
  await h.write(0, fill(8 << 20, 2)); return stored().length === 128 || `${stored().length} blocks (want 128)`;
});
await check('Erase: after forget() nothing is stored any more, in the browser or in RAM', async () => {
  idb.data.clear(); const fs = base(100, 1), a = await fs.open('/a', { write: true });
  await a.write(0, fill(100, 9)); fs.forget(); await a.close();
  const x = await byte(a, 0); return (!stored().length && x === 'EIO') || `${stored().length} blocks, read ${x} (want 0, EIO)`;
});
// SEC-PERSIST: when IndexedDB fails the changes live only in RAM; storage() must say so (the page warns) until a confirmed
// write to IndexedDB took every RAM-only change, and the store must try again instead of staying in RAM for good.
const tick = () => new Promise((r) => setTimeout(r, 30));
await check('storage full: storage() says memory while it lasts, indexeddb after a confirmed recovery', async () => {
  idb.data.clear(); const fs = base(100, 1); await put(fs, '/a', 0, fill(100, 9));
  idb.full = 'commit'; await put(fs, '/b', 0, fill(10, 8)); const during = fs.storage();
  const stillFull = fs.retry ? await fs.retry(true) : 'no retry()'; const whileFull = fs.storage();
  idb.full = ''; const ok = fs.retry ? await fs.retry(true) : 'no retry()';
  const after = fs.storage(), inDb = stored().filter((k) => k.endsWith(':0')).length, y = await byte(await fs.open('/b', {}), 0);
  const got = [during, stillFull, whileFull, ok, after, inDb, y].join(', ');
  return got === 'memory, false, memory, true, indexeddb, 2, 8' || `${got} (want memory, false, memory, true, indexeddb, 2, 8)`;
});
await check('IndexedDB will not open: storage() says memory, and it recovers when the open works again', async () => {
  idb.data.clear(); idb.openFail = true; const fs = base(100, 1); await put(fs, '/a', 0, fill(100, 9)); const during = fs.storage();
  idb.openFail = false; const ok = fs.retry ? await fs.retry(true) : 'no retry()'; const after = fs.storage();
  return (during === 'memory' && ok === true && after === 'indexeddb' && stored().length === 1) ||
    `during ${during}, retry ${ok} -> ${after}, ${stored().length} blocks stored (want memory, true, indexeddb, 1)`;
});
await check('after a failure the next try waits (no write storm); a later guest write recovers by itself', async () => {
  idb.data.clear(); const fs = base(100, 1); idb.full = 'request'; await put(fs, '/a', 0, fill(10, 9)); idb.full = '';
  const opens = idb.opens, soon = fs.retry ? await fs.retry() : 'no retry()', n0 = stored().length;
  const t = real(); Date.now = () => t + 16e3;
  try { await put(fs, '/c', 0, fill(10, 7)); await tick(); } finally { Date.now = real; }
  const got = [soon, n0, idb.opens - opens, fs.storage(), stored().length].join(', ');
  return got === 'false, 0, 0, indexeddb, 2' || `retry at once, stored, opens; later write -> storage, stored: ${got} (want false, 0, 0, indexeddb, 2)`;
});
const bad = res.filter((x) => !x).length;
console.log('=== SUMMARY ===');
console.log(`${bad ? 'FAIL' : 'OK'} mnt-store: ${res.length - bad}/${res.length} cases`);
process.exit(bad ? 1 : 0);
