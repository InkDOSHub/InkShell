// What: makeMachine (one wasm memory with the CPU state, guest window and TLB) and lin, guest address -> window offset.
// Next: cpu/elf.mjs loads a program into it; cpu/interp.mjs and jit/region.mjs run it.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { BASE, M64, PROF_SIZE, STACK_SIZE, STACK_TOP, TLB, TLB_N, WIN, WIN_SIZE } from './consts.mjs?v=2';

// ---------------------------------------------------------------- machine
// mem2: another layout (cpu/mem2.mjs WINE, run-node.mjs with X86_MEM=wine only); null = the flat window, as always.
export function makeMachine(host = {}, mem2 = null) {
  const memory = new WebAssembly.Memory({
    initial: mem2 ? mem2.pages : (WIN + WIN_SIZE + TLB_N * 16 + PROF_SIZE) >> 16,
  });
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
    mmapTop: (mem2 ? mem2.stackTop : STACK_TOP) - STACK_SIZE,
    umask: 0o22n,
    ops: new Map(),
    sigF: new Int32Array(2), // X86-BRIDGE-SIG: [0] the page says the stub caught a signal, [1] look at pending signals
  };
  if (mem2) {
    m.mem2 = mem2.state(); // no TLB: the Wine layout has no room for it (cpu/mem2.mjs)
    lin = mem2.lin;
    return m;
  }
  lin = linFlat;
  for (let i = 0; i < TLB_N; i++) m.dv.setBigUint64(TLB + i * 16, M64, true);
  return m;
}
const linFlat = (a) => {
  const t = a - BASE;
  if (t < 0n || t >= BigInt(WIN_SIZE - 16)) throw new Error('fault at 0x' + a.toString(16));
  return Number(t) + WIN;
};
// guest address -> linear offset. One layout per process: makeMachine sets it (the flat window unless mem2 is given).
export let lin = linFlat;
export const page = (x) => (x + 4095n) & ~4095n;
