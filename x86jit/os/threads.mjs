// What: pthreads as green threads in one machine: clone(CLONE_THREAD), futex, gettid, thread exit, and the switch
// between threads (a thread = its saved CPU block; memory, code cache and JIT regions are shared). Not parallel.
// Next: os/syscalls.mjs routes the calls here (threadSys); core.mjs run() calls preempt() so a spinning thread yields.
// MIT, clean room: written from the Linux man pages clone(2), futex(2), set_tid_address(2) and pthreads(7).

import { XMM } from '../cpu/consts.mjs?v=3';
import { X87, X87_SIZE } from '../cpu/x87.mjs?v=20';
import { lin } from '../cpu/machine.mjs?v=5';
import { MXCSR } from '../cpu/fpstate.mjs?v=21';
import { gather } from './signals.mjs?v=12';

const ENOSYS = -38,
  EAGAIN = -11,
  EINVAL = -22,
  ETIMEDOUT = -110;
const CLONE_VM = 0x100,
  CLONE_THREAD = 0x10000,
  CLONE_SETTLS = 0x80000,
  CLONE_PARENT_SETTID = 0x100000,
  CLONE_CHILD_CLEARTID = 0x200000,
  CLONE_CHILD_SETTID = 0x1000000;
const STATE = 24; // q[0..23]: registers, rip, lazy flags, fs and gs base
const PREEMPT_MS = 4; // a running thread is switched out after this long, at the next budget exit or syscall

const u32 = (m, a) => m.dv.getUint32(lin(a), true);
const put32 = (m, a, v) => m.dv.setInt32(lin(a), v, true);
const nowMs = () => performance.now() + performance.timeOrigin; // the same clock as clock_gettime (Date.now)
// X86-BRIDGE-SIG: in the page the wait ends early when the page raises the signal flag (m.sigF, shared with it)
const sleepMs = (ms, m) => {
  if (ms <= 0) return;
  if (m && m.sigF && m.sigF.buffer instanceof SharedArrayBuffer) Atomics.wait(m.sigF, 0, 0, ms);
  else if (typeof SharedArrayBuffer === 'function') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  else for (const end = performance.now() + ms; performance.now() < end; );
};
// a timespec at guest address p, as ms (relative or absolute is up to the caller)
const tsMs = (m, p) =>
  Number(m.dv.getBigInt64(lin(p), true)) * 1000 + Number(m.dv.getBigInt64(lin(p + 8n), true)) / 1e6;

// ---------------------------------------------------------------- thread table
// MXCSR (rounding mode, exception masks) is per thread on Linux too; it sits outside q[0..23], after the JIT's q[24]
const save = (m, t) => {
  t.q.set(m.q.subarray(0, STATE));
  t.xmm.set(m.u8.subarray(XMM, XMM + 256));
  t.mx = m.dv.getUint32(MXCSR, true);
  t.x87.set(m.u8.subarray(X87, X87 + X87_SIZE));
};
const load = (m, t) => {
  m.q.set(t.q);
  m.u8.set(t.xmm, XMM);
  m.dv.setUint32(MXCSR, t.mx, true);
  m.u8.set(t.x87, X87);
  if ((t.sigq && t.sigq.length) || (m.sigq && m.sigq.length) || t.intrNr >= 0) m.sigF[1] = 1; // X86-BRIDGE-SIG: look at its signals
};
const newThread = (tid) => ({
  tid,
  q: new BigUint64Array(STATE),
  xmm: new Uint8Array(256),
  mx: 0,
  x87: new Uint8Array(X87_SIZE),
  wait: null,
  ctid: 0n,
  sigmask: 0n, // X86-BRIDGE-SIG: each thread's signal mask, signals sent to it, handler frames (os/signals.mjs)
  sigq: [],
  sigSaved: [],
});

// the first clone makes the table; the caller becomes the main thread (tid = pid: the stub's real pid in the page, else 1000).
// X86-BRIDGE-SIG: with a real pid the other threads get tids above the kernel's largest pid (4194304), so a tid never names
// another process; tgkill to one of them stays inside this machine (os/sigsys.mjs).
function table(m) {
  if (!m.threads) {
    const main = newThread(m.pid || 1000);
    main.ctid = m.tidAddr || 0n;
    main.sigmask = m.sigmask || 0n;
    main.sigSaved = m.sigSaved || [];
    main.intrNr = m.intrNr ?? -1;
    m.threads = { all: [main], cur: main, next: m.pid ? 4194305 : 1001, sliceAt: performance.now() };
  }
  return m.threads;
}
const alive = (T) => T.all.length;

// ---------------------------------------------------------------- switching
// wake every waiter whose time is up; true if one is runnable now
function expire(T) {
  const now = nowMs();
  let any = false;
  for (const t of T.all) {
    if (t.wait && t.wait.op) {
      // an fd wait (blockOn): done when op gives a result, which it always does at the timeout
      const r = t.wait.op(t.wait.until !== undefined && t.wait.until <= now);
      if (r !== undefined) {
        t.q[0] = BigInt.asUintN(64, BigInt(r));
        t.wait = null;
      }
    } else if (t.wait && t.wait.until !== undefined && t.wait.until <= now) {
      t.q[0] = BigInt.asUintN(64, BigInt(t.wait.addr === undefined ? 0 : ETIMEDOUT));
      t.wait = null;
    }
    if (!t.wait) any = true;
  }
  return any;
}

// save the current thread and load the next runnable one (round robin). All waiting: sleep to the first timeout;
// none: a deadlock, which ends the program with one line on stderr instead of hanging.
function next(m, T, say) {
  const cur = T.cur;
  if (cur) save(m, cur);
  for (;;) {
    if (m.sigF && m.sigF[0]) gather(m); // X86-BRIDGE-SIG: a signal for a waiting thread wakes it (EINTR)
    if (m.exited !== null) return 'exit';
    parked(m, T, 0); // X86-WINE-GARBAGE2: fds of parked stub calls that became ready (no wait; at most every PARK_POLL_MS)
    if (expire(T)) break;
    const until = Math.min(...T.all.map((t) => t.wait.until ?? Infinity));
    if (until === Infinity) {
      say(
        `x86run: deadlock: all ${T.all.length} threads wait on a futex (tids ${T.all.map((t) => t.tid).join(' ')})\n`,
      );
      m.exited = 1;
      return 'exit';
    }
    // no thread can run: with parked stub calls, one poll in the stub waits for their fds, the first timeout or a signal
    if (!parked(m, T, until - nowMs())) sleepMs(until - nowMs(), m);
  }
  const i = T.all.indexOf(cur),
    n = T.all.length;
  for (let k = 1; k <= n; k++) {
    const t = T.all[(i + k + n) % n];
    if (!t.wait) {
      T.cur = t;
      load(m, t);
      T.sliceAt = performance.now();
      return 'ok';
    }
  }
}

// X86-EPOLL: a thread waits on a pipe, eventfd or epoll set (os/fdio.mjs). op(false) gives the result once it can go
// on, op(true) the result at the timeout (ms; undefined = none). Other threads run meanwhile and are what can wake it.
// With one thread nothing can change the fd, so it sleeps to the timeout, or, with none, ends like a futex deadlock.
// X86-WINE-GARBAGE2: extra = { pfd, pev } for a parked stub call (os/remote.mjs waitCall): its fd and poll events
export function blockOn(m, op, ms, say, extra) {
  const until = ms === undefined ? undefined : nowMs() + ms;
  if (!m.threads || alive(m.threads) < 2) {
    if (until === undefined) {
      say('x86run: deadlock: the only thread waits on a pipe, eventfd or epoll set that nothing else can change\n');
      m.exited = 1;
      return 'exit';
    }
    if (extra && m.remote && m.remote.pollFds) {
      // the only thread left: wait in the stub for its fd (or RECHECK) and try again, until the call gives an answer
      for (;;) {
        m.remote.pollFds([[extra.pfd, extra.pev]], Math.min(1000, Math.ceil(ms)));
        if (m.sigF && m.sigF[0]) return -4; // EINTR: a signal cut the stub's poll (remote.intr is set, as for any stub call)
        const r = op(true);
        if (r !== undefined || m.exited !== null) return r;
      }
    }
    sleepMs(until - nowMs());
    return op(true);
  }
  m.threads.cur.wait = extra ? { op, until, ...extra } : { op, until };
  return next(m, m.threads, say);
}

// X86-WINE-GARBAGE2: parked stub calls (blockOn extra) are not tried again at every switch: one poll(2) in the stub for all
// of their fds marks the ready ones (wait.ready; their op then tries). ms = 0: no wait, at most every PARK_POLL_MS (other
// threads run); ms > 0: wait up to ms (capped at 1 s; no thread can run). False when no call is parked.
const PARK_POLL_MS = 10;
function parked(m, T, ms) {
  if (!m.remote || !m.remote.pollFds) return false;
  const list = T.all.filter((t) => t.wait && t.wait.pfd !== undefined && !t.wait.ready);
  if (!list.length) return false;
  const now = nowMs();
  if (ms <= 0) {
    if (now - (T.pollAt || 0) < PARK_POLL_MS) return true;
    ms = 0;
  }
  T.pollAt = now;
  const rev = m.remote.pollFds(
    list.map((t) => [t.wait.pfd, t.wait.pev]),
    Math.min(1000, Math.ceil(ms)),
  );
  if (!rev) {
    if (ms > 0) sleepMs(Math.min(ms, PARK_POLL_MS), m); // an error (EINTR: the signal is gathered next): no busy loop
    return true;
  }
  for (let i = 0; i < list.length; i++) if (rev[i] && list[i].wait) list[i].wait.ready = true;
  return true;
}

// core.mjs run(): at a budget exit or after an interpreted block, give the CPU to another thread once the slice is over
export function preempt(m, say) {
  const T = m.threads;
  if (alive(T) < 2 || performance.now() - T.sliceAt < PREEMPT_MS) return 'ok';
  return next(m, T, say);
}

// ---------------------------------------------------------------- futex
function wake(T, addr, n, bits = -1) {
  let k = 0;
  for (const t of T.all)
    if (k < n && t.wait && t.wait.addr === addr && t.wait.bits & bits) {
      t.q[0] = 0n;
      t.wait = null;
      k++;
    }
  return k;
}
// FUTEX_WAKE_OP: *uaddr2 = op(*uaddr2, oparg); wake n at uaddr; wake n2 at uaddr2 if cmp(old, cmparg)
function wakeOp(m, T, a, n, a2, n2, v3) {
  const op = (v3 >>> 28) & 7,
    cmp = (v3 >>> 24) & 15,
    oparg = v3 & 0x800000 ? 1 << ((v3 >>> 12) & 31) : (v3 << 8) >> 20,
    cmparg = (v3 << 20) >> 20;
  const old = u32(m, a2) | 0;
  const nv = [oparg, old + oparg, old | oparg, old & ~oparg, old ^ oparg][op];
  if (nv === undefined) return ENOSYS;
  put32(m, a2, nv);
  const hit = [old === cmparg, old !== cmparg, old < cmparg, old <= cmparg, old > cmparg, old >= cmparg][cmp];
  return wake(T, a, n) + (hit ? wake(T, a2, n2) : 0);
}
function futex(m, A, say) {
  const T = table(m),
    cur = T.cur,
    [a, opRaw, val, tsp, a2, v3] = A,
    op = Number(opRaw & 0x7fn),
    n = Number(BigInt.asIntN(32, val & 0xffffffffn));
  switch (op) {
    case 0: // WAIT (relative timeout)
    case 9: {
      // WAIT_BITSET (absolute timeout)
      if (u32(m, a) !== Number(val & 0xffffffffn)) return EAGAIN;
      const bits = op === 9 ? Number(v3 & 0xffffffffn) | 0 : -1;
      if (!bits) return EINVAL;
      cur.wait = { addr: a, bits, until: tsp ? (op === 0 ? nowMs() : 0) + tsMs(m, tsp) : undefined };
      return next(m, T, say);
    }
    case 1:
      return wake(T, a, n);
    case 10:
      return wake(T, a, n, Number(v3 & 0xffffffffn) | 0);
    case 3: // REQUEUE
    case 4: {
      // CMP_REQUEUE: tsp is the count to move
      if (op === 4 && u32(m, a) !== Number(v3 & 0xffffffffn)) return EAGAIN;
      const woke = wake(T, a, n);
      let moved = 0;
      for (const t of T.all)
        if (moved < Number(tsp & 0x7fffffffn) && t.wait && t.wait.addr === a) {
          t.wait.addr = a2;
          moved++;
        }
      return op === 4 ? woke + moved : woke;
    }
    case 5:
      return wakeOp(m, T, a, n, a2, Number(tsp & 0x7fffffffn), Number(v3 & 0xffffffffn) | 0);
    default:
      return ENOSYS;
  }
}

// ---------------------------------------------------------------- clone, exit
function cloneThread(m, A) {
  const T = table(m),
    [fl, stack, ptid, ctid, tls] = A,
    flags = Number(fl & 0xffffffffn),
    t = newThread(T.next++);
  save(m, T.cur); // rax, rcx and r11 already hold what the syscall leaves; the child gets rax = 0
  t.q.set(T.cur.q);
  t.xmm.set(T.cur.xmm);
  t.mx = T.cur.mx; // clone(2): the new thread starts with the caller's MXCSR
  t.x87.set(T.cur.x87);
  t.sigmask = T.cur.sigmask; // clone(2): the new thread starts with the caller's signal mask
  t.q[0] = 0n;
  if (stack) t.q[4] = stack;
  if (flags & CLONE_SETTLS) t.q[22] = tls;
  if (flags & CLONE_CHILD_CLEARTID) t.ctid = ctid;
  if (flags & CLONE_PARENT_SETTID && ptid) put32(m, ptid, t.tid);
  if (flags & CLONE_CHILD_SETTID && ctid) put32(m, ctid, t.tid);
  T.all.push(t);
  return t.tid;
}
// exit (60) of one thread: clear and wake its clear_child_tid (pthread_join waits there), then run another
function exitThread(m, T, say) {
  const t = T.cur;
  if (t.ctid) {
    put32(m, t.ctid, 0);
    wake(T, t.ctid, 0x7fffffff);
  }
  T.all.splice(T.all.indexOf(t), 1);
  T.cur = null; // nothing to save: the next thread starts from its own block
  return next(m, T, say);
}

// ---------------------------------------------------------------- entry from doSyscall
// A = [rdi, rsi, rdx, r10, r8, r9]. Returns undefined (not a thread call: the usual path answers it), a number
// (the result), or 'ok'/'exit' when this call switched threads (the next thread's state is loaded).
export function threadSys(m, nr, A, say) {
  const T = m.threads;
  switch (nr) {
    case 435:
      return ENOSYS; // clone3: glibc falls back to clone
    case 56: {
      const f = Number(A[0] & 0xffffffffn);
      return f & CLONE_THREAD && f & CLONE_VM ? cloneThread(m, A) : undefined;
    }
    case 202:
      return T ? futex(m, A, say) : undefined; // one thread: the old answer (0)
    case 218:
      if (!T) {
        m.tidAddr = A[0];
        return undefined;
      }
      T.cur.ctid = A[0];
      return T.cur.tid;
    case 186:
      return T ? T.cur.tid : undefined;
    case 24: // sched_yield
      if (!T || alive(T) < 2) return undefined;
      T.cur.q[0] = 0n;
      m.q[0] = 0n;
      return next(m, T, say);
    case 35: // nanosleep
    case 230: {
      // clock_nanosleep(clock, flags, req, rem): TIMER_ABSTIME = 1
      if (!T || alive(T) < 2) return undefined;
      const abs = nr === 230 && A[1] & 1n,
        req = nr === 35 ? A[0] : A[2];
      T.cur.wait = { until: (abs ? 0 : nowMs()) + tsMs(m, req), bits: 0 };
      return next(m, T, say);
    }
    case 60:
      return T && alive(T) > 1 ? exitThread(m, T, say) : undefined;
    default:
      return undefined;
  }
}
