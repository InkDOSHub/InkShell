// What: SSE/SSE2 in the interpreter: scalar float (ss/sd), conversions, and packed integer ops on the xmm registers.
// Next: cpu/interp.mjs calls sse(); jit/ops.mjs SIMD lists the packed ops the JIT does with wasm SIMD instead.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { MASK, XMM } from './consts.mjs?v=2';
import { setExpl } from './flags.mjs?v=2';
import { iAddr, iRead, iWrite, mset, sx, xget, xset } from './interp.mjs?v=18';
import { lin } from './machine.mjs?v=4';

// SSE2 integer ops on 16-byte lanes.
export function sse(m, I) {
  const q = m.q;
  switch (I.op) {
    case 'movx':
      xset(m, I.d, xget(m, I.s));
      return;
    case 'movsd_ss': {
      const n = I.sw;
      if (I.d.k === 'm') {
        const v = xget(m, I.s);
        const a = iAddr(m, I.d);
        lin(a + BigInt(n - 1));
        m.u8.set(v.subarray(0, n), lin(a));
        return;
      }
      if (I.s.k === 'm') {
        const a = iAddr(m, I.s),
          v = new Uint8Array(16);
        v.set(m.u8.subarray(lin(a), lin(a) + n));
        xset(m, I.d, v);
        return;
      }
      const v = xget(m, I.d);
      v.set(xget(m, I.s).subarray(0, n));
      xset(m, I.d, v);
      return;
    }
    case 'movd_to': {
      const v = new Uint8Array(16);
      new DataView(v.buffer).setBigUint64(0, iRead(m, I.s, I.w), true);
      xset(m, I.d, v);
      return;
    }
    case 'movd_from':
      iWrite(m, I.d, I.w, m.dv.getBigUint64(XMM + I.s.r * 16, true) & MASK[I.w]);
      return;
    case 'movq_x': {
      if (I.d.k === 'm') {
        mset(m, iAddr(m, I.d), 8, m.dv.getBigUint64(XMM + I.s.r * 16, true));
        return;
      }
      const v = new Uint8Array(16);
      v.set(xget(m, I.s).subarray(0, 8));
      xset(m, I.d, v);
      return;
    }
    case 'movlp':
    case 'movhp': {
      const off = I.op === 'movhp' ? 8 : 0;
      if (I.d.k === 'm') {
        const a = iAddr(m, I.d);
        m.u8.set(xget(m, I.s).subarray(off, off + 8), lin(a));
        return;
      }
      const v = xget(m, I.d),
        a = iAddr(m, I.s);
      v.set(m.u8.subarray(lin(a), lin(a) + 8), off);
      xset(m, I.d, v);
      return;
    }
    case 'movddup':
    case 'movsldup':
    case 'movshdup':
      return dup(m, I);
    case 'movhlps':
    case 'movlhps': {
      const v = xget(m, I.d),
        s = xget(m, I.s);
      if (I.op === 'movhlps') v.set(s.subarray(8, 16), 0);
      else v.set(s.subarray(0, 8), 8);
      xset(m, I.d, v);
      return;
    }
    case 'pmovmskb': {
      const v = xget(m, I.s);
      let r = 0;
      for (let i = 0; i < 16; i++) r |= (v[i] >> 7) << i;
      iWrite(m, I.d, 4, BigInt(r));
      return;
    }
    case 'pshufd': {
      const s = new Uint32Array(xget(m, I.s).buffer),
        o = new Uint32Array(4),
        im = Number(I.s2.v & 0xffn);
      for (let i = 0; i < 4; i++) o[i] = s[(im >> (2 * i)) & 3];
      xset(m, I.d, new Uint8Array(o.buffer));
      return;
    }
    default:
      return sse2(m, I);
  }
}

function sse2(m, I) {
  const q = m.q;
  switch (I.op) {
    case 'pshuflw':
    case 'pshufhw': {
      const s = new Uint16Array(xget(m, I.s).buffer),
        o = new Uint16Array(s),
        im = Number(I.s2.v & 0xffn),
        base = I.op === 'pshufhw' ? 4 : 0;
      for (let i = 0; i < 4; i++) o[base + i] = s[base + ((im >> (2 * i)) & 3)];
      xset(m, I.d, new Uint8Array(o.buffer));
      return;
    }
    case 'shufp': {
      const d = xget(m, I.d),
        s = xget(m, I.s),
        im = Number(I.s2.v & 0xffn),
        o = new Uint8Array(16);
      if (I.pd) {
        o.set(d.subarray((im & 1) * 8, (im & 1) * 8 + 8), 0);
        o.set(s.subarray(((im >> 1) & 1) * 8, ((im >> 1) & 1) * 8 + 8), 8);
      } else {
        const D = new Uint32Array(d.buffer),
          S = new Uint32Array(s.buffer),
          O = new Uint32Array(o.buffer);
        O[0] = D[im & 3];
        O[1] = D[(im >> 2) & 3];
        O[2] = S[(im >> 4) & 3];
        O[3] = S[(im >> 6) & 3];
      }
      xset(m, I.d, o);
      return;
    }
    case 'psimm':
    case 'psreg': {
      const v = xget(m, I.d),
        n =
          I.op === 'psimm'
            ? Number(I.s.v & 0xffn)
            : Number(
                new DataView(xget(m, I.s).buffer).getBigUint64(0, true) > 255n
                  ? 255n
                  : new DataView(xget(m, I.s).buffer).getBigUint64(0, true),
              );
      xset(m, I.d, packedShift(v, I.sop, n));
      return;
    }
    case 'sse':
      xset(m, I.d, packedOp(I.sop, xget(m, I.d), xget(m, I.s)));
      return;
    case 'cvtsi2f': {
      const v = xget(m, I.d),
        x = new DataView(v.buffer),
        n = Number(sx(iRead(m, I.s, I.w), I.w));
      if (I.sz === 8) x.setFloat64(0, n, true);
      else x.setFloat32(0, n, true);
      xset(m, I.d, v);
      return;
    }
    case 'cvtf2si': {
      const f = fget(m, I.s, I.sz);
      let r = I.trunc ? Math.trunc(f) : roundEven(f);
      const lim = I.w === 8 ? 2 ** 63 : 2 ** 31;
      iWrite(
        m,
        I.d,
        I.w,
        !Number.isFinite(r) || r >= lim || r < -lim ? 1n << BigInt(I.w * 8 - 1) : BigInt.asUintN(I.w * 8, BigInt(r)),
      );
      return;
    }
    case 'fcom': {
      // ZF PF CF: unordered 111, less 001, equal 100, greater 000
      const a = fget(m, I.d, I.sz),
        b = fget(m, I.s, I.sz);
      setExpl(m, Number.isNaN(a) || Number.isNaN(b) ? 0x45 : a < b ? 0x1 : a === b ? 0x40 : 0);
      return;
    }
    case 'cvtf2f': {
      const f = fget(m, I.s, I.sz),
        v = xget(m, I.d),
        x = new DataView(v.buffer);
      if (I.sz === 8) x.setFloat32(0, f, true);
      else x.setFloat64(0, f, true);
      xset(m, I.d, v);
      return;
    }
    default:
      return sse3(m, I);
  }
}

function sse3(m, I) {
  const q = m.q;
  switch (I.op) {
    case 'movmsk': {
      const v = xget(m, I.s);
      let r = 0;
      for (let i = 0; i < 16 / I.sz; i++) r |= (v[(i + 1) * I.sz - 1] >> 7) << i;
      iWrite(m, I.d, 4, BigInt(r));
      return;
    }
    case 'fp': {
      const a = fget(m, I.d, I.sz),
        b = fget(m, I.s, I.sz),
        R = I.sz === 4 ? Math.fround : (x) => x;
      // min/max return the second operand when either is NaN or both are zero (Intel)
      const r = {
        add: () => a + b,
        sub: () => a - b,
        mul: () => a * b,
        div: () => a / b,
        sqrt: () => Math.sqrt(b),
        min: () => (a < b ? a : b),
        max: () => (a > b ? a : b),
      }[I.sop]();
      const v = xget(m, I.d),
        x = new DataView(v.buffer);
      if (I.sz === 8) x.setFloat64(0, R(r), true);
      else x.setFloat32(0, R(r), true);
      xset(m, I.d, v);
      return;
    }
    default:
      return sse4(m, I);
  }
}
// X86-WINE-NEXT: pextrw, pinsrw, packed conversions and packed float math
function sse4(m, I) {
  switch (I.op) {
    case 'pextrw': {
      const v = xget(m, I.s),
        k = Number(I.s2.v & 7n) * 2;
      iWrite(m, I.d, 4, BigInt(v[k] | (v[k + 1] << 8)));
      return;
    }
    case 'pinsrw': {
      const v = xget(m, I.d),
        k = Number(I.s2.v & 7n) * 2,
        x = Number(iRead(m, I.s, 2) & 0xffffn);
      v[k] = x & 255;
      v[k + 1] = x >> 8;
      xset(m, I.d, v);
      return;
    }
    case 'cvtp': {
      // packed: int32 <-> float, float <-> double; a float out of int32 range or NaN gives 0x80000000 (as cvtf2si)
      const s = new DataView(xget(m, I.s).buffer),
        o = new DataView(new ArrayBuffer(16)),
        i32 = (f) => (Number.isFinite(f) && f < 2 ** 31 && f >= -(2 ** 31) ? f | 0 : -0x80000000);
      const cv = I.cv;
      if (cv === 'dq2ps') for (let i = 0; i < 4; i++) o.setFloat32(i * 4, s.getInt32(i * 4, true), true);
      else if (cv === 'ps2dq' || cv === 'tps2dq')
        for (let i = 0; i < 4; i++) {
          const f = s.getFloat32(i * 4, true);
          o.setInt32(i * 4, i32(cv === 'tps2dq' ? Math.trunc(f) : roundEven(f)), true);
        }
      else if (cv === 'ps2pd') for (let i = 0; i < 2; i++) o.setFloat64(i * 8, s.getFloat32(i * 4, true), true);
      else if (cv === 'pd2ps') for (let i = 0; i < 2; i++) o.setFloat32(i * 4, s.getFloat64(i * 8, true), true);
      else if (cv === 'dq2pd') for (let i = 0; i < 2; i++) o.setFloat64(i * 8, s.getInt32(i * 4, true), true);
      else
        for (let i = 0; i < 2; i++) {
          const f = s.getFloat64(i * 8, true);
          o.setInt32(i * 4, i32(cv === 'tpd2dq' ? Math.trunc(f) : roundEven(f)), true);
        }
      xset(m, I.d, new Uint8Array(o.buffer));
      return;
    }
    case 'fpp':
      return xset(m, I.d, packedFp(xget(m, I.d), xget(m, I.s), I.sop, I.sz));
    default:
      throw new Error(`no interpreter for ${I.op} at 0x${I.rip.toString(16)}`);
  }
}
// X86-WINE-NEXT: addps/pd ... sqrtps/pd lane by lane with the SSE NaN rules: a NaN operand comes out quieted (the first
// one when both are), min/max give the second operand when either is NaN (or both are zero), an invalid result
// (inf - inf, 0 / 0, sqrt of a negative) is the default NaN (sign set). float32 math in doubles, then rounded once: exact.
function packedFp(av, bv, op, sz) {
  const a = new DataView(av.buffer),
    b = new DataView(bv.buffer),
    o = new DataView(new ArrayBuffer(16)),
    f4 = sz === 4,
    get = (v, i) => (f4 ? v.getFloat32(i, true) : v.getFloat64(i, true)),
    nan = (v, i) => (f4 ? (v.getUint32(i, true) & 0x7fffffff) > 0x7f800000 : Number.isNaN(v.getFloat64(i, true))),
    copy = (v, i, quiet) => {
      if (f4) o.setUint32(i, v.getUint32(i, true) | (quiet ? 0x400000 : 0), true);
      else o.setBigUint64(i, v.getBigUint64(i, true) | (quiet ? 1n << 51n : 0n), true);
    };
  for (let i = 0; i < 16; i += sz) {
    const x = get(a, i),
      y = get(b, i);
    if (op === 'min' || op === 'max') {
      if (nan(a, i) || nan(b, i) || (x === 0 && y === 0) || !(op === 'min' ? x < y : x > y)) copy(b, i, false);
      else copy(a, i, false);
      continue;
    }
    if (op !== 'sqrt' && nan(a, i)) copy(a, i, true);
    else if (nan(b, i)) copy(b, i, true);
    else {
      const r = { add: x + y, sub: x - y, mul: x * y, div: x / y, sqrt: Math.sqrt(y) }[op];
      if (Number.isNaN(r)) {
        if (f4) o.setUint32(i, 0xffc00000, true);
        else o.setBigUint64(i, 0xfff8000000000000n, true);
      } else if (f4) o.setFloat32(i, r, true);
      else o.setFloat64(i, r, true);
    }
  }
  return new Uint8Array(o.buffer);
}
function fget(m, o, sz) {
  const v =
    o.k === 'x'
      ? xget(m, o)
      : (() => {
          const a = iAddr(m, o),
            b = new Uint8Array(16);
          b.set(m.u8.subarray(lin(a), lin(a) + sz));
          return b;
        })();
  const x = new DataView(v.buffer);
  return sz === 8 ? x.getFloat64(0, true) : x.getFloat32(0, true);
}
function roundEven(f) {
  const r = Math.round(f);
  return Math.abs(f % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}
function packedShift(v, op, n) {
  const o = new Uint8Array(16);
  if (op === 'psrldq' || op === 'pslldq') {
    if (n > 15) return o;
    if (op === 'psrldq') o.set(v.subarray(n), 0);
    else o.set(v.subarray(0, 16 - n), n);
    return o;
  }
  const lane = { w: 2, d: 4, q: 8 }[op[op.length - 1]],
    bits = lane * 8,
    dvI = new DataView(v.buffer),
    dvO = new DataView(o.buffer);
  for (let i = 0; i < 16; i += lane) {
    let x =
        lane === 8 ? dvI.getBigUint64(i, true) : BigInt(lane === 4 ? dvI.getUint32(i, true) : dvI.getUint16(i, true)),
      r;
    if (op.startsWith('psrl')) r = n >= bits ? 0n : x >> BigInt(n);
    else if (op.startsWith('psll')) r = n >= bits ? 0n : (x << BigInt(n)) & ((1n << BigInt(bits)) - 1n);
    else r = BigInt.asUintN(bits, BigInt.asIntN(bits, x) >> BigInt(Math.min(n, bits - 1)));
    if (lane === 8) dvO.setBigUint64(i, r, true);
    else if (lane === 4) dvO.setUint32(i, Number(r), true);
    else dvO.setUint16(i, Number(r), true);
  }
  return o;
}
function packedOp(op, d, s) {
  const o = new Uint8Array(16);
  const lanes = (L, f, signed = false) => {
    const A = new (
      signed ? { 1: Int8Array, 2: Int16Array, 4: Int32Array }[L] : { 1: Uint8Array, 2: Uint16Array, 4: Uint32Array }[L]
    )(d.buffer);
    const B = new A.constructor(s.buffer),
      O = new A.constructor(o.buffer);
    for (let i = 0; i < 16 / L; i++) O[i] = f(A[i], B[i]);
  };
  const inter = (L, hi) => {
    const n = 8 / L,
      off = hi ? 8 : 0;
    for (let i = 0; i < n; i++) {
      o.set(d.subarray(off + i * L, off + i * L + L), 2 * i * L);
      o.set(s.subarray(off + i * L, off + i * L + L), (2 * i + 1) * L);
    }
  };
  const sat = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
  switch (op) {
    case 'pxor':
      for (let i = 0; i < 16; i++) o[i] = d[i] ^ s[i];
      break;
    case 'por':
      for (let i = 0; i < 16; i++) o[i] = d[i] | s[i];
      break;
    case 'pand':
      for (let i = 0; i < 16; i++) o[i] = d[i] & s[i];
      break;
    case 'pandn':
      for (let i = 0; i < 16; i++) o[i] = ~d[i] & s[i];
      break;
    case 'pcmpeqb':
      lanes(1, (a, b) => (a === b ? 0xff : 0));
      break;
    case 'pcmpeqw':
      lanes(2, (a, b) => (a === b ? 0xffff : 0));
      break;
    case 'pcmpeqd':
      lanes(4, (a, b) => (a === b ? 0xffffffff : 0));
      break;
    case 'pcmpgtb':
      lanes(1, (a, b) => (a > b ? -1 : 0), true);
      break;
    case 'pcmpgtw':
      lanes(2, (a, b) => (a > b ? -1 : 0), true);
      break;
    case 'pcmpgtd':
      lanes(4, (a, b) => (a > b ? -1 : 0), true);
      break;
    case 'pminub':
      lanes(1, (a, b) => Math.min(a, b));
      break;
    case 'pmaxub':
      lanes(1, (a, b) => Math.max(a, b));
      break;
    case 'paddb':
      lanes(1, (a, b) => a + b);
      break;
    case 'paddw':
      lanes(2, (a, b) => a + b);
      break;
    case 'paddd':
      lanes(4, (a, b) => a + b);
      break;
    case 'psubb':
      lanes(1, (a, b) => a - b);
      break;
    case 'psubw':
      lanes(2, (a, b) => a - b);
      break;
    case 'psubd':
      lanes(4, (a, b) => a - b);
      break;
    case 'psubusb':
      lanes(1, (a, b) => Math.max(a - b, 0));
      break;
    case 'psubusw':
      lanes(2, (a, b) => Math.max(a - b, 0));
      break;
    case 'paddusb':
      lanes(1, (a, b) => Math.min(a + b, 255));
      break;
    case 'paddusw':
      lanes(2, (a, b) => Math.min(a + b, 65535));
      break;
    case 'pavgb':
      lanes(1, (a, b) => (a + b + 1) >> 1);
      break;
    case 'pmullw':
      lanes(2, (a, b) => Math.imul(a, b));
      break;
    case 'pmulhuw':
      lanes(2, (a, b) => (a * b) >>> 16);
      break;
    default:
      return packedOp2(op, d, s);
  }
  return o;
}

function packedOp2(op, d, s) {
  const o = new Uint8Array(16);
  const lanes = (L, f, signed = false) => {
    const A = new (
      signed ? { 1: Int8Array, 2: Int16Array, 4: Int32Array }[L] : { 1: Uint8Array, 2: Uint16Array, 4: Uint32Array }[L]
    )(d.buffer);
    const B = new A.constructor(s.buffer),
      O = new A.constructor(o.buffer);
    for (let i = 0; i < 16 / L; i++) O[i] = f(A[i], B[i]);
  };
  const inter = (L, hi) => {
    const n = 8 / L,
      off = hi ? 8 : 0;
    for (let i = 0; i < n; i++) {
      o.set(d.subarray(off + i * L, off + i * L + L), 2 * i * L);
      o.set(s.subarray(off + i * L, off + i * L + L), (2 * i + 1) * L);
    }
  };
  const sat = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
  switch (op) {
    case 'paddq':
    case 'psubq':
    case 'pmuludq': {
      const A = new BigUint64Array(d.buffer),
        B = new BigUint64Array(s.buffer),
        O = new BigUint64Array(o.buffer);
      for (let i = 0; i < 2; i++)
        O[i] =
          op === 'paddq' ? A[i] + B[i] : op === 'psubq' ? A[i] - B[i] : (A[i] & 0xffffffffn) * (B[i] & 0xffffffffn);
      break;
    }
    case 'psadbw': {
      const dv = new DataView(o.buffer);
      for (let h = 0; h < 2; h++) {
        let t = 0;
        for (let i = 0; i < 8; i++) t += Math.abs(d[h * 8 + i] - s[h * 8 + i]);
        dv.setUint16(h * 8, t, true);
      }
      break;
    }
    case 'punpcklbw':
      inter(1, false);
      break;
    case 'punpckhbw':
      inter(1, true);
      break;
    case 'punpcklwd':
      inter(2, false);
      break;
    case 'punpckhwd':
      inter(2, true);
      break;
    case 'punpckldq':
      inter(4, false);
      break;
    case 'punpckhdq':
      inter(4, true);
      break;
    case 'punpcklqdq':
      inter(8, false);
      break;
    case 'punpckhqdq':
      inter(8, true);
      break;
    case 'packuswb': {
      const A = new Int16Array(d.buffer),
        B = new Int16Array(s.buffer);
      for (let i = 0; i < 8; i++) {
        o[i] = sat(A[i], 0, 255);
        o[i + 8] = sat(B[i], 0, 255);
      }
      break;
    }
    case 'packsswb': {
      const A = new Int16Array(d.buffer),
        B = new Int16Array(s.buffer),
        O = new Int8Array(o.buffer);
      for (let i = 0; i < 8; i++) {
        O[i] = sat(A[i], -128, 127);
        O[i + 8] = sat(B[i], -128, 127);
      }
      break;
    }
    case 'packssdw': {
      const A = new Int32Array(d.buffer),
        B = new Int32Array(s.buffer),
        O = new Int16Array(o.buffer);
      for (let i = 0; i < 4; i++) {
        O[i] = sat(A[i], -32768, 32767);
        O[i + 4] = sat(B[i], -32768, 32767);
      }
      break;
    }
    default:
      throw new Error('sse op ' + op);
  }
  return o;
}

// movddup: low double twice; movsldup / movshdup: even / odd singles twice (SSE3)
function dup(m, I) {
  let src;
  if (I.s.k === 'm') {
    const a = lin(iAddr(m, I.s));
    src = m.u8.slice(a, a + (I.op === 'movddup' ? 8 : 16));
  } else src = xget(m, I.s);
  const v = new Uint8Array(16);
  if (I.op === 'movddup') {
    v.set(src.subarray(0, 8), 0);
    v.set(src.subarray(0, 8), 8);
  } else
    for (const q of [0, 8]) {
      const o = q + (I.op === 'movsldup' ? 0 : 4);
      v.set(src.subarray(o, o + 4), q);
      v.set(src.subarray(o, o + 4), q + 4);
    }
  xset(m, I.d, v);
}
