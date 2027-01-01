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
//   area H: guest 0x200000000 .. +hSize       -> linear 0x80000000 .. (default hSize: up to 0xffff0000)
//           a PIE program, its interpreter, mmap(NULL) and the stack live here (as Linux puts them high)
// X86-WINE-WEBKIT: lSize (X86_WINE_L) shrinks area L to its top part: guest 0x80000000 - lSize .. 0x80000000 -> linear
// 0x10000 .., area H right after it; the memory is then 64 KB + L + H (the page uses 16 + 256 MB, x86-worker.js).
// Any other guest address faults (mmap answers ENOMEM), so Wine's probe for the top of the address space gives it a
// 4 GB limit, as before. The software TLB (MEM=tlb) and the JIT profile counters have no room: X86_MEM=wine runs the
// flat JIT check (the default) or the interpreter.
import { BASE, STACK_SIZE, WIN } from './consts.mjs?v=3';

const L_END = 0x80000000n,
  H_BASE = 0x200000000n,
  H_MAX = 0x100000000n - 0x80000000n - 0x10000n; // area H at most 2047 MB (with area L at its default 2 GB)

/**
 * The layout with an area H of hSize bytes (a multiple of 64 KB, at most 2 GB - 64 KB, the default). X86-WINE-PAGE
 * step 4: the wasm memory is L (2 GB) + H, so a smaller H makes a smaller memory per process (x86-worker.js reads
 * X86_WINE_H=MB); the browser counts each memory's size against its budget (container WebKit: ~44 GB per page).
 */
export function wineLayout(hSize = H_MAX, pe = 0n, lSize = L_END - BASE) {
  if (hSize > H_MAX || hSize < 0x1000000n || hSize & 0xffffn) throw new Error('X86_WINE_H: 16 .. 2047 MB');
  if (lSize > L_END - BASE || lSize < 0x100000n || lSize & 0xffffn) throw new Error('X86_WINE_L: 1 .. 2047 MB');
  // X86-WINE-NEXT: X86_WINE_PE=MB (default 0: the layout above, unchanged) starts area H that much below 8 GB, so
  // Wine's reserve of the low 8 GB holds a backed part above 4 GB, where it maps 64-bit PE images; the program, its
  // stack and mmap(NULL) stay at 8 GB and above (pie, stackTop). At most H - 64 MB (the part above 8 GB).
  if (pe < 0n || pe & 0xffffn || pe > hSize - 0x4000000n) throw new Error('X86_WINE_PE: 0 .. H - 64 MB');
  const hBase = H_BASE - pe,
    lBase = L_END - lSize,
    hLin = WIN + Number(lSize);
  const lay = {
    name: 'wine',
    pages: Number((BigInt(hLin) + hSize) >> 16n) + 1,
    lEnd: L_END,
    lBase,
    lSize, // area L size (guest lBase = linear WIN)
    hBase,
    pe,
    hSize,
    hDelta: hLin - WIN, // area H: linear = guest - hBase + hLin = (guest - hBase) + hDelta + WIN
    end: hBase + hSize,
    stackTop: hBase + hSize - 4096n,
    pie: H_BASE + 0x400000n, // ET_DYN bias (the flat layout uses PIE_BIAS = 0x400000)
    state: () => wineState(lay),
    lin(a) {
      let t = a - lBase;
      if (t >= 0n && t < lSize - 16n) return Number(t) + WIN;
      t = a - hBase;
      if (t >= 0n && t < hSize - 16n) return Number(t) + hLin;
      throw new Error('fault at 0x' + a.toString(16));
    },
  };
  return lay;
}
export const WINE = wineLayout();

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
export function wineState(lay = WINE) {
  return {
    ...lay,
    clean: [
      [lay.lBase, L_END],
      [lay.hBase, lay.end],
    ],
    lazy: [],
  };
}
const fill = (m, list) => {
  for (const [a, b] of list) {
    const l = m.mem2.lin(a);
    m.u8.fill(0, l, l + Number(b - a));
  }
};
/** mmap's range check: [lo, hi) inside one area (an address between or past the areas = ENOMEM). */
export const wineFits = (m, lo, hi) => (lo >= m.mem2.lBase && hi <= L_END) || (lo >= m.mem2.hBase && hi <= m.mem2.end);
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
 * X86-WINE-PAGE step 4 (fork): the parts of the given ranges that can hold data (not clean, not a lazy reserve), each
 * inside one area, sorted and merged. os/fork.mjs copies only these.
 */
export function wineCopy(m, ranges) {
  const s = m.mem2;
  let all = [];
  for (const [lo, hi] of ranges) if (hi > lo) all = radd(all, lo, hi);
  let out = [];
  for (const [lo, hi] of all)
    for (const [a, b] of rnot(s.lazy, lo, hi)) for (const r of rnot(s.clean, a, b)) out.push(r);
  out = out.flatMap(([a, b]) => [...rand([[s.lBase, L_END]], a, b), ...rand([[s.hBase, s.end]], a, b)]);
  return out;
}
/**
 * mmap without an address: the highest free gap of area H below the stack (a munmapped range is used again, as
 * Linux's top-down allocator does), above the heap when the program is in area H. Returns the address or null.
 */
export function wineAlloc(m, n) {
  const s = m.mem2,
    top = s.stackTop - STACK_SIZE,
    floor = m.brk >= s.hBase && m.brk < s.end ? ((m.brk + 4095n) & ~4095n) + 0x1000000n : s.hBase + s.pe;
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
