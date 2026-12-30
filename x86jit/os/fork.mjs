// What: fork as a snapshot: forkSnapshot copies the used memory and CPU state, restoreFork builds the child machine from it.
// Next: x86-worker.js starts the child in another Worker; os/syscalls.mjs answers fork/clone through the host.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { BASE, STACK_SIZE, STACK_TOP, WIN, WIN_SIZE } from '../cpu/consts.mjs?v=3';
import { lin, makeMachine } from '../cpu/machine.mjs?v=5';

// X86-M5: fork. The CPU state (bytes 0..WIN) and only the used parts of the window, as plain buffers that a
// postMessage can transfer: [lo, brk) (the ELF images and the heap), [mmapTop, stack low) (mmaps) and the stack from
// below rsp (all of it when rsp is elsewhere). restoreFork(s) makes the child's machine from them (rax = 0).
// lo is the lowest mapped page (loadElf, or a MAP_FIXED below it), not BASE: since BASE = 0x10000 a program at 0x400000
// would otherwise copy 4 MB of empty window per fork. The child's machine starts zeroed, so nothing is lost.
export function forkSnapshot(m) {
  const end = BASE + BigInt(WIN_SIZE),
    stackLo = STACK_TOP - STACK_SIZE,
    rsp = m.q[4],
    spLo = rsp > stackLo && rsp <= end ? (rsp - 4096n) & ~4095n : stackLo;
  const parts = [];
  for (const [lo, hi] of [
    [m.lo ?? BASE, m.brk],
    [m.mmapTop, stackLo],
    [spLo, end],
  ]) {
    if (hi <= lo) continue;
    const o = WIN + Number(lo - BASE);
    parts.push({ at: o, bytes: m.u8.slice(o, o + Number(hi - lo)) });
  }
  const cpu = m.u8.slice(0, WIN);
  const sigact = m.sigact; // X86-SIGCHLD: a child keeps its parent's handlers
  // X86-BRIDGE-SIG: and the forking thread's mask; the child stub, a fork of the parent's, catches what the parent's did
  const t = (m.threads && m.threads.cur) || m,
    sig = { mask: t.sigmask || 0n, up: m.sigUp, cfg: m.sigCfg };
  return {
    cpu,
    parts,
    lo: m.lo,
    brk: m.brk,
    brk0: m.brk0,
    mmapTop: m.mmapTop,
    maps: m.maps,
    umask: m.umask,
    exe: m.exe,
    sigact,
    sig,
  };
}
export function forkBytes(s) {
  return s.cpu.length + s.parts.reduce((n, p) => n + p.bytes.length, 0);
}
export function restoreFork(s, host = {}) {
  const m = makeMachine(host);
  m.u8.set(s.cpu, 0);
  for (const p of s.parts) m.u8.set(p.bytes, p.at);
  Object.assign(m, {
    lo: s.lo,
    brk: s.brk,
    brk0: s.brk0,
    mmapTop: s.mmapTop,
    maps: s.maps,
    umask: s.umask,
    exe: s.exe,
    sigact: s.sigact,
  });
  if (s.sig) Object.assign(m, { sigmask: s.sig.mask, sigUp: s.sig.up, sigCfg: s.sig.cfg });
  m.q[0] = 0n; // fork() returns 0 in the child
  const c = s.child || {};
  if (c.stack) m.q[4] = c.stack; // clone(flags, stack, ...): the child's stack
  if (c.tls) m.q[22] = c.tls; // CLONE_SETTLS: the child's FS base
  if (c.ctid) m.dv.setInt32(lin(c.ctid), c.pid, true); // CLONE_CHILD_SETTID
  return m;
}
