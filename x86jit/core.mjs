// x86-64 -> WebAssembly front end, milestone M1 (MIT). Written from the spec
// (docs/X86-JIT-SPEC.md) and the Intel/AMD manuals only.
//
// One wasm memory holds the CPU state, a software TLB and a flat guest window:
//   0..127  r0..r15 (i64)   128 rip   136 fk  144 fa  152 fb  160 fr  168 fc
//   4096..  TLB: 256 entries of {tag i64, addend i64}
//   65536.. guest window: linear = guest - BASE + WIN
// Flags are lazy: (fk kind, fa, fb, fr result, fc carry-in for inc/dec).

import { BASE, WIN, WIN_SIZE, TLB, TLB_N, K_ADD, K_SUB, K_LOGIC, K_INC, K_DEC, K_EXPL, RNAMES, makeMachine, lin, loadElf, decode, getIns,
  resetCaches, interpBlock, doSyscall, rflags, flagsOf, ENDS } from './x86.mjs';
export { BASE, makeMachine, loadElf, decode, resetCaches, interpBlock, doSyscall, rflags, flagsOf };

// The JIT translates the M1 subset; anything else ends the block and runs in the interpreter.
const JOPS = new Set(['mov', 'lea', 'add', 'sub', 'cmp', 'and', 'or', 'xor', 'test', 'inc', 'dec', 'push', 'pop', 'nop', 'jcc', 'jmp', 'call', 'ret', 'syscall']);
const plainOp = (o) => !o || o.k === 'r' || o.k === 'i' || (o.k === 'm' && !o.seg && !o.a32);
export function jitable(I) {
  if (!JOPS.has(I.op) || I.rep || I.pop) return false;
  if (I.op === 'mov' ? I.w === 2 : (I.w !== 4 && I.w !== 8)) return false;
  if ((I.op === 'push' || I.op === 'pop') && (I.s || I.d).k !== 'r') return false;
  return plainOp(I.d) && plainOp(I.s);
}

// ---------------------------------------------------------------- wasm writer
const uleb = (out, v) => { do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b); } while (v); };
const sleb = (out, v) => { v = BigInt(v); for (;;) { const b = Number(v & 0x7fn); v >>= 7n; if ((v === 0n && !(b & 0x40)) || (v === -1n && (b & 0x40))) { out.push(b); return; } out.push(b | 0x80); } };
const append = (out, a) => { for (let i = 0; i < a.length; i++) out.push(a[i]); };
const section = (out, id, body) => { out.push(id); uleb(out, body.length); append(out, body); };
const vec = (items) => { const o = []; uleb(o, items.length); items.forEach((x) => append(o, x)); return o; };
const str = (s) => { const o = []; uleb(o, s.length); o.push(...new TextEncoder().encode(s)); return o; };
const I32 = 0x7f, I64 = 0x7e;
// opcodes
const OP = { unreachable: 0, block: 2, loop: 3, if: 4, else: 5, end: 0x0b, br: 0x0c, br_if: 0x0d, br_table: 0x0e, ret: 0x0f, call: 0x10, drop: 0x1a, select: 0x1b,
  lget: 0x20, lset: 0x21, ltee: 0x22, i32load: 0x28, i64load: 0x29, i64load8u: 0x31, i64load32u: 0x35, i64store: 0x37, i64store8: 0x3c, i64store32: 0x3e,
  i32c: 0x41, i64c: 0x42, i32eqz: 0x45, i32eq: 0x46, i32ne: 0x47, i32lts: 0x48, i32ltu: 0x49, i32gts: 0x4a, i32gtu: 0x4b, i32les: 0x4c, i32leu: 0x4d, i32ges: 0x4e, i32geu: 0x4f,
  i64eqz: 0x50, i64eq: 0x51, i64ne: 0x52, i64lts: 0x53, i64ltu: 0x54, i64gts: 0x55, i64gtu: 0x56, i64les: 0x57, i64leu: 0x58, i64ges: 0x59, i64geu: 0x5a,
  i32add: 0x6a, i32mul: 0x6c, i32and: 0x71, i32or: 0x72, i32xor: 0x73, i32shl: 0x74, i32shru: 0x76, i32popcnt: 0x69,
  i64add: 0x7c, i64sub: 0x7d, i64mul: 0x7e, i64and: 0x83, i64or: 0x84, i64xor: 0x85, i64shl: 0x86, i64shru: 0x88, i64popcnt: 0x7b,
  wrap: 0xa7, extu: 0xad };

// Generic lazy-flags function in wasm: flags(fk, a, b, r, fc) -> rflags status bits. Mirrors flagsOf().
function flagsFuncBody() {
  const c = []; const L = { fk: 0, a: 1, b: 2, r: 3, fc: 4, k: 5, res: 6 };
  const g = (l) => c.push(OP.lget, l), s = (l) => c.push(OP.lset, l), i64 = (v) => { c.push(OP.i64c); sleb(c, v); }, i32 = (v) => { c.push(OP.i32c); sleb(c, v); };
  g(L.fk); c.push(OP.i32eqz, OP.if, 0x40); i32(0); c.push(OP.ret, OP.end); // no flag writer yet
  g(L.fk); i32(4); c.push(OP.i32shru); s(L.k);
  g(L.k); i32(K_EXPL); c.push(OP.i32eq, OP.if, 0x40); g(L.r); c.push(OP.wrap, OP.ret, OP.end);
  // pf
  g(L.r); i64(0xff); c.push(OP.i64and, OP.i64popcnt, OP.wrap); i32(1); c.push(OP.i32and); i32(1); c.push(OP.i32xor); i32(2); c.push(OP.i32shl); s(L.res);
  // af (not for logic)
  g(L.k); i32(K_LOGIC); c.push(OP.i32ne, OP.if, 0x40);
  g(L.a); g(L.b); c.push(OP.i64xor); g(L.r); c.push(OP.i64xor); i64(16); c.push(OP.i64and, OP.wrap); g(L.res); c.push(OP.i32or); s(L.res);
  c.push(OP.end);
  // narrow widths: shift operands up so bit 63 is the sign bit (shift = 64 - 8*width)
  for (const l of [L.a, L.b, L.r]) { g(l); i64(64); g(L.fk); i32(15); c.push(OP.i32and, OP.extu); i64(8); c.push(OP.i64mul, OP.i64sub, OP.i64shl); s(l); }
  g(L.r); c.push(OP.i64eqz); i32(6); c.push(OP.i32shl); g(L.res); c.push(OP.i32or); s(L.res);
  g(L.r); i64(63); c.push(OP.i64shru, OP.wrap); i32(7); c.push(OP.i32shl); g(L.res); c.push(OP.i32or); s(L.res);
  // cf
  g(L.k); i32(K_ADD); c.push(OP.i32eq, OP.if, 0x40); g(L.r); g(L.a); c.push(OP.i64ltu); g(L.res); c.push(OP.i32or); s(L.res); c.push(OP.end);
  g(L.k); i32(K_SUB); c.push(OP.i32eq, OP.if, 0x40); g(L.a); g(L.b); c.push(OP.i64ltu); g(L.res); c.push(OP.i32or); s(L.res); c.push(OP.end);
  g(L.k); i32(K_INC); c.push(OP.i32ges, OP.if, 0x40); g(L.fc); c.push(OP.wrap); g(L.res); c.push(OP.i32or); s(L.res); c.push(OP.end);
  // of
  g(L.k); i32(K_ADD); c.push(OP.i32eq); g(L.k); i32(K_INC); c.push(OP.i32eq, OP.i32or, OP.if, 0x40);
  g(L.a); g(L.r); c.push(OP.i64xor); g(L.b); g(L.r); c.push(OP.i64xor, OP.i64and); i64(63); c.push(OP.i64shru, OP.wrap); i32(11); c.push(OP.i32shl); g(L.res); c.push(OP.i32or); s(L.res);
  c.push(OP.end);
  g(L.k); i32(K_SUB); c.push(OP.i32eq); g(L.k); i32(K_DEC); c.push(OP.i32eq, OP.i32or, OP.if, 0x40);
  g(L.a); g(L.b); c.push(OP.i64xor); g(L.a); g(L.r); c.push(OP.i64xor, OP.i64and); i64(63); c.push(OP.i64shru, OP.wrap); i32(11); c.push(OP.i32shl); g(L.res); c.push(OP.i32or); s(L.res);
  c.push(OP.end);
  g(L.res); c.push(OP.end);
  const body = [...vec([[2, I32]]), ...c]; // locals k, res (i32)
  return body;
}

// ---------------------------------------------------------------- JIT
// A region = all hot blocks in one wasm function: loop { br_table over block index }.
// Registers live in wasm locals; flags are lazy locals; a flag writer is emitted only if a later read can see it.
const LF = { fk: 17, fa: 18, fb: 19, fr: 20, fc: 21 }; // locals 1..16 = regs (param 0 = entry index)
const RL = (r) => 1 + r;

export function compileRegion(m, starts, tlbMode, tlbCache = true) {
  const blocks = starts.map((s) => { const list = []; let rip = s; for (;;) { const I = getIns(m, rip); if (!jitable(I)) break; list.push(I); if (ENDS.has(I.op) || list.length >= 64) break; rip = I.next; } return list; });
  const index = new Map(starts.map((s, i) => [s, i]));
  const N = blocks.length;
  let nextLocal = 22; const temps64 = [], temps32 = [];
  const localsDecl = []; // after fixed: i64 temps then i32 temps
  let u64 = 0, u32 = 0; // temps are reused per instruction
  const t64 = () => { if (u64 === temps64.length) temps64.push({ k: I64 }); return temps64[u64++]; };
  const t32 = () => { if (u32 === temps32.length) temps32.push({ k: I32 }); return temps32[u32++]; };
  // fixed locals: 0 param idx(i32); 1..16 regs i64; 17 fk i32; 18-20 fa fb fr i64; 21 fc i64; then temps
  const c = [];
  const pending = []; // patch temp local indices after allocation
  const g = (l) => { c.push(OP.lget); if (typeof l === 'object') { pending.push([c.length, l]); c.push(0); } else uleb(c, l); };
  const s = (l) => { c.push(OP.lset); if (typeof l === 'object') { pending.push([c.length, l]); c.push(0); } else uleb(c, l); };
  const i64 = (v) => { c.push(OP.i64c); sleb(c, BigInt.asIntN(64, BigInt(v))); };
  const i32 = (v) => { c.push(OP.i32c); sleb(c, v); };
  const ld = (w) => c.push(w === 8 ? OP.i64load : w === 4 ? OP.i64load32u : OP.i64load8u, w === 8 ? 3 : w === 4 ? 2 : 0);
  const st = (w) => c.push(w === 8 ? OP.i64store : w === 4 ? OP.i64store32 : OP.i64store8, w === 8 ? 3 : w === 4 ? 2 : 0);
  let depth = 0; // extra nesting inside a block's code
  const FLAGFN = 1; // function index of flags(); index 0 is the import tlbfill
  const RUN = 2;

  // push guest address of memory operand (i64)
  const addr = (o) => {
    if (o.abs || o.base < 0) { i64(o.disp); if (o.base < 0 && o.idx < 0) return; }
    else { g(RL(o.base)); if (o.disp) { i64(o.disp); c.push(OP.i64add); } }
    if (o.idx >= 0) { g(RL(o.idx)); if (o.sc > 1) { i64(o.sc); c.push(OP.i64mul); } c.push(OP.i64add); }
    if (o.abs && o.base >= 0) throw new Error('bad operand');
  };
  // push linear i32 address for guest address on stack; offset immediate returned for the access
  // TLB page cache (spec 4.4): per base register a recently translated page (PG) and its addend (AD), checked at
  // run time with one subtract + compare, so writes to the register need no invalidation. Locals 22..55.
  const PG = (sl) => 22 + 2 * sl, AD = (sl) => 23 + 2 * sl;
  const linear = (w, slot) => {
    if (tlbMode && tlbCache) {
      const A = t64(), L = t32();
      s(A);
      g(A); g(PG(slot)); c.push(OP.i64sub); i64(4097 - w); c.push(OP.i64ltu, OP.if, I32);
      g(A); g(AD(slot)); c.push(OP.i64add, OP.wrap);
      c.push(OP.else); g(A); fullTlb(w); s(L);
      g(L); c.push(OP.extu); g(A); c.push(OP.i64sub); s(AD(slot));
      g(A); i64(~0xfff); c.push(OP.i64and); s(PG(slot)); g(L);
      c.push(OP.end);
      return 0;
    }
    if (!tlbMode) {
      const t = t64(); i64(BASE); c.push(OP.i64sub); s(t);
      g(t); i64(WIN_SIZE - 16); c.push(OP.i64geu, OP.if, 0x40, OP.unreachable, OP.end);
      g(t); c.push(OP.wrap); return WIN;
    }
    fullTlb(w); return 0;
  };
  const fullTlb = (w) => {
    const A = t64(), E = t32();
    s(A);
    g(A); i64(12); c.push(OP.i64shru); i64(TLB_N - 1); c.push(OP.i64and, OP.wrap); i32(4); c.push(OP.i32shl); s(E);
    g(E); c.push(OP.i64load, 3); uleb(c, TLB);
    g(A); i64(12); c.push(OP.i64shru, OP.i64eq);
    g(A); i64(0xfff); c.push(OP.i64and); i64(4096 - w); c.push(OP.i64leu, OP.i32and);
    c.push(OP.if, I32);
    g(A); g(E); c.push(OP.i64load, 3); uleb(c, TLB + 8); c.push(OP.i64add, OP.wrap);
    c.push(OP.else); g(A); c.push(OP.call, 0); c.push(OP.end);
  };
  const memOp = (o, w, kind, valLocal) => { // kind 'ld' pushes value; 'st' stores valLocal
    addr(o); const off = linear(w, o.base >= 0 ? o.base : 16);
    if (kind === 'ld') { ld(w); uleb(c, off); } else { g(valLocal); st(w); uleb(c, off); }
  };
  const read = (o, w) => { // push i64 value
    if (o.k === 'i') { i64(BigInt.asUintN(w * 8, o.v)); return; }
    if (o.k === 'r') { g(RL(o.r)); if (o.hi) { i64(8); c.push(OP.i64shru); } if (w === 1 || o.hi) { i64(0xff); c.push(OP.i64and); } else if (w === 4) { i64(0xffffffff); c.push(OP.i64and); } return; }
    memOp(o, w, 'ld');
  };
  const write = (o, w, vl) => { // vl = local holding value
    if (o.k === 'r') {
      if (w === 8) { g(vl); s(RL(o.r)); }
      else if (w === 4) { g(vl); i64(0xffffffff); c.push(OP.i64and); s(RL(o.r)); }
      else { const sh = o.hi ? 8 : 0; g(RL(o.r)); i64(~(0xff << sh)); c.push(OP.i64and); g(vl); i64(0xff); c.push(OP.i64and); if (sh) { i64(8); c.push(OP.i64shl); } c.push(OP.i64or); s(RL(o.r)); }
      return;
    }
    memOp(o, w, 'st', vl);
  };
  const flagsNow = () => { g(LF.fk); g(LF.fa); g(LF.fb); g(LF.fr); g(LF.fc); c.push(OP.call, FLAGFN); };
  // condition (i32) from flags; static fast path when the writer kind is known in this block
  const condExpr = (cc, known) => {
    const base = cc >> 1, neg = cc & 1;
    if (known && known.kind === K_SUB && [1, 2, 3, 6, 7].includes(base)) {
      const w32 = known.w !== 8;
      g(LF.fa); if (w32) c.push(OP.wrap); g(LF.fb); if (w32) c.push(OP.wrap);
      const tbl = { 1: ['ltu', 'geu'], 2: ['eq', 'ne'], 3: ['leu', 'gtu'], 6: ['lts', 'ges'], 7: ['les', 'gts'] }[base][neg];
      c.push(OP[(w32 ? 'i32' : 'i64') + tbl]); return;
    }
    if (known && base === 2) { g(LF.fr); if (known.w !== 8) c.push(OP.wrap); c.push(known.w !== 8 ? OP.i32eqz : OP.i64eqz); if (neg) c.push(OP.i32eqz); return; }
    const f = t32(); flagsNow(); s(f);
    const bit = (n) => { g(f); i32(n); c.push(OP.i32shru); i32(1); c.push(OP.i32and); };
    if (base === 0) bit(11); else if (base === 1) bit(0); else if (base === 2) bit(6);
    else if (base === 3) { bit(0); bit(6); c.push(OP.i32or); } else if (base === 4) bit(7); else if (base === 5) bit(2);
    else if (base === 6) { bit(7); bit(11); c.push(OP.i32xor); } else { bit(6); bit(7); bit(11); c.push(OP.i32xor, OP.i32or); }
    if (neg) c.push(OP.i32eqz);
  };
  const depthL = (k) => (N - 1 - k) + 1 + depth; // branch depth to the dispatch loop from block k
  const depthX = (k) => (N - 1 - k) + depth;     // branch depth to the exit block
  const NRIP = t64(), REASON = t32(); const base64 = u64, base32 = u32;
  const goStatic = (k, target) => {
    if (index.has(target)) { i32(index.get(target)); s(0); c.push(OP.br); uleb(c, depthL(k)); }
    else { i64(target); s(NRIP); i32(0); s(REASON); c.push(OP.br); uleb(c, depthX(k)); }
  };
  const goDynamic = (k, tl) => {
    for (const [st0, j] of index) { g(tl); i64(st0); c.push(OP.i64eq, OP.if, 0x40); depth++; i32(j); s(0); c.push(OP.br); uleb(c, depthL(k)); depth--; c.push(OP.end); }
    g(tl); s(NRIP); i32(0); s(REASON); c.push(OP.br); uleb(c, depthX(k));
  };

  // prologue: load regs and flags
  for (let r = 0; r < 16; r++) { i32(0); c.push(OP.i64load, 3); uleb(c, r * 8); s(RL(r)); }
  i32(0); c.push(OP.i64load, 3); uleb(c, 136); c.push(OP.wrap); s(LF.fk);
  for (const [l, off] of [[LF.fa, 144], [LF.fb, 152], [LF.fr, 160], [LF.fc, 168]]) { i32(0); c.push(OP.i64load, 3); uleb(c, off); s(l); }
  for (let sl = 0; sl < 17; sl++) { i64(1n << 63n); s(PG(sl)); }
  c.push(OP.loop, 0x40, OP.block, 0x40);
  for (let k = 0; k < N; k++) c.push(OP.block, 0x40);
  g(0); c.push(OP.br_table); uleb(c, N); for (let k = 0; k < N; k++) uleb(c, k); uleb(c, N);
  for (let k = 0; k < N; k++) {
    c.push(OP.end);
    const list = blocks[k];
    // flag liveness: which writers must set the lazy state, and whether an inc/dec needs carry-in
    const need = new Array(list.length).fill(false), needCf = new Array(list.length).fill(false);
    let liveAll = true, liveCf = true;
    for (let i = list.length - 1; i >= 0; i--) {
      const op = list[i].op;
      if (op === 'jcc' || op === 'syscall') { liveAll = true; liveCf = true; }
      else if (['add', 'sub', 'cmp', 'and', 'or', 'xor', 'test'].includes(op)) { need[i] = liveAll || liveCf; liveAll = false; liveCf = false; }
      else if (op === 'inc' || op === 'dec') { need[i] = liveAll || liveCf; needCf[i] = need[i]; liveAll = false; /* liveCf unchanged */ if (need[i]) liveCf = true; }
    }
    let known = null; // writer kind known statically in this block
    for (let i = 0; i < list.length; i++) {
      const I = list[i], w = I.w;
      u64 = base64; u32 = base32;
      switch (I.op) {
        case 'mov': { const v = t64(); read(I.s, w); s(v); write(I.d, w, v); break; }
        case 'lea': { const v = t64(); addr(I.s); s(v); write(I.d, w, v); break; }
        case 'nop': break;
        case 'add': case 'sub': case 'cmp': case 'and': case 'or': case 'xor': case 'test': {
          const a = t64(), b = t64(), r = t64();
          read(I.d, w); s(a); read(I.s, w); s(b);
          g(a); g(b); c.push(OP[{ add: 'i64add', sub: 'i64sub', cmp: 'i64sub', and: 'i64and', or: 'i64or', xor: 'i64xor', test: 'i64and' }[I.op]]);
          if (w === 4) { i64(0xffffffff); c.push(OP.i64and); }
          s(r);
          const kind = I.op === 'add' ? K_ADD : (I.op === 'sub' || I.op === 'cmp') ? K_SUB : K_LOGIC;
          if (need[i]) { i32(kind * 16 + w); s(LF.fk); g(a); s(LF.fa); g(b); s(LF.fb); g(r); s(LF.fr); known = { kind, w }; }
          if (I.op !== 'cmp' && I.op !== 'test') write(I.d, w, r);
          break;
        }
        case 'inc': case 'dec': {
          const a = t64(), r = t64();
          if (needCf[i]) {
            if (known && known.kind === K_SUB) { g(LF.fa); g(LF.fb); if (known.w !== 8) { const x = () => { i64(0xffffffff); c.push(OP.i64and); }; x(); } c.push(OP.i64ltu, OP.extu); }
            else { flagsNow(); i32(1); c.push(OP.i32and, OP.extu); }
            s(LF.fc);
          }
          read(I.d, w); s(a); g(a); i64(1); c.push(I.op === 'inc' ? OP.i64add : OP.i64sub); if (w === 4) { i64(0xffffffff); c.push(OP.i64and); } s(r);
          if (need[i]) { const kind = I.op === 'inc' ? K_INC : K_DEC; i32(kind * 16 + w); s(LF.fk); g(a); s(LF.fa); i64(1); s(LF.fb); g(r); s(LF.fr); known = { kind, w }; }
          write(I.d, w, r);
          break;
        }
        case 'push': { const v = t64(); g(RL(I.s.r)); s(v); g(RL(4)); i64(8); c.push(OP.i64sub); s(RL(4)); memOp({ k: 'm', base: 4, idx: -1, sc: 1, disp: 0n }, 8, 'st', v); break; }
        case 'pop': { const v = t64(); memOp({ k: 'm', base: 4, idx: -1, sc: 1, disp: 0n }, 8, 'ld'); s(v); g(RL(4)); i64(8); c.push(OP.i64add); s(RL(4)); g(v); s(RL(I.d.r)); break; }
        case 'jcc':
          condExpr(I.cc, known); c.push(OP.if, 0x40); depth++; goStatic(k, I.target); depth--; c.push(OP.end);
          goStatic(k, I.next); break;
        case 'jmp': goStatic(k, I.target); break;
        case 'call': { const v = t64(); i64(I.next); s(v); g(RL(4)); i64(8); c.push(OP.i64sub); s(RL(4)); memOp({ k: 'm', base: 4, idx: -1, sc: 1, disp: 0n }, 8, 'st', v); goStatic(k, I.target); break; }
        case 'ret': { const v = t64(); memOp({ k: 'm', base: 4, idx: -1, sc: 1, disp: 0n }, 8, 'ld'); s(v); g(RL(4)); i64(8); c.push(OP.i64add); s(RL(4)); goDynamic(k, v); break; }
        case 'syscall': i64(I.next); s(NRIP); i32(1); s(REASON); c.push(OP.br); uleb(c, depthX(k)); break;
        default: throw new Error('jit op ' + I.op);
      }
      if (i === list.length - 1 && !ENDS.has(I.op)) goStatic(k, I.next);
    }
  }
  c.push(OP.end); // exit block
  // epilogue: store regs, rip, flags; return reason
  for (let r = 0; r < 16; r++) { i32(0); g(RL(r)); c.push(OP.i64store, 3); uleb(c, r * 8); }
  i32(0); g(NRIP); c.push(OP.i64store, 3); uleb(c, 128);
  i32(0); g(LF.fk); c.push(OP.extu, OP.i64store, 3); uleb(c, 136);
  for (const [l, off] of [[LF.fa, 144], [LF.fb, 152], [LF.fr, 160], [LF.fc, 168]]) { i32(0); g(l); c.push(OP.i64store, 3); uleb(c, off); }
  g(REASON); c.push(OP.ret, OP.end); // end loop
  c.push(OP.unreachable, OP.end); // end func
  // allocate temps: i64 after 21, then i32
  let li = 56; for (const t of temps64) t.i = li++; for (const t of temps32) t.i = li++;
  for (const [pos, l] of pending) c[pos] = l.i; // all < 128? check below
  if (li > 127) throw new Error('too many locals for 1-byte patch');
  // fk is local 17 but declared i64-range: declare locals as runs: 16 i64 (1..16), 1 i32 (17), 4 i64 (18..21), temps
  const locals = vec([[16, I64], [1, I32], [4, I64], [34, I64], ...(temps64.length ? [[temps64.length, I64]] : []), ...(temps32.length ? [[temps32.length, I32]] : [])].map(([n, t]) => { const o = []; uleb(o, n); o.push(t); return o; }));
  const runBody = [...locals, ...c];
  const out = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  section(out, 1, vec([[0x60, 1, I64, 1, I32], [0x60, 5, I32, I64, I64, I64, I64, 1, I32], [0x60, 1, I32, 1, I32]]));
  section(out, 2, vec([[...str('e'), ...str('tlbfill'), 0, 0], [...str('e'), ...str('mem'), 2, 0, ...(() => { const o = []; uleb(o, (WIN + WIN_SIZE) >> 16); return o; })()]]));
  section(out, 3, vec([[1], [2]]));
  section(out, 7, vec([[...str('run'), 0, RUN]]));
  const fb = flagsFuncBody(), rb = runBody;
  const code = vec([[...(() => { const o = []; uleb(o, fb.length); return o; })(), ...fb], [...(() => { const o = []; uleb(o, rb.length); return o; })(), ...rb]]);
  section(out, 10, code);
  const bytes = new Uint8Array(out);
  const mod = new WebAssembly.Module(bytes);
  const inst = new WebAssembly.Instance(mod, { e: { mem: m.memory, tlbfill: (a) => tlbFill(m, a) } });
  return { run: inst.exports.run, index, size: bytes.length };
}

// TLB slow path: fill the entry for a guest address and return its linear address.
function tlbFill(m, a) {
  a = BigInt.asUintN(64, a);
  const l = lin(a), page = a >> 12n, e = TLB + Number(page & BigInt(TLB_N - 1)) * 16;
  m.dv.setBigUint64(e, page, true);
  m.dv.setBigInt64(e + 8, BigInt(WIN) - BASE, true);
  m.tlbMiss = (m.tlbMiss || 0) + 1;
  return l;
}

// ---------------------------------------------------------------- driver
// mode: 'interp' | 'jit'. When a block is entered HOT times, the not-yet-compiled blocks seen at least twice
// (up to MAXB, hottest first) are compiled into a new region. Jumps between regions go through this loop.
export function run(m, { mode = 'jit', tlb = false, tlbCache = true, hot = 50, maxBlocks = 128, log = () => {} } = {}) {
  const q = m.q, counts = new Map(), where = new Map(); let compiles = 0, jitMs = 0;
  while (m.exited === null) {
    const rip = q[16], region = where.get(rip);
    if (region) {
      const reason = region.run(region.index.get(rip));
      if (reason === 1 && doSyscall(m) === 'exit') break;
      continue;
    }
    if (mode === 'jit') {
      const n = (counts.get(rip) || 0) + 1; counts.set(rip, n);
      if (n === hot && jitable(getIns(m, rip))) {
        const t0 = performance.now();
        const cand = [...counts.entries()].filter(([r, c]) => c >= 2 && r !== rip && !where.has(r) && jitable(getIns(m, r)))
          .sort((x, y) => y[1] - x[1]).slice(0, maxBlocks - 1).map(([r]) => r);
        const starts = [rip, ...cand];
        const reg = compileRegion(m, starts, tlb, tlbCache); compiles++;
        for (const r of starts) where.set(r, reg);
        jitMs += performance.now() - t0;
        log(`compiled region #${compiles}: ${starts.length} blocks, ${reg.size} bytes, ${(performance.now() - t0).toFixed(1)} ms`);
        continue;
      }
    }
    if (interpBlock(m) === 'exit') break;
  }
  return { compiles, jitMs };
}

export function regsOf(m) {
  const o = {}; RNAMES.forEach((n, i) => { o[n] = m.q[i].toString(16); });
  o.rip = m.q[16].toString(16); o.flags = rflags(m).toString(16);
  return o;
}
