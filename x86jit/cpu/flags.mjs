// What: lazy flags: the last flag-setting op is kept (kind, a, b, result) and rflags/cond work the bits out only when read.
// Next: cpu/interp.mjs sets them; jit/helpers.mjs is the same logic as a wasm function for the JIT.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import {
  K_ADC,
  K_ADD,
  K_DEC,
  K_EXPL,
  K_INC,
  K_MUL,
  K_SAR,
  K_SBB,
  K_SHL,
  K_SHR,
  K_SUB,
  M64,
  MASK,
} from './consts.mjs?v=2';

// ---------------------------------------------------------------- flags (reference, BigInt)
export function flagsOf(fk, a, b, r, fc) {
  const k = fk >> 4,
    w = fk & 15;
  if (k === K_EXPL) return Number(r);
  const sh = BigInt(64 - 8 * w),
    cnt = b;
  let x = BigInt.asUintN(8, r),
    pf = 1n;
  while (x) {
    pf ^= x & 1n;
    x >>= 1n;
  }
  const arith = [K_ADD, K_SUB, K_INC, K_DEC, K_ADC, K_SBB].includes(k);
  const af = arith ? ((a ^ b ^ r) >> 4n) & 1n : 0n;
  a = (a << sh) & M64;
  b = (b << sh) & M64;
  r = (r << sh) & M64;
  const zf = r === 0n ? 1n : 0n,
    sf = r >> 63n;
  let cf = 0n,
    of = 0n;
  if (k === K_ADD) cf = r < a ? 1n : 0n;
  else if (k === K_SUB) cf = a < b ? 1n : 0n;
  else if (k === K_INC || k === K_DEC) cf = fc;
  else if (k === K_ADC) cf = r < a || (fc && r === a) ? 1n : 0n;
  else if (k === K_SBB) cf = a < b || (fc && a === b) ? 1n : 0n;
  else if (k === K_MUL) cf = fc;
  else if (k === K_SHL) cf = (a >> (64n - cnt)) & 1n;
  else if (k === K_SHR) cf = (a >> (sh + cnt - 1n)) & 1n;
  else if (k === K_SAR) cf = (BigInt.asIntN(64, a) >> (sh + cnt - 1n)) & 1n;
  if (k === K_ADD || k === K_INC || k === K_ADC) of = ((a ^ r) & (b ^ r)) >> 63n;
  else if (k === K_SUB || k === K_DEC || k === K_SBB) of = ((a ^ b) & (a ^ r)) >> 63n;
  else if (k === K_MUL) of = fc;
  else if (k === K_SHL) of = (r >> 63n) ^ cf;
  else if (k === K_SHR) of = a >> 63n;
  return Number(cf | (pf << 2n) | (af << 4n) | (zf << 6n) | (sf << 7n) | (of << 11n));
}
export function rflags(m) {
  const q = m.q;
  return q[17] ? flagsOf(Number(q[17]), q[18], q[19], q[20], q[21]) : 0;
}
export function cond(cc, f) {
  const CF = f & 1,
    PF = (f >> 2) & 1,
    ZF = (f >> 6) & 1,
    SF = (f >> 7) & 1,
    OF = (f >> 11) & 1;
  const v = [OF, CF, ZF, CF | ZF, SF, PF, SF ^ OF, ZF | (SF ^ OF)][cc >> 1];
  return (v ^ (cc & 1)) === 1;
}
const parity = (r) => {
  let x = Number(r & 0xffn);
  x ^= x >> 4;
  x ^= x >> 2;
  x ^= x >> 1;
  return ~x & 1;
};
// status bits from a result (SF ZF PF), plus given CF/OF/AF
export const szp = (r, w) => {
  r &= MASK[w];
  return (r === 0n ? 0x40 : 0) | (Number(r >> BigInt(w * 8 - 1)) & 1 ? 0x80 : 0) | (parity(r) << 2);
};
export function setFlags(m, kind, w, a, b, r, fc = 0n) {
  const q = m.q;
  q[17] = BigInt(kind * 16 + w);
  q[18] = a;
  q[19] = b;
  q[20] = r;
  q[21] = fc;
}
export function setExpl(m, f) {
  setFlags(m, K_EXPL, 8, 0n, 0n, BigInt(f));
}
