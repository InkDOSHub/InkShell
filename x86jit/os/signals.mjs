// What: X86-SIGCHLD, signals kept synchronous. rt_sigaction records each handler; a signal is delivered only from
// inside a syscall that waits for it (rt_sigsuspend in remote.mjs: a child exited), by running the handler on the
// guest stack with sa_restorer as its return address; rt_sigreturn then puts the saved CPU state back.
// Why: busybox ash's `wait` does wait4(-1, WNOHANG) and then sleeps in rt_sigsuspend until its SIGCHLD handler ran.
// MIT, clean room: from the Linux man pages (sigaction(2), sigreturn(2), sigsuspend(2)) and the x86-64 SysV ABI.
import { mget, mset } from '../cpu/interp.mjs?v=20';
import { lin } from '../cpu/machine.mjs?v=4';

const SA_RESTORER = 0x04000000n,
  SA_RESETHAND = 0x80000000n,
  CPU = 512; // GPRs, rip, lazy flags, FS base (m.q, 256 bytes) and the 16 XMM registers (256 bytes)

// rt_sigaction(sig, act, old, 8): struct kernel_sigaction = handler, flags, restorer, mask (8 bytes each)
export function sigaction(m, sig, act, old) {
  if (sig < 1 || sig > 64 || (act && (sig === 9 || sig === 19))) return -22; // EINVAL; SIGKILL, SIGSTOP stay
  m.sigact = m.sigact || {};
  const cur = m.sigact[sig] || [0n, 0n, 0n, 0n];
  if (act) m.sigact[sig] = [0n, 8n, 16n, 24n].map((o) => mget(m, act + o, 8));
  if (old) cur.forEach((v, i) => mset(m, old + BigInt(i * 8), 8, v));
  return 0;
}

// Run the handler of `sig` now; the syscall that called this returns `rax` once the handler is done. info: si_code,
// si_pid, si_status (SIGCHLD's fields). False when there is no handler to run (SIG_DFL, SIG_IGN, no restorer).
export function deliver(m, sig, info, rax) {
  const a = m.sigact && m.sigact[sig];
  if (!a || a[0] <= 1n || !(a[1] & SA_RESTORER)) return false;
  const q = m.q,
    cpu = m.u8.slice(0, CPU);
  new BigInt64Array(cpu.buffer, 0, 1)[0] = BigInt(rax); // what rt_sigreturn gives back
  (m.sigSaved = m.sigSaved || []).push(cpu);
  let sp = q[4] - 128n - 1024n; // below the red zone: a zeroed ucontext (1 KB), then the siginfo (128 bytes)
  const uc = sp;
  sp -= 128n;
  const si = sp;
  lin(uc + 1023n);
  m.u8.fill(0, lin(si), lin(si) + 128 + 1024);
  [sig, 0, info.code, 0, info.pid, 0, info.status].forEach((v, i) => mset(m, si + BigInt(i * 4), 4, BigInt(v)));
  sp = (sp & ~15n) - 8n; // a function's entry: rsp + 8 is 16-aligned
  mset(m, sp, 8, a[2]); // returns to sa_restorer, which calls rt_sigreturn
  Object.assign(q, { 4: sp, 7: BigInt(sig), 6: si, 2: uc, 0: 0n, 16: a[0] }); // rsp, rdi, rsi, rdx, rax, rip
  if (a[1] & SA_RESETHAND) m.sigact[sig] = [0n, 0n, 0n, 0n];
  return true;
}

// rt_sigreturn: back to the saved state; 'ok' leaves rax as saved. -ENOSYS-like EFAULT when nothing was delivered.
export function sigreturn(m) {
  const cpu = m.sigSaved && m.sigSaved.pop();
  if (!cpu) return -14;
  m.u8.set(cpu, 0);
  return 'ok';
}

// a wait4 status as SIGCHLD's si_code and si_status: CLD_EXITED 1 + exit code, CLD_KILLED 2 / CLD_DUMPED 3 + signal
export const chldInfo = (pid, st) =>
  (st & 0x7f) === 0 ? { pid, code: 1, status: (st >> 8) & 0xff } : { pid, code: st & 0x80 ? 3 : 2, status: st & 0x7f };
