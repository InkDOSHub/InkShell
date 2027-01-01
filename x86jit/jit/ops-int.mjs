// What: JIT code for integer instructions: mov/lea, ALU ops, inc/dec, neg/not, adc/sbb, shifts, shld/shrd, rotates, cmov, setcc,
// imul, bsf, bt. Each emitter appends one instruction's wasm to x.c and records the flag writer it leaves (x.known).
// Next: jit/region.mjs emitBlock calls them through EMIT; jit/memory.mjs read/write; jit/lazyflags.mjs for flags.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import {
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
} from '../cpu/consts.mjs?v=3';
import { LF, RL, ZX } from './emit.mjs?v=2';
import { carryIn, condExpr, flagsNow, mask, setLazy } from './lazyflags.mjs?v=2';
import { addr, read, write } from './memory.mjs?v=2';
import { OP } from './wasm.mjs?v=1';

function emitMov(x, I, w) {
  const v = x.t64();
  read(x, I.s, w);
  x.s(v);
  write(x, I.d, w, v, w === 4); // read() of 4 bytes is zero-extended
}

function emitLea(x, I, w) {
  const v = x.t64();
  addr(x, I.s, true);
  x.s(v);
  write(x, I.d, w, v);
}

function emitMovExt(x, I, w) {
  const v = x.t64();
  read(x, I.s, I.sw);
  if (I.op === 'movsx') x.c.push(I.sw === 1 ? OP.ext8s : I.sw === 2 ? OP.ext16s : OP.ext32s);
  x.s(v);
  write(x, I.d, w, v, I.op === 'movzx');
}

function emitNop() {}

function emitAlu(x, I, w, i) {
  const a = x.t64(),
    b = x.t64(),
    r = x.t64();
  read(x, I.d, w);
  x.s(a);
  read(x, I.s, w);
  x.s(b);
  x.g(a);
  x.g(b);
  x.c.push(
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
  if (w !== 4 || !ZX) mask(x, w); // 32-bit: write() masks, the flag code ignores the upper half
  x.s(r);
  const kind = I.op === 'add' ? K_ADD : I.op === 'sub' || I.op === 'cmp' ? K_SUB : K_LOGIC;
  if (x.need[i]) {
    x.i32(kind * 16 + w);
    x.s(LF.fk);
    x.g(a);
    x.s(LF.fa);
    x.g(b);
    x.s(LF.fb);
    x.g(r);
    x.s(LF.fr);
    x.known = { kind, w };
  }
  if (I.op !== 'cmp' && I.op !== 'test') write(x, I.d, w, r);
}

function emitIncDec(x, I, w, i) {
  const a = x.t64(),
    r = x.t64();
  if (x.needCf[i]) {
    carryIn(x, x.known);
    x.s(LF.fc);
  }
  read(x, I.d, w);
  x.s(a);
  x.g(a);
  x.i64(1);
  x.c.push(I.op === 'inc' ? OP.i64add : OP.i64sub);
  mask(x, w);
  x.s(r);
  if (x.need[i]) {
    const kind = I.op === 'inc' ? K_INC : K_DEC;
    x.i32(kind * 16 + w);
    x.s(LF.fk);
    x.g(a);
    x.s(LF.fa);
    x.i64(1);
    x.s(LF.fb);
    x.g(r);
    x.s(LF.fr);
    x.known = { kind, w };
  }
  write(x, I.d, w, r);
}

function emitNegNot(x, I, w, i) {
  const a = x.t64(),
    r = x.t64();
  read(x, I.d, w);
  x.s(a);
  if (I.op === 'neg') {
    x.i64(0);
    x.g(a);
    x.c.push(OP.i64sub);
  } else {
    x.g(a);
    x.i64(-1);
    x.c.push(OP.i64xor);
  }
  mask(x, w);
  x.s(r);
  if (I.op === 'neg' && x.need[i]) {
    setLazy(
      x,
      K_SUB,
      w,
      () => x.i64(0),
      () => x.g(a),
      () => x.g(r),
    );
    x.known = { kind: K_SUB, w };
  }
  write(x, I.d, w, r);
}

function emitAdcSbb(x, I, w, i) {
  const a = x.t64(),
    b = x.t64(),
    r = x.t64(),
    ci = x.t64();
  carryIn(x, x.known);
  x.s(ci);
  read(x, I.d, w);
  x.s(a);
  read(x, I.s, w);
  x.s(b);
  x.g(a);
  x.g(b);
  x.c.push(I.op === 'adc' ? OP.i64add : OP.i64sub);
  x.g(ci);
  x.c.push(I.op === 'adc' ? OP.i64add : OP.i64sub);
  mask(x, w);
  x.s(r);
  if (x.need[i]) {
    setLazy(
      x,
      I.op === 'adc' ? K_ADC : K_SBB,
      w,
      () => x.g(a),
      () => x.g(b),
      () => x.g(r),
    );
    x.g(ci);
    x.s(LF.fc);
    x.known = { kind: K_EXPL, w };
  }
  write(x, I.d, w, r);
}

function emitShift(x, I, w, i) {
  const a = x.t64(),
    cn = x.t64(),
    r = x.t64(),
    cm = w === 8 ? 63n : 31n;
  if (I.s.k === 'i' && !(I.s.v & cm)) {
    if (w === 4 && I.d.k === 'r') {
      x.g(RL(I.d.r));
      x.i64(0xffffffff);
      x.c.push(OP.i64and);
      x.s(RL(I.d.r));
    }
    return;
  }
  read(x, I.d, w);
  x.s(a);
  if (I.s.k === 'i') x.i64(I.s.v & cm);
  else {
    x.g(RL(1));
    x.i64(cm);
    x.c.push(OP.i64and);
  }
  x.s(cn);
  if (I.op === 'sar' && w < 8) {
    x.g(a);
    x.c.push(w === 4 ? OP.ext32s : OP.ext16s);
  } else x.g(a);
  x.g(cn);
  x.c.push(I.op === 'shl' ? OP.i64shl : I.op === 'shr' ? OP.i64shru : OP.i64shrs);
  mask(x, w);
  x.s(r);
  const kind = I.op === 'shl' ? K_SHL : I.op === 'shr' ? K_SHR : K_SAR;
  if (x.need[i]) {
    if (I.s.k === 'i')
      setLazy(
        x,
        kind,
        w,
        () => x.g(a),
        () => x.g(cn),
        () => x.g(r),
      );
    else {
      // count 0 keeps the old flag state
      const nz = () => {
        x.g(cn);
        x.c.push(OP.i64eqz, OP.i32eqz);
      };
      x.i32(kind * 16 + w);
      x.g(LF.fk);
      nz();
      x.c.push(OP.select);
      x.s(LF.fk);
      for (const [l, v] of [
        [LF.fa, a],
        [LF.fb, cn],
        [LF.fr, r],
      ]) {
        x.g(v);
        x.g(l);
        nz();
        x.c.push(OP.select);
        x.s(l);
      }
    }
    x.known = I.s.k === 'i' ? { kind, w } : null;
  }
  write(x, I.d, w, r);
}

// X86-JIT-SEG: shld/shrd, immediate count 1..bits-1 (jitable); flags as cpu/interp.mjs: CF last bit out, OF = sign
// changed, SF ZF PF of the result, AF 0
function emitDoubleShift(x, I, w, i) {
  const B = w * 8,
    n = Number(I.s2.v & BigInt(B - 1)),
    a = x.t64(),
    r = x.t64(),
    ch = x.t64(),
    f = x.t32(),
    shl = I.op === 'shld';
  read(x, I.d, w);
  x.s(a);
  x.g(a);
  x.i64(n);
  x.c.push(shl ? OP.i64shl : OP.i64shru);
  read(x, I.s, w);
  x.i64(B - n);
  x.c.push(shl ? OP.i64shru : OP.i64shl, OP.i64or);
  mask(x, w);
  x.s(r);
  if (x.need[i]) {
    const bit = (l, k) => {
      x.g(l);
      x.i64(k);
      x.c.push(OP.i64shru);
      x.i64(1);
      x.c.push(OP.i64and, OP.wrap);
    };
    bit(a, shl ? B - n : n - 1); // CF
    x.g(r);
    x.g(a);
    x.c.push(OP.i64xor);
    x.s(ch);
    bit(ch, B - 1);
    x.i32(11);
    x.c.push(OP.i32shl, OP.i32or); // OF
    x.g(r);
    x.c.push(OP.i64eqz);
    x.i32(6);
    x.c.push(OP.i32shl, OP.i32or); // ZF
    bit(r, B - 1);
    x.i32(7);
    x.c.push(OP.i32shl, OP.i32or); // SF
    x.g(r);
    x.c.push(OP.wrap);
    x.i32(0xff);
    x.c.push(OP.i32and, OP.i32popcnt);
    x.i32(1);
    x.c.push(OP.i32and);
    x.i32(1);
    x.c.push(OP.i32xor);
    x.i32(2);
    x.c.push(OP.i32shl, OP.i32or); // PF: even number of ones
    x.s(f);
    x.i32(K_EXPL * 16 + 8);
    x.s(LF.fk);
    x.g(f);
    x.c.push(OP.extu);
    x.s(LF.fr);
    x.known = { kind: K_EXPL, w: 8 };
  }
  write(x, I.d, w, r);
}

function emitRotate(x, I, w, i) {
  const a = x.t64(),
    cn = x.t64(),
    r = x.t64(),
    f = x.t32(),
    cm = w === 8 ? 63n : 31n,
    B = w * 8;
  if (I.s.k === 'i' && !(I.s.v & cm)) {
    if (w === 4 && I.d.k === 'r') {
      x.g(RL(I.d.r));
      x.i64(0xffffffff);
      x.c.push(OP.i64and);
      x.s(RL(I.d.r));
    }
    return;
  }
  read(x, I.d, w);
  x.s(a);
  if (I.s.k === 'i') x.i64(I.s.v & cm);
  else {
    x.g(RL(1));
    x.i64(cm);
    x.c.push(OP.i64and);
  }
  x.s(cn);
  if (w === 8) {
    x.g(a);
    x.g(cn);
    x.c.push(I.op === 'rol' ? OP.i64rotl : OP.i64rotr);
  } else {
    x.g(a);
    x.c.push(OP.wrap);
    x.g(cn);
    x.c.push(OP.wrap, I.op === 'rol' ? OP.i32rotl : OP.i32rotr, OP.extu);
  }
  x.s(r);
  if (x.need[i]) {
    // CF/OF from the result; the other flags keep their value; count 0 changes nothing
    const bitAt = (n) => {
      x.g(r);
      x.i64(n);
      x.c.push(OP.i64shru);
      x.i64(1);
      x.c.push(OP.i64and, OP.wrap);
    };
    if (I.op === 'rol') {
      bitAt(0);
      bitAt(0);
      bitAt(B - 1);
      x.c.push(OP.i32xor);
    } else {
      bitAt(B - 1);
      bitAt(B - 1);
      bitAt(B - 2);
      x.c.push(OP.i32xor);
    }
    x.i32(11);
    x.c.push(OP.i32shl, OP.i32or);
    x.s(f);
    flagsNow(x);
    x.i32(~0x801);
    x.c.push(OP.i32and);
    x.g(f);
    x.c.push(OP.i32or);
    x.s(f);
    const nz = () => {
      x.g(cn);
      x.c.push(OP.i64eqz, OP.i32eqz);
    };
    x.i32(K_EXPL * 16 + 8);
    x.g(LF.fk);
    nz();
    x.c.push(OP.select);
    x.s(LF.fk);
    x.g(f);
    x.c.push(OP.extu);
    x.g(LF.fr);
    nz();
    x.c.push(OP.select);
    x.s(LF.fr);
    x.known = null;
  }
  write(x, I.d, w, r);
}

function emitCmov(x, I, w) {
  const v = x.t64(),
    d = x.t64();
  read(x, I.s, w);
  x.s(v);
  read(x, I.d, w);
  x.s(d);
  x.g(v);
  x.g(d);
  condExpr(x, I.cc, x.known);
  x.c.push(OP.select);
  x.s(v);
  write(x, I.d, w, v);
}

function emitSetcc(x, I) {
  const v = x.t64();
  condExpr(x, I.cc, x.known);
  x.c.push(OP.extu);
  x.s(v);
  write(x, I.d, 1, v);
}

function emitImul(x, I, w, i) {
  const a = x.t64(),
    b = x.t64(),
    p = x.t64(),
    r = x.t64();
  read(x, I.op === 'imul2' ? I.d : I.s, w);
  x.s(a);
  read(x, I.op === 'imul2' ? I.s : I.s2, w);
  x.s(b);
  if (w === 4) {
    x.g(a);
    x.c.push(OP.ext32s);
    x.g(b);
    x.c.push(OP.ext32s);
    x.c.push(OP.i64mul);
    x.s(p);
    x.g(p);
    mask(x, 4);
    x.s(r);
  } else {
    x.g(a);
    x.g(b);
    x.c.push(OP.i64mul);
    x.s(r);
  }
  if (x.need[i]) {
    // K_MUL: fa = overflow (CF = OF), fr = low result
    if (w === 4) {
      x.g(p);
      x.g(p);
      x.c.push(OP.ext32s, OP.i64ne, OP.extu);
    } else {
      x.g(a);
      x.g(b);
      x.c.push(OP.call, 1);
      x.c.push(OP.extu);
    }
    x.s(LF.fc);
    x.i32(K_MUL * 16 + w);
    x.s(LF.fk);
    x.i64(0);
    x.s(LF.fa);
    x.i64(0);
    x.s(LF.fb);
    x.g(r);
    x.s(LF.fr);
    x.known = { kind: K_EXPL, w };
  }
  write(x, I.d, w, r);
}

function emitBsf(x, I, w) {
  // ZF = (src == 0); the other flags keep their value; dest unchanged when src == 0
  const v = x.t64(),
    f = x.t32(),
    d = x.t64();
  read(x, I.s, w);
  x.s(v);
  read(x, I.d, w);
  x.s(d);
  flagsNow(x);
  x.i32(~0x40);
  x.c.push(OP.i32and);
  x.g(v);
  x.c.push(OP.i64eqz);
  x.i32(6);
  x.c.push(OP.i32shl, OP.i32or);
  x.s(f);
  x.i32(K_EXPL * 16 + 8);
  x.s(LF.fk);
  x.g(f);
  x.c.push(OP.extu);
  x.s(LF.fr);
  x.known = { kind: K_EXPL, w: 8 };
  if (I.d.k === 'r') {
    x.g(RL(I.d.r));
    x.s(d);
  } // src == 0 keeps the whole register (also the upper half for 32-bit)
  x.g(v);
  x.c.push(OP.i64ctz);
  x.g(d);
  x.g(v);
  x.c.push(OP.i64eqz, OP.i32eqz, OP.select);
  x.s(v);
  write(x, I.d, I.d.k === 'r' ? 8 : w, v);
}

function emitBt(x, I, w) {
  // CF = bit; the other flags keep their value
  x.t64(); // an i64 temp it does not use; taking it keeps the emitted locals as they were (tests/region-hash.mjs)
  const f = x.t32();
  read(x, I.d, w);
  if (I.s.k === 'i') x.i64(I.s.v & BigInt(w * 8 - 1));
  else {
    read(x, I.s, w);
    x.i64(w * 8 - 1);
    x.c.push(OP.i64and);
  }
  x.c.push(OP.i64shru);
  x.i64(1);
  x.c.push(OP.i64and, OP.wrap);
  x.s(f);
  flagsNow(x);
  x.i32(~1);
  x.c.push(OP.i32and);
  x.g(f);
  x.c.push(OP.i32or);
  x.s(f);
  x.i32(K_EXPL * 16 + 8);
  x.s(LF.fk);
  x.g(f);
  x.c.push(OP.extu);
  x.s(LF.fr);
  x.known = { kind: K_EXPL, w: 8 };
}

export const INT_OPS = {
  mov: emitMov,
  lea: emitLea,
  movzx: emitMovExt,
  movsx: emitMovExt,
  nop: emitNop,
  add: emitAlu,
  sub: emitAlu,
  cmp: emitAlu,
  and: emitAlu,
  or: emitAlu,
  xor: emitAlu,
  test: emitAlu,
  inc: emitIncDec,
  dec: emitIncDec,
  neg: emitNegNot,
  not: emitNegNot,
  adc: emitAdcSbb,
  sbb: emitAdcSbb,
  shl: emitShift,
  shr: emitShift,
  sar: emitShift,
  shld: emitDoubleShift,
  shrd: emitDoubleShift,
  rol: emitRotate,
  ror: emitRotate,
  cmov: emitCmov,
  setcc: emitSetcc,
  imul2: emitImul,
  imul3: emitImul,
  bsf: emitBsf,
  bt: emitBt,
};
