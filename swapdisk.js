/* Item T1 (prototype, test only: ?swapdev=MiB): a kwblk swap disk whose I/O allocates no buffer per request.
   Why: M16 (docs/M16-SDK-COPIES.md) showed WebKit keeps ~1 byte of PSS per byte allocated in short-lived typed arrays;
   the data disk (IndexedDB CowDisk) allocates per 4 KiB block, so a swap file on /data raised the page PSS to 2.1-2.5 GB
   (item S2). Here the guest's pages go into a FIXED pool of ArrayBuffers that are transferred (moved, not copied) to a
   dedicated worker, which writes them to a file in the origin private file system with a synchronous access handle
   (swapdisk-worker.js) and transfers them back. The file is out of the page's memory; it is emptied at every start
   (swap content has no meaning after a reboot). Own code, MIT.
   BlockDevice contract (unkernel SDK, js/core/block.ts): read(off, views) / write(off, views), views = subarrays of
   guest RAM, sync or a promise; never touch the views after the promise settles. */
const CHUNK = 1 << 20; // bytes per worker call (a swap bio is at most a few hundred KiB)
const POOL = 8;

export async function openSwapDisk(sizeMiB, name = 'inkshell-swap') {
  const w = new Worker(new URL('swapdisk-worker.js?v=1', import.meta.url));
  const pool = [], wait = [], pending = new Map();
  let seq = 0;
  const stats = { reads: 0, writes: 0, bytesRead: 0, bytesWritten: 0, ms: 0 };
  for (let i = 0; i < POOL; i++) pool.push(new ArrayBuffer(CHUNK));
  const take = () => (pool.length ? Promise.resolve(pool.pop()) : new Promise((r) => wait.push(r)));
  const give = (b) => { const r = wait.shift(); if (r) r(b); else pool.push(b); };
  w.onmessage = (e) => {
    const m = e.data, p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    p(m);
  };
  const call = (msg, transfer) => new Promise((res) => { msg.id = ++seq; pending.set(msg.id, res); w.postMessage(msg, transfer || []); });
  const opened = await call({ op: 'open', name });
  if (opened.err) { w.terminate(); throw new Error('swap disk: ' + opened.err); }

  // one chunk: [off, off + len) of the disk <-> the views from byte `skip` on
  async function io(op, off, views, vi, vo, len) {
    const buf = await take();
    let u = new Uint8Array(buf, 0, len);
    if (op === 'w') { // guest RAM -> pool buffer
      let o = 0, i = vi, s = vo;
      while (o < len) { const v = views[i]; const n = Math.min(v.length - s, len - o); u.set(v.subarray(s, s + n), o); o += n; s += n; if (s === v.length) { i++; s = 0; } }
    }
    const t0 = performance.now();
    const m = await call({ op, off, len, buf }, [buf]);
    stats.ms += performance.now() - t0;
    if (op === 'r' && !m.err) { // pool buffer -> guest RAM
      u = new Uint8Array(m.buf, 0, len);
      let o = 0, i = vi, s = vo;
      while (o < len) { const v = views[i]; const n = Math.min(v.length - s, len - o); v.set(u.subarray(o, o + n), s); o += n; s += n; if (s === v.length) { i++; s = 0; } }
    }
    give(m.buf);
    if (m.err) throw new Error('swap disk: ' + m.err);
  }
  async function run(op, off, views) {
    let total = 0;
    for (const v of views) total += v.length;
    const jobs = [];
    let vi = 0, vo = 0;
    for (let done = 0; done < total; done += CHUNK) {
      const len = Math.min(CHUNK, total - done);
      jobs.push(io(op, off + done, views, vi, vo, len));
      let left = len; // advance (vi, vo) by len
      while (left > 0) { const n = Math.min(views[vi].length - vo, left); left -= n; vo += n; if (vo === views[vi].length) { vi++; vo = 0; } }
    }
    await Promise.all(jobs);
  }
  return {
    size: sizeMiB * 1048576,
    blockSize: 4096,
    stats,
    read(off, views) { stats.reads++; for (const v of views) stats.bytesRead += v.length; return run('r', off, views); },
    write(off, views) { stats.writes++; for (const v of views) stats.bytesWritten += v.length; return run('w', off, views); },
    close() { w.terminate(); },
  };
}
