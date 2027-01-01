// What: JIT code for SSE instructions done with wasm SIMD: moves, packed ops (jit/ops.mjs SIMD), pmovmskb, movd/movq,
// movlp/movhp.
// Next: jit/memory.mjs vload/vstore/simd; jit/region.mjs emitBlock calls these through EMIT.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { mask } from './lazyflags.mjs?v=2';
import { read, simd, vload, vstore, vzero, write } from './memory.mjs?v=2';
import { SIMD } from './ops.mjs?v=5';
import { ssexEmitter } from './ssex.mjs?v=2';
import { OP } from './wasm.mjs?v=1';

function emitMovx(x, I) {
  vload(x, I.s);
  vstore(x, I.d);
}

function emitSse(x, I) {
  const [opc, swap] = SIMD[I.sop];
  if (swap) {
    vload(x, I.s);
    vload(x, I.d);
  } else {
    vload(x, I.d);
    vload(x, I.s);
  }
  simd(x, opc);
  vstore(x, I.d);
}

function emitPmovmskb(x, I) {
  const v = x.t64();
  vload(x, I.s);
  simd(x, 0x64);
  x.c.push(OP.extu);
  x.s(v);
  write(x, I.d, 4, v);
}

function emitMovdTo(x, I) {
  const v = x.t64();
  read(x, I.s, I.w);
  x.s(v);
  vzero(x);
  x.g(v);
  simd(x, 0x1e);
  x.c.push(0);
  vstore(x, I.d);
}

function emitMovdFrom(x, I) {
  const v = x.t64();
  vload(x, I.s);
  simd(x, 0x1d);
  x.c.push(0);
  mask(x, I.w);
  x.s(v);
  write(x, I.d, I.w, v);
}

function emitMovq(x, I) {
  const v = x.t64();
  if (I.d.k === 'm') {
    vload(x, I.s);
    simd(x, 0x1d);
    x.c.push(0);
    x.s(v);
    write(x, I.d, 8, v);
    return;
  }
  if (I.s.k === 'm') read(x, I.s, 8);
  else {
    vload(x, I.s);
    simd(x, 0x1d);
    x.c.push(0);
  }
  x.s(v);
  vzero(x);
  x.g(v);
  simd(x, 0x1e);
  x.c.push(0);
  vstore(x, I.d);
}

function emitMovlhp(x, I) {
  const lane = I.op === 'movhp' ? 1 : 0,
    v = x.t64();
  if (I.d.k === 'm') {
    vload(x, I.s);
    simd(x, 0x1d);
    x.c.push(lane);
    x.s(v);
    write(x, I.d, 8, v);
    return;
  }
  read(x, I.s, 8);
  x.s(v);
  vload(x, I.d);
  x.g(v);
  simd(x, 0x1e);
  x.c.push(lane);
  vstore(x, I.d);
}

// X86-V2-JIT: the ssex ops (jit/ssex.mjs), which take their helpers as plain functions
function emitSsex(x, I, w, i) {
  const e = {
    c: x.c,
    g: (l) => x.g(l),
    s: (l) => x.s(l),
    i32: (v) => x.i32(v),
    i64: (v) => x.i64(v),
    simd: (opc) => simd(x, opc),
    vzero: () => vzero(x),
    vload: (o) => vload(x, o),
    vstore: (o) => vstore(x, o),
    tv: (n) => x.tv(n),
    t32: () => x.t32(),
    t64: () => x.t64(),
    write: (o, ww, vl) => write(x, o, ww, vl),
  };
  const kf = ssexEmitter(e)(I, x.need[i]); // null: no flags written; X86-V2-FLAGS: false or K_PCMP
  if (kf !== null) x.known = kf || null;
}

export const SSE_OPS = {
  ssex: emitSsex,
  movx: emitMovx,
  sse: emitSse,
  pmovmskb: emitPmovmskb,
  movd_to: emitMovdTo,
  movd_from: emitMovdFrom,
  movq_x: emitMovq,
  movlp: emitMovlhp,
  movhp: emitMovlhp,
};
