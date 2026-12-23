// What: runs one WebAssembly program in its Worker, with calls through the service worker.
// Never: touch the page: a Worker has none.
/* One WebAssembly (WASI) program of the terminal, in its own Worker (started by app.js when the engine
   lists it). Each WASI call is a synchronous request through the service worker (sw.js) to the engine's
   worker, which makes it a Linux call of the program's process: the engine keeps running meanwhile.
   A JS program (wasi.js jsProgram: inkvideo, which uses this Worker's WebCodecs) may end asynchronously. */
// all files at once, not one after the other: this Worker starts with every program
import './wasi-files.js?v=6';
import './wasi-linux.js?v=6';
import './wasi-module.js?v=3';
import './wasi-paths.js?v=6';
import './wasi-spawn.js?v=6';
import './wasi-stats.js?v=6';
import './wasi-system.js?v=6';
import { runModule, parseInfo, pack, unpack, Exit } from './wasi.js?v=69';

onmessage = async (ev) => {
  const { pid, sid, info, bytes, key, module, base, size, slots, spawn, prof: dbg } = ev.data;
  // item 91 (debug, page ?wasiprof=1): epoch-ms timestamps of this Worker's phases + count/time of its synchronous calls
  const P = dbg ? [] : null,
    calls = { n: 0, ms: 0 },
    now = () => performance.timeOrigin + performance.now();
  // the marks go to the page at 'exit' (before the exit call: the engine's 'wasi-end' may end this Worker right after it)
  const prof = dbg
    ? (e) => {
        P.push([e, now()]);
        if (e === 'exit') postMessage({ type: 'prof', pid, prof: P, calls });
      }
    : null;
  prof && prof('onmessage');
  const { path, args, envs } = parseInfo(info);
  const url = new URL('__wasi?s=' + encodeURIComponent(sid), self.location).href;
  // item M19: a request that throws (network error) is sent again, up to 6 times (10..320 ms apart); the call's seq lets the
  // host answer a repeat from the call it already has instead of making it twice. An HTTP error ends at once: WebKit may start
  // a second WASM program's Worker outside the service worker (its XHR gets 404), and inkwasi.js starts such a program again.
  let why = '',
    seq = 0;
  const post = (h, data) => {
    const body = pack(h, data);
    for (let i = 0; ; i++) {
      const t0 = dbg ? performance.now() : 0,
        q = new XMLHttpRequest();
      let ok = false,
        late = false;
      try {
        q.open('POST', url, false);
        q.responseType = 'arraybuffer';
        q.send(body);
        ok = q.status === 200;
        if (!ok) why = 'HTTP ' + q.status;
        late = q.status === 504 && !!q.getResponseHeader('x-ink-late');
      } catch (e) {
        why = String((e && (e.name || e.message)) || e);
      }
      if (late) return { h: { pending: 1, late: 1 } }; // item WASI-FREEZE: see sys1; only sw.js's own 504, not a web server's
      if (!ok && why.startsWith('HTTP')) throw new Exit(-1);
      if (ok) {
        if (dbg) {
          calls.n++;
          calls.ms += performance.now() - t0;
        }
        return unpack(new Uint8Array(q.response));
      }
      if (i >= 6) throw new Exit(-1);
      const until = performance.now() + 10 * (1 << i);
      while (performance.now() < until); // no Atomics.wait here (no SharedArrayBuffer)
    }
  };
  const sys1 = (nr, a = [], data, outLen = 0, to = pid) => {
    // to: a child this program forked (item 78)
    const call = { op: 'call', pid: to, by: pid, nr, a, outLen, seq: ++seq }; // by: this program (DASH-SPAWN: a fork may not be known yet)
    let r = post(call, data);
    // item WASI-FREEZE: sw.js answers 504 after 30 s without the page (its main thread is blocked, or iOS stopped it in the
    // background). That is not the program's end: send the call itself again, not a 'wait'. The host knows it by its seq, also
    // when it is already answered and that answer reached nobody. If the page is closed, this Worker ends with it.
    while (r.h.pending) r = r.h.late ? post(call, data) : post({ op: 'wait', pid: to, by: pid });
    if (r.h.gone) {
      if (to !== pid) return { r: -3, out: null };
      why = 'gone (nr ' + nr + ')';
      throw new Exit(-1);
    }
    return { r: r.h.r, out: r.out };
  };
  // item M19: the stub answers AGAIN (-1000) for a read/write still blocked on a pipe after its own 20 ms poll: ask again
  const sys = (nr, a = [], data, outLen = 0, to = pid) => {
    for (;;) {
      const rep = sys1(nr, a, data, outLen, to);
      if (rep.r !== -1000 || (nr !== 0 && nr !== 1)) return rep;
    }
  };
  const code = await runModule({
    bytes,
    key,
    module,
    self: path,
    pid,
    args,
    envs,
    base,
    size,
    sys,
    spawn: spawn ? 2 : 0,
    slots: new Map(slots || []),
    prof,
    onSlot: (k, slot) => postMessage({ type: 'slot', key: k, slot }),
    // the compiled module goes back to the page, which hands it to the next Worker of the same file
    onModule: (k, mod) => {
      try {
        postMessage({ type: 'module', key: k, module: mod });
      } catch {}
    },
  });
  postMessage({ type: 'done', pid, code, why });
};
