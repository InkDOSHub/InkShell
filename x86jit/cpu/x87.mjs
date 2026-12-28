// What: the x87 FPU (escape opcodes d8-df): an 8-register stack held as f64, with an exact 80-bit copy for moves.
// Next: cpu/decode.mjs makes one 'x87' op per instruction (esc byte, raw ModRM, memory operand); cpu/interp.mjs sends it
// here. The JIT has no x87 (jit/ops.mjs JOPS), so a region ends before each one and the interpreter runs it.
// MIT, clean room: written from the public Intel SDM (vol. 1 ch. 8 "Programming with the x87 FPU", vol. 2 FADD..FYL2XP1).
//
// Precision: values are f64, so long double keeps 53 mantissa bits, not 64 (LIMITS.md). A register filled by fld m80
// keeps the 10 bytes it was loaded from until arithmetic writes it: fld/fstp m80 copies (and fxch, fld st(i), fst st(i)
// between them) are exact. Exception flags are not kept and no #MF is raised (every exception is masked on Linux).

import { rflags, setExpl } from './flags.mjs?v=3';
import { iAddr } from './interp.mjs?v=15';
import { lin } from './machine.mjs?v=3';

// Bytes 512..663 of the CPU state (cpu/consts.mjs: free after xmm); exec zeroes them, so each field reads 0 as its reset value
export const X87 = 512;
const ST = X87, // 8 x f64 by physical register
  FCW = X87 + 64, // control word XOR 0x37f, Linux's reset value (all masked, 64-bit precision, round to nearest)
  FSW = X87 + 66, // status bits C0 C1 C2 C3 (TOP is kept apart)
  TOP = X87 + 68,
  TAG = X87 + 69, // bit p set: physical register p is full
  RAW = X87 + 70, // bit p set: RAWB holds register p's exact 80-bit value
  RAWB = X87 + 72; // 8 x 10 bytes
export const X87_SIZE = 152;
const FCW0 = 0x37f;
const C0 = 0x100,
  C1 = 0x200,
  C2 = 0x400,
  C3 = 0x4000;

export const fcw = (m) => m.dv.getUint16(FCW, true) ^ FCW0;
const setFcw = (m, v) => m.dv.setUint16(FCW, ((v & 0x1f3f) | 0x40) ^ FCW0, true); // bit 6 reads 1, 13..15 read 0
const top = (m) => m.u8[TOP] & 7;
const phys = (m, i) => (top(m) + i) & 7;
export const fsw = (m) => (m.dv.getUint16(FSW, true) & (C0 | C1 | C2 | C3)) | (top(m) << 11);
const setFsw = (m, v) => {
  m.dv.setUint16(FSW, v & (C0 | C1 | C2 | C3), true);
  m.u8[TOP] = (v >> 11) & 7;
};
const setC = (m, c3, c2, c1, c0) =>
  m.dv.setUint16(FSW, (c0 ? C0 : 0) | (c1 ? C1 : 0) | (c2 ? C2 : 0) | (c3 ? C3 : 0), true);
const full = (m, p) => (m.u8[TAG] >> p) & 1;

const get = (m, i) => m.dv.getFloat64(ST + 8 * phys(m, i), true);
const NO = Symbol('not done');
// a computed value (pc: precision control 00 rounds it to single); the exact copy is dropped
function set(m, i, v, pc = true) {
  const p = phys(m, i);
  if (Number.isNaN(v))
    m.dv.setBigUint64(ST + 8 * p, 0xfff8000000000000n, true); // the default NaN ("real indefinite")
  else m.dv.setFloat64(ST + 8 * p, pc && ((fcw(m) >> 8) & 3) === 0 ? Math.fround(v) : v, true);
  m.u8[TAG] |= 1 << p;
  m.u8[RAW] &= ~(1 << p);
}
// a register-to-register move keeps the exact copy
function move(m, to, from) {
  const d = phys(m, to),
    s = phys(m, from);
  m.dv.setFloat64(ST + 8 * d, m.dv.getFloat64(ST + 8 * s, true), true);
  m.u8.copyWithin(RAWB + 10 * d, RAWB + 10 * s, RAWB + 10 * s + 10);
  m.u8[RAW] = (m.u8[RAW] & ~(1 << d)) | (((m.u8[RAW] >> s) & 1) << d);
  m.u8[TAG] = (m.u8[TAG] & ~(1 << d)) | (((m.u8[TAG] >> s) & 1) << d);
}
const push = (m, v) => {
  m.u8[TOP] = (top(m) - 1) & 7;
  set(m, 0, v, false);
};
// fxch: swap two registers with their exact copies and tags
function swap(m, i) {
  const a = phys(m, 0),
    b = phys(m, i),
    bit = (x, p) => (x >> p) & 1,
    t = new Uint8Array(m.u8.subarray(RAWB + 10 * a, RAWB + 10 * a + 10)),
    v = m.dv.getFloat64(ST + 8 * a, true);
  m.dv.setFloat64(ST + 8 * a, m.dv.getFloat64(ST + 8 * b, true), true);
  m.dv.setFloat64(ST + 8 * b, v, true);
  m.u8.copyWithin(RAWB + 10 * a, RAWB + 10 * b, RAWB + 10 * b + 10);
  m.u8.set(t, RAWB + 10 * b);
  for (const o of [RAW, TAG]) {
    const x = m.u8[o],
      y = (x & ~((1 << a) | (1 << b))) | (bit(x, a) << b) | (bit(x, b) << a);
    m.u8[o] = y;
  }
}
function pop(m) {
  m.u8[TAG] &= ~(1 << phys(m, 0));
  m.u8[TOP] = (top(m) + 1) & 7;
}

// rounding by FCW.RC: nearest even, down, up, toward zero
function rnd(m, v) {
  const rc = (fcw(m) >> 10) & 3;
  if (rc === 1) return Math.floor(v);
  if (rc === 2) return Math.ceil(v);
  if (rc === 3) return Math.trunc(v);
  if (!Number.isFinite(v)) return v;
  const f = Math.floor(v),
    d = v - f,
    r = d > 0.5 || (d === 0.5 && f % 2 !== 0) ? f + 1 : f;
  return r === 0 && (v < 0 || Object.is(v, -0)) ? -0 : r;
}
// v * 2^n without overflow in 2^n itself
function scale(v, n) {
  n = Math.max(-2200, Math.min(2200, n));
  while (n > 1000) (v *= 2 ** 1000), (n -= 1000);
  while (n < -1000) (v *= 2 ** -1000), (n += 1000);
  return v * 2 ** n;
}
// |x| = mant * 2^exp with mant a 53-bit integer (normal or denormal finite x > 0)
const f64 = new DataView(new ArrayBuffer(8));
function split(x) {
  f64.setFloat64(0, x);
  const hi = f64.getUint32(0),
    e = (hi >>> 20) & 0x7ff,
    frac = (BigInt(hi & 0xfffff) << 32n) | BigInt(f64.getUint32(4));
  return e ? [frac | (1n << 52n), e - 1075] : [frac, -1074];
}

// ---------------------------------------------------------------- memory formats
function ld80(m, l) {
  const mant = m.dv.getBigUint64(l, true),
    se = m.dv.getUint16(l + 8, true),
    s = se >> 15 ? -1 : 1,
    e = se & 0x7fff;
  if (e === 0x7fff) return (mant << 1n) & 0xffffffffffffffffn ? Number.NaN : s * Infinity;
  if (mant === 0n) return s * 0;
  return s * scale(Number(mant), (e || 1) - 16383 - 63);
}
function st80(m, l, v) {
  let se = v < 0 || Object.is(v, -0) ? 0x8000 : 0,
    mant = 0n;
  if (Number.isNaN(v)) (se = 0xffff), (mant = 0xc000000000000000n);
  else if (Math.abs(v) === Infinity) (se |= 0x7fff), (mant = 1n << 63n);
  else if (v !== 0) {
    let [x, e] = split(Math.abs(v));
    const n = 64 - x.toString(2).length; // normalise: integer bit at 63
    mant = x << BigInt(n);
    se |= e - n + 63 + 16383;
  }
  m.dv.setBigUint64(l, mant, true);
  m.dv.setUint16(l + 8, se, true);
}
// integer store: FCW.RC (or truncation for fisttp); out of range or NaN gives the integer indefinite
function toInt(m, v, bits, trunc) {
  const r = trunc ? Math.trunc(v) : rnd(m, v),
    lim = 2 ** (bits - 1);
  return Number.isNaN(r) || r >= lim || r < -lim ? -lim : r;
}
const KIND = ['f32', 'i32', 'f64', 'i16']; // memory operand of d8, da, dc, de (arithmetic) and of the loads below
function load(m, l, k) {
  if (k === 'f32') return m.dv.getFloat32(l, true);
  if (k === 'f64') return m.dv.getFloat64(l, true);
  if (k === 'i16') return m.dv.getInt16(l, true);
  if (k === 'i32') return m.dv.getInt32(l, true);
  return Number(m.dv.getBigInt64(l, true)); // i64: above 2^53 it rounds (LIMITS.md)
}
function store(m, l, k, v, trunc) {
  if (k === 'f32') m.dv.setFloat32(l, v, true);
  else if (k === 'f64') m.dv.setFloat64(l, v, true);
  else if (k === 'i16') m.dv.setInt16(l, toInt(m, v, 16, trunc), true);
  else if (k === 'i32') m.dv.setInt32(l, toInt(m, v, 32, trunc), true);
  else m.dv.setBigInt64(l, BigInt(toInt(m, v, 64, trunc)), true);
}
const SIZE = { f32: 4, i32: 4, f64: 8, i16: 2, i64: 8 };

// ---------------------------------------------------------------- arithmetic and compares
// st0 op x by ModRM reg: fadd fmul fcom fcomp fsub fsubr fdiv fdivr
const ARITH = [
  (a, b) => a + b,
  (a, b) => a * b,
  null,
  null,
  (a, b) => a - b,
  (a, b) => b - a,
  (a, b) => a / b,
  (a, b) => b / a,
];
function fcom(m, a, b) {
  if (Number.isNaN(a) || Number.isNaN(b)) return setC(m, 1, 1, 0, 1);
  setC(m, a === b, 0, 0, a < b);
}
// fcomi/fucomi: ZF PF CF as an unsigned compare, OF SF AF clear; C1 clear
function fcomi(m, a, b) {
  m.dv.setUint16(FSW, m.dv.getUint16(FSW, true) & ~C1, true);
  const un = Number.isNaN(a) || Number.isNaN(b);
  setExpl(m, un ? 0x45 : a === b ? 0x40 : a < b ? 0x01 : 0);
}
// C3 C2 C0 class (fxam): 101 empty, 001 NaN, 011 infinity, 100 zero, 110 denormal, 010 normal; C1 = sign
function fxam(m) {
  const v = get(m, 0),
    neg = v < 0 || Object.is(v, -0) || (Number.isNaN(v) && m.dv.getUint8(ST + 8 * phys(m, 0) + 7) >> 7);
  if (!full(m, phys(m, 0))) return setC(m, 1, 0, neg, 1);
  if (Number.isNaN(v)) return setC(m, 0, 0, neg, 1);
  if (!Number.isFinite(v)) return setC(m, 0, 1, neg, 1);
  const p = phys(m, 0),
    den =
      (m.u8[RAW] >> p) & 1 &&
      !(m.dv.getUint16(RAWB + 10 * p + 8, true) & 0x7fff) &&
      m.dv.getBigUint64(RAWB + 10 * p, true);
  if (den) return setC(m, 1, 1, neg, 0);
  if (v === 0) return setC(m, 1, 0, neg, 0);
  setC(m, 0, 1, neg, 0);
}
// fprem (truncating) and fprem1 (round to nearest): JS % is an exact fmod; C0 C3 C1 = quotient bits 2 1 0, C2 = 0 (done)
function fprem(m, ieee) {
  const a = get(m, 0),
    b = get(m, 1);
  let r = a % b;
  let q = Math.abs(Math.trunc(a / b));
  if (ieee && Number.isFinite(r) && Math.abs(b) !== Infinity) {
    const h = Math.abs(r) * 2,
      bb = Math.abs(b);
    if (h > bb || (h === bb && q % 2 === 1)) {
      r -= Math.sign(r) * bb;
      q += 1;
    }
  }
  set(m, 0, r);
  setC(m, q & 2, 0, q & 1, q & 4);
}

// ---------------------------------------------------------------- register forms
// d9 e0..ff: one-operand ops and constants
// fld1 fldl2t fldl2e fldpi fldlg2 fldln2 fldz as the CPU loads them (round to nearest): [sign+exponent, mantissa]
const CONST = [
  [0x3fff, 0x8000000000000000n],
  [0x4000, 0xd49a784bcd1b8afen],
  [0x3fff, 0xb8aa3b295c17f0bcn],
  [0x4000, 0xc90fdaa22168c235n],
  [0x3ffd, 0x9a209a84fbcff799n],
  [0x3ffe, 0xb17217f7d1cf79acn],
  [0, 0n],
];
function d9op(m, mb) {
  const x = get(m, 0);
  if (mb >= 0xe8 && mb <= 0xee) {
    m.u8[TOP] = (top(m) - 1) & 7;
    const p = phys(m, 0),
      [se, mant] = CONST[mb - 0xe8];
    m.dv.setBigUint64(RAWB + 10 * p, mant, true);
    m.dv.setUint16(RAWB + 10 * p + 8, se, true);
    m.u8[TAG] |= 1 << p;
    return load80(m, RAWB + 10 * p, p);
  }
  switch (mb) {
    case 0xe0:
      return set(m, 0, -x);
    case 0xe1:
      return set(m, 0, Math.abs(x));
    case 0xe4:
      return fcom(m, x, 0);
    case 0xe5:
      return fxam(m);
    case 0xf0:
      return set(m, 0, Math.expm1(x * Math.LN2));
    case 0xf1:
      set(m, 1, get(m, 1) * Math.log2(x));
      return pop(m);
    case 0xf2:
      set(m, 0, Math.tan(x));
      return push(m, 1);
    case 0xf3:
      set(m, 1, Math.atan2(get(m, 1), x));
      return pop(m);
    case 0xf4: {
      // fxtract: st0 = exponent, then push the significand
      if (x === 0 || !Number.isFinite(x)) {
        set(m, 0, x === 0 ? -Infinity : Math.abs(x));
        return push(m, x);
      }
      const [mant, e] = split(Math.abs(x)),
        n = mant.toString(2).length - 1 + e; // unbiased exponent
      set(m, 0, n);
      return push(m, scale(x, -n));
    }
    case 0xf5:
    case 0xf8:
      return fprem(m, mb === 0xf5);
    case 0xf6:
      return void (m.u8[TOP] = (top(m) - 1) & 7);
    case 0xf7:
      return void (m.u8[TOP] = (top(m) + 1) & 7);
    case 0xf9:
      set(m, 1, (get(m, 1) * Math.log1p(x)) / Math.LN2);
      return pop(m);
    case 0xfa:
      return set(m, 0, Math.sqrt(x));
    case 0xfb:
      set(m, 0, Math.sin(x));
      return push(m, Math.cos(x));
    case 0xfc:
      return set(m, 0, rnd(m, x));
    case 0xfd:
      return set(m, 0, scale(x, Math.trunc(get(m, 1))));
    case 0xfe:
      return set(m, 0, Math.sin(x));
    case 0xff:
      return set(m, 0, Math.cos(x));
  }
  return NO;
}
// fcmovcc: da c0 b, c8 e, d0 be, d8 u; db the same negated (CF=1, ZF=0x40, PF=4)
function fcmov(m, e, r, i) {
  const f = rflags(m),
    t = [f & 1, f & 0x40, f & 0x41, f & 4][r & 3] !== 0;
  if (t !== (e === 0xdb)) move(m, 0, i);
}
function regForm(m, e, r, mb) {
  const i = mb & 7;
  switch (e) {
    case 0xd8:
      if (r === 2 || r === 3) return fcom(m, get(m, 0), get(m, i)) || (r === 3 && pop(m));
      return set(m, 0, ARITH[r](get(m, 0), get(m, i)));
    case 0xdc: // st(i) = st(i) op st0, with the sub/div pairs swapped against d8
    case 0xde: // the same, then pop; de d9 = fcompp
      if (mb === 0xded9) return fcom(m, get(m, 0), get(m, 1)) || pop(m) || pop(m);
      if (r === 2 || r === 3) break;
      set(m, i, ARITH[r < 4 ? r : r ^ 1](get(m, i), get(m, 0)));
      return e === 0xde && pop(m);
    case 0xd9:
      if (r === 0) return push(m, 0) || move(m, 0, i + 1);
      if (r === 1) return swap(m, i);
      if (mb === 0xd0) return;
      return d9op(m, mb);
    case 0xda:
      if (r < 4) return fcmov(m, e, r, i);
      if (mb === 0xe9) return fcom(m, get(m, 0), get(m, 1)) || pop(m) || pop(m);
      break;
    case 0xdb:
      if (r < 4) return fcmov(m, e, r, i);
      if (mb === 0xe2) return m.dv.setUint16(FSW, 0, true); // fnclex
      if (mb === 0xe3) return finit(m);
      if (r === 5 || r === 6) return fcomi(m, get(m, 0), get(m, i));
      break;
    case 0xdd:
      if (r === 0) return void (m.u8[TAG] &= ~(1 << phys(m, i))); // ffree
      if (r === 2 || r === 3) return move(m, i, 0) || (r === 3 && pop(m));
      if (r === 4 || r === 5) return fcom(m, get(m, 0), get(m, i)) || (r === 5 && pop(m));
      break;
    case 0xdf:
      if (mb === 0xe0) return void (m.q[0] = (m.q[0] & ~0xffffn) | BigInt(fsw(m))); // fnstsw ax
      if (r === 5 || r === 6) return fcomi(m, get(m, 0), get(m, i)) || pop(m);
      break;
  }
  return NO;
}
function finit(m) {
  m.u8.fill(0, FCW, RAWB); // FCW 0x37f, FSW 0, TOP 0, all empty
}

// ---------------------------------------------------------------- environment (fnstenv/fldenv, fnsave/frstor, fxsave)
// full tag word: 00 valid, 01 zero, 10 special (NaN, infinity, denormal), 11 empty; by physical register
function tagWord(m) {
  let w = 0;
  for (let p = 0; p < 8; p++) {
    const v = m.dv.getFloat64(ST + 8 * p, true),
      t = !full(m, p) ? 3 : v === 0 ? 1 : !Number.isFinite(v) ? 2 : 0;
    w |= t << (2 * p);
  }
  return w;
}
// 64-bit mode protected-mode format, 28 bytes: FCW, FSW, tag word, then instruction and operand pointers (kept 0)
function stenv(m, l) {
  m.u8.fill(0, l, l + 28);
  m.dv.setUint32(l, fcw(m) | 0xffff0000, true);
  m.dv.setUint32(l + 4, fsw(m) | 0xffff0000, true);
  m.dv.setUint32(l + 8, tagWord(m) | 0xffff0000, true);
}
function ldenv(m, l) {
  setFcw(m, m.dv.getUint16(l, true));
  setFsw(m, m.dv.getUint16(l + 4, true));
  const w = m.dv.getUint16(l + 8, true);
  let t = 0;
  for (let p = 0; p < 8; p++) if (((w >> (2 * p)) & 3) !== 3) t |= 1 << p;
  m.u8[TAG] = t;
}
// one register as 80 bits: the exact copy when there is one
function reg80(m, l, p) {
  if ((m.u8[RAW] >> p) & 1) m.u8.copyWithin(l, RAWB + 10 * p, RAWB + 10 * p + 10);
  else st80(m, l, m.dv.getFloat64(ST + 8 * p, true));
}
function load80(m, l, p) {
  m.dv.setFloat64(ST + 8 * p, ld80(m, l), true);
  m.u8.copyWithin(RAWB + 10 * p, l, l + 10);
  m.u8[RAW] |= 1 << p;
}
// fxsave/fxrstor (cpu/fpstate.mjs): FCW, FSW, abridged tag (bit p = full), ST(i) at 32 + 16 i
export function fxsaveX87(m, l) {
  m.dv.setUint16(l, fcw(m), true);
  m.dv.setUint16(l + 2, fsw(m), true);
  m.u8[l + 4] = m.u8[TAG];
  for (let i = 0; i < 8; i++) reg80(m, l + 32 + 16 * i, phys(m, i));
}
export function fxrstorX87(m, l) {
  setFcw(m, m.dv.getUint16(l, true));
  setFsw(m, m.dv.getUint16(l + 2, true));
  m.u8[TAG] = m.u8[l + 4];
  for (let i = 0; i < 8; i++) load80(m, l + 32 + 16 * i, phys(m, i));
}

// ---------------------------------------------------------------- memory forms
function memForm(m, e, r, a) {
  const l = lin(a),
    op = e * 8 + r;
  if (!(e & 1)) {
    // d8 da dc de: st0 op m32fp / m32int / m64fp / m16int
    const k = KIND[(e - 0xd8) >> 1];
    lin(a + BigInt(SIZE[k] - 1));
    const v = load(m, l, k);
    if (r === 2 || r === 3) return fcom(m, get(m, 0), v) || (r === 3 && pop(m));
    return set(m, 0, ARITH[r](get(m, 0), v));
  }
  // loads and stores of d9 db dd df: [esc*8 + reg] -> [kind, what]
  const k = MEMOPS[op];
  if (!k) return memEnv(m, op, a, l);
  lin(a + BigInt((k[0] === 'f80' ? 10 : SIZE[k[0]]) - 1));
  if (k[1] === 'ld') {
    if (k[0] === 'f80') {
      push(m, 0);
      return load80(m, l, phys(m, 0));
    }
    return push(m, load(m, l, k[0]));
  }
  if (k[0] === 'f80') reg80(m, l, phys(m, 0));
  else store(m, l, k[0], get(m, 0), k[1] === 'tt');
  if (k[1] !== 'st') pop(m);
}
const MEMOPS = {
  [0xd9 * 8 + 0]: ['f32', 'ld'],
  [0xd9 * 8 + 2]: ['f32', 'st'],
  [0xd9 * 8 + 3]: ['f32', 'stp'],
  [0xdb * 8 + 0]: ['i32', 'ld'],
  [0xdb * 8 + 1]: ['i32', 'tt'], // fisttp: truncate, pop
  [0xdb * 8 + 2]: ['i32', 'st'],
  [0xdb * 8 + 3]: ['i32', 'stp'],
  [0xdb * 8 + 5]: ['f80', 'ld'],
  [0xdb * 8 + 7]: ['f80', 'stp'],
  [0xdd * 8 + 0]: ['f64', 'ld'],
  [0xdd * 8 + 1]: ['i64', 'tt'],
  [0xdd * 8 + 2]: ['f64', 'st'],
  [0xdd * 8 + 3]: ['f64', 'stp'],
  [0xdf * 8 + 0]: ['i16', 'ld'],
  [0xdf * 8 + 1]: ['i16', 'tt'],
  [0xdf * 8 + 2]: ['i16', 'st'],
  [0xdf * 8 + 3]: ['i16', 'stp'],
  [0xdf * 8 + 5]: ['i64', 'ld'],
  [0xdf * 8 + 7]: ['i64', 'stp'],
};
function memEnv(m, op, a, l) {
  const end = (n) => lin(a + BigInt(n - 1));
  switch (op) {
    case 0xd9 * 8 + 4: // fldenv
      end(28);
      return ldenv(m, l);
    case 0xd9 * 8 + 5: // fldcw
      end(2);
      return setFcw(m, m.dv.getUint16(l, true));
    case 0xd9 * 8 + 6: // fnstenv, then all exceptions masked
      end(28);
      stenv(m, l);
      return setFcw(m, fcw(m) | 0x3f);
    case 0xd9 * 8 + 7: // fnstcw
      end(2);
      return m.dv.setUint16(l, fcw(m), true);
    case 0xdd * 8 + 4: // frstor: environment, then ST(0..7)
      end(108);
      ldenv(m, l);
      for (let i = 0; i < 8; i++) load80(m, l + 28 + 10 * i, phys(m, i));
      return;
    case 0xdd * 8 + 6: // fnsave, then fninit
      end(108);
      stenv(m, l);
      for (let i = 0; i < 8; i++) reg80(m, l + 28 + 10 * i, phys(m, i));
      return finit(m);
    case 0xdd * 8 + 7: // fnstsw m16
      end(2);
      return m.dv.setUint16(l, fsw(m), true);
  }
  return NO;
}

export function x87(m, I) {
  const e = I.esc,
    r = (I.mb >> 3) & 7;
  const done = I.mem
    ? memForm(m, e, r, iAddr(m, I.mem))
    : regForm(m, e, r, e === 0xde && I.mb === 0xd9 ? 0xded9 : I.mb);
  if (done === NO)
    throw new Error(`x87 ${e.toString(16)} ${I.mem ? '/' + r : I.mb.toString(16)} at 0x${I.rip.toString(16)} not done`);
}
