// What: the state one compileRegion call shares with every emitter (Emit), the fixed wasm locals and the JIT switches.
// Next: jit/region.mjs creates one Emit per region; jit/memory.mjs, jit/lazyflags.mjs, jit/control.mjs and the
// jit/ops-*.mjs files take it as their first argument (x) and append wasm bytes to x.c.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { I32, I64, OP, sleb, uleb } from './wasm.mjs?v=1';

// Switches (environment variables, for experiments; the defaults are what ships).
const env = globalThis.process?.env ?? {};
export const LIVEX = !env.NOLIVEX; // flag liveness across blocks of a region
export const LOOPS = !env.NOLOOPS; // direct wasm loops for self-looping block chains
export const BLOCKC = !!env.BLOCKC,
  BLOCKC_N = +(env.BLOCKCN || 4); // block-local TLB page cache for bases used BLOCKC_N+ times
export const ZX = !env.NOZX;
export const ZX_CLEAR = new Set([
  'push',
  'pop',
  'leave',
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
]);
export const INLINE_MAX = +(env.INLINE ?? 8); // max callee length for call inlining (0 = off)
export const BUDGET = +(env.BUDGET || 1 << 20);
export const TLBINL = +(env.TLBINL ?? 2); // 0: tlbf helper; 1: full inline check; 2: inline aligned hit + helper
export const CACHE_SLOTS = new Set((env.CSLOTS ?? '').split(',').filter(Boolean).map(Number)); // page cache kept in big regions too (rsp)
export const FALL = !env.NOFALL;
export const SUPER = +(env.SUPER ?? 0); // blocks continue past up to SUPER not-taken jccs (superblocks)

// Fixed locals: 0 param idx(i32); 1..16 regs i64; 17 fk i32; 18-20 fa fb fr i64; 21 fc i64; 22..55 TLB page cache;
// then the temps (numbered in finishRegion, jit/region.mjs).
export const LF = { fk: 17, fa: 18, fb: 19, fr: 20, fc: 21 };
export const RL = (r) => 1 + r;
// TLB page cache (spec 4.4): per base register slot a recently translated page (PG) and its addend (AD).
export const PG = (sl) => 22 + 2 * sl,
  AD = (sl) => 23 + 2 * sl;
// Function indices: imports 0 tlbfill, 1 mulovf; then flags(), run(), tlbf().
export const FLAGFN = 2,
  RUN = 3,
  TLBF = 4;

// One region being compiled. Fields set by compileRegion: m, blocks, starts, index, N, DX, live, NRIP, REASON, BUD,
// base64, base32. Fields set per block by emitBlock: k (the block whose wasm block we are in), list, need, needCf,
// known (flag writer kind known statically), zx, blockSlots, curSlot. Loop chains: loopTarget, loopAt, chainNext.
export class Emit {
  constructor(tlbMode, tlbCache) {
    this.tlbMode = tlbMode;
    this.tlbCache = tlbCache;
    this.c = []; // the run() body
    this.pending = []; // [position in c, temp]: temp local indices patched after allocation
    this.temps64 = [];
    this.temps32 = [];
    this.tempsV = [];
    this.u64 = 0; // temps are reused per instruction: next free i64 / i32 temp
    this.u32 = 0;
    this.depth = 0; // extra nesting inside a block's code
    this.blockSlots = new Set();
    this.zx = new Set(); // registers whose upper 32 bits are known zero at this point of the block
    this.curSlot = null;
    this.loopTarget = null;
    this.loopAt = 0;
    this.chainNext = null;
    this.known = null;
  }
  t64() {
    if (this.u64 === this.temps64.length) this.temps64.push({ k: I64 });
    return this.temps64[this.u64++];
  }
  t32() {
    if (this.u32 === this.temps32.length) this.temps32.push({ k: I32 });
    return this.temps32[this.u32++];
  }
  tv(n = 0) {
    while (this.tempsV.length <= n) this.tempsV.push({ k: 0x7b });
    return this.tempsV[n];
  }
  local(l) {
    if (typeof l === 'object') {
      this.pending.push([this.c.length, l]);
      this.c.push(0);
    } else uleb(this.c, l);
  }
  g(l) {
    this.c.push(OP.lget);
    this.local(l);
  }
  s(l) {
    this.c.push(OP.lset);
    this.local(l);
  }
  i64(v) {
    this.c.push(OP.i64c);
    sleb(this.c, BigInt.asIntN(64, BigInt(v)));
  }
  i32(v) {
    this.c.push(OP.i32c);
    sleb(this.c, v);
  }
  ld(w) {
    this.c.push(
      w === 8 ? OP.i64load : w === 4 ? OP.i64load32u : w === 2 ? OP.i64load16u : OP.i64load8u,
      w === 8 ? 3 : w === 4 ? 2 : w === 2 ? 1 : 0,
    );
  }
  st(w) {
    this.c.push(
      w === 8 ? OP.i64store : w === 4 ? OP.i64store32 : w === 2 ? OP.i64store16 : OP.i64store8,
      w === 8 ? 3 : w === 4 ? 2 : w === 2 ? 1 : 0,
    );
  }
}
