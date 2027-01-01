// What: the JIT code for the ssex ops jit/ops.mjs lets through: pcmpestri/pcmpestrm/pcmpistri/pcmpistrm (SSE4.2), pshufb,
// palignr and the SSE4.1 ops that are one wasm SIMD op.
// Next: jit/region.mjs calls ssexOp for each such instruction; cpu/ssex.mjs is the interpreter with the same results.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { SSEX_SIMD } from './ops.mjs?v=5';
import { OP } from './wasm.mjs?v=1';

const LF = { fk: 17, fa: 18, fb: 19, fr: 20 }; // jit/region.mjs: lazy flag kind and result locals
const RL = (r) => 1 + r; // register r's local
// X86-V2-FLAGS: lazy flag kind of pcmpXstrX, used inside a JIT region only (cpu/consts.mjs K_* end at 12): width 1 =
// bytes (16 elements), 2 = words (8); fa = IntRes2 bits, fb, fr = valid elements of a, b as bit masks
export const K_PCMP = 13;
const pcmpAll = (w) => (w === 1 ? 0xffff : 0xff);

// X86-V2-FLAGS: condition cc (base = cc >> 1, neg = cc & 1) from the K_PCMP lazy state of width w, as i32, for
// jit/region.mjs condExpr: CF = fa != 0, ZF = fr != all, SF = fb != all, OF = fa bit 0, PF = 0
export function pcmpCond({ c, g, i32, i64 }, base, neg, w) {
  const all = pcmpAll(w);
  const ne = (l) => {
    g(l);
    i64(all);
    c.push(OP.i64ne);
  };
  const of = () => {
    g(LF.fa);
    c.push(OP.wrap);
    i32(1);
    c.push(OP.i32and);
  };
  if (base === 0) of();
  else if (base === 1) {
    g(LF.fa);
    c.push(OP.i64eqz, OP.i32eqz);
  } else if (base === 2) ne(LF.fr);
  else if (base === 3) {
    g(LF.fa);
    c.push(OP.i64eqz, OP.i32eqz);
    ne(LF.fr);
    c.push(OP.i32or);
  } else if (base === 4) ne(LF.fb);
  else if (base === 5) i32(0);
  else {
    ne(LF.fb);
    of();
    c.push(OP.i32xor);
    if (base === 7) {
      ne(LF.fr);
      c.push(OP.i32or);
    }
  }
  if (neg) c.push(OP.i32eqz);
}

// e: the emit helpers of one compileRegion (code array, locals, SIMD loads and stores, register write)
export function ssexEmitter(e) {
  const { c, g, s, i32, i64, simd, vzero, vload, vstore, tv, t32, t64, write } = e;
  // X86-V2-JIT: the ssex ops jit/ops.mjs lets through (SSEX_JIT). Returns null for ops that leave the flags alone, else
  // pcmpXstrX: { kind: K_PCMP, w } when it set the lazy flags (read later), false when no one reads them
  const ssexOp = (I, flags) => {
    if (I.sop === 'pshufb') {
      // byte i = d[s[i] & 15], or 0 when s[i] bit 7 is set: swizzle gives 0 for indexes >= 16
      vload(I.d);
      vload(I.s);
      simd(0x0c);
      for (let j = 0; j < 16; j++) c.push(0x8f);
      simd(0x4e);
      simd(0x0e);
      vstore(I.d);
    } else if (I.sop === 'palignr') {
      // (dest:src) >> imm bytes, low 16: one shuffle of src and dest, or of dest and zero for imm >= 16
      const imm = Number(I.s2.v & 0xffn),
        hi = imm >= 16;
      vload(I.s);
      if (hi) {
        c.push(OP.drop); // read anyway, as the interpreter does (a bad address faults the same)
        vload(I.d);
        vzero();
      } else vload(I.d);
      simd(0x0d);
      for (let j = 0; j < 16; j++) c.push(hi ? Math.min(j + imm - 16, 31) : j + imm);
      vstore(I.d);
    } else if (SSEX_SIMD[I.sop] !== undefined) {
      vload(I.d);
      vload(I.s);
      simd(SSEX_SIMD[I.sop]);
      vstore(I.d);
    } else return pcmpstr(I, flags);
    return null;
  };
  // X86-V2-JIT: pcmpestri/pcmpestrm/pcmpistri/pcmpistrm, specialized on imm8 at compile time; the same result as
  // cpu/ssex.mjs pcmpstr. a = first operand (xmm), b = xmm/m128. The 16x16 (or 8x8) compare matrix is built one
  // element of a at a time with wasm SIMD (a[i] broadcast by swizzle, compared with all of b, bitmask), in a wasm
  // loop over the valid elements of a. r = IntRes1 as a bit mask, then polarity, flags, ecx or xmm0.
  const pcmpstr = (I, flags) => {
    const imm = Number(I.s2.v & 0xffn),
      word = imm & 1;
    const p = {
      imm,
      word,
      sgn: imm & 2,
      n: word ? 8 : 16,
      all: (1 << (word ? 8 : 16)) - 1,
      agg: (imm >> 2) & 3,
      A: tv(1),
      B: tv(2),
      va: t32(),
      vb: t32(),
      la: t32(),
      r: t32(),
      k: t32(),
      x: t64(),
      bitmask: () => simd(word ? 0x84 : 0x64),
      eqB: () => simd(word ? 0x2d : 0x23),
    };
    const pol = (imm >> 4) & 3,
      { r, vb } = p;
    vload(I.d);
    s(p.A);
    vload(I.s);
    s(p.B);
    pcmpValid(I, p, 0, p.A, p.va);
    pcmpValid(I, p, 2, p.B, vb);
    pcmpAgg(p);
    if (pol === 1 || pol === 3) {
      g(r);
      if (pol === 1) i32(p.all);
      else g(vb);
      c.push(OP.i32xor);
      s(r);
    }
    return pcmpOut(I, flags, p);
  };
  // va, vb: the valid elements of a and b as bit masks (1 << length) - 1
  const pcmpValid = (I, p, reg, V, l) => {
    const { n, x, k } = p;
    if (I.sop[4] === 'e') {
      // |eax| or |rax| (REX.W), saturated to n (|INT64_MIN| stays huge unsigned, so it saturates too)
      i32(1);
      g(RL(reg));
      if (I.w !== 8) c.push(OP.ext32s);
      s(x);
      i64(0);
      g(x);
      c.push(OP.i64sub);
      g(x);
      g(x);
      i64(0);
      c.push(OP.i64lts, OP.select);
      s(x);
      i64(n);
      g(x);
      g(x);
      i64(n);
      c.push(OP.i64gtu, OP.select, OP.wrap, OP.i32shl);
    } else {
      // up to the first zero element: the bits below the lowest set bit of (zero elements | 1 << n)
      g(V);
      vzero();
      p.eqB();
      p.bitmask();
      i32(1 << n);
      c.push(OP.i32or);
      s(k);
      i32(0);
      g(k);
      c.push(OP.i32sub);
      g(k);
      c.push(OP.i32and);
    }
    i32(1);
    c.push(OP.i32sub);
    s(l);
  };
  // a[k] in every lane: swizzle a with k (bytes) or k*2, k*2+1 (words)
  const pcmpSplat = (p, plus) => {
    g(p.A);
    g(p.k);
    if (plus) {
      i32(plus);
      c.push(OP.i32add);
    }
    if (p.word) {
      i32(0x202);
      c.push(OP.i32mul);
      i32(0x100);
      c.push(OP.i32add);
      simd(0x10); // i16x8.splat
    } else simd(0x0f); // i8x16.splat
    simd(0x0e); // i8x16.swizzle
  };
  // for (k = 0; k + last < la; k += step) body()
  const pcmpLoop = (p, last, step, body) => {
    i32(0);
    s(p.k);
    c.push(OP.block, 0x40, OP.loop, 0x40);
    g(p.k);
    if (last) {
      i32(last);
      c.push(OP.i32add);
    }
    g(p.la);
    c.push(OP.i32ges, OP.br_if, 1);
    body();
    g(p.k);
    i32(step);
    c.push(OP.i32add);
    s(p.k);
    c.push(OP.br, 0, OP.end, OP.end);
  };
  // r = IntRes1 for the aggregation of imm8 bits 3:2
  const pcmpAgg = (p) => {
    const { agg, all, word, sgn, A, B, va, vb, r, k } = p;
    if (agg !== 2) {
      g(va);
      c.push(OP.i32popcnt);
      s(p.la); // the length of a: loop bound
    }
    if (agg === 2) {
      // equal each: both valid -> a[j] == b[j]; both invalid -> true; one invalid -> false
      g(A);
      g(B);
      p.eqB();
      p.bitmask();
      g(va);
      c.push(OP.i32and);
      g(vb);
      c.push(OP.i32and);
      g(va);
      g(vb);
      c.push(OP.i32or);
      i32(all);
      c.push(OP.i32xor, OP.i32or);
      s(r);
    } else if (agg === 3) {
      // equal ordered: r[j] = AND over k < la of (j+k >= n or (j+k < lb and a[k] == b[j+k]))
      i32(all);
      s(r);
      pcmpLoop(p, 0, 1, () => {
        g(r);
        g(B);
        pcmpSplat(p, 0);
        p.eqB();
        p.bitmask();
        g(vb);
        c.push(OP.i32and);
        g(k);
        c.push(OP.i32shru);
        i32(all);
        i32(all);
        g(k);
        c.push(OP.i32shru, OP.i32xor, OP.i32or, OP.i32and);
        s(r);
      });
    } else {
      // equal any: r[j] = OR over i < la of a[i] == b[j]; ranges: OR over pairs (i, i+1), i+1 < la, of
      // a[i] <= b[j] <= a[i+1]; then only valid b elements
      i32(0);
      s(r);
      pcmpLoop(p, agg, agg + 1, () => {
        g(r);
        g(B);
        pcmpSplat(p, 0);
        if (agg === 0) p.eqB();
        else {
          simd(word ? (sgn ? 0x35 : 0x36) : sgn ? 0x2b : 0x2c); // b >= a[i]
          g(B);
          pcmpSplat(p, 1);
          simd(word ? (sgn ? 0x33 : 0x34) : sgn ? 0x29 : 0x2a); // b <= a[i+1]
          simd(0x4e); // v128.and
        }
        p.bitmask();
        c.push(OP.i32or);
        s(r);
      });
      g(r);
      g(vb);
      c.push(OP.i32and);
      s(r);
    }
  };
  // flags, then ecx (i forms) or xmm0 (m forms)
  const pcmpOut = (I, flags, p) => {
    const { imm, word, n, r, va, vb, x } = p;
    const v128c = (bytes) => {
      simd(0x0c);
      c.push(...bytes);
    };
    if (flags) {
      // X86-V2-FLAGS: lazy, as the other flag writers: kind K_PCMP, fa = r, fb = va, fr = vb; flags() works out CF = r != 0,
      // ZF = b short, SF = a short, OF = r bit 0 (AF PF 0) only when something reads them, and a jcc/setcc/cmov in the
      // same block reads the one or two it needs (jit/region.mjs condExpr). K_PCMP never leaves a region: its exit
      // turns it into K_EXPL bits.
      i32(K_PCMP * 16 + (word ? 2 : 1));
      s(LF.fk);
      for (const [l, v] of [
        [LF.fa, r],
        [LF.fb, va],
        [LF.fr, vb],
      ]) {
        g(v);
        c.push(OP.extu);
        s(l);
      }
    }
    if (I.sop.endsWith('i')) {
      // ecx (zero-extended into rcx) = index of the lowest (or, imm bit 6, highest) set bit, n when none
      if (imm & 0x40) {
        i32(n);
        i32(31);
        g(r);
        c.push(0x67, OP.i32sub); // 31 - clz
        g(r);
        c.push(OP.i32eqz, OP.select);
      } else {
        g(r);
        i32(1 << n);
        c.push(OP.i32or, 0x68); // ctz: n when r is 0 (r has n bits)
      }
      c.push(OP.extu);
      s(x);
      write({ k: 'r', r: 1 }, 8, x);
    } else {
      // xmm0 = r zero-extended, or (imm bit 6) a byte/word mask: lane j all ones when bit j is set
      if (imm & 0x40) {
        const bits = word ? [1, 0, 2, 0, 4, 0, 8, 0, 16, 0, 32, 0, 64, 0, 128, 0] : [1, 2, 4, 8, 16, 32, 64, 128];
        const lanes = word ? bits : [...bits, ...bits];
        g(r);
        simd(0x10); // i16x8.splat: bytes lo, hi, lo, hi...
        if (!word) {
          v128c([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1]);
          simd(0x0e); // lo in lanes 0..7, hi in 8..15
        }
        v128c(lanes);
        simd(0x4e);
        v128c(lanes);
        simd(word ? 0x2d : 0x23);
      } else {
        vzero();
        g(r);
        c.push(OP.extu);
        simd(0x1e);
        c.push(0); // i64x2.replace_lane 0
      }
      vstore({ k: 'x', r: 0 });
    }
    return flags && { kind: K_PCMP, w: word ? 2 : 1 };
  };
  return ssexOp;
}
