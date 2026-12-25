// Runs a program of inkwasi.js in a Worker that shares memory with this page, and keeps Workers for the next programs.
const BUFSZ = 2 << 20; // the guest buffer's size (inkwasi.c BUFSZ): most a call may carry either way
// SharedArrayBuffer channel: Int32 [0] state (0 idle, 1 request, 2 reply), [1] to, [2] nr, [3] outLen, [4] dataLen,
// [5] gone, [6] out bytes, [7] closes sent as messages before this call; Float64 at 32: a[0..5], r; data at 128
const HDR = 128;
export const isNode =
  typeof process !== 'undefined' && !!(process.versions && process.versions.node) && typeof window === 'undefined';

const X86_WORKER_URL = new URL('./x86-worker.js?v=6', import.meta.url); // X86-M3
let nodeWorker = null; // node:worker_threads' Worker, loaded once

/** WASM-MANY: a Worker ends after this many programs. The memory of an ended program (8 MB for a small one) stays with its Worker until that
 *  Worker cleans up, and no other one can: Chromium has room for about 124 per page, then no program starts ("Cannot allocate Wasm memory"). */
const MAX_RUNS = 8;

/** A message of a program Worker, for the program it runs now: 'up' = its file is loaded (SW-SWITCH); 'call' = a Linux call waits in the
 *  shared memory; a number = CALL-LESS: a Linux fd to close, nobody waits for the answer. */
function toProgram(w, m) {
  if (m === 'up') w.up = true;
  else if (m === 'call') w.prog?.wake?.();
  else if (typeof m === 'number') w.prog?.closeFd(m);
  else w.prog?.onMessage(m);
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

/** Runs `prog` in a Worker with a SharedArrayBuffer channel (Node; pages that are cross-origin isolated).
 *  Workers whose program ended by itself are kept (srv.idle, 2 at most) for the next one: no Worker start, wasi.js already loaded. */
export async function runShared(prog, start, srv) {
  const sab = new SharedArrayBuffer(HDR + BUFSZ);
  // X86-M3: an x86 program gets a Worker of its own (x86-worker.js), never kept for the next program
  let w = start.x86 ? await newWorker(X86_WORKER_URL) : srv.idle.pop();
  if (start.x86) w.x86 = true;
  while (w && w.dead) {
    try {
      w.terminate();
    } catch {}
    w = srv.idle.pop();
  }
  if (!w) w = await newWorker(srv.workerUrl);
  if (prog.ended) {
    srv.idle.push(w);
    return;
  }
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
      if (x && x.type === 'fork') runKid(prog, x, srv);
      else if (x && x.type === 'done') kid.end(x);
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
      try {
        w?.terminate();
      } catch {}
    },
  };
  (prog.kidRun ||= new Map()).set(m.pid, kid);
  try {
    w = await newWorker(X86_WORKER_URL);
  } catch (err) {
    return kid.end({ code: 134 });
  }
  w.x86 = true;
  w.prog = kid;
  const { base, size } = prog.start,
    s = m.s;
  w.postMessage({ x86: true, fork: s, pid: m.pid, base, size, live: prog.start.live, sab }, [
    s.cpu.buffer,
    ...s.parts.map((p) => p.bytes.buffer),
  ]);
  return serve(prog, kid, sab, srv);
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
    if (who !== prog && who.ended) return; // a fork's Worker is gone already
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
