// PROBE (scratch, not committed): x87 with f64 inside, logging each op reached (m.x87log).
// MIT, clean room: written from the public Intel SDM vol. 1 ch. 8 and vol. 2 (FLD..FYL2XP1).

import { setExpl } from './flags.mjs?v=1';
import { iAddr, mget, mset } from './interp.mjs?v=2';
import { lin } from './machine.mjs?v=1';

const ST = 512, // 8 x f64, physical order
  FCW = 576, // stored XOR 0x37f (exec zeroes the state; Linux starts with 0x37f)
  FSW = 578, // C0..C3 bits as in FSW
  TOP = 580,
  TAG = 581; // bit i set = physical reg i full
const FCW0 = 0x37f;
const fcw = (m) => m.dv.getUint16(FCW, true) ^ FCW0;
const top = (m) => m.u8[TOP] & 7;
const phys = (m, i) => (top(m) + i) & 7;
const get = (m, i) => m.dv.getFloat64(ST + 8 * phys(m, i), true);
const set = (m, i, v) => {
  const p = phys(m, i);
  m.dv.setFloat64(ST + 8 * p, v, true);
  m.u8[TAG] |= 1 << p;
};
const push = (m, v) => {
  m.u8[TOP] = (top(m) - 1) & 7;
  set(m, 0, v);
};
const pop = (m) => {
  m.u8[TAG] &= ~(1 << phys(m, 0));
  m.u8[TOP] = (top(m) + 1) & 7;
};
const setC = (m, c3, c2, c0, c1 = 0) =>
  m.dv.setUint16(FSW, (c0 ? 0x100 : 0) | (c1 ? 0x200 : 0) | (c2 ? 0x400 : 0) | (c3 ? 0x4000 : 0), true);
const fsw = (m) => (m.dv.getUint16(FSW, true) & 0x4700) | (top(m) << 11);

// round by FCW.RC (bits 11:10): nearest-even, down, up, toward zero
const rnd = (m, v) => {
  const rc = (fcw(m) >> 10) & 3;
  if (rc === 1) return Math.floor(v);
  if (rc === 2) return Math.ceil(v);
  if (rc === 3) return Math.trunc(v);
  const f = Math.floor(v),
    d = v - f;
  return d > 0.5 || (d === 0.5 && f % 2 !== 0) ? f + 1 : f;
};

// 80-bit extended <-> f64
const ld80 = (m, a) => {
  const l = lin(a),
    mant = m.dv.getBigUint64(l, true),
    se = m.dv.getUint16(l + 8, true),
    s = se >> 15 ? -1 : 1,
    e = se & 0x7fff;
  if (e === 0x7fff) return mant << 1n ? Number.NaN : s * Infinity;
  if (mant === 0n) return s * 0;
  return s * Number(mant) * 2 ** (e - 16383 - 63);
};
const st80 = (m, a, v) => {
  const l = lin(a);
  let se = v < 0 || Object.is(v, -0) ? 0x8000 : 0,
    mant = 0n;
  const x = Math.abs(v);
  if (Number.isNaN(v)) {
    se = 0xffff;
    mant = 0xc000000000000000n;
  } else if (x === Infinity) {
    se |= 0x7fff;
    mant = 1n << 63n;
  } else if (x !== 0) {
    let e = Math.floor(Math.log2(x));
    if (2 ** e > x) e--;
    if (2 ** (e + 1) <= x) e++;
    mant = BigInt(x / 2 ** (e - 52)) << 11n; // exact: x has 53 significant bits
    se |= e + 16383;
  }
  m.dv.setBigUint64(l, mant, true);
  m.dv.setUint16(l + 8, se, true);
};
const f32 = new Float32Array(1);
const ldm = (m, a, kind) => {
  const l = lin(a);
  switch (kind) {
    case 'f32':
      return m.dv.getFloat32(l, true);
    case 'f64':
      return m.dv.getFloat64(l, true);
    case 'i16':
      return m.dv.getInt16(l, true);
    case 'i32':
      return m.dv.getInt32(l, true);
    case 'i64':
      return Number(m.dv.getBigInt64(l, true));
    case 'f80':
      return ld80(m, a);
  }
};
const toInt = (m, v, bits, trunc) => {
  const r = trunc ? Math.trunc(v) : rnd(m, v),
    lim = 2 ** (bits - 1);
  return Number.isNaN(r) || r >= lim || r < -lim ? -lim : r; // integer indefinite
};
const stm = (m, a, kind, v, trunc = false) => {
  const l = lin(a);
  switch (kind) {
    case 'f32':
      f32[0] = v;
      return m.dv.setFloat32(l, f32[0], true);
    case 'f64':
      return m.dv.setFloat64(l, v, true);
    case 'i16':
      return m.dv.setInt16(l, toInt(m, v, 16, trunc), true);
    case 'i32':
      return m.dv.setInt32(l, toInt(m, v, 32, trunc), true);
    case 'i64':
      return m.dv.setBigInt64(l, BigInt(toInt(m, v, 64, trunc)), true);
    case 'f80':
      return st80(m, a, v);
  }
};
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
const cmp = (m, a, b) => {
  if (Number.isNaN(a) || Number.isNaN(b)) return setC(m, 1, 1, 1);
  setC(m, a === b, 0, a < b);
};
const cmpi = (m, a, b) => {
  // fcomi/fucomi: ZF PF CF like an unsigned compare; OF SF AF clear
  const un = Number.isNaN(a) || Number.isNaN(b);
  setExpl(m, un ? 0x45n : a === b ? 0x40n : a < b ? 0x01n : 0n);
};
const MEMK = ['f32', 'i32', 'f64', 'i16']; // d8, da, dc, de memory operand kinds

function log(m, key) {
  if (!m.x87log) return;
  m.x87log.set(key, (m.x87log.get(key) || 0) + 1);
}

export function x87(m, I) {
  if (I.esc === undefined) throw new Error('x87 I=' + JSON.stringify(I, (k, v) => (typeof v === 'bigint' ? v.toString(16) : v)) + ' bytes=' + [...m.u8.subarray(Number(lin(I.rip)), Number(lin(I.rip)) + 8)].map((b) => b.toString(16)).join(' '));
  const e = I.esc,
    r = I.r,
    mb = I.mb;
  if (I.mem) {
    const a = iAddr(m, I.mem);
    log(m, `${e.toString(16)} /${r} m`);
    if (!(e & 1)) {
      // d8 da dc de: st0 = st0 op mem
      const v = ldm(m, a, MEMK[(e - 0xd8) >> 1]);
      if (r === 2 || r === 3) {
        cmp(m, get(m, 0), v);
        if (r === 3) pop(m);
      } else set(m, 0, ARITH[r](get(m, 0), v));
      return;
    }
    switch (e * 8 + r) {
      case 0xd9 * 8 + 0:
        return push(m, ldm(m, a, 'f32'));
      case 0xd9 * 8 + 2:
        return stm(m, a, 'f32', get(m, 0));
      case 0xd9 * 8 + 3:
        stm(m, a, 'f32', get(m, 0));
        return pop(m);
      case 0xd9 * 8 + 5:
        return m.dv.setUint16(FCW, m.dv.getUint16(lin(a), true) ^ FCW0, true);
      case 0xd9 * 8 + 7:
        return m.dv.setUint16(lin(a), fcw(m), true);
      case 0xdb * 8 + 0:
        return push(m, ldm(m, a, 'i32'));
      case 0xdb * 8 + 1:
      case 0xdb * 8 + 2:
      case 0xdb * 8 + 3:
        stm(m, a, 'i32', get(m, 0), r === 1);
        return r !== 2 && pop(m);
      case 0xdb * 8 + 5:
        return push(m, ld80(m, a));
      case 0xdb * 8 + 7:
        st80(m, a, get(m, 0));
        return pop(m);
      case 0xdd * 8 + 0:
        return push(m, ldm(m, a, 'f64'));
      case 0xdd * 8 + 1:
      case 0xdd * 8 + 2:
      case 0xdd * 8 + 3:
        stm(m, a, r === 1 ? 'i64' : 'f64', get(m, 0), r === 1);
        return r !== 2 && pop(m);
      case 0xdd * 8 + 7:
        return m.dv.setUint16(lin(a), fsw(m), true);
      case 0xdf * 8 + 0:
        return push(m, ldm(m, a, 'i16'));
      case 0xdf * 8 + 1:
      case 0xdf * 8 + 2:
      case 0xdf * 8 + 3:
        stm(m, a, 'i16', get(m, 0), r === 1);
        return r !== 2 && pop(m);
      case 0xdf * 8 + 5:
        return push(m, ldm(m, a, 'i64'));
      case 0xdf * 8 + 7:
        stm(m, a, 'i64', get(m, 0));
        return pop(m);
    }
    throw new Error(`x87 ${e.toString(16)} /${r} (memory) at 0x${I.rip.toString(16)} not done`);
  }
  const i = mb & 7;
  const whole = (e === 0xd9 && mb >= 0xd0) || [0xded9, 0xdae9, 0xdbe2, 0xdbe3, 0xdfe0].includes(e * 256 + mb);
  log(m, whole ? `${e.toString(16)} ${mb.toString(16)}` : `${e.toString(16)} ${(mb & 0xf8).toString(16)}+i`);
  switch (e) {
    case 0xd8:
      if (r === 2 || r === 3) {
        cmp(m, get(m, 0), get(m, i));
        return r === 3 && pop(m);
      }
      return set(m, 0, ARITH[r](get(m, 0), get(m, i)));
    case 0xdc:
      // st(i) = st(i) op st0; the sub/div pairs swap
      return set(m, i, ARITH[r ^ (r >= 4 ? 1 : 0)](get(m, i), get(m, 0)));
    case 0xde:
      if (mb === 0xd9) {
        cmp(m, get(m, 0), get(m, 1));
        pop(m);
        return pop(m);
      }
      set(m, i, ARITH[r ^ (r >= 4 ? 1 : 0)](get(m, i), get(m, 0)));
      return pop(m);
    case 0xd9:
      if (r === 0) return push(m, get(m, i));
      if (r === 1) {
        const t = get(m, 0);
        set(m, 0, get(m, i));
        return set(m, i, t);
      }
      switch (mb) {
        case 0xd0:
          return;
        case 0xe0:
          return set(m, 0, -get(m, 0));
        case 0xe1:
          return set(m, 0, Math.abs(get(m, 0)));
        case 0xe4:
          return cmp(m, get(m, 0), 0);
        case 0xe5: {
          const v = get(m, 0),
            neg = v < 0 || Object.is(v, -0),
            empty = !(m.u8[TAG] & (1 << phys(m, 0)));
          // C3 C2 C0: 101 empty, 001 NaN, 011 inf, 100 zero, 010 normal
          if (empty) return setC(m, 1, 0, 1, neg);
          if (Number.isNaN(v)) return setC(m, 0, 0, 1, neg);
          if (!Number.isFinite(v)) return setC(m, 0, 1, 1, neg);
          if (v === 0) return setC(m, 1, 0, 0, neg);
          return setC(m, 0, 1, 0, neg);
        }
        case 0xe8:
          return push(m, 1);
        case 0xe9:
          return push(m, Math.log2(10));
        case 0xea:
          return push(m, Math.LOG2E);
        case 0xeb:
          return push(m, Math.PI);
        case 0xec:
          return push(m, Math.LOG10E * Math.LN2);
        case 0xed:
          return push(m, Math.LN2);
        case 0xee:
          return push(m, 0);
        case 0xf0:
          return set(m, 0, 2 ** get(m, 0) - 1);
        case 0xf1:
          set(m, 1, get(m, 1) * Math.log2(get(m, 0)));
          return pop(m);
        case 0xf3:
          set(m, 1, Math.atan2(get(m, 1), get(m, 0)));
          return pop(m);
        case 0xf8:
        case 0xf5: {
          const a = get(m, 0),
            b = get(m, 1),
            q = mb === 0xf8 ? Math.trunc(a / b) : Math.round(a / b);
          set(m, 0, a - q * b);
          return setC(m, q & 2, 0, q & 4, q & 1);
        }
        case 0xfa:
          return set(m, 0, Math.sqrt(get(m, 0)));
        case 0xfc:
          return set(m, 0, rnd(m, get(m, 0)));
        case 0xfd:
          return set(m, 0, get(m, 0) * 2 ** Math.trunc(get(m, 1)));
        case 0xfe:
          return set(m, 0, Math.sin(get(m, 0)));
        case 0xff:
          return set(m, 0, Math.cos(get(m, 0)));
      }
      break;
    case 0xda:
    case 0xdb:
      if (mb === 0xe9 && e === 0xda) {
        cmp(m, get(m, 0), get(m, 1));
        pop(m);
        return pop(m);
      }
      if (e === 0xdb && mb === 0xe2) return m.dv.setUint16(FSW, 0, true);
      if (e === 0xdb && mb === 0xe3) {
        m.dv.setUint16(FCW, 0, true);
        m.dv.setUint16(FSW, 0, true);
        m.u8[TOP] = 0;
        m.u8[TAG] = 0;
        return;
      }
      if (e === 0xdb && (r === 5 || r === 6)) return cmpi(m, get(m, 0), get(m, i));
      break;
    case 0xdd:
      if (r === 0) return void (m.u8[TAG] &= ~(1 << phys(m, i)));
      if (r === 2 || r === 3) {
        set(m, i, get(m, 0));
        return r === 3 && pop(m);
      }
      if (r === 4 || r === 5) {
        cmp(m, get(m, 0), get(m, i));
        return r === 5 && pop(m);
      }
      break;
    case 0xdf:
      if (mb === 0xe0) return void (m.q[0] = (m.q[0] & ~0xffffn) | BigInt(fsw(m)));
      if (r === 5 || r === 6) {
        cmpi(m, get(m, 0), get(m, i));
        return pop(m);
      }
      break;
  }
  throw new Error(`x87 ${e.toString(16)} ${mb.toString(16)} at 0x${I.rip.toString(16)} not done`);
}
