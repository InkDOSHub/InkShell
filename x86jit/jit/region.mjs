// What: the JIT: compileRegion turns a set of hot blocks into one wasm function (loop + br_table dispatch, registers in locals).
// Next: core.mjs run() picks the regions and calls it; jit/ops.mjs says what it compiles; the table of contents is below.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.
//
// One wasm memory holds the CPU state, a software TLB and a flat guest window:
//   0..127  r0..r15 (i64)   128 rip   136 fk  144 fa  152 fb  160 fr  168 fc
//   4096..  TLB: 256 entries of {tag i64, addend i64}
//   65536.. guest window: linear = guest - BASE + WIN
// Flags are lazy: (fk kind, fa, fb, fr result, fc carry-in for inc/dec).

import {
  BASE,
  K_ADC,
  K_ADD,
  K_DEC,
  K_EXPL,
  K_INC,
  K_LOGIC,
  K_MUL,
  K_SAR,
  K_SBB,
  K_SHL,
  K_SHR,
  K_SUB,
  TLB,
  TLB_N,
  WIN,
  WIN_SIZE,
  XMM,
} from '../cpu/consts.mjs?v=3';
import { ENDS } from '../cpu/decode.mjs?v=12';
import { getIns } from '../cpu/interp.mjs?v=28';
import { lin } from '../cpu/machine.mjs?v=5';
import { flagsFuncBody, tlbFuncBody } from './helpers.mjs?v=3';
import { jitable, PCMPSTR, SIMD } from './ops.mjs?v=5';
import { ssexEmitter } from './ssex.mjs?v=2';
import { I32, I64, OP, section, sleb, str, uleb, vec } from './wasm.mjs?v=1';

// ---------------------------------------------------------------- JIT
// A region = all hot blocks in one wasm function: loop { br_table over block index }.
// Registers live in wasm locals; flags are lazy locals; a flag writer is emitted only if a later read can see it.
const LF = { fk: 17, fa: 18, fb: 19, fr: 20, fc: 21 }; // locals 1..16 = regs (param 0 = entry index)
const RL = (r) => 1 + r;

const LIVEX = !globalThis.process?.env?.NOLIVEX; // flag liveness across blocks of a region
const LOOPS = !globalThis.process?.env?.NOLOOPS; // direct wasm loops for self-looping block chains
const BLOCKC = !!globalThis.process?.env?.BLOCKC,
  BLOCKC_N = +(globalThis.process?.env?.BLOCKCN || 4); // block-local TLB page cache for bases used BLOCKC_N+ times
const ZX = !globalThis.process?.env?.NOZX;
const ZX_CLEAR = new Set([
  'push',
  'pop',
  'call',
  'ret',
  'callr',
  'jmpr',
  'syscall',
  'shl',
  'shr',
  'sar',
  'rol',
  'ror',
  'movs',
]);
const INLINE_MAX = +(globalThis.process?.env?.INLINE ?? 8); // max callee length for call inlining (0 = off)
const BUDGET = +(globalThis.process?.env?.BUDGET || 1 << 20);
const TLBINL = +(globalThis.process?.env?.TLBINL ?? 2); // 0: tlbf helper; 1: full inline check; 2: inline aligned hit + helper
const CACHE_SLOTS = new Set((globalThis.process?.env?.CSLOTS ?? '').split(',').filter(Boolean).map(Number)); // page cache kept in big regions too (rsp)
const FALL = !globalThis.process?.env?.NOFALL;
const SUPER = +(globalThis.process?.env?.SUPER ?? 0); // blocks continue past up to SUPER not-taken jccs (superblocks)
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
// compileRegion(m, starts, tlbMode, tlbCache): hot blocks -> one wasm module whose function runs them
// (loop + br_table dispatch, guest registers in wasm locals). Sections, in order (search "§N"):
//   §1 block list: leaf-call inlining
//   §2 locals and register access
//   §3 memory: addresses, TLB page cache, full TLB, read/write
//   §4 SSE via wasm SIMD
//   §5 lazy flags and conditions
//   §6 control flow: static and indirect jumps between blocks
//   §7 entry: load registers and flags
//   §8 flag liveness analysis
//   §9 dispatch loop
//   §10 per-instruction code (emitBlocks: one case per op)
//   §11 exit: store registers and flags
//   §12 locals, function body and module assembly
// It stays one function: the sections share its locals (N, depth, temps, TLB slots) through closures.
// X86-COMPILE-COST: a region with indirect jumps (ret, call/jmp through a register) has one more wasm block, D,
// between the exit block and the block list: each indirect jump stores its target in NRIP and branches to D, whose
// end holds the one binary search over the block starts (§6). It was emitted again at every indirect jump: 67% of
// the wasm bytes of python3 start-up. Without indirect jumps no D, and the code is as before.
const hasIndirect = (L) => L.some((I) => I.op === 'ret' || I.op === 'callr' || I.op === 'jmpr');
const slotOf = (o) => (o.base >= 0 && !o.seg ? o.base : 16); // TLB page-cache slot: fs/gs and absolute share 16
export function compileRegion(m, starts, tlbMode, tlbCache = true) {
  if (FALL) starts = [...starts].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)); // address order: a jump to the next block falls through
  // §1 a direct call to a short leaf (straight code ending in ret) is inlined: call pushes as usual, the callee's code
  // follows, and its ret checks the popped address against the call's return address (match: straight on)
  const leaf = (t) => {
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
  };
  const blocks = starts.map((s) => {
    const list = [];
    let rip = s,
      nj = 0;
    for (;;) {
      const I = getIns(m, rip);
      if (!jitable(I)) break;
      if (I.op === 'call' && INLINE_MAX && list.length < 48) {
        const L = leaf(I.target);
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
  const index = new Map(starts.map((s, i) => [s, i]));
  const N = blocks.length;
  if (tlbCache === 'auto') tlbCache = N <= 64; // the page cache keeps 34 locals live: a win in small loops, a loss in big regions
  let nextLocal = 22;
  const temps64 = [],
    temps32 = [];
  const localsDecl = []; // after fixed: i64 temps then i32 temps
  let u64 = 0,
    u32 = 0; // temps are reused per instruction
  const t64 = () => {
    if (u64 === temps64.length) temps64.push({ k: I64 });
    return temps64[u64++];
  };
  const t32 = () => {
    if (u32 === temps32.length) temps32.push({ k: I32 });
    return temps32[u32++];
  };
  const tempsV = [];
  const tv = (n = 0) => {
    while (tempsV.length <= n) tempsV.push({ k: 0x7b });
    return tempsV[n];
  };
  // §2 fixed locals: 0 param idx(i32); 1..16 regs i64; 17 fk i32; 18-20 fa fb fr i64; 21 fc i64; then temps
  const c = [];
  const pending = []; // patch temp local indices after allocation
  const g = (l) => {
    c.push(OP.lget);
    if (typeof l === 'object') {
      pending.push([c.length, l]);
      c.push(0);
    } else uleb(c, l);
  };
  const s = (l) => {
    c.push(OP.lset);
    if (typeof l === 'object') {
      pending.push([c.length, l]);
      c.push(0);
    } else uleb(c, l);
  };
  const i64 = (v) => {
    c.push(OP.i64c);
    sleb(c, BigInt.asIntN(64, BigInt(v)));
  };
  const i32 = (v) => {
    c.push(OP.i32c);
    sleb(c, v);
  };
  const ld = (w) =>
    c.push(
      w === 8 ? OP.i64load : w === 4 ? OP.i64load32u : w === 2 ? OP.i64load16u : OP.i64load8u,
      w === 8 ? 3 : w === 4 ? 2 : w === 2 ? 1 : 0,
    );
  const st = (w) =>
    c.push(
      w === 8 ? OP.i64store : w === 4 ? OP.i64store32 : w === 2 ? OP.i64store16 : OP.i64store8,
      w === 8 ? 3 : w === 4 ? 2 : w === 2 ? 1 : 0,
    );
  let depth = 0; // extra nesting inside a block's code
  const FLAGFN = 2; // function index of flags(); imports: 0 tlbfill, 1 mulovf
  const RUN = 3,
    TLBF = 4;

  // §3 push guest address of memory operand (i64)
  const addr = (o, noSeg) => {
    const segAdd = (o) => {
      if (!o.seg || noSeg) return; // lea: an effective address has no segment base
      // X86-JIT-SEG: + fs/gs base, read from q[22]/q[23] in memory (only arch_prctl changes it; a syscall ends the region)
      i32(0);
      c.push(OP.i64load, 3);
      uleb(c, o.seg * 8);
      c.push(OP.i64add);
    };
    if (o.abs || o.base < 0) {
      i64(o.disp);
      if (o.base < 0 && o.idx < 0) {
        if (o.a32) {
          i64(0xffffffff);
          c.push(OP.i64and);
        }
        return segAdd(o);
      }
    } else {
      g(RL(o.base));
      if (o.disp) {
        i64(o.disp);
        c.push(OP.i64add);
      }
    }
    if (o.idx >= 0) {
      g(RL(o.idx));
      if (o.sc > 1) {
        i64(o.sc);
        c.push(OP.i64mul);
      }
      c.push(OP.i64add);
    }
    if (o.abs && o.base >= 0) throw new Error('bad operand');
    if (o.a32) {
      i64(0xffffffff);
      c.push(OP.i64and);
    } // 67 prefix: 32-bit effective address
    segAdd(o);
  };
  // push linear i32 address for guest address on stack; offset immediate returned for the access
  // TLB page cache (spec 4.4): per base register a recently translated page (PG) and its addend (AD), checked at
  // run time with one subtract + compare, so writes to the register need no invalidation. Locals 22..55.
  const PG = (sl) => 22 + 2 * sl,
    AD = (sl) => 23 + 2 * sl;
  const linear = (w, slot, acc = null) => {
    if (tlbMode && (tlbCache || CACHE_SLOTS.has(slot) || blockSlots.has(slot))) {
      const A = t64(),
        L = t32();
      s(A);
      g(A);
      g(PG(slot));
      c.push(OP.i64sub);
      i64(4097 - w);
      c.push(OP.i64ltu, OP.if, I32);
      g(A);
      g(AD(slot));
      c.push(OP.i64add, OP.wrap);
      c.push(OP.else);
      g(A);
      fullTlb(w);
      s(L);
      g(L);
      c.push(OP.extu);
      g(A);
      c.push(OP.i64sub);
      s(AD(slot));
      g(A);
      i64(~0xfff);
      c.push(OP.i64and);
      s(PG(slot));
      g(L);
      c.push(OP.end);
      return 0;
    }
    if (!tlbMode && m.mem2) return wineLinear({ m, c, g, s, i64, i32, t64, st, simd }, w, acc);
    if (!tlbMode) {
      const t = t64();
      i64(BASE);
      c.push(OP.i64sub);
      s(t);
      g(t);
      i64(WIN_SIZE - 16);
      c.push(OP.i64geu, OP.if, 0x40, OP.unreachable, OP.end);
      g(t);
      c.push(OP.wrap);
      return WIN;
    }
    fullTlb(w);
    return 0;
  };
  // TLB entry = { tag: page base address, addend }. Fast path (one compare): the address masked with ~0xfff | (w-1)
  // equals the tag, i.e. same page and aligned. Else: same page and not crossing it; else the JS slow path.
  const fullTlbHit = (w) => {
    // inline aligned hit, helper for the rest
    const A = t64(),
      E = t32();
    s(A);
    g(A);
    i64(12);
    c.push(OP.i64shru);
    i64(TLB_N - 1);
    c.push(OP.i64and, OP.wrap);
    i32(4);
    c.push(OP.i32shl);
    s(E);
    g(A);
    i64(~0xfff | (w - 1));
    c.push(OP.i64and);
    g(E);
    c.push(OP.i64load, 3);
    uleb(c, TLB);
    c.push(OP.i64eq, OP.if, I32);
    g(A);
    g(E);
    c.push(OP.i64load, 3);
    uleb(c, TLB + 8);
    c.push(OP.i64add, OP.wrap);
    c.push(OP.else);
    g(A);
    i64(~0xfff | (w - 1));
    c.push(OP.call, TLBF);
    c.push(OP.end);
  };
  const fullTlb = (w) => {
    if (TLBINL === 0) {
      i64(~0xfff | (w - 1));
      c.push(OP.call, TLBF);
      return;
    } // shared helper: smaller code
    if (TLBINL === 2) return fullTlbHit(w);
    const A = t64(),
      E = t32(),
      T = t64();
    s(A);
    g(A);
    i64(12);
    c.push(OP.i64shru);
    i64(TLB_N - 1);
    c.push(OP.i64and, OP.wrap);
    i32(4);
    c.push(OP.i32shl);
    s(E);
    g(E);
    c.push(OP.i64load, 3);
    uleb(c, TLB);
    s(T);
    g(A);
    i64(w <= 8 ? ~0xfff | (w - 1) : ~0xfff);
    c.push(OP.i64and);
    g(T);
    c.push(OP.i64eq);
    if (w > 8) {
      g(A);
      i64(0xfff);
      c.push(OP.i64and);
      i64(4096 - w);
      c.push(OP.i64leu, OP.i32and);
    }
    c.push(OP.if, I32);
    g(A);
    g(E);
    c.push(OP.i64load, 3);
    uleb(c, TLB + 8);
    c.push(OP.i64add, OP.wrap);
    c.push(OP.else);
    if (w > 1 && w <= 8) {
      // unaligned: still fast when it stays inside the page
      g(A);
      i64(~0xfff);
      c.push(OP.i64and);
      g(T);
      c.push(OP.i64eq);
      g(A);
      i64(0xfff);
      c.push(OP.i64and);
      i64(4096 - w);
      c.push(OP.i64leu, OP.i32and);
      c.push(OP.if, I32);
      g(A);
      g(E);
      c.push(OP.i64load, 3);
      uleb(c, TLB + 8);
      c.push(OP.i64add, OP.wrap);
      c.push(OP.else);
      g(A);
      c.push(OP.call, 0);
      c.push(OP.end);
    } else {
      g(A);
      c.push(OP.call, 0);
    }
    c.push(OP.end);
  };
  const memOp = (o, w, kind, valLocal) => {
    // kind 'ld' pushes value; 'st' stores valLocal
    addr(o);
    const off = linear(w, slotOf(o), kind === 'ld' ? null : { st: true, val: valLocal });
    if (kind === 'ld') {
      ld(w);
      uleb(c, off);
    } else {
      g(valLocal);
      st(w);
      uleb(c, off);
    }
  };
  const read = (o, w) => {
    // push i64 value
    if (o.k === 'i') {
      i64(BigInt.asUintN(w * 8, o.v));
      return;
    }
    if (o.k === 'r') {
      g(RL(o.r));
      if (o.hi) {
        i64(8);
        c.push(OP.i64shru);
      }
      if (w === 1 || o.hi) {
        i64(0xff);
        c.push(OP.i64and);
      } else if (w === 4) {
        if (!(ZX && zx.has(o.r))) {
          i64(0xffffffff);
          c.push(OP.i64and);
        }
      } else if (w === 2) {
        i64(0xffff);
        c.push(OP.i64and);
      }
      return;
    }
    memOp(o, w, 'ld');
  };
  const write = (o, w, vl, zext = false) => {
    // vl = local holding value; zext: value already zero-extended from 32 bits
    if (o.k === 'r') {
      if (w === 8) {
        g(vl);
        s(RL(o.r));
        zx.delete(o.r);
      } else if (w === 4) {
        g(vl);
        if (!(ZX && zext)) {
          i64(0xffffffff);
          c.push(OP.i64and);
        }
        s(RL(o.r));
        zx.add(o.r);
      } else if (w === 2) {
        g(RL(o.r));
        i64(~0xffff);
        c.push(OP.i64and);
        g(vl);
        i64(0xffff);
        c.push(OP.i64and, OP.i64or);
        s(RL(o.r));
      } else {
        const sh = o.hi ? 8 : 0;
        g(RL(o.r));
        i64(~(0xff << sh));
        c.push(OP.i64and);
        g(vl);
        i64(0xff);
        c.push(OP.i64and);
        if (sh) {
          i64(8);
          c.push(OP.i64shl);
        }
        c.push(OP.i64or);
        s(RL(o.r));
      }
      return;
    }
    memOp(o, w, 'st', vl);
  };
  const simd = (opc) => {
    // §4
    c.push(0xfd);
    uleb(c, opc);
  };
  const vzero = () => {
    simd(0x0c);
    for (let i = 0; i < 16; i++) c.push(0);
  };
  const vload = (o) => {
    if (o.k === 'x') {
      i32(0);
      simd(0);
      c.push(4);
      uleb(c, XMM + o.r * 16);
    } else {
      addr(o);
      const off = linear(16, slotOf(o));
      simd(0);
      c.push(0);
      uleb(c, off);
    }
  };
  const vstore = (o) => {
    // value on the stack; store needs the address first, so park it in a v128 temp
    const t = tv();
    s(t);
    if (o.k === 'x') {
      i32(0);
      g(t);
      simd(0x0b);
      c.push(4);
      uleb(c, XMM + o.r * 16);
    } else {
      addr(o);
      const off = linear(16, slotOf(o), { st: true, v: true, val: t });
      g(t);
      simd(0x0b);
      c.push(0);
      uleb(c, off);
    }
  };
  const mask = (w) => {
    // §5
    if (w < 8) {
      i64(w === 4 ? 0xffffffff : w === 2 ? 0xffff : 0xff);
      c.push(OP.i64and);
    }
  };
  const setLazy = (kind, w, fa, fb, fr) => {
    i32(kind * 16 + w);
    s(LF.fk);
    fa();
    s(LF.fa);
    fb();
    s(LF.fb);
    fr();
    s(LF.fr);
  };
  const carryIn = (known) => {
    // CF of the current flag state as i64 0/1
    if (known && known.w >= 4 && known.kind === K_SUB) {
      g(LF.fa);
      g(LF.fb);
      if (known.w !== 8) {
        i64(0xffffffff);
        c.push(OP.i64and);
      }
      c.push(OP.i64ltu, OP.extu);
    } else {
      flagsNow();
      i32(1);
      c.push(OP.i32and, OP.extu);
    }
  };
  let curSlot = null;
  const flagsNow = () => {
    if (curSlot) curSlot.flagCalls++;
    g(LF.fk);
    g(LF.fa);
    g(LF.fb);
    g(LF.fr);
    g(LF.fc);
    c.push(OP.call, FLAGFN);
  };
  // condition (i32) from flags; static fast path when the writer kind is known in this block
  const condExpr = (cc, known) => {
    const base = cc >> 1,
      neg = cc & 1;
    if (known && known.w < 4 && known.kind === K_SUB && [1, 2, 3, 6, 7].includes(base)) {
      // 8/16-bit: fa, fb are zero-extended
      const tbl = { 1: ['ltu', 'geu'], 2: ['eq', 'ne'], 3: ['leu', 'gtu'], 6: ['lts', 'ges'], 7: ['les', 'gts'] }[base][
        neg
      ];
      if (base < 6) {
        g(LF.fa);
        g(LF.fb);
        c.push(OP['i64' + tbl]);
        return;
      }
      const sx = known.w === 1 ? 0xc0 : 0xc1; // i32.extend8_s / extend16_s
      g(LF.fa);
      c.push(OP.wrap, sx);
      g(LF.fb);
      c.push(OP.wrap, sx);
      c.push(OP['i32' + tbl]);
      return;
    }
    if (known && base === 4 && [K_ADD, K_SUB, K_LOGIC, K_INC, K_DEC].includes(known.kind)) {
      // SF = top bit of the (masked) result
      g(LF.fr);
      i64(known.w * 8 - 1);
      c.push(OP.i64shru);
      i64(1);
      c.push(OP.i64and, OP.wrap);
      if (neg) c.push(OP.i32eqz);
      return;
    }
    if (known && known.w < 4 && base === 2 && [K_ADD, K_SUB, K_LOGIC, K_INC, K_DEC].includes(known.kind)) {
      g(LF.fr);
      c.push(OP.i64eqz);
      if (neg) c.push(OP.i32eqz);
      return;
    }
    if (known && known.w >= 4 && known.kind === K_SUB && [1, 2, 3, 6, 7].includes(base)) {
      const w32 = known.w !== 8;
      g(LF.fa);
      if (w32) c.push(OP.wrap);
      g(LF.fb);
      if (w32) c.push(OP.wrap);
      const tbl = { 1: ['ltu', 'geu'], 2: ['eq', 'ne'], 3: ['leu', 'gtu'], 6: ['lts', 'ges'], 7: ['les', 'gts'] }[base][
        neg
      ];
      c.push(OP[(w32 ? 'i32' : 'i64') + tbl]);
      return;
    }
    if (known && known.w >= 4 && known.kind !== K_EXPL && base === 2) {
      g(LF.fr);
      if (known.w !== 8) c.push(OP.wrap);
      c.push(known.w !== 8 ? OP.i32eqz : OP.i64eqz);
      if (neg) c.push(OP.i32eqz);
      return;
    }
    const f = t32();
    if (known && known.direct) {
      // X86-V2-JIT: fr holds the flag bits (K_EXPL), as flags() would return them; set by pcmpXstrX only
      g(LF.fr);
      c.push(OP.wrap);
    } else flagsNow();
    s(f);
    const bit = (n) => {
      g(f);
      i32(n);
      c.push(OP.i32shru);
      i32(1);
      c.push(OP.i32and);
    };
    if (base === 0) bit(11);
    else if (base === 1) bit(0);
    else if (base === 2) bit(6);
    else if (base === 3) {
      bit(0);
      bit(6);
      c.push(OP.i32or);
    } else if (base === 4) bit(7);
    else if (base === 5) bit(2);
    else if (base === 6) {
      bit(7);
      bit(11);
      c.push(OP.i32xor);
    } else {
      bit(6);
      bit(7);
      bit(11);
      c.push(OP.i32xor, OP.i32or);
    }
    if (neg) c.push(OP.i32eqz);
  };
  const DX = blocks.some(hasIndirect) ? 1 : 0; // 1: block D (X86-COMPILE-COST, above hasIndirect)
  const depthL = (k) => N - 1 - k + 1 + DX + depth; // §6 branch depth to the dispatch loop from block k
  const depthX = (k) => N - 1 - k + DX + depth; // branch depth to the exit block
  const NRIP = t64(),
    REASON = t32(),
    BUD = t32();
  const base64 = u64,
    base32 = u32;
  let loopTarget = null,
    loopAt = 0,
    chainNext = null,
    blockSlots = new Set();
  let zx = new Set(); // registers whose upper 32 bits are known zero at this point of the block
  const findChain = (k) => {
    if (!LOOPS) return null;
    const seq = [k];
    for (;;) {
      const L = blocks[seq[seq.length - 1]],
        I = L[L.length - 1];
      if (!I) return null;
      const fall = I.inlRet !== undefined ? I.inlRet : I.next;
      if ((I.op === 'jcc' || I.op === 'jmp') && I.target === starts[k]) return seq;
      if (I.inlRet !== undefined && I.inlRet === starts[k]) return seq;
      if ((I.op !== 'jcc' && I.inlRet === undefined) || seq.length >= 3) return null;
      const nx = index.get(fall);
      if (nx === undefined || seq.includes(nx)) return null;
      seq.push(nx);
    }
  };
  const goStatic = (k, target, last = false) => {
    if (loopTarget !== null && target === loopTarget) {
      // back edge: count the budget here too, then br to the loop
      g(BUD);
      i32(1);
      c.push(OP.i32sub);
      s(BUD);
      g(BUD);
      c.push(OP.i32eqz, OP.if, 0x40);
      depth++;
      i64(target);
      s(NRIP);
      i32(0);
      s(REASON);
      c.push(OP.br);
      uleb(c, depthX(k));
      depth--;
      c.push(OP.end);
      c.push(OP.br);
      uleb(c, depth - loopAt);
      return;
    }
    if (last && chainNext !== null && target === chainNext) return; // next block of the loop chain follows inline
    if (last && FALL && depth === 0 && k + 1 < N && starts[k + 1] === target) return; // next block's code follows
    if (index.has(target)) {
      i32(index.get(target));
      s(0);
      c.push(OP.br);
      uleb(c, depthL(k));
    } else {
      i64(target);
      s(NRIP);
      i32(0);
      s(REASON);
      c.push(OP.br);
      uleb(c, depthX(k));
    }
  };
  const goDynamic = (k, tl) => {
    // indirect target: NRIP = target, to block D: a binary search over the sorted block starts, else leave the region
    if (!DX) throw new Error('indirect jump without block D');
    g(tl);
    s(NRIP);
    c.push(OP.br);
    uleb(c, depthX(k) - 1);
  };
  const emitDynamic = () => {
    // the end of block D (after the last guest block): depth 0 is the exit block, 1 the dispatch loop
    const tl = NRIP,
      sorted = [...index].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
    const tree = (lo, hi) => {
      // entries [lo, hi)
      if (hi - lo <= 3) {
        for (let e = lo; e < hi; e++) {
          g(tl);
          i64(sorted[e][0]);
          c.push(OP.i64eq, OP.if, 0x40);
          depth++;
          i32(sorted[e][1]);
          s(0);
          c.push(OP.br);
          uleb(c, 1 + depth);
          depth--;
          c.push(OP.end);
        }
        return;
      }
      const mid = (lo + hi) >> 1;
      g(tl);
      i64(sorted[mid][0]);
      c.push(OP.i64ltu, OP.if, 0x40);
      depth++;
      tree(lo, mid);
      c.push(OP.else);
      tree(mid, hi);
      depth--;
      c.push(OP.end);
    };
    tree(0, sorted.length);
    i32(0); // not a block start: leave with NRIP = the target
    s(REASON);
    c.push(OP.br, 0); // to the exit block (its end follows)
  };

  // §7 prologue: load regs and flags
  const emitEntry = () => {
    for (let r = 0; r < 16; r++) {
      i32(0);
      c.push(OP.i64load, 3);
      uleb(c, r * 8);
      s(RL(r));
    }
    i32(0);
    c.push(OP.i64load, 3);
    uleb(c, 136);
    c.push(OP.wrap);
    s(LF.fk);
    for (const [l, off] of [
      [LF.fa, 144],
      [LF.fb, 152],
      [LF.fr, 160],
      [LF.fc, 168],
    ]) {
      i32(0);
      c.push(OP.i64load, 3);
      uleb(c, off);
      s(l);
    }
    for (let sl = 0; sl < 17; sl++) {
      i64(1n << 63n);
      s(PG(sl));
    }
    i32(BUDGET);
    s(BUD);
    c.push(OP.loop, 0x40, OP.block, 0x40);
    if (DX) c.push(OP.block, 0x40); // block D
    for (let k = 0; k < N; k++) c.push(OP.block, 0x40);
  };
  emitEntry(); // load regs and flags
  // §8 flag liveness: which writers must set the lazy state, and whether an inc/dec needs carry-in. Live-out of a block
  // is the union of the live-in of its successors in this region (fixpoint); anything else counts as all live.
  const analyze = (list, outAll, outCf) => {
    const need = new Array(list.length).fill(false),
      needCf = new Array(list.length).fill(false);
    let liveAll = outAll,
      liveCf = outCf;
    for (let i = list.length - 1; i >= 0; i--) {
      const I = list[i],
        op = I.op;
      const condShift = ['shl', 'shr', 'sar'].includes(op) && (I.s.k !== 'i' || !(I.s.v & (I.w === 8 ? 63n : 31n)));
      if (op === 'jcc' || op === 'syscall' || op === 'cmov' || op === 'setcc') {
        liveAll = true;
        liveCf = true;
      } else if (op === 'rol' || op === 'ror') {
        need[i] = liveAll || liveCf;
        if (need[i]) {
          liveAll = true;
          liveCf = true;
        }
      } // keep SF ZF PF AF
      else if (op === 'bsf' || op === 'bt') {
        need[i] = true;
        liveAll = true;
        liveCf = true;
      } else if (condShift) {
        need[i] = true;
        liveAll = true;
        liveCf = true;
      } // count may be 0: flags unchanged, so the old state must be there
      else if (op === 'adc' || op === 'sbb') {
        need[i] = liveAll || liveCf;
        needCf[i] = true;
        liveAll = false;
        liveCf = true;
      } else if (
        [
          'add',
          'sub',
          'cmp',
          'and',
          'or',
          'xor',
          'test',
          'neg',
          'shl',
          'shr',
          'sar',
          'imul2',
          'imul3',
          'mul1',
          'imul1',
          'shld',
          'shrd',
        ].includes(op)
      ) {
        need[i] = liveAll || liveCf;
        liveAll = false;
        liveCf = false;
      } else if (op === 'ssex' && PCMPSTR.has(I.sop)) {
        // X86-V2-JIT: pcmpXstrX write CF ZF SF OF and clear AF PF (pshufb, the other ssex op compiled, writes none)
        need[i] = liveAll || liveCf;
        liveAll = false;
        liveCf = false;
      } else if (op === 'inc' || op === 'dec') {
        need[i] = liveAll || liveCf;
        needCf[i] = need[i];
        liveAll = false; /* liveCf unchanged */
        if (need[i]) liveCf = true;
      }
    }
    return { need, needCf, inAll: liveAll, inCf: liveCf };
  };
  const succ = blocks.map((list) => {
    const I = list[list.length - 1];
    if (!I) return null;
    const t =
      I.op === 'jcc'
        ? [I.target, I.next]
        : I.op === 'jmp' || I.op === 'call'
          ? [I.target]
          : ENDS.has(I.op)
            ? null
            : [I.next];
    return t && t.every((x) => index.has(x)) ? t.map((x) => index.get(x)) : null;
  });
  let live = blocks.map(() => ({ inAll: false, inCf: false }));
  for (let changed = true; changed; ) {
    // monotone (live sets only grow), so this ends within 2N rounds
    changed = false;
    live = blocks.map((list, k) => {
      let oa = !LIVEX || !succ[k],
        oc = oa;
      if (!oa)
        for (const j of succ[k]) {
          oa ||= live[j].inAll;
          oc ||= live[j].inCf;
        }
      const r = analyze(list, oa, oc);
      if (r.inAll !== live[k].inAll || r.inCf !== live[k].inCf) changed = true;
      return r;
    });
  }
  // §9 budget: leave the region every BUDGET dispatches, so the engine can swap in optimized code (V8 has no OSR in wasm);
  // reason 2 = NRIP holds the block index, the driver maps it back to the address
  const emitDispatch = () => {
    g(BUD);
    i32(1);
    c.push(OP.i32sub);
    s(BUD);
    g(BUD);
    c.push(OP.i32eqz, OP.if, 0x40);
    g(0);
    c.push(OP.extu);
    s(NRIP);
    i32(2);
    s(REASON);
    c.push(OP.br);
    uleb(c, N + 1 + DX);
    c.push(OP.end);
    g(0);
    c.push(OP.br_table);
    uleb(c, N);
    for (let k = 0; k < N; k++) uleb(c, k);
    uleb(c, N + DX);
  };
  emitDispatch(); // budget check, then br_table on the block index
  const emitBlocks = () => {
    // §10
    for (let k = 0; k < N; k++) {
      c.push(OP.end);
      const emitBlock = (j) => {
        const list = blocks[j];
        zx = new Set();
        const { need, needCf } = live[j];
        if (tlbMode && !tlbCache && BLOCKC) {
          // block-local page cache for base registers used 2+ times in this block
          const n = new Map();
          for (const I of list)
            for (const o of [I.d, I.s, I.s2])
              if (o && o.k === 'm' && I.op !== 'lea' && !o.abs) {
                const sl = o.base >= 0 ? o.base : 16;
                n.set(sl, (n.get(sl) || 0) + 1);
              }
          if (['push', 'pop', 'call', 'ret'].some((x) => list.some((I) => I.op === x)))
            n.set(4, (n.get(4) || 0) + list.filter((I) => ['push', 'pop', 'call', 'ret'].includes(I.op)).length);
          blockSlots = new Set([...n].filter(([, c]) => c >= BLOCKC_N).map(([sl]) => sl));
          for (const sl of blockSlots) {
            i64(1n << 63n);
            s(PG(sl));
          }
        } else blockSlots = new Set();
        if (countJit) {
          i32(0);
          i32(0);
          c.push(OP.i64load, 3);
          uleb(c, JCOUNT);
          i64(list.length);
          c.push(OP.i64add, OP.i64store, 3);
          uleb(c, JCOUNT);
        } // instructions run by the JIT
        if (m.jitProf && m.jitProf.slots.length < PROF_N) {
          // profiling: entry counter per block at PROF_AT
          const slot = m.jitProf.slots.length;
          m.jitProf.slots.push({ rip: starts[j], list, flagCalls: 0 });
          curSlot = m.jitProf.slots[slot];
          i32(0);
          i32(0);
          c.push(OP.i64load, 3);
          uleb(c, PROF_AT + slot * 8);
          i64(1);
          c.push(OP.i64add, OP.i64store, 3);
          uleb(c, PROF_AT + slot * 8);
        } else curSlot = null;
        let known = null; // writer kind known statically in this block
        const emitOps2 = (I, w, i) => {
          switch (I.op) {
            case 'nop':
              break;
            case 'add':
            case 'sub':
            case 'cmp':
            case 'and':
            case 'or':
            case 'xor':
            case 'test': {
              const a = t64(),
                b = t64(),
                r = t64();
              read(I.d, w);
              s(a);
              read(I.s, w);
              s(b);
              g(a);
              g(b);
              c.push(
                OP[
                  {
                    add: 'i64add',
                    sub: 'i64sub',
                    cmp: 'i64sub',
                    and: 'i64and',
                    or: 'i64or',
                    xor: 'i64xor',
                    test: 'i64and',
                  }[I.op]
                ],
              );
              if (w !== 4 || !ZX) mask(w); // 32-bit: write() masks, the flag code ignores the upper half
              s(r);
              const kind = I.op === 'add' ? K_ADD : I.op === 'sub' || I.op === 'cmp' ? K_SUB : K_LOGIC;
              if (need[i]) {
                i32(kind * 16 + w);
                s(LF.fk);
                g(a);
                s(LF.fa);
                g(b);
                s(LF.fb);
                g(r);
                s(LF.fr);
                known = { kind, w };
              }
              if (I.op !== 'cmp' && I.op !== 'test') write(I.d, w, r);
              break;
            }
            default:
              emitOps3(I, w, i);
          }
        };
        const emitOps3 = (I, w, i) => {
          switch (I.op) {
            case 'inc':
            case 'dec': {
              const a = t64(),
                r = t64();
              if (needCf[i]) {
                carryIn(known);
                s(LF.fc);
              }
              read(I.d, w);
              s(a);
              g(a);
              i64(1);
              c.push(I.op === 'inc' ? OP.i64add : OP.i64sub);
              mask(w);
              s(r);
              if (need[i]) {
                const kind = I.op === 'inc' ? K_INC : K_DEC;
                i32(kind * 16 + w);
                s(LF.fk);
                g(a);
                s(LF.fa);
                i64(1);
                s(LF.fb);
                g(r);
                s(LF.fr);
                known = { kind, w };
              }
              write(I.d, w, r);
              break;
            }
            case 'push': {
              const v = t64();
              if (I.s.k === 'r') g(RL(I.s.r));
              else read(I.s, 8); // X86-JIT-MOVSMUL: push imm (sign-extended) / push mem (read before rsp moves)
              s(v);
              g(RL(4));
              i64(8);
              c.push(OP.i64sub);
              s(RL(4));
              memOp({ k: 'm', base: 4, idx: -1, sc: 1, disp: 0n }, 8, 'st', v);
              break;
            }
            case 'pop': {
              const v = t64();
              memOp({ k: 'm', base: 4, idx: -1, sc: 1, disp: 0n }, 8, 'ld');
              s(v);
              g(RL(4));
              i64(8);
              c.push(OP.i64add);
              s(RL(4));
              g(v);
              s(RL(I.d.r));
              break;
            }
            case 'jcc':
              condExpr(I.cc, known);
              c.push(OP.if, 0x40);
              depth++;
              goStatic(k, I.target);
              depth--;
              c.push(OP.end);
              if (i === list.length - 1) goStatic(k, I.next, true); // else fall through into the rest of the superblock
              break;
            case 'jmp':
              goStatic(k, I.target, true);
              break;
            case 'call': {
              const v = t64();
              i64(I.next);
              s(v);
              g(RL(4));
              i64(8);
              c.push(OP.i64sub);
              s(RL(4));
              memOp({ k: 'm', base: 4, idx: -1, sc: 1, disp: 0n }, 8, 'st', v);
              if (!I.inl) goStatic(k, I.target);
              break;
            }
            default:
              emitOps4(I, w, i);
          }
        };
        const emitOps4 = (I, w, i) => {
          switch (I.op) {
            case 'ret': {
              const v = t64();
              memOp({ k: 'm', base: 4, idx: -1, sc: 1, disp: 0n }, 8, 'ld');
              s(v);
              g(RL(4));
              i64(8);
              c.push(OP.i64add);
              s(RL(4));
              if (I.inlRet !== undefined) {
                g(v);
                i64(I.inlRet);
                c.push(OP.i64ne, OP.if, 0x40);
                depth++;
                goDynamic(k, v);
                depth--;
                c.push(OP.end);
                goStatic(k, I.inlRet, true);
              } else goDynamic(k, v);
              break;
            }
            case 'syscall':
              i64(I.next);
              s(NRIP);
              i32(1);
              s(REASON);
              c.push(OP.br);
              uleb(c, depthX(k));
              break;
            case 'movzx':
            case 'movsx': {
              const v = t64();
              read(I.s, I.sw);
              if (I.op === 'movsx') c.push(I.sw === 1 ? OP.ext8s : I.sw === 2 ? OP.ext16s : OP.ext32s);
              s(v);
              write(I.d, w, v, I.op === 'movzx');
              break;
            }
            case 'neg':
            case 'not': {
              const a = t64(),
                r = t64();
              read(I.d, w);
              s(a);
              if (I.op === 'neg') {
                i64(0);
                g(a);
                c.push(OP.i64sub);
              } else {
                g(a);
                i64(-1);
                c.push(OP.i64xor);
              }
              mask(w);
              s(r);
              if (I.op === 'neg' && need[i]) {
                setLazy(
                  K_SUB,
                  w,
                  () => i64(0),
                  () => g(a),
                  () => g(r),
                );
                known = { kind: K_SUB, w };
              }
              write(I.d, w, r);
              break;
            }
            default:
              emitOps5(I, w, i);
          }
        };
        const emitOps5 = (I, w, i) => {
          switch (I.op) {
            case 'adc':
            case 'sbb': {
              const a = t64(),
                b = t64(),
                r = t64(),
                ci = t64();
              carryIn(known);
              s(ci);
              read(I.d, w);
              s(a);
              read(I.s, w);
              s(b);
              g(a);
              g(b);
              c.push(I.op === 'adc' ? OP.i64add : OP.i64sub);
              g(ci);
              c.push(I.op === 'adc' ? OP.i64add : OP.i64sub);
              mask(w);
              s(r);
              if (need[i]) {
                setLazy(
                  I.op === 'adc' ? K_ADC : K_SBB,
                  w,
                  () => g(a),
                  () => g(b),
                  () => g(r),
                );
                g(ci);
                s(LF.fc);
                known = { kind: K_EXPL, w };
              }
              write(I.d, w, r);
              break;
            }
            default:
              emitOps6(I, w, i);
          }
        };
        const emitOps6 = (I, w, i) => {
          switch (I.op) {
            case 'shl':
            case 'shr':
            case 'sar': {
              const a = t64(),
                cn = t64(),
                r = t64(),
                cm = w === 8 ? 63n : 31n;
              if (I.s.k === 'i' && !(I.s.v & cm)) {
                if (w === 4 && I.d.k === 'r') {
                  g(RL(I.d.r));
                  i64(0xffffffff);
                  c.push(OP.i64and);
                  s(RL(I.d.r));
                }
                break;
              }
              read(I.d, w);
              s(a);
              if (I.s.k === 'i') i64(I.s.v & cm);
              else {
                g(RL(1));
                i64(cm);
                c.push(OP.i64and);
              }
              s(cn);
              if (I.op === 'sar' && w < 8) {
                g(a);
                c.push(w === 4 ? OP.ext32s : OP.ext16s);
              } else g(a);
              g(cn);
              c.push(I.op === 'shl' ? OP.i64shl : I.op === 'shr' ? OP.i64shru : OP.i64shrs);
              mask(w);
              s(r);
              const kind = I.op === 'shl' ? K_SHL : I.op === 'shr' ? K_SHR : K_SAR;
              if (need[i]) {
                if (I.s.k === 'i')
                  setLazy(
                    kind,
                    w,
                    () => g(a),
                    () => g(cn),
                    () => g(r),
                  );
                else {
                  // count 0 keeps the old flag state
                  const nz = () => {
                    g(cn);
                    c.push(OP.i64eqz, OP.i32eqz);
                  };
                  i32(kind * 16 + w);
                  g(LF.fk);
                  nz();
                  c.push(OP.select);
                  s(LF.fk);
                  for (const [l, v] of [
                    [LF.fa, a],
                    [LF.fb, cn],
                    [LF.fr, r],
                  ]) {
                    g(v);
                    g(l);
                    nz();
                    c.push(OP.select);
                    s(l);
                  }
                }
                known = I.s.k === 'i' ? { kind, w } : null;
              }
              write(I.d, w, r);
              break;
            }
            default:
              emitOps7(I, w, i);
          }
        };
        const emitOps7 = (I, w, i) => {
          switch (I.op) {
            case 'rol':
            case 'ror': {
              const a = t64(),
                cn = t64(),
                r = t64(),
                f = t32(),
                cm = w === 8 ? 63n : 31n,
                B = w * 8;
              if (I.s.k === 'i' && !(I.s.v & cm)) {
                if (w === 4 && I.d.k === 'r') {
                  g(RL(I.d.r));
                  i64(0xffffffff);
                  c.push(OP.i64and);
                  s(RL(I.d.r));
                }
                break;
              }
              read(I.d, w);
              s(a);
              if (I.s.k === 'i') i64(I.s.v & cm);
              else {
                g(RL(1));
                i64(cm);
                c.push(OP.i64and);
              }
              s(cn);
              if (w === 8) {
                g(a);
                g(cn);
                c.push(I.op === 'rol' ? OP.i64rotl : OP.i64rotr);
              } else {
                g(a);
                c.push(OP.wrap);
                g(cn);
                c.push(OP.wrap, I.op === 'rol' ? OP.i32rotl : OP.i32rotr, OP.extu);
              }
              s(r);
              if (need[i]) {
                // CF/OF from the result; the other flags keep their value; count 0 changes nothing
                const bitAt = (n) => {
                  g(r);
                  i64(n);
                  c.push(OP.i64shru);
                  i64(1);
                  c.push(OP.i64and, OP.wrap);
                };
                if (I.op === 'rol') {
                  bitAt(0);
                  bitAt(0);
                  bitAt(B - 1);
                  c.push(OP.i32xor);
                } else {
                  bitAt(B - 1);
                  bitAt(B - 1);
                  bitAt(B - 2);
                  c.push(OP.i32xor);
                }
                i32(11);
                c.push(OP.i32shl, OP.i32or);
                s(f);
                flagsNow();
                i32(~0x801);
                c.push(OP.i32and);
                g(f);
                c.push(OP.i32or);
                s(f);
                const nz = () => {
                  g(cn);
                  c.push(OP.i64eqz, OP.i32eqz);
                };
                i32(K_EXPL * 16 + 8);
                g(LF.fk);
                nz();
                c.push(OP.select);
                s(LF.fk);
                g(f);
                c.push(OP.extu);
                g(LF.fr);
                nz();
                c.push(OP.select);
                s(LF.fr);
                known = null;
              }
              write(I.d, w, r);
              break;
            }
            default:
              emitOps8(I, w, i);
          }
        };
        const emitOps8 = (I, w, i) => {
          switch (I.op) {
            case 'cmov': {
              const v = t64(),
                d = t64();
              read(I.s, w);
              s(v);
              read(I.d, w);
              s(d);
              g(v);
              g(d);
              condExpr(I.cc, known);
              c.push(OP.select);
              s(v);
              write(I.d, w, v);
              break;
            }
            case 'setcc': {
              const v = t64();
              condExpr(I.cc, known);
              c.push(OP.extu);
              s(v);
              write(I.d, 1, v);
              break;
            }
            case 'imul2':
            case 'imul3': {
              const a = t64(),
                b = t64(),
                p = t64(),
                r = t64();
              read(I.op === 'imul2' ? I.d : I.s, w);
              s(a);
              read(I.op === 'imul2' ? I.s : I.s2, w);
              s(b);
              if (w === 4) {
                g(a);
                c.push(OP.ext32s);
                g(b);
                c.push(OP.ext32s);
                c.push(OP.i64mul);
                s(p);
                g(p);
                mask(4);
                s(r);
              } else {
                g(a);
                g(b);
                c.push(OP.i64mul);
                s(r);
              }
              if (need[i]) {
                // K_MUL: fa = overflow (CF = OF), fr = low result
                if (w === 4) {
                  g(p);
                  g(p);
                  c.push(OP.ext32s, OP.i64ne, OP.extu);
                } else {
                  g(a);
                  g(b);
                  c.push(OP.call, 1);
                  c.push(OP.extu);
                }
                s(LF.fc);
                i32(K_MUL * 16 + w);
                s(LF.fk);
                i64(0);
                s(LF.fa);
                i64(0);
                s(LF.fb);
                g(r);
                s(LF.fr);
                known = { kind: K_EXPL, w };
              }
              write(I.d, w, r);
              break;
            }
            default:
              emitOps9(I, w, i);
          }
        };
        const emitOps9 = (I, w, i) => {
          switch (I.op) {
            case 'callr': {
              const t = t64(),
                v = t64();
              read(I.d, 8);
              s(t);
              i64(I.next);
              s(v);
              g(RL(4));
              i64(8);
              c.push(OP.i64sub);
              s(RL(4));
              memOp({ k: 'm', base: 4, idx: -1, sc: 1, disp: 0n }, 8, 'st', v);
              goDynamic(k, t);
              break;
            }
            case 'jmpr': {
              const t = t64();
              read(I.d, 8);
              s(t);
              goDynamic(k, t);
              break;
            }
            case 'movx':
              vload(I.s);
              vstore(I.d);
              break;
            case 'sse': {
              const [opc, swap] = SIMD[I.sop];
              if (swap) {
                vload(I.s);
                vload(I.d);
              } else {
                vload(I.d);
                vload(I.s);
              }
              simd(opc);
              vstore(I.d);
              break;
            }
            case 'pmovmskb': {
              const v = t64();
              vload(I.s);
              simd(0x64);
              c.push(OP.extu);
              s(v);
              write(I.d, 4, v);
              break;
            }
            case 'movd_to': {
              const v = t64();
              read(I.s, I.w);
              s(v);
              vzero();
              g(v);
              simd(0x1e);
              c.push(0);
              vstore(I.d);
              break;
            }
            case 'movd_from': {
              const v = t64();
              vload(I.s);
              simd(0x1d);
              c.push(0);
              mask(I.w);
              s(v);
              write(I.d, I.w, v);
              break;
            }
            default:
              emitOps10(I, w, i);
          }
        };
        const emitOps10 = (I, w, i) => {
          switch (I.op) {
            case 'movq_x': {
              const v = t64();
              if (I.d.k === 'm') {
                vload(I.s);
                simd(0x1d);
                c.push(0);
                s(v);
                write(I.d, 8, v);
                break;
              }
              if (I.s.k === 'm') read(I.s, 8);
              else {
                vload(I.s);
                simd(0x1d);
                c.push(0);
              }
              s(v);
              vzero();
              g(v);
              simd(0x1e);
              c.push(0);
              vstore(I.d);
              break;
            }
            case 'movlp':
            case 'movhp': {
              const lane = I.op === 'movhp' ? 1 : 0,
                v = t64();
              if (I.d.k === 'm') {
                vload(I.s);
                simd(0x1d);
                c.push(lane);
                s(v);
                write(I.d, 8, v);
                break;
              }
              read(I.s, 8);
              s(v);
              vload(I.d);
              g(v);
              simd(0x1e);
              c.push(lane);
              vstore(I.d);
              break;
            }
            case 'bsf': {
              // ZF = (src == 0); the other flags keep their value; dest unchanged when src == 0
              const v = t64(),
                f = t32(),
                d = t64();
              read(I.s, w);
              s(v);
              read(I.d, w);
              s(d);
              flagsNow();
              i32(~0x40);
              c.push(OP.i32and);
              g(v);
              c.push(OP.i64eqz);
              i32(6);
              c.push(OP.i32shl, OP.i32or);
              s(f);
              i32(K_EXPL * 16 + 8);
              s(LF.fk);
              g(f);
              c.push(OP.extu);
              s(LF.fr);
              known = { kind: K_EXPL, w: 8 };
              if (I.d.k === 'r') {
                g(RL(I.d.r));
                s(d);
              } // src == 0 keeps the whole register (also the upper half for 32-bit)
              g(v);
              c.push(OP.i64ctz);
              g(d);
              g(v);
              c.push(OP.i64eqz, OP.i32eqz, OP.select);
              s(v);
              write(I.d, I.d.k === 'r' ? 8 : w, v);
              break;
            }
            default:
              emitOps11(I, w, i);
          }
        };
        const emitOps11 = (I, w, i) => {
          switch (I.op) {
            case 'bt': {
              // CF = bit; the other flags keep their value
              const v = t64(),
                f = t32();
              read(I.d, w);
              if (I.s.k === 'i') i64(I.s.v & BigInt(w * 8 - 1));
              else {
                read(I.s, w);
                i64(w * 8 - 1);
                c.push(OP.i64and);
              }
              c.push(OP.i64shru);
              i64(1);
              c.push(OP.i64and, OP.wrap);
              s(f);
              flagsNow();
              i32(~1);
              c.push(OP.i32and);
              g(f);
              c.push(OP.i32or);
              s(f);
              i32(K_EXPL * 16 + 8);
              s(LF.fk);
              g(f);
              c.push(OP.extu);
              s(LF.fr);
              known = { kind: K_EXPL, w: 8 };
              break;
            }
            case 'shld':
            case 'shrd': {
              // X86-JIT-SEG: immediate count 1..bits-1 (jitable); flags as cpu/interp.mjs: CF last bit out, OF = sign
              // changed, SF ZF PF of the result, AF 0
              const B = w * 8,
                n = Number(I.s2.v & BigInt(B - 1)),
                a = t64(),
                r = t64(),
                x = t64(),
                f = t32(),
                shl = I.op === 'shld';
              read(I.d, w);
              s(a);
              g(a);
              i64(n);
              c.push(shl ? OP.i64shl : OP.i64shru);
              read(I.s, w);
              i64(B - n);
              c.push(shl ? OP.i64shru : OP.i64shl, OP.i64or);
              mask(w);
              s(r);
              if (need[i]) {
                const bit = (l, k) => {
                  g(l);
                  i64(k);
                  c.push(OP.i64shru);
                  i64(1);
                  c.push(OP.i64and, OP.wrap);
                };
                bit(a, shl ? B - n : n - 1); // CF
                g(r);
                g(a);
                c.push(OP.i64xor);
                s(x);
                bit(x, B - 1);
                i32(11);
                c.push(OP.i32shl, OP.i32or); // OF
                g(r);
                c.push(OP.i64eqz);
                i32(6);
                c.push(OP.i32shl, OP.i32or); // ZF
                bit(r, B - 1);
                i32(7);
                c.push(OP.i32shl, OP.i32or); // SF
                g(r);
                c.push(OP.wrap);
                i32(0xff);
                c.push(OP.i32and, OP.i32popcnt);
                i32(1);
                c.push(OP.i32and);
                i32(1);
                c.push(OP.i32xor);
                i32(2);
                c.push(OP.i32shl, OP.i32or); // PF: even number of ones
                s(f);
                i32(K_EXPL * 16 + 8);
                s(LF.fk);
                g(f);
                c.push(OP.extu);
                s(LF.fr);
                known = { kind: K_EXPL, w: 8 };
              }
              write(I.d, w, r);
              break;
            }
            case 'ssex': {
              const e = { c, g, s, i32, i64, simd, vzero, vload, vstore, tv, t32, t64, write };
              if (ssexEmitter(e)(I, need[i])) known = { kind: K_EXPL, w: 8, direct: true };
              break;
            }
            default:
              emitOps12(I, w, i);
          }
        };
        const emitMovs = (I, w) => {
          // X86-JIT-MOVSMUL: movs / rep movs, as cpu/interp.mjs stringOp. rep: rcx = 0 does nothing; else one element at a
          // time, rsi/rdi stepping by +w or -w (DF), rcx down to 0. Without the TLB, with DF = 0, a range inside one area of
          // the window that does not overlap forward (rdi in (rsi, rsi + n)) is one memory.copy (the loop's bytes then).
          const SI = { k: 'm', base: 6, idx: -1, sc: 1, disp: 0n },
            DI = { k: 'm', base: 7, idx: -1, sc: 1, disp: 0n };
          // the step: +w, or -w when the direction flag is set (q[26], X86-STD-DF #1080; always 0 before it), read at run time
          const stp = t64();
          i64(w);
          i64(-w);
          i32(0);
          c.push(OP.i64load, 3);
          uleb(c, 26 * 8);
          c.push(OP.i64eqz, OP.select);
          s(stp);
          const movsOne = (w) => {
            const v = t64();
            memOp(SI, w, 'ld');
            s(v);
            memOp(DI, w, 'st', v);
            for (const r of [6, 7]) {
              g(RL(r));
              g(stp);
              c.push(OP.i64add);
              s(RL(r));
            }
          };
          // window offset of [A, A + n) in one area (i32 on the stack), or -1: OK local set to 0
          const rangeWin = (A, n, ok) => {
            // the windows of wineLinear: with a shared map (X86-BRIDGE-SHM) only its fast windows, the rest takes the loop
            const lay = m.mem2,
              shm = !!(lay && m.shm && m.shm.maps.length),
              fL = lay && (shm ? lay.fastL : lay.lEnd),
              fH = lay && (shm ? lay.fastH : lay.hBase);
            const areas = lay
              ? [
                  [BASE, fL - BASE - 16n, 0],
                  [fH, lay.end - fH - 16n, lay.hDelta + Number(fH - lay.hBase)],
                ]
              : [[BASE, BigInt(WIN_SIZE - 16), 0]];
            const t = t64(),
              r = t32();
            i32(-1);
            s(r);
            for (const [base, lim, delta] of areas) {
              // off = A - base; inside when off <= lim and n <= lim - off
              g(A);
              i64(base);
              c.push(OP.i64sub);
              s(t);
              g(t);
              i64(lim);
              c.push(OP.i64leu);
              i64(lim);
              g(t);
              c.push(OP.i64sub);
              g(n);
              c.push(OP.i64geu, OP.i32and, OP.if, 0x40);
              g(t);
              c.push(OP.wrap);
              i32((WIN + Number(delta)) | 0); // wraps: area H lies above 2 GiB of the window
              c.push(OP.i32add);
              s(r);
              c.push(OP.end);
            }
            g(r);
            i32(-1);
            c.push(OP.i32ne);
            s(ok);
            g(r);
          };
          const movsCode = (I, w) => {
            if (!I.rep) return movsOne(w);
            const sh = [0, 0, 1, 0, 2, 0, 0, 0, 3][w];
            c.push(OP.block, 0x40);
            g(RL(1));
            c.push(OP.i64eqz, OP.br_if, 0);
            if (!tlbMode) {
              const n = t64(),
                ok = t32(),
                okS = t32(),
                dw = t32(),
                sw = t32();
              // n = rcx * w bytes, only when rcx is small (no overflow; the window is far smaller)
              g(RL(1));
              i64(1 << 30);
              c.push(OP.i64ltu, OP.if, 0x40);
              g(RL(1));
              i64(sh);
              c.push(OP.i64shl);
              s(n);
              rangeWin(RL(6), n, okS);
              s(sw);
              rangeWin(RL(7), n, ok);
              s(dw);
              // and not a forward overlap: rdi - rsi in (0, n) (unsigned) keeps the element loop
              g(ok);
              g(okS);
              c.push(OP.i32and);
              g(RL(7));
              g(RL(6));
              c.push(OP.i64sub);
              i64(1);
              c.push(OP.i64sub);
              g(n);
              i64(1);
              c.push(OP.i64sub);
              c.push(OP.i64geu, OP.i32and);
              g(stp); // and DF = 0 (memory.copy keeps the forward loop's bytes only then)
              i64(w);
              c.push(OP.i64eq, OP.i32and, OP.if, 0x40);
              g(dw);
              g(sw);
              g(n);
              c.push(OP.wrap, 0xfc, 10, 0, 0); // memory.copy
              for (const r of [6, 7]) {
                g(RL(r));
                g(n);
                c.push(OP.i64add);
                s(RL(r));
              }
              i64(0);
              s(RL(1));
              c.push(OP.br, 2, OP.end, OP.end);
            }
            c.push(OP.loop, 0x40);
            movsOne(w);
            g(RL(1));
            i64(1);
            c.push(OP.i64sub);
            s(RL(1));
            g(RL(1));
            c.push(OP.i64eqz, OP.i32eqz, OP.br_if, 0, OP.end, OP.end);
          };
          movsCode(I, w);
        };
        const mulHi64 = (sg, a, b, lo, hi) => {
          // 64 x 64 -> 128 bits without a helper call (no new import, so other modules keep their bytes): lo = a * b,
          // hi from the 32-bit halves; mul compares hi with 0, imul with the sign of lo (pushed for the caller's i64ne)
          // 64 x 64 -> 128 from 32-bit halves: hi = a1*b1 + (a0*b1 >> 32) + (a1*b0 >> 32) + carry of the middle
          const a0 = t64(),
            a1 = t64(),
            b0 = t64(),
            b1 = t64(),
            p1 = t64(),
            p2 = t64(),
            mid = t64();
          const half = (x, lo0, hi0) => {
            g(x);
            i64(0xffffffff);
            c.push(OP.i64and);
            s(lo0);
            g(x);
            i64(32);
            c.push(OP.i64shru);
            s(hi0);
          };
          half(a, a0, a1);
          half(b, b0, b1);
          g(a0);
          g(b1);
          c.push(OP.i64mul);
          s(p1);
          g(a1);
          g(b0);
          c.push(OP.i64mul);
          s(p2);
          g(a0);
          g(b0);
          c.push(OP.i64mul);
          i64(32);
          c.push(OP.i64shru);
          g(p1);
          i64(0xffffffff);
          c.push(OP.i64and, OP.i64add);
          g(p2);
          i64(0xffffffff);
          c.push(OP.i64and, OP.i64add);
          s(mid);
          g(a1);
          g(b1);
          c.push(OP.i64mul);
          g(p1);
          i64(32);
          c.push(OP.i64shru, OP.i64add);
          g(p2);
          i64(32);
          c.push(OP.i64shru, OP.i64add);
          g(mid);
          i64(32);
          c.push(OP.i64shru, OP.i64add);
          s(hi);
          if (sg) {
            // signed high half = unsigned - (a < 0 ? b : 0) - (b < 0 ? a : 0)
            g(hi);
            g(a);
            i64(63);
            c.push(OP.i64shrs);
            g(b);
            c.push(OP.i64and, OP.i64sub);
            g(b);
            i64(63);
            c.push(OP.i64shrs);
            g(a);
            c.push(OP.i64and, OP.i64sub);
            s(hi);
          }
          g(a);
          g(b);
          c.push(OP.i64mul);
          s(lo);
          g(hi);
          if (sg) {
            g(lo);
            i64(63);
            c.push(OP.i64shrs);
          } else i64(0);
        };
        const emitMul1 = (I, w, i) => {
          const sg = I.op === 'imul1',
            a = t64(),
            b = t64(),
            lo = t64(),
            hi = t64(),
            ov = t64();
          read(I.d, w);
          s(b);
          g(RL(0));
          s(a);
          if (w === 4) {
            const p = t64();
            g(a);
            if (sg) c.push(OP.ext32s);
            else {
              i64(0xffffffff);
              c.push(OP.i64and);
            }
            g(b); // read() of 4 bytes is zero-extended
            if (sg) c.push(OP.ext32s);
            c.push(OP.i64mul);
            s(p);
            g(p);
            i64(0xffffffff);
            c.push(OP.i64and);
            s(lo);
            g(p);
            i64(32);
            c.push(OP.i64shru);
            i64(0xffffffff);
            c.push(OP.i64and);
            s(hi);
            // overflow: mul = high half not 0; imul = the product is not the sign extension of the low half
            if (sg) {
              g(lo);
              c.push(OP.ext32s);
              g(p);
            } else {
              g(hi);
              i64(0);
            }
          } else mulHi64(sg, a, b, lo, hi);
          c.push(OP.i64ne, OP.extu);
          s(ov);
          write({ k: 'r', r: 0 }, w, lo, w === 4);
          write({ k: 'r', r: 2 }, w, hi, w === 4);
          if (need[i]) {
            // K_MUL as imul2: fc = overflow (CF = OF), fr = low half (SF ZF PF from it, as cpu/interp.mjs)
            g(ov);
            s(LF.fc);
            i32(K_MUL * 16 + w);
            s(LF.fk);
            i64(0);
            s(LF.fa);
            i64(0);
            s(LF.fb);
            g(lo);
            s(LF.fr);
            known = { kind: K_EXPL, w };
          }
        };
        const emitOps12 = (I, w, i) => {
          // X86-JIT-MOVSMUL: one-operand mul/imul (32/64 bits), cdqe/cwde/cqo/cdq and movs/rep movs, which kept the blocks
          // that start with them in the interpreter (wineserver: 56% of its interpreted blocks; cpu/interp.mjs is the reference)
          switch (I.op) {
            case 'mul1':
            case 'imul1':
              emitMul1(I, w, i);
              break;
            case 'cext':
            case 'cwdq': {
              // cdqe (w 8) / cwde (w 4): rax = sign extension of its low half; cqo / cdq: rdx = sign of rax
              const v = t64();
              g(RL(0));
              if (I.op === 'cext') c.push(w === 8 ? OP.ext32s : OP.ext16s);
              else {
                if (w === 4) c.push(OP.ext32s);
                i64(63);
                c.push(OP.i64shrs);
              }
              s(v);
              write({ k: 'r', r: I.op === 'cext' ? 0 : 2 }, w, v);
              break;
            }
            case 'movs':
              emitMovs(I, w);
              break;
            default:
              throw new Error('jit op ' + I.op);
          }
        };
        for (let i = 0; i < list.length; i++) {
          const I = list[i],
            w = I.w;
          u64 = base64;
          u32 = base32;
          if (m.jitStats) {
            const key = I.op + (I.sop ? ':' + I.sop : '');
            m.jitStats.set(key, (m.jitStats.get(key) || 0) + 1);
          }
          if (ZX_CLEAR.has(I.op)) zx = new Set(); // these write registers directly, not through write()
          const c0 = c.length;
          switch (I.op) {
            case 'mov': {
              const v = t64();
              read(I.s, w);
              s(v);
              write(I.d, w, v, w === 4);
              break;
            } // read() of 4 bytes is zero-extended
            case 'lea': {
              const v = t64();
              addr(I.s, true);
              s(v);
              write(I.d, w, v);
              break;
            }
            default:
              emitOps2(I, w, i);
          }
          if (m.jitBytes) {
            const key = I.op + I.w + (I.d && I.d.k === 'm' ? 'Md' : I.s && I.s.k === 'm' ? 'Ms' : '');
            const e = m.jitBytes.get(key) || [0, 0];
            e[0]++;
            e[1] += c.length - c0;
            m.jitBytes.set(key, e);
          }
          if (i === list.length - 1 && !ENDS.has(I.op)) goStatic(k, I.next, true);
        }
      };
      // a block (or a chain of up to 3 blocks linked by not-taken jccs) that jumps back to its own start becomes a wasm
      // loop: the back edge is a direct br instead of a trip through the br_table dispatch
      const chain = findChain(k);
      if (chain) {
        c.push(OP.loop, 0x40);
        depth++;
        loopAt = depth;
        loopTarget = starts[k];
      }
      const seq = chain || [k];
      for (let ci = 0; ci < seq.length; ci++) {
        chainNext = ci + 1 < seq.length ? starts[seq[ci + 1]] : null;
        emitBlock(seq[ci]);
      }
      chainNext = null;
      if (chain) {
        depth--;
        c.push(OP.end);
        loopTarget = null;
      }
    }
  };
  emitBlocks(); // one wasm block per guest block
  const emitExit = () => {
    // §11
    if (DX) {
      c.push(OP.br, 1, OP.end); // code that falls off the last block goes to the exit block as before; end of D
      depth = 0;
      emitDynamic();
    }
    c.push(OP.end); // exit block
    // epilogue: store regs, rip, flags; return reason
    for (let r = 0; r < 16; r++) {
      i32(0);
      g(RL(r));
      c.push(OP.i64store, 3);
      uleb(c, r * 8);
    }
    i32(0);
    g(NRIP);
    c.push(OP.i64store, 3);
    uleb(c, 128);
    i32(0);
    g(LF.fk);
    c.push(OP.extu, OP.i64store, 3);
    uleb(c, 136);
    for (const [l, off] of [
      [LF.fa, 144],
      [LF.fb, 152],
      [LF.fr, 160],
      [LF.fc, 168],
    ]) {
      i32(0);
      g(l);
      c.push(OP.i64store, 3);
      uleb(c, off);
    }
    g(REASON);
    c.push(OP.ret, OP.end); // end loop
    c.push(OP.unreachable, OP.end); // end func
  };
  emitExit(); // exit block, then store regs, rip, flags and return the reason
  return finishRegion(m, c, temps64, temps32, tempsV, pending, index, starts, RUN);
}

function wineLinear(E, w, acc) {
  const { m, c, g, s, i64, i32, t64 } = E;
  // X86-WINE-MEM2 (cpu/mem2.mjs, X86_MEM=wine only): area L first (one subtract + compare, as the flat check), then
  // area H (a second subtract + compare and an add); any other address traps like the flat check. The flat layout
  // never comes here, so its modules stay byte-identical.
  const lay = m.mem2;
  // X86-BRIDGE-SHM (os/shm.mjs): with a shared map, the fast windows end below the lowest one in area L and start
  // above the highest one in area H (same check, other constants); any other address calls shAcc (import 0, which
  // the Wine layout never uses for the TLB). Without one: the constants and code of before, byte for byte.
  const shm = !!(m.shm && m.shm.maps.length),
    fL = shm ? lay.fastL : lay.lEnd,
    fH = shm ? lay.fastH : lay.hBase;
  const t = t64();
  i64(BASE);
  c.push(OP.i64sub);
  s(t);
  g(t);
  i64(fL - BASE - 16n);
  c.push(OP.i64ltu, OP.if, I32);
  g(t);
  c.push(OP.wrap);
  c.push(OP.else);
  g(t);
  i64(fH - BASE);
  c.push(OP.i64sub);
  s(t);
  g(t);
  i64(lay.end - fH - 16n);
  if (!shm) {
    c.push(OP.i64geu, OP.if, 0x40, OP.unreachable, OP.end);
    g(t);
    c.push(OP.wrap);
    i32(lay.hDelta);
    c.push(OP.i32add);
  } else {
    c.push(OP.i64ltu, OP.if, I32);
    g(t);
    c.push(OP.wrap);
    i32((lay.hDelta + Number(fH - lay.hBase)) | 0);
    c.push(OP.i32add);
    c.push(OP.else);
    shmSlow(E, w, acc, t, fH);
  }
  c.push(OP.end);
  return WIN;
}

// X86-BRIDGE-SHM: the part of wineLinear outside the fast windows (guest address - fH in t): a shared byte calls shAcc,
// the rest is translated inline. Leaves the access's i32 address (linear - WIN) on the stack.
function shmSlow(E, w, acc, t, fH) {
  const { m, c, g, s, i64, i32, st, simd } = E,
    lay = m.mem2;
  // outside the windows: the guest address again; in a shared map (each one's bounds are constants here, as
  // any change of the maps recompiles) or up to 16 bytes below it: shAcc; else the program's own memory, inline
  g(t);
  i64(fH);
  c.push(OP.i64add);
  s(t);
  c.push(OP.block, I32);
  const sw = (lay.scr - WIN) | 0;
  for (const r of m.shm.maps) {
    g(t);
    i64(r.lo - 16n);
    c.push(OP.i64sub);
    i64(r.hi - r.lo + 16n);
    c.push(OP.i64ltu, OP.if, 0x40);
    // the access's width and kind at scratch + 24, a store's value at the scratch, then shAcc(guest address)
    i32(sw);
    i32(w | (acc && acc.st ? 256 : 0));
    c.push(0x36, 2);
    uleb(c, WIN + 24);
    if (acc && acc.st) {
      i32(sw);
      g(acc.val);
      if (acc.v) {
        simd(0x0b);
        c.push(0);
      } else st(w);
      uleb(c, WIN);
    }
    g(t);
    c.push(OP.call, 0, OP.br, 1, OP.end);
  }
  g(t);
  i64(BASE);
  c.push(OP.i64sub);
  s(t);
  g(t);
  i64(lay.lSize - 16n);
  c.push(OP.i64ltu, OP.if, I32);
  g(t);
  c.push(OP.wrap, OP.else);
  g(t);
  i64(lay.hBase - BASE);
  c.push(OP.i64sub);
  s(t);
  g(t);
  i64(lay.hSize - 16n);
  c.push(OP.i64geu, OP.if, 0x40, OP.unreachable, OP.end);
  g(t);
  c.push(OP.wrap);
  i32(lay.hDelta);
  c.push(OP.i32add, OP.end, OP.end, OP.end);
}

// Allocate the temps, then wrap the run body with the flags and TLB helpers into a wasm module and instantiate it.
function finishRegion(m, c, temps64, temps32, tempsV, pending, index, starts, RUN) {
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
          uleb(o, (WIN + WIN_SIZE) >> 16);
          return o;
        })(),
      ],
    ]),
  );
  section(out, 3, vec([[1], [2], [3]]));
  section(out, 7, vec([[...str('run'), 0, RUN]]));
  // X86-JIT-SEG: the code section goes straight into the final Uint8Array; it was copied byte by byte through JS
  // arrays four times (python3 start-up: 10 MB of code in 200 modules, ~0.6 s [Node]). Same bytes as before.
  const fb = flagsFuncBody(),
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
