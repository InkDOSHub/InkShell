// What: SSE compares (cmpps/cmppd/cmpss/cmpsd) and the SSE control state: MXCSR (ldmxcsr/stmxcsr) and fxsave/fxrstor.
// Next: cpu/decode.mjs makes the 'cmpf', 'ldmxcsr', 'stmxcsr', 'fxsave', 'fxrstor' ops; cpu/interp.mjs sends them here.
// The JIT has none of them (jit/ops.mjs JOPS), so a region ends before each one and the interpreter runs it.
// MIT, clean room: written from the public Intel/AMD manuals (Intel SDM vol. 2 CMPPS/CMPSD, FXSAVE table 3-53).

import { XMM } from './consts.mjs?v=3';
import { iAddr, mset, xget, xset } from './interp.mjs?v=31';
import { lin } from './machine.mjs?v=5';
import { fxrstorX87, fxsaveX87 } from './x87.mjs?v=28';

export const MXCSR = 200; // q[25] of the CPU state (jit/region.mjs JCOUNT is q[24])
// X86-STD-DF: q[26] of the CPU state is the direction flag (1 after std): string ops then step down (cpu/interp.mjs)
export const Q_DF = 26;
// MXCSR is kept XOR its reset value 0x1f80 (all exceptions masked, round to nearest): loadElf zeroes the CPU state at
// exec, and Linux resets MXCSR to 0x1f80 there, so a zero field reads back as the right value with no extra step.
const MX0 = 0x1f80,
  MX_MASK = 0xffff; // MXCSR_MASK: all 16 bits, DAZ included, as on every x86-64 CPU since the Pentium 4
export const mxcsr = (m) => (m.dv.getUint32(MXCSR, true) ^ MX0) & 0xffff;
const setMxcsr = (m, v) => m.dv.setUint32(MXCSR, (v & MX_MASK) ^ MX0, true);

// Compare predicates of the legacy SSE encoding (imm8 bits 2:0). Any compare with NaN is unordered: EQ/LT/LE/ORD are
// false, NEQ/NLT/NLE/UNORD are true. JS comparisons with NaN are false, so each "N" form is the negation; -0 == +0.
const PRED = [
  (a, b) => a === b,
  (a, b) => a < b,
  (a, b) => a <= b,
  (a, b) => Number.isNaN(a) || Number.isNaN(b),
  (a, b) => !(a === b),
  (a, b) => !(a < b),
  (a, b) => !(a <= b),
  (a, b) => !Number.isNaN(a) && !Number.isNaN(b),
];

export function fpstate(m, I) {
  switch (I.op) {
    case 'cmpf':
      return cmpf(m, I);
    case 'ldmxcsr':
      setMxcsr(m, m.dv.getUint32(lin(iAddr(m, I.d)), true));
      return;
    case 'stmxcsr':
      mset(m, iAddr(m, I.d), 4, BigInt(mxcsr(m)));
      return;
    case 'fxsave':
      return fxsave(m, iAddr(m, I.d));
    case 'fxrstor':
      return fxrstor(m, iAddr(m, I.d));
  }
  throw new Error(`no interpreter for ${I.op} at 0x${I.rip.toString(16)}`);
}

// cmpps/cmppd: every lane; cmpss/cmpsd: lane 0 only, the rest of the destination kept, and a memory source is sz bytes.
function cmpf(m, I) {
  const sz = I.sz,
    lanes = I.scalar ? 1 : 16 / sz,
    p = PRED[Number(I.s2.v & 7n)],
    d = xget(m, I.d),
    s = new Uint8Array(16);
  if (I.s.k === 'm' && I.scalar) {
    const a = lin(iAddr(m, I.s));
    lin(iAddr(m, I.s) + BigInt(sz - 1));
    s.set(m.u8.subarray(a, a + sz));
  } else s.set(xget(m, I.s));
  const D = new DataView(d.buffer),
    S = new DataView(s.buffer);
  for (let i = 0; i < lanes; i++) {
    const o = i * sz,
      a = sz === 8 ? D.getFloat64(o, true) : D.getFloat32(o, true),
      b = sz === 8 ? S.getFloat64(o, true) : S.getFloat32(o, true);
    d.fill(p(a, b) ? 0xff : 0, o, o + sz);
  }
  xset(m, I.d, d);
}

// The 512-byte FXSAVE area, 64-bit layout (REX.W changes only how FIP/FDP are stored, both zero here): the x87 state
// from cpu/x87.mjs (FCW, FSW, abridged tag, ST0..7 at 32), MXCSR at 24, MXCSR_MASK at 28, xmm0..15 at 160. Bytes 416..511 are not written:
// 464..511 belong to software. glibc's lazy-binding trampoline (_dl_runtime_resolve_fxsave) saves and restores the
// vector registers this way, so dynamic programs built with -z lazy need it.
function fxsave(m, a) {
  const l = lin(a);
  lin(a + 415n);
  m.u8.fill(0, l, l + 160);
  fxsaveX87(m, l);
  m.dv.setUint32(l + 24, mxcsr(m), true);
  m.dv.setUint32(l + 28, MX_MASK, true);
  m.u8.copyWithin(l + 160, XMM, XMM + 256);
}
function fxrstor(m, a) {
  const l = lin(a);
  lin(a + 415n);
  setMxcsr(m, m.dv.getUint32(l + 24, true));
  m.u8.copyWithin(XMM, l + 160, l + 416);
  fxrstorX87(m, l);
}
