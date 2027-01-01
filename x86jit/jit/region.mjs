// What: the JIT: compileRegion turns a set of hot blocks into one wasm function (loop + br_table dispatch, registers in locals).
// Next: core.mjs run() picks the regions and calls it; jit/ops.mjs says what it compiles; the map of the files is below.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.
//
// One wasm memory holds the CPU state, a software TLB and a flat guest window:
//   0..127  r0..r15 (i64)   128 rip   136 fk  144 fa  152 fb  160 fr  168 fc
//   4096..  TLB: 256 entries of {tag i64, addend i64}
//   65536.. guest window: linear = guest - BASE + WIN
// Flags are lazy: (fk kind, fa, fb, fr result, fc carry-in for inc/dec).

import { BASE, TLB, TLB_N, WIN, WIN_SIZE } from '../cpu/consts.mjs?v=3';
import { ENDS } from '../cpu/decode.mjs?v=13';
import { getIns } from '../cpu/interp.mjs?v=31';
import { lin } from '../cpu/machine.mjs?v=5';
import { emitDispatch, emitEntry, emitExit, findChain, goStatic } from './control.mjs?v=2';
import { BLOCKC, BLOCKC_N, Emit, FALL, INLINE_MAX, PG, RUN, SUPER, ZX_CLEAR } from './emit.mjs?v=2';
import { flagsFuncBody, tlbFuncBody } from './helpers.mjs?v=4';
import { flagLiveness } from './lazyflags.mjs?v=2';
import { FLOW_OPS } from './ops-flow.mjs?v=2';
import { INT_OPS } from './ops-int.mjs?v=2';
import { SSE_OPS } from './ops-sse.mjs?v=2';
import { jitable, PCMPSTR } from './ops.mjs?v=5';
import { I32, I64, OP, section, str, uleb, vec } from './wasm.mjs?v=1';

// A region = all hot blocks in one wasm function: loop { br_table over block index }.
// Registers live in wasm locals; flags are lazy locals; a flag writer is emitted only if a later read can see it.
export const PROF_AT = TLB + TLB_N * 16,
  PROF_N = (1 << 19) / 8; // m.jitProf = { slots: [] } turns on per-block counters (area after the TLB)
export function jitProfile(m, top = 20) {
  const r = m.jitProf.slots.map((sl, i) => ({ ...sl, n: Number(m.dv.getBigUint64(PROF_AT + i * 8, true)) }));
  return r.sort((a, b) => b.n * b.list.length - a.n * a.list.length).slice(0, top);
}
export const JCOUNT = 192; // q[24]: instructions executed in JIT code, when run({ count: true })
let countJit = false;
export const setCountJit = (v) => {
  countJit = v;
};
// One emitter per op (jitable ops only); each appends that instruction's wasm to x.c.
const EMIT = { ...INT_OPS, ...FLOW_OPS, ...SSE_OPS };

// X86-COMPILE-COST: a region with indirect jumps (ret, call/jmp through a register) has one more wasm block, D,
// between the exit block and the block list: each indirect jump stores its target in NRIP and branches to D, whose
// end holds the one binary search over the block starts (§6). It was emitted again at every indirect jump: 67% of
// the wasm bytes of python3 start-up. Without indirect jumps no D, and the code is as before.
const hasIndirect = (L) => L.some((I) => I.op === 'ret' || I.op === 'callr' || I.op === 'jmpr');
// X86-V2-FLAGS: a block with pcmpXstrX, which may leave the JIT-only lazy flag kind K_PCMP (jit/ssex.mjs)
const hasPcmp = (L) => L.some((I) => I.op === 'ssex' && PCMPSTR.has(I.sop));

// compileRegion(m, starts, tlbMode, tlbCache): hot blocks -> one wasm module whose function runs them
// (loop + br_table dispatch, guest registers in wasm locals). Every emitter takes the region's state as its first
// argument x (jit/emit.mjs Emit: code buffer, temps, nesting depth, current block). Sections (search "§N"):
//   §1 block list: leaf-call inlining                       here (buildBlocks)
//   §2 locals and register access                           jit/emit.mjs
//   §3 memory: addresses, TLB page cache, full TLB, r/w     jit/memory.mjs
//   §4 SSE via wasm SIMD                                    jit/memory.mjs (vload, vstore), jit/ops-sse.mjs
//   §5 lazy flags and conditions                            jit/lazyflags.mjs
//   §6 control flow: static and indirect jumps              jit/control.mjs
//   §7 entry: load registers and flags                      jit/control.mjs emitEntry
//   §8 flag liveness analysis                               jit/lazyflags.mjs flagLiveness
//   §9 dispatch loop                                        jit/control.mjs emitDispatch
//   §10 per-instruction code                                here (emitBlocks, emitBlock), jit/ops-*.mjs
//   §11 exit: store registers and flags                     jit/control.mjs emitExit
//   §12 locals, function body and module assembly           here (finishRegion)
export function compileRegion(m, starts, tlbMode, tlbCache = true) {
  if (FALL) starts = [...starts].sort((p, q) => (p < q ? -1 : p > q ? 1 : 0)); // address order: a jump to the next block falls through
  const blocks = buildBlocks(m, starts);
  const index = new Map(starts.map((s, i) => [s, i]));
  const N = blocks.length;
  if (tlbCache === 'auto') tlbCache = N <= 64; // the page cache keeps 34 locals live: a win in small loops, a loss in big regions
  const x = new Emit(tlbMode, tlbCache);
  const DX = blocks.some(hasIndirect) ? 1 : 0, // 1: block D (above hasIndirect)
    pcmp = blocks.some(hasPcmp);
  Object.assign(x, { m, blocks, starts, index, N, DX, pcmp });
  x.NRIP = x.t64(); // the next rip when leaving the region
  x.REASON = x.t32(); // why: 0 jump out, 1 syscall, 2 budget (NRIP = block index)
  x.BUD = x.t32(); // dispatches left before leaving for the budget
  x.base64 = x.u64; // the per-instruction temps start after these
  x.base32 = x.u32;
  emitEntry(x); // load regs and flags
  x.live = flagLiveness(blocks, index); // §8: per block, which flag writers must set the lazy state
  emitDispatch(x); // budget check, then br_table on the block index
  emitBlocks(x); // one wasm block per guest block
  emitExit(x); // exit block, then store regs, rip, flags and return the reason
  return finishRegion(m, x);
}

// §1 a direct call to a short leaf (straight code ending in ret) is inlined: call pushes as usual, the callee's code
// follows, and its ret checks the popped address against the call's return address (match: straight on)
function leafAt(m, t) {
  const L = [];
  let r = t;
  for (let n = 0; n < INLINE_MAX; n++) {
    const I = getIns(m, r);
    if (!jitable(I)) return null;
    L.push(I);
    if (I.op === 'ret') return L;
    if (ENDS.has(I.op)) return null;
    r = I.next;
  }
  return null;
}
// The instruction list of each block: up to the first op that ends it (or SUPER not-taken jccs later), at most 64.
function buildBlocks(m, starts) {
  return starts.map((s) => {
    const list = [];
    let rip = s,
      nj = 0;
    for (;;) {
      const I = getIns(m, rip);
      if (!jitable(I)) break;
      if (I.op === 'call' && INLINE_MAX && list.length < 48) {
        const L = leafAt(m, I.target);
        if (L) {
          list.push({ ...I, inl: true }, ...L.slice(0, -1), { ...L[L.length - 1], inlRet: I.next });
          break;
        }
      }
      list.push(I);
      if (I.op === 'jcc') nj++;
      if ((ENDS.has(I.op) && !(I.op === 'jcc' && nj <= SUPER)) || list.length >= 64) break;
      rip = I.next;
    }
    return list;
  });
}

// §10 one wasm block per guest block, in dispatch order. A block (or a chain of up to 3 blocks linked by not-taken
// jccs) that jumps back to its own start becomes a wasm loop: the back edge is a direct br instead of a trip through
// the br_table dispatch.
function emitBlocks(x) {
  for (let k = 0; k < x.N; k++) {
    x.c.push(OP.end);
    x.k = k;
    const chain = findChain(x, k);
    if (chain) {
      x.c.push(OP.loop, 0x40);
      x.depth++;
      x.loopAt = x.depth;
      x.loopTarget = x.starts[k];
    }
    const seq = chain || [k];
    for (let ci = 0; ci < seq.length; ci++) {
      x.chainNext = ci + 1 < seq.length ? x.starts[seq[ci + 1]] : null;
      emitBlock(x, seq[ci]);
    }
    x.chainNext = null;
    if (chain) {
      x.depth--;
      x.c.push(OP.end);
      x.loopTarget = null;
    }
  }
}

// The code of guest block j (inside the wasm block of block x.k, the head of its chain).
function emitBlock(x, j) {
  const { m } = x;
  const list = x.blocks[j];
  x.list = list;
  x.zx = new Set();
  x.need = x.live[j].need;
  x.needCf = x.live[j].needCf;
  emitBlockStart(x, j);
  x.known = null; // writer kind known statically in this block
  for (let i = 0; i < list.length; i++) {
    const I = list[i],
      w = I.w;
    x.u64 = x.base64;
    x.u32 = x.base32;
    if (m.jitStats) {
      const key = I.op + (I.sop ? ':' + I.sop : '');
      m.jitStats.set(key, (m.jitStats.get(key) || 0) + 1);
    }
    if (ZX_CLEAR.has(I.op)) x.zx = new Set(); // these write registers directly, not through write()
    const c0 = x.c.length;
    const emit = EMIT[I.op];
    if (!emit) throw new Error('jit op ' + I.op);
    emit(x, I, w, i);
    if (m.jitBytes) {
      const key = I.op + I.w + (I.d && I.d.k === 'm' ? 'Md' : I.s && I.s.k === 'm' ? 'Ms' : '');
      const e = m.jitBytes.get(key) || [0, 0];
      e[0]++;
      e[1] += x.c.length - c0;
      m.jitBytes.set(key, e);
    }
    if (i === list.length - 1 && !ENDS.has(I.op)) goStatic(x, x.k, I.next, true);
  }
}

// Block entry: the block-local page cache (BLOCKC), the instruction counter (count) and the profile counter (jitProf).
function emitBlockStart(x, j) {
  const { m, c, list } = x;
  if (x.tlbMode && !x.tlbCache && BLOCKC) {
    // block-local page cache for base registers used 2+ times in this block
    const n = new Map();
    for (const I of list)
      for (const o of [I.d, I.s, I.s2])
        if (o && o.k === 'm' && I.op !== 'lea' && !o.abs) {
          const sl = o.base >= 0 ? o.base : 16;
          n.set(sl, (n.get(sl) || 0) + 1);
        }
    if (['push', 'pop', 'call', 'ret'].some((op) => list.some((I) => I.op === op)))
      n.set(4, (n.get(4) || 0) + list.filter((I) => ['push', 'pop', 'call', 'ret'].includes(I.op)).length);
    x.blockSlots = new Set([...n].filter(([, uses]) => uses >= BLOCKC_N).map(([sl]) => sl));
    for (const sl of x.blockSlots) {
      x.i64(1n << 63n);
      x.s(PG(sl));
    }
  } else x.blockSlots = new Set();
  if (countJit) {
    // instructions run by the JIT
    x.i32(0);
    x.i32(0);
    c.push(OP.i64load, 3);
    uleb(c, JCOUNT);
    x.i64(list.length);
    c.push(OP.i64add, OP.i64store, 3);
    uleb(c, JCOUNT);
  }
  if (m.jitProf && m.jitProf.slots.length < PROF_N) {
    // profiling: entry counter per block at PROF_AT
    const slot = m.jitProf.slots.length;
    m.jitProf.slots.push({ rip: x.starts[j], list, flagCalls: 0 });
    x.curSlot = m.jitProf.slots[slot];
    x.i32(0);
    x.i32(0);
    c.push(OP.i64load, 3);
    uleb(c, PROF_AT + slot * 8);
    x.i64(1);
    c.push(OP.i64add, OP.i64store, 3);
    uleb(c, PROF_AT + slot * 8);
  } else x.curSlot = null;
}

// Allocate the temps, then wrap the run body with the flags and TLB helpers into a wasm module and instantiate it.
function finishRegion(m, x) {
  const { c, temps64, temps32, tempsV, pending, index, starts, pcmp } = x;
  // §12 allocate temps: i64 after 21, then i32
  let li = 56;
  for (const t of temps64) t.i = li++;
  for (const t of temps32) t.i = li++;
  for (const t of tempsV) t.i = li++;
  for (const [pos, l] of pending) c[pos] = l.i; // all < 128? check below
  if (li > 127) throw new Error('too many locals for 1-byte patch');
  // fk is local 17 but declared i64-range: declare locals as runs: 16 i64 (1..16), 1 i32 (17), 4 i64 (18..21), temps
  const locals = vec(
    [
      [16, I64],
      [1, I32],
      [4, I64],
      [34, I64],
      ...(temps64.length ? [[temps64.length, I64]] : []),
      ...(temps32.length ? [[temps32.length, I32]] : []),
      ...(tempsV.length ? [[tempsV.length, 0x7b]] : []),
    ].map(([n, t]) => {
      const o = [];
      uleb(o, n);
      o.push(t);
      return o;
    }),
  );
  const out = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  section(
    out,
    1,
    vec([
      [0x60, 1, I64, 1, I32],
      [0x60, 5, I32, I64, I64, I64, I64, 1, I32],
      [0x60, 1, I32, 1, I32],
      [0x60, 2, I64, I64, 1, I32],
    ]),
  );
  section(
    out,
    2,
    vec([
      [...str('e'), ...str('tlbfill'), 0, 0],
      [...str('e'), ...str('mulovf'), 0, 3],
      [
        ...str('e'),
        ...str('mem'),
        2,
        0,
        ...(() => {
          const o = [];
          // X86-WINE-WEBKIT: a Wine-mode memory can be smaller than the flat window (X86_WINE_L/H); the flat modules keep
          // their bytes
          uleb(o, Math.min(m.mem2 ? m.mem2.pages : 1e9, (WIN + WIN_SIZE) >> 16));
          return o;
        })(),
      ],
    ]),
  );
  section(out, 3, vec([[1], [2], [3]]));
  section(out, 7, vec([[...str('run'), 0, RUN]]));
  // X86-JIT-SEG: the code section goes straight into the final Uint8Array; it was copied byte by byte through JS
  // arrays four times (python3 start-up: 10 MB of code in 200 modules, ~0.6 s [Node]). Same bytes as before.
  const fb = flagsFuncBody(pcmp),
    tb = tlbFuncBody(),
    lens = [fb.length, locals.length + c.length, tb.length].map((n) => {
      const o = [];
      uleb(o, n);
      return o;
    }),
    parts = [[3], lens[0], fb, lens[1], locals, c, lens[2], tb];
  let codeLen = 0;
  for (const a of parts) codeLen += a.length;
  out.push(10);
  uleb(out, codeLen);
  const bytes = new Uint8Array(out.length + codeLen);
  let at = 0;
  for (const a of [out, ...parts]) {
    bytes.set(a, at);
    at += a.length;
  }
  const mod = new WebAssembly.Module(bytes);
  const inst = new WebAssembly.Instance(mod, {
    e: {
      mem: m.memory,
      tlbfill: m.shm ? (a) => m.shm.ops.acc(m, a) : (a) => tlbFill(m, a), // X86-BRIDGE-SHM: Wine mode has no TLB
      mulovf: (a, b) =>
        BigInt.asIntN(64, a) * BigInt.asIntN(64, b) !== BigInt.asIntN(64, BigInt.asIntN(64, a) * BigInt.asIntN(64, b))
          ? 1
          : 0,
    },
  });
  return { run: inst.exports.run, index, order: starts, size: bytes.length };
}

// TLB slow path: fill the entry for a guest address and return its linear address.
function tlbFill(m, a) {
  a = BigInt.asUintN(64, a);
  const l = lin(a),
    page = a >> 12n,
    e = TLB + Number(page & BigInt(TLB_N - 1)) * 16;
  m.dv.setBigUint64(e, page << 12n, true);
  m.dv.setBigInt64(e + 8, BigInt(WIN) - BASE, true);
  m.tlbMiss = (m.tlbMiss || 0) + 1;
  return l;
}
