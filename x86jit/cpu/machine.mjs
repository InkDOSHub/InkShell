// What: makeMachine (one wasm memory with the CPU state, guest window and TLB) and lin, guest address -> window offset.
// Next: cpu/elf.mjs loads a program into it; cpu/interp.mjs and jit/region.mjs run it.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { BASE, M64, PROF_SIZE, STACK_SIZE, STACK_TOP, TLB, TLB_N, WIN, WIN_SIZE } from './consts.mjs?v=2';

// ---------------------------------------------------------------- machine
export function makeMachine(host = {}) {
  const memory = new WebAssembly.Memory({ initial: (WIN + WIN_SIZE + TLB_N * 16 + PROF_SIZE) >> 16 });
  const m = {
    memory,
    u8: new Uint8Array(memory.buffer),
    dv: new DataView(memory.buffer),
    q: new BigUint64Array(memory.buffer, 0, 32),
    out: [],
    err: [],
    exited: null,
    icount: 0,
    host,
    fds: new Map(),
    files: new Map(),
    brk: 0n,
    mmapTop: STACK_TOP - STACK_SIZE,
    umask: 0o22n,
    ops: new Map(),
    sigF: new Int32Array(2), // X86-BRIDGE-SIG: [0] the page says the stub caught a signal, [1] look at pending signals
  };
  for (let i = 0; i < TLB_N; i++) m.dv.setBigUint64(TLB + i * 16, M64, true);
  return m;
}
export const lin = (a) => {
  const t = a - BASE;
  if (t < 0n || t >= BigInt(WIN_SIZE - 16)) throw new Error('fault at 0x' + a.toString(16));
  return Number(t) + WIN;
};
export const page = (x) => (x + 4095n) & ~4095n;
