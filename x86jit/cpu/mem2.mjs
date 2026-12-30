// What: X86-WINE-MEM2 step 1, a second memory layout for Wine only: two guest areas in one wasm32 memory, and
// "reserve is not commit" (a PROT_NONE map is bookkeeping, it zeroes nothing). Off by default: only run-node.mjs
// picks it, with X86_MEM=wine; the page (x86-worker.js) and every other program keep the flat window.
// Next: cpu/machine.mjs makeMachine(host, WINE) builds a machine on it; jit/region.mjs emits the two-area check;
// os/syscalls.mjs calls the helpers below from mmap, munmap, mprotect and brk. Design: docs/briefs/X86-MEM-DESIGN.md.
// MIT, clean room: written from the Linux man pages mmap(2), mprotect(2) and the brief.
//
// Layout (one 4 GB wasm32 memory, 65536 pages):
//   linear 0..64K           CPU state (as the flat layout)
//   area L: guest 0x10000 .. 0x80000000      -> linear 0x10000 .. 0x80000000 (identity, as the flat window)
//           Wine's low reserve and KUSER_SHARED_DATA (0x7ffe0000) live here
//   area H: guest 0x7f0000000000 .. +H_SIZE   -> linear 0x80000000 .. 0xffff0000
//           a PIE program, its interpreter, mmap(NULL) and the stack live here (as Linux puts them high)
// Any other guest address faults (mmap answers ENOMEM), so Wine's probe for the top of the address space gives it a
// 4 GB limit, as before. The software TLB (MEM=tlb) and the JIT profile counters have no room: X86_MEM=wine runs the
// flat JIT check (the default) or the interpreter.
import { BASE, STACK_SIZE, WIN } from './consts.mjs?v=3';

const L_END = 0x80000000n,
  H_BASE = 0x200000000n,
  H_LIN = 0x80000000,
  H_SIZE = 0x100000000n - 0x80000000n - 0x10000n;

export const WINE = {
  name: 'wine',
  pages: 65536,
  lEnd: L_END,
  lSize: L_END - BASE, // area L size (guest BASE = linear WIN)
  hBase: H_BASE,
  hSize: H_SIZE,
  hDelta: H_LIN - WIN, // area H: linear = guest - hBase + H_LIN = (guest - hBase) + hDelta + WIN
  end: H_BASE + H_SIZE,
  stackTop: H_BASE + H_SIZE - 4096n,
  pie: H_BASE + 0x400000n, // ET_DYN bias (the flat layout uses PIE_BIAS = 0x400000)
  state: () => wineState(),
  lin(a) {
    let t = a - BASE;
    if (t >= 0n && t < L_END - BASE - 16n) return Number(t) + WIN;
    t = a - H_BASE;
    if (t >= 0n && t < H_SIZE - 16n) return Number(t) + H_LIN;
    throw new Error('fault at 0x' + a.toString(16));
  },
};

// ---------------------------------------------------------------- ranges: sorted, disjoint [lo, hi) BigInt pairs
function rsub(list, lo, hi) {
  const out = [];
  for (const [a, b] of list) {
    if (b <= lo || a >= hi) out.push([a, b]);
    else {
      if (a < lo) out.push([a, lo]);
      if (b > hi) out.push([hi, b]);
    }
  }
  return out;
}
function radd(list, lo, hi) {
  if (hi <= lo) return list;
  const all = [...rsub(list, lo, hi), [lo, hi]].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)),
    out = [];
  for (const r of all) {
    const t = out[out.length - 1];
    if (t && r[0] <= t[1]) t[1] = r[1] > t[1] ? r[1] : t[1];
    else out.push([r[0], r[1]]);
  }
  return out;
}
// the parts of [lo, hi) that are in list
function rand(list, lo, hi) {
  const out = [];
  for (const [a, b] of list) if (b > lo && a < hi) out.push([a > lo ? a : lo, b < hi ? b : hi]);
  return out;
}
// the parts of [lo, hi) that are not in list
function rnot(list, lo, hi) {
  let out = [[lo, hi]];
  for (const [a, b] of rand(list, lo, hi)) out = rsub(out, a, b);
  return out;
}

// Per-machine state. clean: ranges never made accessible since the machine was made (still zero, so a new map there
// needs no fill and touches no page). lazy: PROT_NONE maps whose zeroing waits until they become accessible.
export function wineState() {
  return {
    ...WINE,
    clean: [
      [BASE, L_END],
      [H_BASE, H_BASE + H_SIZE],
    ],
    lazy: [],
  };
}
const fill = (m, list) => {
  for (const [a, b] of list) {
    const l = WINE.lin(a);
    m.u8.fill(0, l, l + Number(b - a));
  }
};
const inArea = (lo, hi) => (lo >= BASE && hi <= L_END) || (lo >= H_BASE && hi <= H_BASE + H_SIZE);
/** mmap's range check: [lo, hi) inside one area (an address between or past the areas = ENOMEM). */
export const wineFits = (lo, hi) => inArea(lo, hi);
/** [lo, hi) becomes accessible and must read as zero (an mmap with PROT_READ/WRITE/EXEC, brk, the loader). */
export function wineZero(m, lo, hi) {
  const s = m.mem2;
  fill(m, rnot(s.clean, lo, hi));
  s.clean = rsub(s.clean, lo, hi);
  s.lazy = rsub(s.lazy, lo, hi);
}
/** [lo, hi) is mapped PROT_NONE: nothing is written now; the part that is not clean is zeroed when it becomes accessible. */
export function wineReserve(m, lo, hi) {
  const s = m.mem2;
  for (const [a, b] of rnot(s.clean, lo, hi)) s.lazy = radd(s.lazy, a, b);
}
/** mprotect: a protection other than PROT_NONE makes [lo, hi) accessible; a deferred zeroing happens now. */
export function wineProtect(m, lo, hi, prot) {
  if (!prot) return;
  const s = m.mem2;
  fill(m, rand(s.lazy, lo, hi));
  s.lazy = rsub(s.lazy, lo, hi);
  s.clean = rsub(s.clean, lo, hi);
}
/**
 * mmap without an address: the highest free gap of area H below the stack (a munmapped range is used again, as
 * Linux's top-down allocator does), above the heap when the program is in area H. Returns the address or null.
 */
export function wineAlloc(m, n) {
  const s = m.mem2,
    top = s.stackTop - STACK_SIZE,
    floor = m.brk >= s.hBase && m.brk < s.end ? ((m.brk + 4095n) & ~4095n) + 0x1000000n : s.hBase;
  const obst = (m.maps || []).filter((r) => r[1] > floor && r[0] < top);
  if (m.brk0 !== undefined && m.brk0 >= s.hBase) obst.push([m.brk0, (m.brk + 4095n) & ~4095n]);
  obst.sort((x, y) => (x[1] > y[1] ? -1 : x[1] < y[1] ? 1 : 0)); // highest end first
  let hi = top;
  for (const [a, b] of obst) {
    if (b <= hi && hi - b >= n) break;
    if (a < hi) hi = a;
  }
  hi &= ~4095n;
  return hi - n >= floor ? hi - n : null;
}
