/* One WebAssembly (WASI) program of the terminal, in its own Worker (started by app.js when the engine
   lists it). Each WASI call is a synchronous request through the service worker (sw.js) to the engine's
   worker, which makes it a Linux call of the program's process: the engine keeps running meanwhile.
   A JS program (wasi.js jsProgram: inkvideo, which uses this Worker's WebCodecs) may end asynchronously. */
import { runModule, parseInfo, pack, unpack, Exit } from './wasi.js?v=24';

onmessage = async (ev) => {
  const { pid, sid, info, bytes, key, module, base, size, slots, spawn, prof: dbg } = ev.data;
  // item 91 (debug, page ?wasiprof=1): epoch-ms timestamps of this Worker's phases + count/time of its synchronous calls
  const P = dbg ? [] : null, calls = { n: 0, ms: 0 }, now = () => performance.timeOrigin + performance.now();
  // the marks go to the page at 'exit' (before the exit call: the engine's 'wasi-end' may end this Worker right after it)
  const prof = dbg ? (e) => { P.push([e, now()]); if (e === 'exit') postMessage({ type: 'prof', pid, prof: P, calls }); } : null;
  prof && prof('onmessage');
  const { args, envs } = parseInfo(info);
  const url = new URL('__wasi?s=' + encodeURIComponent(sid), self.location).href;
  const post = (h, data) => {
    const t0 = dbg ? performance.now() : 0, q = new XMLHttpRequest();
    q.open('POST', url, false);
    q.responseType = 'arraybuffer';
    try { q.send(pack(h, data)); } catch (e) { throw new Exit(-1); }
    if (q.status !== 200) throw new Exit(-1);
    if (dbg) { calls.n++; calls.ms += performance.now() - t0; }
    return unpack(new Uint8Array(q.response));
  };
  const sys1 = (nr, a = [], data, outLen = 0, to = pid) => { // to: a child this program forked (item 78)
    let r = post({ op: 'call', pid: to, nr, a, outLen }, data);
    while (r.h.pending) r = post({ op: 'wait', pid: to });
    if (r.h.gone) { if (to !== pid) return { r: -3, out: null }; throw new Exit(-1); }
    return { r: r.h.r, out: r.out };
  };
  // item M19 (unkernel's stub): AGAIN (-1000) = a read/write that would block on a pipe; wait here (poll, 20 ms) and ask again
  const sys = (nr, a = [], data, outLen = 0, to = pid) => {
    for (;;) {
      const rep = sys1(nr, a, data, outLen, to);
      if (rep.r !== -1000 || (nr !== 0 && nr !== 1)) return rep;
      const pf = new Uint8Array(8), v = new DataView(pf.buffer); v.setInt32(0, a[0], true); v.setInt16(4, nr ? 4 : 1, true);
      sys1(7, [base, 1, 20], pf, 0, to);
    }
  };
  const code = await runModule({ bytes, key, module, args, envs, base, size, sys, spawn: spawn ? 2 : 0,
    slots: new Map(slots || []), prof, onSlot: (k, slot) => postMessage({ type: 'slot', key: k, slot }),
    // the compiled module goes back to the page, which hands it to the next Worker of the same file
    onModule: (k, mod) => { try { postMessage({ type: 'module', key: k, module: mod }); } catch {} } });
  postMessage({ type: 'done', pid, code });
};
