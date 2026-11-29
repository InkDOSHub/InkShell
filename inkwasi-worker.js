// One WebAssembly program (or a JS program: inkvideo, which may end asynchronously) of the unkernel guest (item M3), in a Worker of its own (Node worker_threads or a
// page's Worker), started by inkwasi.js. InkShell's wasi.js runs it; each Linux call it makes is a synchronous
// request over a SharedArrayBuffer to inkwasi.js, which has the guest process (inkwasi) make it.
import { runModule, parseInfo, Exit } from './wasi.js?v=24';

const node = typeof process !== 'undefined' && !!(process.versions && process.versions.node) && typeof self === 'undefined';
const wt = node ? await import('node:worker_threads') : null;
const post = (m) => (node ? wt.parentPort.postMessage(m) : self.postMessage(m));
const onMsg = (f) => (node ? wt.parentPort.on('message', f) : (self.onmessage = (e) => f(e.data)));

onMsg(async (m) => {
  const ctl = new Int32Array(m.sab, 0, 8), f64 = new Float64Array(m.sab, 32, 7), data = new Uint8Array(m.sab, 128);
  const { args, envs } = parseInfo(m.info);
  const sys1 = (nr, a = [], d, outLen = 0, to = m.pid) => {
    ctl[1] = to; ctl[2] = nr; ctl[3] = outLen; ctl[4] = d ? d.length : 0;
    for (let i = 0; i < 6; i++) f64[i] = a[i] || 0;
    if (d && d.length) data.set(d);
    Atomics.store(ctl, 0, 1); Atomics.notify(ctl, 0);
    while (Atomics.load(ctl, 0) !== 2) Atomics.wait(ctl, 0, 1, 1000);
    const gone = ctl[5], n = ctl[6], r = f64[6], out = !gone && n > 0 ? data.slice(0, n) : null;
    Atomics.store(ctl, 0, 0); Atomics.notify(ctl, 0);
    if (gone) { if (to !== m.pid) return { r: -3, out: null }; throw new Exit(-1); }
    return { r, out };
  };
  // item M19: the stub answers AGAIN (-1000) for a read/write that would block on a pipe; wait here (poll, 20 ms) and ask again
  const sysNb = (nr, a = [], d, outLen = 0, to = m.pid) => {
    for (;;) {
      const rep = sys1(nr, a, d, outLen, to);
      if (rep.r !== -1000 || (nr !== 0 && nr !== 1)) return rep;
      const pf = new Uint8Array(8), v = new DataView(pf.buffer); v.setInt32(0, a[0], true); v.setInt16(4, nr ? 4 : 1, true);
      sys1(7, [m.base, 1, 20], pf, 0, to);
    }
  };
  // m.prof (host opts.prof): ms since the start message at each phase of wasi.js + number of calls, posted at the end
  const t0 = performance.now(), P = m.prof ? [] : null, prof = P && ((e) => P.push(e + ' ' + (performance.now() - t0).toFixed(1)));
  let calls = 0, callMs = 0; const sys = sysNb, sys0 = sys, sysP = P ? (...q) => { const c0 = performance.now(); calls++; try { return sys0(...q); } finally { callMs += performance.now() - c0; } } : sys;
  let code = 134;
  try {
    code = await runModule({ bytes: m.bytes || null, key: m.key, module: m.module, args, envs, base: m.base, size: m.size, sys: sysP, spawn: 2, prof,
      slots: new Map([[m.key, m.slot]]) });
  } catch (e) { if (e instanceof Exit) code = e.code; }
  if (P) post({ type: 'prof', marks: P.join(', ') + ', calls ' + calls + ' (' + callMs.toFixed(1) + ' ms)' });
  post({ type: 'done', code });
});
