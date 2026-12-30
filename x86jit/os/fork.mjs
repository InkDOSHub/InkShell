// What: fork as a snapshot: forkSnapshot copies the used memory and CPU state, restoreFork builds the child machine from it.
// Next: x86-worker.js starts the child in another Worker; os/syscalls.mjs answers fork/clone through the host.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { BASE, STACK_SIZE, STACK_TOP, WIN, WIN_SIZE } from '../cpu/consts.mjs?v=3';
import { lin, makeMachine } from '../cpu/machine.mjs?v=5';
import { wineCopy, wineLayout } from '../cpu/mem2.mjs?v=4';
import { shmFork } from './shm.mjs?v=3';

// X86-M5: fork. The CPU state (bytes 0..WIN) and only the used parts of the window, as plain buffers that a
// postMessage can transfer: [lo, brk) (the ELF images and the heap), [mmapTop, stack low) (mmaps) and the stack from
// below rsp (all of it when rsp is elsewhere). restoreFork(s) makes the child's machine from them (rax = 0).
// lo is the lowest mapped page (loadElf, or a MAP_FIXED below it), not BASE: since BASE = 0x10000 a program at 0x400000
// would otherwise copy 4 MB of empty window per fork. The child's machine starts zeroed, so nothing is lost.
export function forkSnapshot(m) {
  if (m.mem2) return wineSnap(m);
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
  const sig = sigSnap(m);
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
// X86-WINE-PAGE step 4: the Wine layout (cpu/mem2.mjs). Its maps are spread over two areas and Wine reserves ~2 GB
// PROT_NONE, so only what can hold data is copied: the program's maps, heap and stack (from below rsp) minus the parts
// never made accessible (mem2 clean) and the reserves not yet committed (mem2 lazy). The child gets the same lists, so
// what was not copied is zero there and is zeroed again when it is made accessible.
function wineSnap(m) {
  const w = m.mem2,
    stackLo = w.stackTop - STACK_SIZE,
    rsp = m.q[4],
    spLo = rsp > stackLo && rsp <= w.end ? (rsp - 4096n) & ~4095n : stackLo;
  const want = [...(m.maps || []), [m.brk0 ?? m.lo, (m.brk + 4095n) & ~4095n], [spLo, w.end]];
  const parts = [];
  for (const [lo, hi] of wineCopy(m, want)) {
    const o = w.lin(lo);
    parts.push({ at: o, bytes: m.u8.slice(o, o + Number(hi - lo)) });
  }
  return {
    cpu: m.u8.slice(0, WIN),
    parts,
    lo: m.lo,
    brk: m.brk,
    brk0: m.brk0,
    mmapTop: m.mmapTop,
    maps: m.maps,
    umask: m.umask,
    exe: m.exe,
    sigact: m.sigact,
    sig: sigSnap(m),
    mem2: { clean: w.clean, lazy: w.lazy, hSize: w.hSize, pe: w.pe, lSize: w.lSize },
    syslog: !!m.syslog,
    memlog: !!m.memlog,
    x86Root: m.x86Root, // X86-WINE-NEXT: remote.mjs openName
    shm: shmFork(m), // X86-BRIDGE-SHM: the shared maps (x86-worker.js attaches the child to the same objects)
  };
}
function sigSnap(m) {
  const t = (m.threads && m.threads.cur) || m;
  return { mask: t.sigmask || 0n, up: m.sigUp, cfg: m.sigCfg };
}
export function forkBytes(s) {
  return s.cpu.length + s.parts.reduce((n, p) => n + p.bytes.length, 0);
}
export function restoreFork(s, host = {}) {
  const m = makeMachine(host, s.mem2 ? wineLayout(s.mem2.hSize, s.mem2.pe, s.mem2.lSize) : null);
  if (s.mem2) Object.assign(m.mem2, { clean: s.mem2.clean, lazy: s.mem2.lazy });
  if (s.x86Root) m.x86Root = s.x86Root;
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
