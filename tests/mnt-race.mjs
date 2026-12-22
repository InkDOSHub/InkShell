// MNT-RACE: several guest programs writing one file of a /mnt folder at once lose nothing.
// Unit part: fake folder handle / file list, writes that cross a flush. Guest part: Alpine on the unkernel SDK, 16 writers
// and an appender with sync running, on a folder handle (/mnt/rw) and on the writable overlay (/mnt/ov).
// node tests/mnt-race.mjs   (Node 24, needs `npm i unkernel@<pinned>`; UNIT=1 = unit part only, no unkernel)
import { handleFs, overlayFs } from '../mnt-fs.js';

const E = 65536, fill = (n, c) => new Uint8Array(n).fill(c);
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const dom = (name) => Object.assign(new Error(name), { name });
const res = [];
const check = async (name, f) => {
  let r; try { r = await f(); } catch (e) { r = 'threw ' + (e.code || e.name) + ': ' + e.message; }
  res.push(r === true); console.log((r === true ? 'OK   ' : 'FAIL ') + name + (r === true ? '' : ' -> ' + r));
};

// ---- an in-memory folder handle whose reads and writes take time; a writable reaches the file on close, as in browsers ----
class FH {
  constructor(name, b = new Uint8Array(0)) { this.kind = 'file'; this.name = name; this.b = b; }
  async getFile() { await tick(1); return new File([this.b], this.name, { lastModified: 1.7e12 }); }
  async createWritable(o = {}) {
    let b = o.keepExistingData ? this.b.slice() : new Uint8Array(0);
    const size = (n) => { const c = new Uint8Array(n); c.set(b.subarray(0, n)); b = c; };
    return {
      write: async (x) => { await tick(3); if (x.type === 'truncate') return size(x.size); const end = x.position + x.data.length; if (end > b.length) size(end); b.set(x.data, x.position); },
      close: async () => { await tick(3); this.b = b; },
      abort: async () => {},
    };
  }
}
class DH {
  constructor() { this.kind = 'directory'; this.kids = new Map(); }
  async getFileHandle(n, o = {}) { if (!this.kids.has(n)) { if (!o.create) throw dom('NotFoundError'); this.kids.set(n, new FH(n)); } return this.kids.get(n); }
  async getDirectoryHandle() { throw dom('NotFoundError'); }
  async removeEntry(n) { this.kids.delete(n); }
  async *entries() { yield* this.kids; }
}
const slowFile = (u8) => { const b = new Blob([u8]); return { size: b.size, name: 'p.bin', lastModified: 1.7e12, slice: (a, z) => ({ arrayBuffer: async () => { await tick(3); return b.slice(a, z).arrayBuffer(); } }) }; };

for (const kind of ['folder handle', 'overlay']) {
  const mk = (u8) => {
    if (kind === 'overlay') return overlayFs([{ path: 'p.bin', file: slowFile(u8) }]);
    const d = new DH(); d.kids.set('p.bin', new FH('p.bin', u8)); return handleFs(d);
  };
  const back = async (fs, n) => { const h = await fs.open('/p.bin', {}); const r = await h.read(0, n); await h.close(); return r; };
  await check(kind + ': two part writes of one 64 KB block at once', async () => {
    const fs = mk(fill(100, 1)), h = await fs.open('/p.bin', { write: true });
    await Promise.all([h.write(0, fill(10, 7)), h.write(50, fill(10, 8))]); await h.close();
    const b = await back(fs, 100); return (b[0] === 7 && b[50] === 8) || `bytes ${b[0]}, ${b[50]} (want 7, 8)`;
  });
  await check(kind + ': a write while a flush runs', async () => {
    const fs = mk(fill(20, 1)), h = await fs.open('/p.bin', { write: true });
    await h.write(0, fill(10, 9)); const p = h.fsync(); await tick(2);
    const seen = (await h.read(0, 1))[0];
    await h.write(10, fill(10, 8)); await h.write(E, fill(5, 6)); await p; await h.close();
    const b = await back(fs, E + 5); return (seen === 9 && b[0] === 9 && b[10] === 8 && b[E] === 6) || `during ${seen}, after ${b[0]}, ${b[10]}, ${b[E]} (want 9, 9, 8, 6)`;
  });
  await check(kind + ': two opens at once see each other\'s writes', async () => {
    const fs = mk(fill(100, 1)), [a, b] = await Promise.all([fs.open('/p.bin', { write: true }), fs.open('/p.bin', { write: true })]);
    await a.write(0, fill(10, 7)); await b.write(50, fill(10, 8)); await Promise.all([a.close(), b.close()]);
    const r = await back(fs, 100); return (r[0] === 7 && r[50] === 8) || `bytes ${r[0]}, ${r[50]} (want 7, 8)`;
  });
  await check(kind + ': opened, written and closed again while the last close flushes, at every moment', async () => { // W1's review of #780
    const lost = [];
    for (let ms = 0; ms <= 14; ms++) { // the second close is sent before its write is answered
      const fs = mk(fill(100, 1)), a = await fs.open('/p.bin', { write: true });
      await a.write(0, fill(10, 7)); const c1 = a.close(); if (ms) await tick(ms);
      const b = await fs.open('/p.bin', { write: true }), w = b.write(50, fill(10, 8)), c2 = b.close();
      await c1; const c = await fs.open('/p.bin', {}); await w; const s = (await c.read(50, 1))[0]; await Promise.all([c2, c.close()]);
      const r = await back(fs, 100); if (s !== 8 || r[0] !== 7 || r[50] !== 8) lost.push(`${ms} ms: ${s}, ${r[0]}, ${r[50]}`);
    }
    return !lost.length || lost.join('; ') + ' (want 8, 7, 8)';
  });
  await check(kind + ': opened again while the last close flushes', async () => {
    const fs = mk(fill(100, 1)), a = await fs.open('/p.bin', { write: true });
    await a.write(0, fill(10, 7)); const p = a.close(); await tick(2);
    const b = await fs.open('/p.bin', { write: true }); await p;
    await b.write(50, fill(10, 8)); const c = await fs.open('/p.bin', {}); const s = (await c.read(50, 1))[0];
    await b.close(); await c.close();
    const r = await back(fs, 100); return (s === 8 && r[0] === 7 && r[50] === 8) || `open ${s}, after ${r[0]}, ${r[50]} (want 8, 7, 8)`;
  });
}

let vm = null;
if (!process.env.UNIT) {
  const { createKernel, fetchDistro } = await import('unkernel');
  const d = new DH(); d.kids.set('p.bin', new FH('p.bin', new Uint8Array(4 << 20)));
  vm = await createKernel({ distro: await fetchDistro('alpine'), mounts: { '/mnt/rw': handleFs(d), '/mnt/ov': { fs: overlayFs([{ path: 'p.bin', file: slowFile(new Uint8Array(4 << 20)) }]), readOnly: false } } });
  const sh = async (c) => { const r = await vm.exec('sh', ['-c', c], { user: 'root', timeout: 120000 }); return (r.stdout + r.stderr).trim(); };
  for (const m of ['rw', 'ov']) {
    await check(`guest /mnt/${m}: 16 writers, 256 pages of 4 KB, none lost`, async () => {
      const o = await sh(`cd /mnt/${m}; tr '\\0' x </dev/zero | head -c 4096 >/tmp/x; for w in $(seq 0 15); do ( for b in $(seq 0 15); do dd if=/tmp/x of=p.bin bs=4096 count=1 seek=$((b*16+w)) conv=notrunc 2>/dev/null; done ) & done; wait; sync; echo 3 >/proc/sys/vm/drop_caches; head -c 1048576 p.bin | tr -d '\\0' | wc -c`);
      return o === '1048576' || `${(1048576 - parseInt(o, 10)) / 4096} pages lost (${o.slice(0, 200)})`;
    });
    await check(`guest /mnt/${m}: 150 appended lines with sync running`, async () => {
      const o = await sh(`cd /mnt/${m}; : >log; ( for i in $(seq 1 150); do echo line$i >>log; done ) & ( for i in $(seq 1 60); do sync; done ) & wait; sync; echo 3 >/proc/sys/vm/drop_caches; grep -c '^line[0-9]*$' log`);
      return o === '150' || `${o.slice(0, 200)} lines (want 150)`;
    });
  }
}
const bad = res.filter((x) => !x).length;
console.log('=== SUMMARY ===');
console.log(`${bad ? 'FAIL' : 'OK'} mnt-race: ${res.length - bad}/${res.length} cases`);
if (vm) await vm.stop();
process.exit(bad ? 1 : 0);
