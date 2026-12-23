// Runs a program of inkwasi.js in a Worker that shares memory with this page, and keeps Workers for the next programs.
const BUFSZ = 2 << 20; // the guest buffer's size (inkwasi.c BUFSZ): most a call may carry either way
// SharedArrayBuffer channel: Int32 [0] state (0 idle, 1 request, 2 reply), [1] to, [2] nr, [3] outLen, [4] dataLen,
// [5] gone, [6] out bytes, [7] closes sent as messages before this call; Float64 at 32: a[0..5], r; data at 128
const HDR = 128;
export const isNode =
  typeof process !== 'undefined' && !!(process.versions && process.versions.node) && typeof window === 'undefined';

let nodeWorker = null; // node:worker_threads' Worker, loaded once

/** WASM-MANY: a Worker ends after this many programs. The memory of an ended program (8 MB for a small one) stays with its Worker until that
 *  Worker cleans up, and no other one can: Chromium has room for about 124 per page, then no program starts ("Cannot allocate Wasm memory"). */
const MAX_RUNS = 8;

/** A message of a program Worker, for the program it runs now: 'up' = its file is loaded (SW-SWITCH); 'call' = a Linux call waits in the
 *  shared memory; a number = CALL-LESS: a Linux fd to close, nobody waits for the answer. */
function toProgram(w, m) {
  if (m === 'up') {
    w.up = true;
    w.loaded?.();
  } else if (m === 'call') w.prog?.wake?.();
  else if (typeof m === 'number') w.prog?.closeFd(m);
  else w.prog?.onMessage(m);
}

/** WORKER-START: from a site that does not send the isolation headers itself (GitHub Pages: sw.js adds them), WebKit lets only one of the
 *  module Workers that load together live; the others end with an error ("blocked by Cross-Origin-Embedder-Policy"). A program and its spare
 *  Worker, or two programs of a pipeline, are such. So after the first such error the Workers of this page load one after the other. */
async function newWorker(srv) {
  const before = srv.loading;
  let loaded;
  srv.loading = new Promise((f) => (loaded = f));
  if (srv.oneByOne) await before;
  setTimeout(loaded, 1000); // a Worker that was stopped while it loaded says nothing
  const { workerUrl } = srv;
  let w;
  if (isNode) {
    if (!nodeWorker) nodeWorker = (await import('node:worker_threads')).Worker;
    w = new nodeWorker(workerUrl);
    w.on('message', (m) => toProgram(w, m));
    w.on('error', () => {
      w.dead = true;
      if (w.prog) w.prog.onMessage({ type: 'done', code: 134, dead: true });
    });
  } else {
    w = new Worker(workerUrl, { type: 'module' });
    w.onmessage = (e) => toProgram(w, e.data);
    // SPARE-DEAD (term-snap [CI-WebKit]): WebKit can refuse a module Worker for a moment; a spare that failed so (no program yet)
    // is marked dead and never given a program: before, the next program waited forever on it (0 calls, no message)
    w.onerror = (e) => {
      if (e && e.preventDefault) e.preventDefault();
      w.dead = true;
      if (!w.up) srv.oneByOne = true;
      loaded();
      if (w.prog)
        w.prog.onMessage({ type: 'done', code: 134, dead: true, why: (e && (e.message || e.filename)) || 'error' });
    };
  }
  w.loaded = loaded;
  w.prog = null;
  return w;
}

/** SW-SWITCH: a Worker's request for its file can be lost without an answer or an error, when the service worker is replaced at that moment
 *  (Chromium, the first start after a version with a new sw.js: the program waited for ever). A Worker that does not say 'up' is given up,
 *  the spare ones with it, and Program.lost starts the program again. Each try waits longer, the last one without a limit. */
const UP_MS = [5000, 10000, 20000];
function watchStart(prog, w, srv) {
  const ms = UP_MS[prog.tries];
  if (w.up || !ms) return;
  setTimeout(() => {
    // calls: the host can answer the first call before it reads 'up' (a page that was frozen meanwhile): that program runs
    if (w.up || prog.calls || w.dead || w.prog !== prog || prog.ended) return;
    for (const x of srv.idle)
      if (!x.up) {
        x.dead = true;
        x.terminate();
      }
    w.dead = true;
    prog.onMessage({ type: 'done', code: 134, dead: true, why: `did not start in ${ms / 1000} s` });
  }, ms);
}

/** Runs `prog` in a Worker with a SharedArrayBuffer channel (Node; pages that are cross-origin isolated).
 *  Workers whose program ended by itself are kept (srv.idle, 2 at most) for the next one: no Worker start, wasi.js already loaded. */
export async function runShared(prog, start, srv) {
  const sab = new SharedArrayBuffer(HDR + BUFSZ),
    ctl = new Int32Array(sab, 0, 8),
    f64 = new Float64Array(sab, 32, 7),
    data = new Uint8Array(sab, HDR);
  let w = srv.idle.pop();
  while (w && w.dead) {
    try {
      w.terminate();
    } catch {}
    w = srv.idle.pop();
  }
  if (!w) w = await newWorker(srv);
  if (prog.ended) {
    srv.idle.push(w);
    return;
  }
  w.prog = prog;
  prog.runner = w;
  prog.step = 'worker';
  if (!srv.idle.length)
    newWorker(srv).then(
      (x) => {
        if (srv.closed || srv.idle.length >= 2) x.terminate();
        else if (!x.dead) srv.idle.push(x);
      },
      () => {},
    ); // a spare for the next program
  w.postMessage({ ...start, sab });
  watchStart(prog, w, srv);
  // BRIDGE-IO (opt-in, srv.opts.prof): host side counters per call kind: worker -> host wake, copy in, guest round trip (vsock, stub, kernel), copy out
  const ts = new Float64Array(sab, 88, 5),
    HP = srv.opts.prof ? (prog.hio = { ops: {}, wake: 0 }) : null,
    epoch = () => performance.timeOrigin + performance.now();
  for (;;) {
    // answer the program's calls; the worker sleeps in Atomics.wait meanwhile. WAKE-MESSAGE: it wakes this page with a message, not with
    // Atomics.waitAsync, which made every call of a program 2.4 times as long in WebKit (0.57 ms against 0.24, tests/call-cost.mjs)
    // CALL-LESS: a call seen here before the message of a close that came first waits for that message
    if (Atomics.load(ctl, 0) !== 1 || ctl[7] !== prog.closes) {
      await new Promise((f) => (prog.wake = f));
      if (prog.ended) return;
      continue;
    }
    const h0 = HP ? performance.now() : 0,
      wk = HP ? epoch() - ts[0] : 0;
    const to = ctl[1],
      nr = ctl[2],
      outLen = Math.min(ctl[3], BUFSZ),
      dl = ctl[4];
    const a = Array.from(f64.subarray(0, 6)),
      d = dl ? data.slice(0, dl) : null;
    const h1 = HP ? performance.now() : 0;
    prog.step = 'call ' + nr;
    const rep = await prog.request(to, nr, a, d, outLen);
    prog.step = 'answered ' + nr;
    const h2 = HP ? performance.now() : 0;
    if (rep.gone) ctl[5] = 1;
    else {
      ctl[5] = 0;
      f64[6] = rep.r;
      const n = rep.out ? Math.min(rep.out.length, BUFSZ) : 0;
      if (n) data.set(rep.out.subarray(0, n));
      ctl[6] = n;
    }
    if (HP) {
      const h3 = performance.now(),
        o = HP.ops[nr] || (HP.ops[nr] = { n: 0, wake: 0, in: 0, req: 0, out: 0 });
      o.n++;
      o.wake += wk;
      o.in += h1 - h0;
      o.req += h2 - h1;
      o.out += h3 - h2;
      ts[1] = epoch();
    }
    Atomics.store(ctl, 0, 2);
    Atomics.notify(ctl, 0);
  }
}

/** Counts one more program that this Worker ran; true when it can run the next one. */
export function reusable(srv, w, dead) {
  w.runs = (w.runs || 0) + 1; // WASM-MANY: the memory of every ended program stays with its Worker, see MAX_RUNS
  return !dead && !srv.closed && srv.idle.length < 2 && w.runs < MAX_RUNS;
}
