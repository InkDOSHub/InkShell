// Runs a program of inkwasi.js in a Worker that shares memory with this page, and keeps Workers for the next programs.
const BUFSZ = 2 << 20; // the guest buffer's size (inkwasi.c BUFSZ): most a call may carry either way
// SharedArrayBuffer channel: Int32 [0] state (0 idle, 1 request, 2 reply), [1] to, [2] nr, [3] outLen, [4] dataLen,
// [5] gone, [6] out bytes, [7] closes sent as messages before this call; Float64 at 32: a[0..5], r; data at 128
const HDR = 128;
export const isNode =
  typeof process !== 'undefined' && !!(process.versions && process.versions.node) && typeof window === 'undefined';

const X86_WORKER_URL = new URL('./x86-worker.js?v=11', import.meta.url); // X86-M3
let nodeWorker = null; // node:worker_threads' Worker, loaded once

/** WASM-MANY: a Worker ends after this many programs. The memory of an ended program (8 MB for a small one) stays with its Worker until that
 *  Worker cleans up, and no other one can: Chromium has room for about 124 per page, then no program starts ("Cannot allocate Wasm memory"). */
const MAX_RUNS = 8;

/** A message of a program Worker, for the program it runs now: 'up' = its file is loaded (SW-SWITCH); 'call' = a Linux call waits in the
 *  shared memory; a number = CALL-LESS: a Linux fd to close, nobody waits for the answer. */
function toProgram(w, m) {
  if (m && m.type === 'parked') return void parked(w, m.ok);
  if (m === 'up') w.up = true;
  else if (m === 'call') w.prog?.wake?.();
  else if (typeof m === 'number') w.prog?.closeFd(m);
  else w.prog?.onMessage(m);
}

/** X86-FORK-POOL: one spare x86 Worker, x86jit loaded (no window: each run makes its machine), for the next x86 program or fork
 *  (a new Worker was 18 of the 28 ms of a fork). Made at the first fork only. A fork that ended by itself gives its Worker back as the spare, so fork + exit +
 *  wait loops start no Worker. It goes after SPARE_MS without use and on trim (low memory). */
const SPARE_MS = 30000;
export function dropX86Spare(srv) {
  const x = srv.x86Spare;
  srv.x86Spare = null;
  srv.stats.x86Spare = false;
  clearTimeout(srv.x86SpareT);
  try {
    x?.terminate();
  } catch {}
}
async function x86Worker(srv, fork = false) {
  let w = srv.x86Spare;
  srv.x86Spare = null;
  srv.stats.x86Spare = false;
  clearTimeout(srv.x86SpareT);
  if (!w || w.dead) w = await newWorker(X86_WORKER_URL);
  w.x86 = true;
  if (!fork) return w; // only a program that forks gets a spare: one that never forks pays nothing
  // a new spare, unless a fork that ends soon gives its Worker back first (fork + exit + wait loops: no Worker start at all)
  setTimeout(() => {
    if (srv.closed || srv.x86Spare || srv.x86Making) return;
    srv.x86Making = true;
    newWorker(X86_WORKER_URL).then(
      (x) => {
        srv.x86Making = false;
        parkX86(srv, x);
      },
      () => (srv.x86Making = false),
    );
  }, 50);
  return w;
}
/** Keeps x86 Worker `w` (fresh, or its fork ended by itself: x86-worker.js dropped its decoded code) as the spare.
 *  X86-FORK-IPAD: a Worker that ran a fork (warm: its JS compiled) wins over a fresh spare; before, the fresh one made
 *  meanwhile (x86Worker, 50 ms) stayed and the warm one was dropped: 6 of 20 forks on WebKit ran in a cold Worker. */
function parkX86(srv, w, warm = false) {
  w.prog = null;
  w.warm ||= warm;
  if (srv.x86Spare && w.warm && !srv.x86Spare.warm && !srv.closed && !w.dead) dropX86Spare(srv);
  if (srv.closed || w.dead || srv.x86Spare) {
    try {
      w.terminate();
    } catch {}
    return;
  }
  srv.x86Spare = w;
  srv.stats.x86Spare = true; // the tests read it (window.__uk.inkwasi)
  clearTimeout(srv.x86SpareT);
  srv.x86SpareT = setTimeout(() => srv.x86Spare === w && dropX86Spare(srv), SPARE_MS);
}

/** A program Worker (inkwasi-worker.js) whose messages go to the program it runs now (w.prog). */
async function newWorker(workerUrl) {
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
      if (w.prog)
        w.prog.onMessage({ type: 'done', code: 134, dead: true, why: (e && (e.message || e.filename)) || 'error' });
    };
  }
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

/** WASM-SPARE (SHORT-PROGS step 2: of a short catalog program's ~3.5 ms, 0.5 ms was the start message reaching the idle Worker
 *  and 0.4-0.9 ms making the instance). A Worker whose program just ended keeps the same module instantiated and waits on a dock
 *  (inkwasi-worker.js park): if the next program is that module, its start is written to the shared memory and the Worker woken,
 *  with no message. One spare in the page (srv.spareW), for the last program only. Its memory is the next program's own, taken
 *  early: the Worker's count of memories (MAX_RUNS) already holds it. opts.spare false (?wasispare=0) turns it off. */
export function parkSpare(srv, w, start) {
  if (!srv.shared || srv.opts.spare === false || srv.closed || w.dead || w.x86) return;
  if (!start || start.x86 || start.bytes || !start.module || !start.key || w.runs + 1 >= MAX_RUNS) return;
  if (srv.spareW && srv.spareW !== w) unpark(srv, srv.spareW);
  w.dock = new Int32Array(new SharedArrayBuffer(4));
  w.nextSab = new SharedArrayBuffer(HDR + BUFSZ);
  w.parked = true;
  w.spareReady = false;
  w.parkKey = start.key;
  srv.spareW = w;
  w.postMessage({ type: 'park', key: start.key, sab: w.nextSab, dock: w.dock.buffer });
}
/** The Worker's answer: its spare is made (it waits on the dock now), or not (it waits for messages as before). */
function parked(w, ok) {
  if (!w.parked) return;
  w.spareReady = ok;
  if (!ok) w.parked = false;
}
/** WASM-SPARE: before any message to a parked Worker (or to drop its spare): the dock says so first, then the message can come. */
export function unpark(srv, w) {
  if (!w) return;
  if (w.parked) {
    Atomics.store(w.dock, 0, 2);
    Atomics.notify(w.dock, 0);
  }
  w.parked = w.spareReady = false;
  if (srv.spareW === w) srv.spareW = null;
}
/** The start record in the dock's channel: [u32 n][JSON n bytes][info][first.out]; false (no spare used) when it does not fit. */
function dockStart(w, start) {
  if (Atomics.load(w.dock, 0) !== 0) return false; // the Worker said "no spare" (2) already: the message way
  let j;
  try {
    const { prof, pid, key, slot, base, size, first } = start;
    j = new TextEncoder().encode(
      JSON.stringify({
        prof,
        pid,
        key,
        slot,
        base,
        size,
        infoLen: start.info.length,
        firstR: first ? first.r : 0,
        firstLen: first ? first.out.length : -1,
      }),
    );
  } catch {
    return false;
  }
  const fo = start.first ? start.first.out : null,
    n = 4 + j.length + start.info.length + (fo ? fo.length : 0);
  if (n > BUFSZ) return false;
  const d = new Uint8Array(w.nextSab, HDR);
  new DataView(w.nextSab, HDR).setUint32(0, j.length, true);
  d.set(j, 4);
  d.set(start.info, 4 + j.length);
  if (fo) d.set(fo, 4 + j.length + start.info.length);
  if (Atomics.compareExchange(w.dock, 0, 0, 1) !== 0) return false; // it gave up meanwhile
  Atomics.notify(w.dock, 0);
  return true;
}

/** Runs `prog` in a Worker with a SharedArrayBuffer channel (Node; pages that are cross-origin isolated).
 *  Workers whose program ended by itself are kept (srv.idle, 2 at most) for the next one: no Worker start, wasi.js already loaded. */
export async function runShared(prog, start, srv) {
  // WASM-SPARE: the parked Worker whose spare is this module, first
  // (parked is enough: a Worker that could not make its spare still takes the start from the dock, inkwasi-worker.js park)
  const si = start.x86 ? -1 : srv.idle.findIndex((x) => x.parked && x.parkKey === start.key && !x.dead);
  if (si >= 0 && !prog.ended) {
    const w = srv.idle.splice(si, 1)[0];
    w.prog = prog;
    prog.runner = w;
    prog.step = 'worker';
    const sab = w.nextSab;
    if (dockStart(w, start)) {
      w.parked = w.spareReady = false;
      srv.spareW = null;
      srv.stats.spare = (srv.stats.spare || 0) + 1;
      return serve(prog, prog, sab, srv);
    }
    unpark(srv, w); // the record did not fit: the message way, as below
    w.postMessage({ ...start, sab });
    watchStart(prog, w, srv);
    return serve(prog, prog, sab, srv);
  }
  const sab = new SharedArrayBuffer(HDR + BUFSZ);
  // X86-M3: an x86 program gets a Worker of its own (x86-worker.js), never kept for the next program
  let w = start.x86 ? await x86Worker(srv) : srv.idle.pop();
  while (w && w.dead) {
    try {
      w.terminate();
    } catch {}
    w = srv.idle.pop();
  }
  if (!w) w = await newWorker(srv.workerUrl);
  if (prog.ended) {
    if (start.x86) parkX86(srv, w);
    else srv.idle.push(w);
    return;
  }
  unpark(srv, w); // WASM-SPARE: a parked Worker reads the dock before this message
  w.prog = prog;
  prog.runner = w;
  prog.step = 'worker';
  if (!srv.idle.length && !start.x86)
    newWorker(srv.workerUrl).then(
      (x) => {
        if (srv.closed || srv.idle.length >= 2) x.terminate();
        else if (!x.dead) srv.idle.push(x);
      },
      () => {},
    ); // a spare for the next program
  // X86-M5: the x86 program and its forks share one count of live forks (x86-worker.js MAX_KIDS)
  if (start.x86 && !start.live) start.live = new SharedArrayBuffer(4);
  w.postMessage({ ...start, sab });
  watchStart(prog, w, srv);
  return serve(prog, prog, sab, srv);
}

/** X86-M5: a fork of an x86 program (message { type: 'fork', s, pid } of its Worker): the child's machine runs from the
 *  snapshot `s` in a Worker of its own, its calls going to its own stub (pid), which forked already and connects again. */
export async function runKid(prog, m, srv) {
  const t0 = performance.timeOrigin + performance.now();
  let made = 0;
  const live = new Int32Array(prog.start.live),
    sab = new SharedArrayBuffer(HDR + BUFSZ);
  let w = null;
  const kid = {
    closes: 0,
    ended: false,
    wake: null,
    counted: true, // one place in the live count (x86-worker.js MAX_KIDS) until free()
    exitSent: false,
    closeFd() {},
    onMessage(x) {
      if (x && x.type === 'forkprof') forkProf(srv, x, t0, made, w);
      else if (x && x.type === 'fork') runKid(prog, x, srv);
      else if (x && x.type === 'done') kid.ended ? kid.release(x) : kid.end(x);
    },
    onGone() {
      kid.end({ code: 134 });
    },
    // the page owns the count: once per child, at its exit_group (before its parent's wait4 can return) or at any end
    free() {
      if (!kid.counted) return;
      kid.counted = false;
      Atomics.sub(live, 0, 1);
      Atomics.notify(live, 0);
    },
    end(x) {
      if (kid.ended) return;
      kid.ended = true;
      kid.free();
      // died before its exit_group (Worker error, trap, terminated): end its stub, which must not wait forever
      if (!kid.exitSent) prog.kid(m.pid).then((l) => l && l.call(231, [x.code || 134], null, 0));
      if (prog.kidRun?.get(m.pid) === kid) prog.kidRun.delete(m.pid);
      kid.wake?.();
      // after its exit_group its stub goes first: its Worker's 'done' comes just after (then the Worker is kept), 2 s at most
      if (kid.exitSent && x.type !== 'done') kid.t = setTimeout(() => kid.release({}), 2000);
      else kid.release(x);
    },
    released: false,
    t: 0,
    // ended by itself (its last message): its Worker, x86jit loaded, is the next fork's
    release(x) {
      if (kid.released || !w) return;
      kid.released = true;
      clearTimeout(kid.t);
      if (x.type === 'done' && !x.dead) parkX86(srv, w, true);
      else
        try {
          w.terminate();
        } catch {}
    },
  };
  (prog.kidRun ||= new Map()).set(m.pid, kid);
  try {
    w = await x86Worker(srv, true);
    made = performance.timeOrigin + performance.now();
  } catch (err) {
    return kid.end({ code: 134 });
  }
  if (kid.ended) return parkX86(srv, w); // its stub went before it had a Worker
  w.prog = kid;
  const { base, size } = prog.start,
    s = m.s;
  w.postMessage({ x86: true, fork: s, pid: m.pid, base, size, live: prog.start.live, sab }, [
    s.cpu.buffer,
    ...s.parts.map((p) => p.bytes.buffer),
  ]);
  return serve(prog, kid, sab, srv);
}

/** X86-FORK-POOL: sums where the forks' time went (ms; window = the child's Wasm memory, bytes), for window.__uk.inkwasi.fork.
 *  copy: the parent's snapshot; post: parent -> page; worker: page asks a Worker -> it exists; start: -> its module is loaded
 *  (from its own start); wait: Worker made -> it has the snapshot; restore: window + copy; run: the child's machine to its exit. */
function forkProf(srv, x, t0, made, w) {
  const f = (srv.stats.fork ||= {
    n: 0,
    copy: 0,
    post: 0,
    worker: 0,
    start: 0,
    wait: 0,
    restore: 0,
    run: 0,
    jit: 0,
    window: 0,
    reused: 0,
  });
  f.n++;
  if (x.uses > 1) f.reused++;
  f.copy += x.snap;
  f.post += x.sent ? t0 - x.sent : 0;
  f.worker += made - t0;
  f.start += x.uses > 1 ? 0 : x.loaded - x.born;
  f.wait += x.recv - made;
  f.restore += x.restored - x.recv;
  f.run += x.end - x.restored;
  f.jit += x.jitMs || 0;
  f.window = x.mem;
}

/** Answers the calls of one Worker (`who`: the program itself or a fork of it) until `who` ends. */
async function serve(prog, who, sab, srv) {
  const ctl = new Int32Array(sab, 0, 8),
    f64 = new Float64Array(sab, 32, 7),
    data = new Uint8Array(sab, HDR);
  // BRIDGE-IO (opt-in, srv.opts.prof): host side counters per call kind: worker -> host wake, copy in, guest round trip (vsock, stub, kernel), copy out
  const ts = new Float64Array(sab, 88, 5),
    HP = srv.opts.prof && who === prog ? (prog.hio = { ops: {}, wake: 0 }) : null,
    epoch = () => performance.timeOrigin + performance.now();
  for (;;) {
    // answer the program's calls; the worker sleeps in Atomics.wait meanwhile. WAKE-MESSAGE: it wakes this page with a message, not with
    // Atomics.waitAsync, which made every call of a program 2.4 times as long in WebKit (0.57 ms against 0.24, tests/call-cost.mjs)
    // CALL-LESS: a call seen here before the message of a close that came first waits for that message
    if (Atomics.load(ctl, 0) !== 1 || ctl[7] !== who.closes) {
      await new Promise((f) => (who.wake = f));
      if (who.ended) return;
      continue;
    }
    const h0 = HP ? performance.now() : 0,
      wk = HP ? epoch() - ts[0] : 0;
    const to = ctl[1],
      nr = ctl[2],
      outLen = Math.min(ctl[3], BUFSZ),
      dl = ctl[4];
    if (nr === 231 && who !== prog) {
      who.exitSent = true;
      who.free();
    }
    const a = Array.from(f64.subarray(0, 6)),
      d = dl ? data.slice(0, dl) : null;
    const h1 = HP ? performance.now() : 0;
    prog.step = 'call ' + nr;
    const rep = await prog.request(to, nr, a, d, outLen);
    prog.step = 'answered ' + nr;
    const h2 = HP ? performance.now() : 0;
    // a fork's Worker is gone already; X86-FORK-IPAD: but its exit_group is still answered when its stub ended first (inkwasi.js
    // onGone): unanswered, its Worker waited 2 s and was dropped, so the next fork started a new one (WebKit: 6 of 20 forks)
    if (who !== prog && who.ended && !(nr === 231 && who.exitSent)) return;
    if (rep.gone) {
      ctl[5] = 1;
      who.onGone?.();
    } else {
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
  return !dead && !w.x86 && !srv.closed && srv.idle.length < 2 && w.runs < MAX_RUNS;
}
