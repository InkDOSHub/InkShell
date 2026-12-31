// What: signals of one x86 program. X86-SIGCHLD kept them synchronous; X86-BRIDGE-SIG makes them Linux's: the kernel (in the
// page: the guest's, through the inkwasi stub, tools/inkwasi/inkwasi.c) routes kill, a child's exit, timers and Ctrl-C to
// the program's process; the stub catches what the program handles and the page raises a flag (m.sigF[0]) that this file
// reads at a safe point: the end of a system call, a JIT region exit (every budget of blocks) or an interpreted block. Here
// only what is the program's own: its handlers (rt_sigaction), each green thread's mask, the pending signals the kernel
// handed over, which thread takes one, and the handler frame (siginfo + ucontext on the guest stack, sa_restorer as the
// return address; rt_sigreturn puts the state back, with any register the handler changed in the ucontext).
// A call the stub was making when a caught signal came returns EINTR there; as Linux does, it is made again after the
// handler when the handler has SA_RESTART (and the call can restart), or when no handler ran at all (the signal was blocked).
// MIT, clean room: from the Linux man pages (signal(7), sigaction(2), sigreturn(2), sigprocmask(2), sigsuspend(2),
// rt_sigtimedwait(2), tgkill(2)) and the x86-64 SysV ABI (ucontext layout from the public kernel uapi headers' field list).
import { dfBit, mget, mset } from '../cpu/interp.mjs?v=30';
import { Q_DF } from '../cpu/fpstate.mjs?v=28';
import { lin } from '../cpu/machine.mjs?v=5';
import { rflags, setExpl } from '../cpu/flags.mjs?v=3';

const SA_RESTORER = 0x04000000n,
  SA_ONSTACK = 0x08000000n,
  SA_RESTART = 0x10000000n,
  SA_NODEFER = 0x40000000n,
  SA_RESETHAND = 0x80000000n,
  CPU = 512, // GPRs, rip, lazy flags, FS base (m.q, 256 bytes) and the 16 XMM registers (256 bytes)
  EINTR = -4;
const bit = (s) => 1n << BigInt(s - 1);
export const UNBLOCKABLE = bit(9) | bit(19); // SIGKILL, SIGSTOP
const DEF_IGNORE = new Set([17, 18, 23, 28, 19, 20, 21, 22]); // CHLD CONT URG WINCH; the stops (no job control in x86jit)
// calls Linux never makes again after a handler, SA_RESTART or not (signal(7)): poll, select, nanosleep, waits for signals
const NO_RESTART = new Set([7, 23, 34, 35, 128, 130, 230, 232, 270, 271, 281]);
const NONE = [0n, 0n, 0n, 0n];

/** the running thread's signal state: the green thread (os/threads.mjs) or, before the first thread, the machine */
export const th = (m) => (m.threads && m.threads.cur) || m;
const act = (m, s) => (m.sigact && m.sigact[s]) || NONE;
const allThreads = (m) => (m.threads ? m.threads.all : [m]);
const ignored = (m, s) => {
  const h = act(m, s)[0];
  return h === 1n || (h === 0n && DEF_IGNORE.has(s));
};
const blocked = (t, s) => !!((t.sigmask || 0n) & bit(s));
const changed = (m) => {
  m.sigDirty = true; // the stub's dispositions are brought in step before its next call (remote.mjs sigSync)
  m.sigF[1] = 1; // and a pending signal may be deliverable now
};

// rt_sigaction(sig, act, old, 8): struct kernel_sigaction = handler, flags, restorer, mask (8 bytes each)
export function sigaction(m, sig, newp, old) {
  if (sig < 1 || sig > 64 || (newp && (sig === 9 || sig === 19))) return -22; // EINVAL; SIGKILL, SIGSTOP stay
  m.sigact = m.sigact || {};
  const cur = act(m, sig);
  if (old) cur.forEach((v, i) => mset(m, old + BigInt(i * 8), 8, v));
  if (newp) {
    m.sigact[sig] = [0n, 8n, 16n, 24n].map((o) => mget(m, newp + o, 8));
    if (ignored(m, sig)) dropPending(m, sig); // a pending signal set to be ignored is discarded (signal(7))
    changed(m);
  }
  return 0;
}

// rt_sigprocmask(how, set, old, size) for the running thread
export function sigprocmask(m, how, set, old, size) {
  if (size !== 8n) return -22;
  const t = th(m),
    was = t.sigmask || 0n;
  if (set) {
    const v = mget(m, set, 8);
    if (how === 0n) t.sigmask = was | v;
    else if (how === 1n) t.sigmask = was & ~v;
    else if (how === 2n) t.sigmask = v;
    else return -22;
    t.sigmask &= ~UNBLOCKABLE;
    if (t.sigmask !== was) changed(m);
  }
  if (old) mset(m, old, 8, was);
  return 0;
}

// what the stub must do with each signal: catch the ones the program handles, and the ones every thread blocks (Linux holds a
// blocked signal pending, even one whose default is to end the process); ignore the ignored ones; the rest keep the default.
export function sigConfig(m) {
  let block = -1n;
  for (const t of allThreads(m)) block &= t.sigmask || 0n;
  let cat = 0n,
    ign = 0n;
  for (let s = 1; s <= 64; s++) {
    if (s === 9 || s === 19) continue;
    const h = act(m, s)[0];
    if (h > 1n || (h !== 1n && block & bit(s))) cat |= bit(s);
    else if (h === 1n) ign |= bit(s);
  }
  return [cat, ign];
}

function dropPending(m, sig) {
  const keep = (q) => q && q.filter((e) => e.sig !== sig);
  m.sigq = keep(m.sigq);
  for (const t of allThreads(m)) if (t !== m) t.sigq = keep(t.sigq);
}

// a siginfo (128 bytes): the kernel's from the stub, or made here (tgkill from inside: SI_TKILL, this process's pid)
export function infoOf(sig, code, pid, status = 0) {
  const b = new Uint8Array(128),
    v = new DataView(b.buffer);
  v.setInt32(0, sig, true);
  v.setInt32(8, code, true);
  v.setInt32(16, pid, true);
  v.setInt32(24, status, true); // SIGCHLD's si_status
  return b;
}

/** Queues signal `sig` (siginfo `info`) for the process (tid 0) or one thread; standard signals do not queue twice. */
export function queue(m, sig, info, t = null) {
  const q = t ? (t.sigq ||= []) : (m.sigq ||= []);
  if (sig < 32 && q.some((e) => e.sig === sig)) return;
  q.push({ sig, info });
  m.sigF[1] = 1;
}

// a thread waiting (futex, nanosleep, a parked socket or pipe call) is woken by a signal it will take: its call gives EINTR
function interrupt(t) {
  if (!t.wait) return;
  t.intrNr = t.wait.nr ?? -1;
  t.wait = null;
  t.q[0] = BigInt.asUintN(64, BigInt(EINTR));
}

/** Takes what the stub caught (when the page raised the flag) and gives each process signal a thread that does not block it
 *  (the running one first). False when the program must end (a default action), after the stub ended it. */
export function gather(m) {
  const F = m.sigF;
  if (F[0] && m.remote && m.remote.sigTake) {
    F[0] = 0;
    for (const x of m.remote.sigTake()) queue(m, x.sig, x.info);
  }
  if (!m.sigq || !m.sigq.length) return true;
  const cur = th(m),
    rest = [];
  for (const e of m.sigq) {
    if (ignored(m, e.sig)) continue;
    const to = blocked(cur, e.sig) ? allThreads(m).find((t) => !blocked(t, e.sig)) : cur;
    if (!to) {
      rest.push(e); // every thread blocks it: it stays pending
      continue;
    }
    if (act(m, e.sig)[0] === 0n) return die(m, e.sig);
    if (to === cur) rest.push(e);
    else {
      (to.sigq ||= []).push(e);
      interrupt(to);
    }
  }
  m.sigq = rest;
  return true;
}

// the default action of a signal that ends the process: the stub ends itself with it, so the parent's wait4 sees the signal
function die(m, sig) {
  if (m.remote && m.remote.sigDie) m.remote.sigDie(sig);
  m.exited = 128 + sig;
  return false;
}

/**
 * At a safe point (q[16] = the next instruction): deliver one pending signal to the running thread, if one is deliverable.
 * intr = the number of the system call that just gave EINTR because a caught signal came (-1: none). Returns 'exit' when
 * the program ended (default action), 'run' when a handler frame was set up, else 'ok'.
 */
export function sigCheck(m, intr = -1) {
  const F = m.sigF;
  F[1] = 0;
  const t = th(m);
  if (intr < 0 && t.intrNr !== undefined && t.intrNr >= 0) intr = t.intrNr;
  t.intrNr = -1;
  if (!gather(m)) return 'exit';
  let r = 'ok';
  const qs = [t.sigq, m.sigq];
  outer: for (const q of qs) {
    if (!q) continue;
    for (let i = 0; i < q.length; i++) {
      const e = q[i];
      if (blocked(t, e.sig)) continue;
      q.splice(i--, 1);
      const a = act(m, e.sig);
      if (a[0] > 1n && deliver(m, e.sig, e.info, intr)) {
        r = 'run';
        break outer;
      }
      if (ignored(m, e.sig)) continue;
      if (a[0] === 0n) return die(m, e.sig) ? 'ok' : 'exit';
    }
  }
  if (t.sigSusp !== undefined) {
    // rt_sigsuspend woke for a signal another thread took meanwhile: its mask back, EINTR
    t.sigmask = t.sigSusp;
    t.sigSusp = undefined;
  }
  if (r === 'ok' && intr >= 0) {
    m.q[16] -= 2n; // no handler ran: the call is made again (syscall = 2 bytes), as Linux does for a blocked or ignored signal
    m.q[0] = BigInt(intr);
  }
  if ((t.sigq && t.sigq.length) || (m.sigq && m.sigq.length && r === 'run')) F[1] = 1; // more to look at after this one
  return r;
}

// ucontext_t (x86-64): uc_flags, uc_link, uc_stack (24), mcontext: gregs[23] (r8..r15, rdi, rsi, rbp, rbx, rdx, rax, rcx,
// rsp, rip, eflags, csgsfs, err, trapno, oldmask, cr2), fpregs pointer, 8 reserved; then uc_sigmask at 296
const GREG = [8, 9, 10, 11, 12, 13, 14, 15, 7, 6, 5, 3, 2, 0, 1, 4, 16];
const UC_GREGS = 40,
  UC_MASK = 296;

// Run the handler of `sig` now. intr: as sigCheck. False when there is no handler to run (SIG_DFL, SIG_IGN, no restorer).
export function deliver(m, sig, info, intr = -1) {
  const a = act(m, sig);
  if (a[0] <= 1n || !(a[1] & SA_RESTORER)) return false;
  const q = m.q,
    t = th(m),
    cpu = m.u8.slice(0, CPU),
    cv = new BigUint64Array(cpu.buffer, 0, 32);
  if (intr >= 0 && a[1] & SA_RESTART && !NO_RESTART.has(intr) && t.sigSusp === undefined) {
    cv[16] -= 2n; // after the handler the interrupted call is made again
    cv[0] = BigInt(intr);
  } else if (intr >= 0 || t.sigSusp !== undefined) cv[0] = BigInt.asUintN(64, BigInt(EINTR));
  const mask = t.sigSusp !== undefined ? t.sigSusp : t.sigmask || 0n;
  t.sigSusp = undefined;
  // SA_ONSTACK: the thread's sigaltstack (os/syscalls.mjs perThread), unless it runs on it already
  let sp = q[4] - 128n; // below the red zone
  const ss = m.altStack && m.altStack(m);
  if (a[1] & SA_ONSTACK && ss && !(ss[1] & 2n) && !(q[4] > ss[0] && q[4] <= ss[0] + ss[2])) sp = ss[0] + ss[2];
  sp -= 1024n;
  const uc = sp & ~63n;
  sp = uc - 128n;
  const si = sp;
  lin(uc + 1023n);
  m.u8.fill(0, lin(si), lin(si) + 128 + (Number(uc - si) + 1024));
  if (info) m.u8.set(info.subarray(0, 128), lin(si));
  else mset(m, si, 4, BigInt(sig));
  if (ss) [0, 8, 16].forEach((o, i) => mset(m, uc + 16n + BigInt(o), 8, ss[i]));
  GREG.forEach((r, i) => mset(m, uc + BigInt(UC_GREGS + 8 * i), 8, cv[r]));
  const efl = rflags(m) | 0x202 | dfBit(m);
  mset(m, uc + BigInt(UC_GREGS + 8 * 17), 8, BigInt(efl));
  mset(m, uc + BigInt(UC_MASK), 8, mask);
  (t.sigSaved ||= []).push({ cpu, uc, efl });
  q[Q_DF] = 0n; // X86-STD-DF: Linux enters a handler with DF clear (the x86-64 ABI's state at a call)
  if (t.sigSaved.length > 64) t.sigSaved.shift(); // handlers left by siglongjmp never come back
  sp = (sp & ~15n) - 8n; // a function's entry: rsp + 8 is 16-aligned
  mset(m, sp, 8, a[2]); // returns to sa_restorer, which calls rt_sigreturn
  Object.assign(q, { 4: sp, 7: BigInt(sig), 6: si, 2: uc, 0: 0n, 16: a[0] }); // rsp, rdi, rsi, rdx, rax, rip
  t.sigmask = (mask | a[3] | (a[1] & SA_NODEFER ? 0n : bit(sig))) & ~UNBLOCKABLE;
  if (a[1] & SA_RESETHAND) m.sigact[sig] = NONE;
  m.sigDirty = true;
  return true;
}

// rt_sigreturn: back to the saved state, with the registers and mask of the ucontext (a handler may change them).
export function sigreturn(m) {
  const t = th(m),
    f = t.sigSaved && t.sigSaved.pop();
  if (!f) return -14;
  m.u8.set(f.cpu, 0);
  const q = m.q;
  GREG.forEach((r, i) => {
    q[r] = mget(m, f.uc + BigInt(UC_GREGS + 8 * i), 8);
  });
  const fl = mget(m, f.uc + BigInt(UC_GREGS + 8 * 17), 8),
    efl = Number(fl & 0x8d5n);
  if (efl !== (f.efl & 0x8d5)) setExpl(m, efl);
  q[Q_DF] = (fl >> 10n) & 1n; // X86-STD-DF: DF as the ucontext holds it
  t.sigmask = mget(m, f.uc + BigInt(UC_MASK), 8) & ~UNBLOCKABLE;
  changed(m);
  return 'ok';
}

// a wait4 status as SIGCHLD's si_code and si_status: CLD_EXITED 1 + exit code, CLD_KILLED 2 / CLD_DUMPED 3 + signal
export const chldInfo = (pid, st) =>
  (st & 0x7f) === 0 ? { pid, code: 1, status: (st >> 8) & 0xff } : { pid, code: st & 0x80 ? 3 : 2, status: st & 0x7f };

/** A signal the running thread can take now (unblocked under `mask`), or one in `set` (sigtimedwait), without removing it. */
export function pendingFor(m, t, test) {
  for (const q of [t.sigq, m.sigq]) if (q) for (const e of q) if (test(e.sig)) return e;
  return null;
}
export function takePending(m, t, e) {
  for (const q of [t.sigq, m.sigq]) {
    const i = q ? q.indexOf(e) : -1;
    if (i >= 0) q.splice(i, 1);
  }
}
export { ignored as sigIgnored, act as sigAct };
