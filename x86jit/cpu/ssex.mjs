// What: the SSE ops past the SSE2 integer core, in the interpreter: packed float (ps/pd) arithmetic and conversions, the
// rest of SSE2 integer (saturating, signed min/max, pmaddwd, pinsrw/pextrw), SSE3, SSSE3, SSE4.1, SSE4.2 (pcmpgtq,
// crc32, the string compares pcmpestri/pcmpestrm/pcmpistri/pcmpistrm), popcnt, and lahf/sahf/cmc/clc/stc. Programs
// built for x86-64-v2 (e.g. a Python built with -march=x86-64-v2) use them without asking CPUID. CPUID still says SSE2
// only by default (cpu/interp.mjs, X86_CPUID=v2 in Node offers the v2 set): these run in the interpreter, so glibc's
// SSE4.2 string functions would be slower than its SSE2 ones, which the JIT compiles.
// Next: cpu/decode.mjs (decode0fD) makes the 'ssex', 'popcnt' and flag ops; cpu/sse.mjs sends them here. None is in the JIT
// (jit/ops.mjs): each ends its block and runs here.
// MIT, clean room: written from the public Intel/AMD manuals.

import { rflags, setExpl } from './flags.mjs?v=3';
import { mxcsr } from './fpstate.mjs?v=14';
import { iAddr, iRead, iWrite, xget, xset } from './interp.mjs?v=16';
import { lin } from './machine.mjs?v=3';

// the source operand as 16 bytes: an xmm register, or n bytes of memory (the rest 0)
function src(m, o, n = 16) {
  if (o.k === 'x' || n === 16) return xget(m, o);
  const a = iAddr(m, o),
    v = new Uint8Array(16);
  lin(a + BigInt(n - 1));
  v.set(m.u8.subarray(lin(a), lin(a) + n));
  return v;
}
const view = (u8, T) => new T(u8.buffer);
const sat = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const QNAN32 = 0xffc00000,
  QNAN64 = 0xfff8000000000000n;

export function ssex(m, I) {
  if (I.op === 'popcnt') {
    const v = iRead(m, I.s, I.w);
    let n = 0;
    for (let x = v; x; x &= x - 1n) n++;
    iWrite(m, I.d, I.w, BigInt(n));
    setExpl(m, v === 0n ? 0x40 : 0);
    return;
  }
  if (I.op === 'crc32') return crc32(m, I);
  if (FLAGOPS[I.op]) return setExpl(m, FLAGOPS[I.op](m, rflags(m)) & 0x8d5);
  const op = I.sop;
  switch (op) {
    case 'pcmpestri':
    case 'pcmpestrm':
    case 'pcmpistri':
    case 'pcmpistrm':
      return pcmpstr(m, I, op);
    case 'ptest': {
      const d = xget(m, I.d),
        s = src(m, I.s);
      let z = 0,
        c = 0;
      for (let i = 0; i < 16; i++) {
        z |= d[i] & s[i];
        c |= ~d[i] & s[i];
      }
      setExpl(m, (z ? 0 : 0x40) | (c ? 0 : 1));
      return;
    }
    case 'pextrb':
    case 'pextrw':
    case 'pextrd':
    case 'extractps': {
      const n = I.sz,
        k = Number(I.s2.v) & (16 / n - 1),
        x = xget(m, I.s),
        dv = new DataView(x.buffer),
        v = n === 1 ? x[k] : n === 2 ? dv.getUint16(k * 2, true) : n === 4 ? dv.getUint32(k * 4, true) : 0;
      if (n === 8) iWrite(m, I.d, 8, dv.getBigUint64((Number(I.s2.v) & 1) * 8, true));
      else if (I.d.k === 'r')
        iWrite(m, I.d, I.w === 8 ? 8 : 4, BigInt(v)); // zero-extended into the register
      else iWrite(m, I.d, n, BigInt(v));
      return;
    }
    case 'pinsrb':
    case 'pinsrw':
    case 'pinsrd': {
      const n = I.sz,
        k = Number(I.s2.v) & (16 / n - 1),
        v = xget(m, I.d),
        x = iRead(m, I.s, n),
        dv = new DataView(v.buffer);
      if (n === 1) v[k] = Number(x);
      else if (n === 2) dv.setUint16(k * 2, Number(x), true);
      else if (n === 4) dv.setUint32(k * 4, Number(x), true);
      else dv.setBigUint64((Number(I.s2.v) & 1) * 8, x, true);
      xset(m, I.d, v);
      return;
    }
    default:
      xset(m, I.d, compute(m, I, op));
  }
}

// the ops whose result is the destination xmm register
function compute(m, I, op) {
  const d = xget(m, I.d),
    s = src(m, I.s, I.msz || 16),
    imm = I.s2 ? Number(I.s2.v & 0xffn) : 0;
  const o = new Uint8Array(16);
  const lanes = (T, f) => {
    const A = view(d, T),
      B = view(s, T),
      O = view(o, T);
    for (let i = 0; i < A.length; i++) O[i] = f(A[i], B[i], i);
    return o;
  };
  const pairs = (T, f) => {
    // horizontal: the low half from pairs of d, the high half from pairs of s
    const A = view(d, T),
      B = view(s, T),
      O = view(o, T),
      h = A.length / 2;
    for (let i = 0; i < h; i++) {
      O[i] = f(A[2 * i], A[2 * i + 1]);
      O[h + i] = f(B[2 * i], B[2 * i + 1]);
    }
    return o;
  };
  if (op in FP) return fpPacked(d, s, op);
  switch (op) {
    // SSE2 integer
    case 'paddsb':
      return lanes(Int8Array, (a, b) => sat(a + b, -128, 127));
    case 'paddsw':
      return lanes(Int16Array, (a, b) => sat(a + b, -32768, 32767));
    case 'psubsb':
      return lanes(Int8Array, (a, b) => sat(a - b, -128, 127));
    case 'psubsw':
      return lanes(Int16Array, (a, b) => sat(a - b, -32768, 32767));
    case 'pminsw':
      return lanes(Int16Array, (a, b) => Math.min(a, b));
    case 'pmaxsw':
      return lanes(Int16Array, (a, b) => Math.max(a, b));
    case 'pavgw':
      return lanes(Uint16Array, (a, b) => (a + b + 1) >> 1);
    case 'pmulhw':
      return lanes(Int16Array, (a, b) => (a * b) >> 16);
    case 'pmaddwd': {
      const A = view(d, Int16Array),
        B = view(s, Int16Array),
        O = view(o, Int32Array);
      for (let i = 0; i < 4; i++) O[i] = A[2 * i] * B[2 * i] + A[2 * i + 1] * B[2 * i + 1];
      return o;
    }
    // SSE3 loads
    case 'lddqu':
    case 'movntdqa':
      return s;
    // SSSE3
    case 'pshufb':
      for (let i = 0; i < 16; i++) o[i] = s[i] & 0x80 ? 0 : d[s[i] & 15];
      return o;
    case 'phaddw':
      return pairs(Int16Array, (a, b) => a + b);
    case 'phaddd':
      return pairs(Int32Array, (a, b) => a + b);
    case 'phaddsw':
      return pairs(Int16Array, (a, b) => sat(a + b, -32768, 32767));
    case 'phsubw':
      return pairs(Int16Array, (a, b) => a - b);
    case 'phsubd':
      return pairs(Int32Array, (a, b) => a - b);
    case 'phsubsw':
      return pairs(Int16Array, (a, b) => sat(a - b, -32768, 32767));
    case 'pmaddubsw': {
      const B = view(s, Int8Array),
        O = view(o, Int16Array);
      for (let i = 0; i < 8; i++) O[i] = sat(d[2 * i] * B[2 * i] + d[2 * i + 1] * B[2 * i + 1], -32768, 32767);
      return o;
    }
    case 'psignb':
      return lanes(Int8Array, (a, b) => (b < 0 ? -a : b === 0 ? 0 : a));
    case 'psignw':
      return lanes(Int16Array, (a, b) => (b < 0 ? -a : b === 0 ? 0 : a));
    case 'psignd':
      return lanes(Int32Array, (a, b) => (b < 0 ? -a : b === 0 ? 0 : a));
    case 'pmulhrsw':
      return lanes(Int16Array, (a, b) => (((a * b) >> 14) + 1) >> 1);
    case 'pabsb':
      return lanes(Int8Array, (a, b) => Math.abs(b));
    case 'pabsw':
      return lanes(Int16Array, (a, b) => Math.abs(b));
    case 'pabsd':
      return lanes(Int32Array, (a, b) => Math.abs(b));
    case 'palignr': {
      const t = new Uint8Array(32);
      t.set(s, 0);
      t.set(d, 16);
      for (let i = 0; i < 16; i++) o[i] = i + imm < 32 ? t[i + imm] : 0;
      return o;
    }
    default:
      return sse41(m, I, op, d, s, imm, o, lanes);
  }
}

// SSE4.1 (and pcmpgtq): blends, pmovsx/zx, 32/64-bit lanes, phminposuw, mpsadbw, insertps
function sse41(m, I, op, d, s, imm, o, lanes) {
  switch (op) {
    case 'pblendvb':
    case 'blendvps':
    case 'blendvpd': {
      const x0 = xget(m, { k: 'x', r: 0 }),
        L = op === 'pblendvb' ? 1 : op === 'blendvps' ? 4 : 8;
      for (let i = 0; i < 16; i++) o[i] = x0[(i | (L - 1)) & 15] & 0x80 ? s[i] : d[i];
      return o;
    }
    case 'blendps':
    case 'blendpd':
    case 'pblendw': {
      const L = op === 'blendps' ? 4 : op === 'blendpd' ? 8 : 2;
      for (let i = 0; i < 16; i++) o[i] = (imm >> ((i / L) | 0)) & 1 ? s[i] : d[i];
      return o;
    }
    case 'pmovsxbw':
    case 'pmovsxbd':
    case 'pmovsxbq':
    case 'pmovsxwd':
    case 'pmovsxwq':
    case 'pmovsxdq':
    case 'pmovzxbw':
    case 'pmovzxbd':
    case 'pmovzxbq':
    case 'pmovzxwd':
    case 'pmovzxwq':
    case 'pmovzxdq': {
      const SZ = { b: 1, w: 2, d: 4, q: 8 },
        a = SZ[op[6]],
        b = SZ[op[7]],
        sg = op[4] === 's',
        sv = new DataView(s.buffer),
        ov = new DataView(o.buffer);
      for (let i = 0; i < 16 / b; i++) {
        let x =
          a === 1
            ? sg
              ? sv.getInt8(i)
              : sv.getUint8(i)
            : a === 2
              ? sg
                ? sv.getInt16(2 * i, true)
                : sv.getUint16(2 * i, true)
              : sg
                ? sv.getInt32(4 * i, true)
                : sv.getUint32(4 * i, true);
        if (b === 2) ov.setInt16(2 * i, x, true);
        else if (b === 4) ov.setInt32(4 * i, x, true);
        else ov.setBigInt64(8 * i, BigInt(x), true);
      }
      return o;
    }
    default:
      return sse41b(m, I, op, d, s, imm, o, lanes);
  }
}
function sse41b(m, I, op, d, s, imm, o, lanes) {
  switch (op) {
    case 'pmuldq': {
      const A = view(d, Int32Array),
        B = view(s, Int32Array),
        O = view(o, BigInt64Array);
      for (let i = 0; i < 2; i++) O[i] = BigInt(A[2 * i]) * BigInt(B[2 * i]);
      return o;
    }
    case 'pmulld':
      return lanes(Int32Array, (a, b) => Math.imul(a, b));
    case 'pcmpeqq':
      return lanes(BigUint64Array, (a, b) => (a === b ? 0xffffffffffffffffn : 0n));
    case 'pcmpgtq':
      return lanes(BigInt64Array, (a, b) => (a > b ? -1n : 0n));
    case 'packusdw': {
      const A = view(d, Int32Array),
        B = view(s, Int32Array),
        O = view(o, Uint16Array);
      for (let i = 0; i < 4; i++) {
        O[i] = sat(A[i], 0, 65535);
        O[i + 4] = sat(B[i], 0, 65535);
      }
      return o;
    }
    case 'pminsb':
    case 'pminsd':
    case 'pminuw':
    case 'pminud':
    case 'pmaxsb':
    case 'pmaxsd':
    case 'pmaxuw':
    case 'pmaxud': {
      const T = { sb: Int8Array, sd: Int32Array, uw: Uint16Array, ud: Uint32Array }[op.slice(4)];
      return lanes(T, op.startsWith('pmin') ? (a, b) => Math.min(a, b) : (a, b) => Math.max(a, b));
    }
    case 'phminposuw': {
      const B = view(s, Uint16Array),
        O = view(o, Uint16Array);
      let k = 0;
      for (let i = 1; i < 8; i++) if (B[i] < B[k]) k = i;
      O[0] = B[k];
      O[1] = k;
      return o;
    }
    case 'mpsadbw': {
      const O = view(o, Uint16Array),
        dp = imm & 4,
        sp = (imm & 3) * 4;
      for (let i = 0; i < 8; i++) {
        let t = 0;
        for (let j = 0; j < 4; j++) t += Math.abs(d[dp + i + j] - s[sp + j]);
        O[i] = t;
      }
      return o;
    }
    case 'insertps': {
      const v = view(s, Uint32Array),
        O = view(o, Uint32Array);
      o.set(d);
      O[(imm >> 4) & 3] = I.s.k === 'x' ? v[(imm >> 6) & 3] : v[0];
      for (let i = 0; i < 4; i++) if ((imm >> i) & 1) O[i] = 0;
      return o;
    }
    default:
      return fpMore(m, I, op, d, s, imm, o);
  }
}

// packed float: name -> [lane bytes, function]; NaN operands follow the SSE rule: the first NaN operand (quieted)
// is the result, and an invalid result with no NaN operand is the default NaN
const ar = {
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => a / b,
  sqrt: (a, b) => Math.sqrt(b),
};
const FP = {};
for (const [k, f] of Object.entries(ar)) {
  FP[k + 'ps'] = [4, f];
  FP[k + 'pd'] = [8, f];
}
for (const k of ['min', 'max']) {
  FP[k + 'ps'] = [4, k];
  FP[k + 'pd'] = [8, k];
}
function fpPacked(d, s, op, fo) {
  const [L, f0] = FP[op],
    f = fo || f0,
    o = new Uint8Array(16),
    dd = new DataView(d.buffer),
    sd = new DataView(s.buffer),
    od = new DataView(o.buffer);
  for (let i = 0; i < 16; i += L) {
    const a = L === 4 ? dd.getFloat32(i, true) : dd.getFloat64(i, true),
      b = L === 4 ? sd.getFloat32(i, true) : sd.getFloat64(i, true);
    if (typeof f === 'string') {
      // min/max: the second operand when either is NaN or both are zero
      const first = f === 'min' ? a < b : a > b;
      o.set((first ? d : s).subarray(i, i + L), i);
      continue;
    }
    const one = f === ar.sqrt;
    if (!one && Number.isNaN(a)) quiet(d, o, i, L);
    else if (Number.isNaN(b)) quiet(s, o, i, L);
    else {
      const r = f(a, b);
      if (Number.isNaN(r)) {
        if (L === 4) od.setUint32(i, QNAN32, true);
        else od.setBigUint64(i, QNAN64, true);
      } else if (L === 4) od.setFloat32(i, r, true);
      else od.setFloat64(i, r, true);
    }
  }
  return o;
}
function quiet(from, o, i, L) {
  o.set(from.subarray(i, i + L), i);
  if (L === 4) o[i + 2] |= 0x40;
  else o[i + 6] |= 0x08;
}

// float <-> int conversions, SSE3 horizontal/addsub, SSE4.1 round, dpps/dppd
function fpMore(m, I, op, d, s, imm, o) {
  const sv = new DataView(s.buffer),
    dv = new DataView(d.buffer),
    ov = new DataView(o.buffer);
  const f32 = (v, i) => v.getFloat32(i * 4, true),
    f64 = (v, i) => v.getFloat64(i * 8, true);
  const toI32 = (x, trunc) => {
    const r = trunc ? Math.trunc(x) : rint(x, (mxcsr(m) >> 13) & 3);
    return Number.isNaN(r) || r >= 2 ** 31 || r < -(2 ** 31) ? 0x80000000 | 0 : r;
  };
  switch (op) {
    case 'cvtps2pd':
      for (let i = 0; i < 2; i++) ov.setFloat64(i * 8, widen(sv.getUint32(i * 4, true)), true);
      for (let i = 0; i < 2; i++)
        if (Number.isNaN(f32(sv, i))) ov.setBigUint64(i * 8, nan32to64(sv.getUint32(i * 4, true)), true);
      return o;
    case 'cvtpd2ps':
      for (let i = 0; i < 2; i++) {
        const x = f64(sv, i);
        if (Number.isNaN(x)) ov.setUint32(i * 4, nan64to32(sv.getBigUint64(i * 8, true)), true);
        else ov.setFloat32(i * 4, x, true);
      }
      return o;
    case 'cvtdq2ps':
      for (let i = 0; i < 4; i++) ov.setFloat32(i * 4, sv.getInt32(i * 4, true), true);
      return o;
    case 'cvtdq2pd':
      for (let i = 0; i < 2; i++) ov.setFloat64(i * 8, sv.getInt32(i * 4, true), true);
      return o;
    case 'cvtps2dq':
    case 'cvttps2dq':
      for (let i = 0; i < 4; i++) ov.setInt32(i * 4, toI32(f32(sv, i), op === 'cvttps2dq'), true);
      return o;
    case 'cvtpd2dq':
    case 'cvttpd2dq':
      for (let i = 0; i < 2; i++) ov.setInt32(i * 4, toI32(f64(sv, i), op === 'cvttpd2dq'), true);
      return o;
    case 'haddpd':
    case 'hsubpd': {
      const f = op === 'haddpd' ? ar.add : ar.sub;
      const r = [fp2(dv, 0, dv, 8, 8, f), fp2(sv, 0, sv, 8, 8, f)];
      r.forEach((x, i) => o.set(x, i * 8));
      return o;
    }
    case 'haddps':
    case 'hsubps': {
      const f = op === 'haddps' ? ar.add : ar.sub;
      const r = [fp2(dv, 0, dv, 4, 4, f), fp2(dv, 8, dv, 12, 4, f), fp2(sv, 0, sv, 4, 4, f), fp2(sv, 8, sv, 12, 4, f)];
      r.forEach((x, i) => o.set(x, i * 4));
      return o;
    }
    case 'addsubpd':
    case 'addsubps': {
      const L = op === 'addsubpd' ? 8 : 4;
      for (let i = 0, k = 0; i < 16; i += L, k++) o.set(fp2(dv, i, sv, i, L, k & 1 ? ar.add : ar.sub), i);
      return o;
    }
    case 'roundps':
    case 'roundpd':
    case 'roundss':
    case 'roundsd': {
      const L = op.endsWith('d') ? 8 : 4,
        n = op[5] === 'p' ? 16 / L : 1,
        mode = imm & 4 ? (mxcsr(m) >> 13) & 3 : imm & 3;
      o.set(d);
      for (let i = 0; i < n; i++) {
        const x = L === 4 ? f32(sv, i) : f64(sv, i);
        if (Number.isNaN(x)) quiet(s, o, i * L, L);
        else if (L === 4) ov.setFloat32(i * 4, rint(x, mode), true);
        else ov.setFloat64(i * 8, rint(x, mode), true);
      }
      return o;
    }
    case 'dpps': {
      const p = [0, 1, 2, 3].map((i) => ((imm >> (4 + i)) & 1 ? Math.fround(f32(dv, i) * f32(sv, i)) : 0));
      const r = Math.fround(Math.fround(p[0] + p[1]) + Math.fround(p[2] + p[3]));
      for (let i = 0; i < 4; i++) ov.setFloat32(i * 4, (imm >> i) & 1 ? r : 0, true);
      return o;
    }
    case 'dppd': {
      const p = [0, 1].map((i) => ((imm >> (4 + i)) & 1 ? f64(dv, i) * f64(sv, i) : 0));
      const r = p[0] + p[1];
      for (let i = 0; i < 2; i++) ov.setFloat64(i * 8, (imm >> i) & 1 ? r : 0, true);
      return o;
    }
    default:
      throw new Error(`no interpreter for ${op} at 0x${I.rip.toString(16)}`);
  }
}
// one float op on lanes at byte offsets i (of a) and j (of b), with the NaN rule of fpPacked; returns L bytes
function fp2(a, i, b, j, L, f) {
  const d = new Uint8Array(L),
    s = new Uint8Array(L);
  for (let k = 0; k < L; k++) {
    d[k] = a.getUint8(i + k);
    s[k] = b.getUint8(j + k);
  }
  const x = new Uint8Array(16),
    y = new Uint8Array(16);
  x.set(d);
  y.set(s);
  return fpPacked(x, y, L === 4 ? 'addps' : 'addpd', f).subarray(0, L);
}
// round to an integer: 0 nearest even, 1 down, 2 up, 3 toward zero (the sign of a zero result is kept)
function rint(x, mode) {
  if (!Number.isFinite(x)) return x;
  let r;
  if (mode === 1) r = Math.floor(x);
  else if (mode === 2) r = Math.ceil(x);
  else if (mode === 3) r = Math.trunc(x);
  else {
    const f = Math.floor(x),
      t = x - f;
    r = t < 0.5 ? f : t > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1;
  }
  return r === 0 && (x < 0 || Object.is(x, -0)) ? -0 : r;
}
const widen = (bits) => new Float32Array(new Uint32Array([bits]).buffer)[0];
const nan32to64 = (b) => (BigInt(b & 0x80000000) << 32n) | 0x7ff8000000000000n | (BigInt(b & 0x3fffff) << 29n);
const nan64to32 = (b) => (Number(b >> 32n) & 0x80000000) | 0x7fc00000 | Number((b >> 29n) & 0x3fffffn);

// lahf/sahf (AH <-> SF ZF AF PF CF; x86-64-v2 has them in 64-bit mode), cmc/clc/stc: return the new flags
const FLAGOPS = {
  lahf: (m, f) => {
    m.q[0] = (m.q[0] & ~0xff00n) | BigInt(((f & 0xd5) | 2) << 8);
    return f;
  },
  sahf: (m, f) => (f & 0x800) | (Number((m.q[0] >> 8n) & 0xffn) & 0xd5),
  cmc: (m, f) => f ^ 1,
  clc: (m, f) => f & ~1,
  stc: (m, f) => f | 1,
};

// pcmpestri/pcmpestrm/pcmpistri/pcmpistrm (SSE4.2): compare the string in xmm (first operand, "a") with the one in
// xmm/m128 ("b"). imm8: bits 1:0 element (ub, uw, sb, sw), 3:2 aggregation (equal any, ranges, equal each, equal
// ordered), 5:4 polarity (+, -, +, masked -), 6 index MSB / byte-or-word mask. Lengths: explicit = |eax| or |rax| (a)
// and |edx| or |rdx| (b) saturated to the element count, implicit = up to the first zero element. Elements past a
// length are invalid and the result bit is forced as the manual's table says. The i forms write the index (or the
// element count when no bit is set) to ecx; the m forms write xmm0. CF = result != 0, ZF = b is short, SF = a is short,
// OF = result bit 0, AF = PF = 0.
function pcmpstr(m, I, op) {
  const imm = Number(I.s2.v & 0xffn),
    word = imm & 1,
    n = word ? 8 : 16,
    T = [Uint8Array, Uint16Array, Int8Array, Int16Array][imm & 3],
    A = view(xget(m, I.d), T),
    B = view(src(m, I.s), T),
    agg = (imm >> 2) & 3;
  const len = (v, X) => {
    if (op[4] === 'e') {
      const x = I.w === 8 ? BigInt.asIntN(64, m.q[v]) : BigInt.asIntN(32, m.q[v] & 0xffffffffn),
        a = x < 0n ? -x : x;
      return a > BigInt(n) ? n : Number(a);
    }
    let k = 0;
    while (k < n && X[k] !== 0) k++;
    return k;
  };
  const la = len(0, A),
    lb = len(2, B);
  // bool[i][j]: a[i] against b[j], with the forced value when either element is past its length
  const bool = (i, j) => {
    const va = i < la,
      vb = j < lb;
    if (!va || !vb) return agg === 3 ? !va : agg === 2 ? !va && !vb : false;
    if (agg === 1) return i & 1 ? B[j] <= A[i] : B[j] >= A[i];
    return A[i] === B[j];
  };
  let r = 0;
  for (let j = 0; j < n; j++) {
    let v = false;
    if (agg === 0) for (let i = 0; i < n && !v; i++) v = bool(i, j);
    else if (agg === 1) for (let i = 0; i < n && !v; i += 2) v = bool(i, j) && bool(i + 1, j);
    else if (agg === 2) v = bool(j, j);
    else {
      v = true;
      for (let k = 0; k < n - j && v; k++) v = bool(k, j + k);
    }
    if (v) r |= 1 << j;
  }
  const all = (1 << n) - 1,
    pol = (imm >> 4) & 3;
  if (pol === 1) r ^= all;
  else if (pol === 3) r ^= (1 << lb) - 1;
  setExpl(m, (r ? 1 : 0) | (lb < n ? 0x40 : 0) | (la < n ? 0x80 : 0) | (r & 1 ? 0x800 : 0));
  if (op.endsWith('i')) {
    const idx = !r ? n : imm & 0x40 ? 31 - Math.clz32(r) : 31 - Math.clz32(r & -r);
    m.q[1] = BigInt(idx);
    return;
  }
  const o = new Uint8Array(16);
  if (imm & 0x40) {
    const O = view(o, word ? Uint16Array : Uint8Array);
    for (let j = 0; j < n; j++) O[j] = (r >> j) & 1 ? -1 : 0;
  } else {
    o[0] = r & 0xff;
    o[1] = r >> 8;
  }
  xset(m, { k: 'x', r: 0 }, o);
}

// crc32 (SSE4.2): CRC-32C (Castagnoli, reflected 0x82f63b78) of the source bytes, folded into the low 32 bits of the
// destination; the result is zero-extended to 64 bits
const CRC = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1;
  CRC[i] = c;
}
function crc32(m, I) {
  let c = Number(iRead(m, I.d, 4)),
    v = iRead(m, I.s, I.sz);
  for (let k = 0; k < I.sz; k++, v >>= 8n) c = CRC[(c ^ Number(v & 0xffn)) & 0xff] ^ (c >>> 8);
  iWrite(m, I.d, 8, BigInt(c >>> 0));
}
