// x86-64 machine (MIT): the CPU and OS side of x86jit, split by topic. This file only re-exports, so older importers keep
// working; new code can import from the modules directly. Map: README.md.
//   cpu/consts  cpu/machine  cpu/elf  cpu/decode  cpu/flags  cpu/interp  cpu/sse  os/files  os/fork  os/syscalls
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

export {
  BASE,
  WIN,
  WIN_SIZE,
  TLB_N,
  TLB,
  XMM,
  PROF_SIZE,
  K_ADD,
  K_SUB,
  K_LOGIC,
  K_INC,
  K_DEC,
  K_EXPL,
  K_SHL,
  K_SHR,
  K_SAR,
  K_ADC,
  K_SBB,
  K_MUL,
  RNAMES,
} from './cpu/consts.mjs?v=3';
export { makeMachine, lin } from './cpu/machine.mjs?v=5';
export { elfInterp, loadElf } from './cpu/elf.mjs?v=27';
export { decode, ENDS } from './cpu/decode.mjs?v=12';
export { flagsOf, rflags, cond } from './cpu/flags.mjs?v=3';
export { getIns, resetCaches, iAddr, interpBlock } from './cpu/interp.mjs?v=27';
export { exportFiles } from './os/files.mjs?v=7';
export { forkSnapshot, forkBytes, restoreFork } from './os/fork.mjs?v=11';
export { doSyscall } from './os/syscalls.mjs?v=27';
