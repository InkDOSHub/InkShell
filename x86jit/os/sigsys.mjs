// What: X86-BRIDGE-SIG, the signal system calls of one x86 program: rt_sigaction, rt_sigprocmask, rt_sigpending,
// rt_sigsuspend, pause, rt_sigtimedwait, tgkill/tkill to its own threads, getpid/gettid. os/signals.mjs keeps the state and
// delivers; kill and signals to other processes go to the kernel (remote.mjs, the stub), which routes them.
// Waiting for a signal: with one thread the Worker sleeps on the page's flag (m.sigF[0], remote.mjs sigWait) while the stub
// waits for its next call (a signal wakes it, inkwasi.c get()); with green threads the thread is parked (blockOn) and the
// others run. MIT, clean room: from the Linux man pages (sigsuspend(2), pause(2), rt_sigtimedwait(2), tgkill(2)).
import { mget, mset } from '../cpu/interp.mjs?v=14';
import { lin } from '../cpu/machine.mjs?v=2';
import { blockOn } from './threads.mjs?v=14';
import {
  UNBLOCKABLE,
  gather,
  infoOf,
  pendingFor,
  queue,
  sigAct,
  sigaction,
  sigCheck,
  sigIgnored,
  sigprocmask,
  takePending,
  th,
} from './signals.mjs?v=6';

const bit = (s) => 1n << BigInt(s - 1);
const sx = (v) => Number(BigInt.asIntN(64, v));
const nowMs = () => performance.now() + performance.timeOrigin;
const SLICE = 20; // ms: a parked thread looks again this often (and so is never taken for a deadlock)

// the stub starts catching for this program at its first signal call (one bridge call; remote.mjs sigInit)
const init = (m) => m.remote && m.remote.sigInit && m.remote.sigInit(m);
const takeable = (m, t) => (s) => !(t.sigmask & bit(s)) && !sigIgnored(m, s) && sigAct(m, s)[0] !== 0n;

// wait until cond() holds or `until` (ms epoch) passes; nr = this call, made again after the wait (sigCheck restarts it)
// (with threads: the call is made again when the thread runs; at `until` it gives `late` instead)
function waitFor(m, nr, cond, until, say, late = -4) {
  const t = th(m);
  if (m.threads && m.threads.all.length > 1) {
    return blockOn(
      m,
      (isLate) => {
        if (m.sigF[0]) gather(m);
        if (nowMs() >= until && !cond()) return late;
        if (cond() || m.exited !== null) {
          t.intrNr = nr;
          return -4;
        }
        if (isLate) t.wait.until = Math.min(until, nowMs() + SLICE);
        return undefined;
      },
      Math.max(0, Math.min(until - nowMs(), SLICE)),
      say,
    );
  }
  for (;;) {
    if (!gather(m)) return 'exit';
    if (cond() || nowMs() >= until) return 0;
    if (!m.remote || !m.remote.sigWait) {
      if (until === Infinity) {
        say('x86run: deadlock: the only thread waits for a signal that nothing can send\n');
        m.exited = 1;
        return 'exit';
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, Math.min(until - nowMs(), 1000)));
      continue;
    }
    if (m.sigDirty) m.remote.sigSync(m);
    m.remote.sigWait(m, Math.min(until - nowMs(), 1000));
  }
}

/** The signal calls; undefined for any other call. A number is the result; 'ok'/'exit' when the call set the state itself. */
export function sigSys(m, nr, A, say) {
  const t = th(m);
  switch (nr) {
    case 39:
      return m.pid || 1000; // getpid: the stub's pid in the page (the kernel's for this process)
    case 186:
      return m.threads ? undefined : m.pid || 1000; // gettid (threads: os/threads.mjs)
    case 13:
      init(m);
      return sigaction(m, sx(A[0]), A[1], A[2]);
    case 14:
      init(m);
      return sigprocmask(m, A[0], A[1], A[2], A[3]);
    case 127: {
      // rt_sigpending(set, size)
      init(m);
      if (A[1] !== 8n) return -22;
      gather(m);
      let v = 0n;
      for (const q of [t.sigq, m.sigq]) if (q) for (const e of q) v |= bit(e.sig);
      mset(m, A[0], 8, v & (t.sigmask || 0n));
      return 0;
    }
    case 34: // pause
    case 130: {
      // rt_sigsuspend(mask, 8): the mask until a handler ran; the handler's return gives EINTR (os/signals.mjs deliver)
      init(m);
      if (nr === 130 && A[1] !== 8n) return -22;
      if (t.sigSusp === undefined) {
        t.sigSusp = t.sigmask || 0n;
        if (nr === 130) t.sigmask = mget(m, A[0], 8) & ~UNBLOCKABLE;
        m.sigDirty = true;
      }
      const ok = takeable(m, t),
        r = waitFor(m, nr, () => !!pendingFor(m, t, ok), Infinity, say);
      if (r !== 0) return r;
      const d = sigCheck(m, 0);
      if (d === 'ok') m.q[0] = BigInt.asUintN(64, -4n); // no handler after all (another thread took it): EINTR
      return d === 'exit' ? 'exit' : 'ok';
    }
    case 128: {
      // rt_sigtimedwait(set, info, timeout, 8): takes a pending signal of the set (they are blocked: no handler runs)
      init(m);
      if (A[3] !== 8n) return -22;
      const set = mget(m, A[0], 8) & ~UNBLOCKABLE,
        inSet = (s) => !!(set & bit(s)),
        ok = takeable(m, t);
      const until = A[2]
        ? nowMs() + Number(mget(m, A[2], 8)) * 1000 + Number(mget(m, A[2] + 8n, 8)) / 1e6
        : Infinity;
      const r = waitFor(m, nr, () => !!(pendingFor(m, t, inSet) || pendingFor(m, t, ok)), until, say, -11);
      if (r !== 0) return r;
      const e = pendingFor(m, t, inSet);
      if (!e) return pendingFor(m, t, ok) ? -4 : -11; // a handler runs first (EINTR), or EAGAIN at the timeout
      takePending(m, t, e);
      if (A[1]) m.u8.set(e.info.subarray(0, 128), lin(A[1]));
      return e.sig;
    }
    case 200:
    case 234: {
      // tkill(tid, sig), tgkill(tgid, tid, sig): one of this program's threads (green, inside this machine) or the kernel's
      const pid = m.pid || 1000,
        tid = sx32(nr === 234 ? A[1] : A[0]),
        sig = sx32(nr === 234 ? A[2] : A[1]);
      if (nr === 234 && sx32(A[0]) !== pid) return undefined; // another process: remote.mjs (the kernel)
      const to = m.threads ? m.threads.all.find((x) => x.tid === tid) : tid === pid ? m : null;
      if (!to) return m.remote ? undefined : -3; // ESRCH (or another process's: the kernel)
      if (sig < 0 || sig > 64) return -22;
      if (!sig) return 0;
      init(m);
      if (sigIgnored(m, sig) && !(to.sigmask & bit(sig))) return 0;
      queue(m, sig, infoOf(sig, -6, pid), to === m ? null : to); // SI_TKILL
      if (to !== t && to.wait && !(to.sigmask & bit(sig))) {
        to.intrNr = to.wait.nr || 0;
        to.wait = null;
        to.q[0] = BigInt.asUintN(64, -4n);
      }
      return 0;
    }
    default:
      return undefined;
  }
}
const sx32 = (v) => Number(BigInt.asIntN(32, BigInt(v) & 0xffffffffn));
