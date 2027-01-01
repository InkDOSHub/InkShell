// What: control flow in JIT code: jumps between the blocks of a region (static, indirect, loop chains), and the
// region's entry, dispatch loop and exit.
// Next: jit/region.mjs emitBlocks lays the blocks out; core.mjs run() reads the exit reason and NRIP.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { K_EXPL } from '../cpu/consts.mjs?v=3';
import { BUDGET, FALL, LF, LOOPS, PG, RL } from './emit.mjs?v=2';
import { flagsNow } from './lazyflags.mjs?v=2';
import { K_PCMP } from './ssex.mjs?v=2';
import { OP, uleb } from './wasm.mjs?v=1';

// §6 branch depth to the dispatch loop from block k
export const depthL = (x, k) => x.N - 1 - k + 1 + x.DX + x.depth;
// branch depth to the exit block
export const depthX = (x, k) => x.N - 1 - k + x.DX + x.depth;
export function findChain(x, k) {
  if (!LOOPS) return null;
  const seq = [k];
  for (;;) {
    const L = x.blocks[seq[seq.length - 1]],
      I = L[L.length - 1];
    if (!I) return null;
    const fall = I.inlRet !== undefined ? I.inlRet : I.next;
    if ((I.op === 'jcc' || I.op === 'jmp') && I.target === x.starts[k]) return seq;
    if (I.inlRet !== undefined && I.inlRet === x.starts[k]) return seq;
    if ((I.op !== 'jcc' && I.inlRet === undefined) || seq.length >= 3) return null;
    const nx = x.index.get(fall);
    if (nx === undefined || seq.includes(nx)) return null;
    seq.push(nx);
  }
}
export function goStatic(x, k, target, last = false) {
  if (x.loopTarget !== null && target === x.loopTarget) {
    // back edge: count the budget here too, then br to the loop
    x.g(x.BUD);
    x.i32(1);
    x.c.push(OP.i32sub);
    x.s(x.BUD);
    x.g(x.BUD);
    x.c.push(OP.i32eqz, OP.if, 0x40);
    x.depth++;
    x.i64(target);
    x.s(x.NRIP);
    x.i32(0);
    x.s(x.REASON);
    x.c.push(OP.br);
    uleb(x.c, depthX(x, k));
    x.depth--;
    x.c.push(OP.end);
    x.c.push(OP.br);
    uleb(x.c, x.depth - x.loopAt);
    return;
  }
  if (last && x.chainNext !== null && target === x.chainNext) return; // next block of the loop chain follows inline
  if (last && FALL && x.depth === 0 && k + 1 < x.N && x.starts[k + 1] === target) return; // next block's code follows
  if (x.index.has(target)) {
    x.i32(x.index.get(target));
    x.s(0);
    x.c.push(OP.br);
    uleb(x.c, depthL(x, k));
  } else {
    x.i64(target);
    x.s(x.NRIP);
    x.i32(0);
    x.s(x.REASON);
    x.c.push(OP.br);
    uleb(x.c, depthX(x, k));
  }
}
// indirect target: NRIP = target, to block D (x.DX, jit/region.mjs): one binary search for the whole region
export function goDynamic(x, k, tl) {
  if (!x.DX) throw new Error('indirect jump without block D');
  x.g(tl);
  x.s(x.NRIP);
  x.c.push(OP.br);
  uleb(x.c, depthX(x, k) - 1);
}
// the end of block D (after the last guest block): depth 0 is the exit block, 1 the dispatch loop. Binary search over
// the sorted block starts (log2 N compares), else leave the region.
function emitDynamic(x) {
  const tl = x.NRIP,
    sorted = [...x.index].sort((p, q) => (p[0] < q[0] ? -1 : p[0] > q[0] ? 1 : 0));
  const tree = (lo, hi) => {
    // entries [lo, hi)
    if (hi - lo <= 3) {
      for (let e = lo; e < hi; e++) {
        x.g(tl);
        x.i64(sorted[e][0]);
        x.c.push(OP.i64eq, OP.if, 0x40);
        x.depth++;
        x.i32(sorted[e][1]);
        x.s(0);
        x.c.push(OP.br);
        uleb(x.c, 1 + x.depth);
        x.depth--;
        x.c.push(OP.end);
      }
      return;
    }
    const mid = (lo + hi) >> 1;
    x.g(tl);
    x.i64(sorted[mid][0]);
    x.c.push(OP.i64ltu, OP.if, 0x40);
    x.depth++;
    tree(lo, mid);
    x.c.push(OP.else);
    tree(mid, hi);
    x.depth--;
    x.c.push(OP.end);
  };
  tree(0, sorted.length);
  x.i32(0); // not a block start: leave with NRIP = the target
  x.s(x.REASON);
  x.c.push(OP.br, 0); // to the exit block (its end follows)
}

// §7 prologue: load regs and flags
export function emitEntry(x) {
  for (let r = 0; r < 16; r++) {
    x.i32(0);
    x.c.push(OP.i64load, 3);
    uleb(x.c, r * 8);
    x.s(RL(r));
  }
  x.i32(0);
  x.c.push(OP.i64load, 3);
  uleb(x.c, 136);
  x.c.push(OP.wrap);
  x.s(LF.fk);
  for (const [l, off] of [
    [LF.fa, 144],
    [LF.fb, 152],
    [LF.fr, 160],
    [LF.fc, 168],
  ]) {
    x.i32(0);
    x.c.push(OP.i64load, 3);
    uleb(x.c, off);
    x.s(l);
  }
  for (let sl = 0; sl < 17; sl++) {
    x.i64(1n << 63n);
    x.s(PG(sl));
  }
  x.i32(BUDGET);
  x.s(x.BUD);
  x.c.push(OP.loop, 0x40, OP.block, 0x40);
  if (x.DX) x.c.push(OP.block, 0x40); // block D
  for (let k = 0; k < x.N; k++) x.c.push(OP.block, 0x40);
}
// §9 budget: leave the region every BUDGET dispatches, so the engine can swap in optimized code (V8 has no OSR in wasm);
// reason 2 = NRIP holds the block index, the driver maps it back to the address
export function emitDispatch(x) {
  x.g(x.BUD);
  x.i32(1);
  x.c.push(OP.i32sub);
  x.s(x.BUD);
  x.g(x.BUD);
  x.c.push(OP.i32eqz, OP.if, 0x40);
  x.g(0);
  x.c.push(OP.extu);
  x.s(x.NRIP);
  x.i32(2);
  x.s(x.REASON);
  x.c.push(OP.br);
  uleb(x.c, x.N + 1 + x.DX);
  x.c.push(OP.end);
  x.g(0);
  x.c.push(OP.br_table);
  uleb(x.c, x.N);
  for (let k = 0; k < x.N; k++) uleb(x.c, k);
  uleb(x.c, x.N + x.DX);
}
export function emitExit(x) {
  // §11
  if (x.DX) {
    x.c.push(OP.br, 1, OP.end); // code that falls off the last block goes to the exit block as before; end of D
    x.depth = 0;
    emitDynamic(x);
  }
  x.c.push(OP.end); // exit block
  // epilogue: store regs, rip, flags; return reason
  if (x.pcmp) {
    // X86-V2-FLAGS: K_PCMP stays inside the region (the interpreter and other regions do not know it): explicit bits
    x.g(LF.fk);
    x.i32(4);
    x.c.push(OP.i32shru);
    x.i32(K_PCMP);
    x.c.push(OP.i32eq, OP.if, 0x40);
    flagsNow(x);
    x.c.push(OP.extu);
    x.s(LF.fr);
    x.i32(K_EXPL * 16 + 8);
    x.s(LF.fk);
    x.c.push(OP.end);
  }
  for (let r = 0; r < 16; r++) {
    x.i32(0);
    x.g(RL(r));
    x.c.push(OP.i64store, 3);
    uleb(x.c, r * 8);
  }
  x.i32(0);
  x.g(x.NRIP);
  x.c.push(OP.i64store, 3);
  uleb(x.c, 128);
  x.i32(0);
  x.g(LF.fk);
  x.c.push(OP.extu, OP.i64store, 3);
  uleb(x.c, 136);
  for (const [l, off] of [
    [LF.fa, 144],
    [LF.fb, 152],
    [LF.fr, 160],
    [LF.fc, 168],
  ]) {
    x.i32(0);
    x.g(l);
    x.c.push(OP.i64store, 3);
    uleb(x.c, off);
  }
  x.g(x.REASON);
  x.c.push(OP.ret, OP.end); // end loop
  x.c.push(OP.unreachable, OP.end); // end func
}
