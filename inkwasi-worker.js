// One WebAssembly program (or a JS program: inkvideo, which may end asynchronously) of the unkernel guest (item M3),
// in a Worker of its own (Node worker_threads or a
// page's Worker), started by inkwasi.js. InkShell's wasi.js runs it; each Linux call it makes is a synchronous
// request over a SharedArrayBuffer to inkwasi.js, which has the guest process (inkwasi) make it.
// all files at once, not one after the other: this Worker starts with every program
import './wasi-files.js?v=7';
import './wasi-linux.js?v=6';
import './wasi-module.js?v=3';
import './wasi-paths.js?v=7';
import './wasi-spawn.js?v=7';
import './wasi-stats.js?v=7';
import './wasi-system.js?v=7';
import { runModule, parseInfo, Exit, prepareModule } from './wasi.js?v=71';

const node =
  typeof process !== 'undefined' && !!(process.versions && process.versions.node) && typeof self === 'undefined';
const wt = node ? process.getBuiltinModule('node:worker_threads') : null; // no await here: inkwasi-start.js counts on it
const post = (m) => (node ? wt.parentPort.postMessage(m) : self.postMessage(m));
const onMsg = (f) => (node ? wt.parentPort.on('message', f) : (self.onmessage = (e) => f(e.data)));

post('up'); // SW-SWITCH (inkwasi-run.js)
let last = null; // WASM-SPARE: the module of the last program, { key, module }
onMsg((m) => {
  if (m && m.type === 'park') return park(m);
  if (m.module && m.key) last = { key: m.key, module: m.module };
  return runStart(m, null);
});

/** WASM-SPARE (SHORT-PROGS): after a program ended, the page may ask this idle Worker to keep the next one ready: the same module
 *  instantiated now (prepareModule), then a wait on the dock (Int32 [0]: 0 waiting, 1 a start record is in m.sab, 2 a message comes
 *  next: drop the spare). No timeout and no polling: the page always writes the dock and notifies before a postMessage, and
 *  terminate() ends a waiting Worker too. The start needs no postMessage: the record (inkwasi-run.js dockStart) is read here. */
function park(m) {
  const spare = last && last.key === m.key ? prepareModule(last.module) : null;
  const dock = new Int32Array(m.dock);
  // the page may write a start before it reads this answer (programs back to back): with no spare it still runs, instantiated now
  if (!spare && Atomics.compareExchange(dock, 0, 0, 2) === 0) return void post({ type: 'parked', ok: false });
  if (spare) post({ type: 'parked', ok: true });
  for (;;) {
    Atomics.wait(dock, 0, 0);
    const v = Atomics.load(dock, 0);
    if (v === 2) return; // a message waits in the event loop; the spare goes with this frame
    if (v !== 1) continue;
    const d = new Uint8Array(m.sab, 128),
      dv = new DataView(m.sab, 128),
      n = dv.getUint32(0, true),
      h = JSON.parse(new TextDecoder().decode(d.slice(4, 4 + n))),
      info = d.slice(4 + n, 4 + n + h.infoLen),
      fo = h.firstLen < 0 ? null : d.slice(4 + n + h.infoLen, 4 + n + h.infoLen + h.firstLen);
    const first = fo ? { r: h.firstR, out: fo } : null;
    return runStart(
      { ...h, info, first, sab: m.sab, key: last.key, module: last.module, bytes: null, x86: false },
      spare,
    );
  }
}

async function runStart(m, spare) {
  const ctl = new Int32Array(m.sab, 0, 8),
    f64 = new Float64Array(m.sab, 32, 7),
    data = new Uint8Array(m.sab, 128);
  const { path, args, envs } = parseInfo(m.info);
  // CALL-LESS: a close whose answer nobody needs is a message; the next call tells how many went before it
  let closes = 0;
  const sendClose = (fd) => {
    ctl[7] = ++closes;
    post(fd);
  };
  // BRIDGE-IO (opt-in, host opts.prof): per layer counters; none of this runs when m.prof is false
  const PR = m.prof ? { ops: {}, hw: 0, hwn: 0 } : null,
    ts = new Float64Array(m.sab, 88, 5),
    epoch = () => performance.timeOrigin + performance.now();
  const sys1 = (nr, a = [], d, outLen = 0, to = m.pid) => {
    const c0 = PR ? performance.now() : 0;
    ctl[1] = to;
    ctl[2] = nr;
    ctl[3] = outLen;
    ctl[4] = d ? d.length : 0;
    for (let i = 0; i < 6; i++) f64[i] = a[i] || 0;
    if (d && d.length) data.set(d);
    const c1 = PR ? performance.now() : 0;
    if (PR) ts[0] = epoch();
    Atomics.store(ctl, 0, 1);
    post('call'); // WAKE-MESSAGE (inkwasi-run.js)
    while (Atomics.load(ctl, 0) !== 2) Atomics.wait(ctl, 0, 1, 1000);
    const c2 = PR ? performance.now() : 0;
    const gone = ctl[5],
      n = ctl[6],
      r = f64[6],
      out = !gone && n > 0 ? data.slice(0, n) : null;
    Atomics.store(ctl, 0, 0); // no message: the host waits for the next call, not for this
    if (PR) {
      const c3 = performance.now(),
        o = PR.ops[nr] || (PR.ops[nr] = { n: 0, pre: 0, wait: 0, post: 0, bytes: 0 });
      o.n++;
      o.pre += c1 - c0;
      o.wait += c2 - c1;
      o.post += c3 - c2;
      o.bytes += (d ? d.length : 0) + n;
      PR.hw += epoch() - ts[1];
      PR.hwn++; // host reply stamp -> this thread running again
    }
    if (gone) {
      if (to !== m.pid) return { r: -3, out: null };
      throw new Exit(-1);
    }
    return { r, out };
  };
  // item M19: the stub answers AGAIN (-1000) for a read/write still blocked on a pipe after its own 20 ms poll: ask again
  const sysNb = (nr, a = [], d, outLen = 0, to = m.pid) => {
    for (;;) {
      const rep = sys1(nr, a, d, outLen, to);
      if (rep.r !== -1000 || (nr !== 0 && nr !== 1)) return rep;
    }
  };
  // m.prof (host opts.prof): ms since the start message at each phase of wasi.js + number of calls, posted at the end
  const t0 = performance.now(),
    P = m.prof ? [] : null,
    prof = P && ((e) => P.push(e + ' ' + (performance.now() - t0).toFixed(1)));
  const wio = { r: [0, 0, 0], w: [0, 0, 0] }; // WASI level: fd_read / fd_write calls, bytes, ms (wasi.js calls prof.io)
  if (prof)
    prof.io = (k, bytes, ms) => {
      const x = wio[k ? 'w' : 'r'];
      x[0]++;
      x[1] += bytes;
      x[2] += ms;
    };
  let calls = 0,
    callMs = 0;
  const sys = sysNb,
    sys0 = sys,
    sysP = P
      ? (...q) => {
          const c0 = performance.now();
          calls++;
          try {
            return sys0(...q);
          } finally {
            callMs += performance.now() - c0;
          }
        }
      : sys;
  let code = 134;
  try {
    code = await runModule({
      bytes: m.bytes || null,
      key: m.key,
      module: m.module,
      self: path,
      pid: m.pid,
      args,
      envs,
      base: m.base,
      size: m.size,
      first: m.first || null,
      sys: sysP,
      sendClose,
      spawn: 2,
      prof,
      slots: new Map([[m.key, m.slot]]),
      spare,
    });
  } catch (e) {
    if (e instanceof Exit) code = e.code;
  }
  if (P)
    post({
      type: 'prof',
      marks: P.join(', ') + ', calls ' + calls + ' (' + callMs.toFixed(1) + ' ms)',
      io: { wasi: wio, ops: PR.ops, hw: PR.hw, hwn: PR.hwn },
    });
  post({ type: 'done', code });
}
