// What: two wasm functions every JIT module carries: flags() (lazy flags -> rflags bits) and the TLB fill fast path.
// Next: jit/region.mjs calls them from the generated code; cpu/flags.mjs is the same flag logic in JS.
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
  TLB,
  TLB_N,
} from '../cpu/consts.mjs?v=3';
import { K_PCMP } from './ssex.mjs?v=2';
import { I32, I64, OP, sleb, uleb, vec } from './wasm.mjs?v=1';

// Generic lazy-flags function in wasm: flags(fk, a, b, r, fc) -> rflags status bits. Mirrors flagsOf(); pcmp: also
// the JIT-only kind K_PCMP (jit/ssex.mjs), for regions that set it.
export function flagsFuncBody(pcmp = false) {
  const c = [];
  const L = { fk: 0, a: 1, b: 2, r: 3, fc: 4, k: 5, res: 6, cf: 7, sh: 8, cnt: 9 };
  const g = (l) => c.push(OP.lget, l),
    s = (l) => c.push(OP.lset, l),
    i64 = (v) => {
      c.push(OP.i64c);
      sleb(c, v);
    },
    i32 = (v) => {
      c.push(OP.i32c);
      sleb(c, v);
    };
  const kIs = (...ks) => {
    ks.forEach((k, i) => {
      g(L.k);
      i32(k);
      c.push(OP.i32eq);
      if (i) c.push(OP.i32or);
    });
  };
  const orRes = (bit) => {
    if (bit) {
      i32(bit);
      c.push(OP.i32shl);
    }
    g(L.res);
    c.push(OP.i32or);
    s(L.res);
  };
  const bit63 = () => {
    i64(63);
    c.push(OP.i64shru, OP.wrap);
  };
  const pfAfZfSf = () => {
    g(L.fk);
    c.push(OP.i32eqz, OP.if, 0x40);
    i32(0);
    c.push(OP.ret, OP.end); // no flag writer yet
    g(L.fk);
    i32(4);
    c.push(OP.i32shru);
    s(L.k);
    g(L.k);
    i32(K_EXPL);
    c.push(OP.i32eq, OP.if, 0x40);
    g(L.r);
    c.push(OP.wrap, OP.ret, OP.end);
    g(L.b);
    s(L.cnt);
    // pf
    g(L.r);
    i64(0xff);
    c.push(OP.i64and, OP.i64popcnt, OP.wrap);
    i32(1);
    c.push(OP.i32and);
    i32(1);
    c.push(OP.i32xor);
    i32(2);
    c.push(OP.i32shl);
    s(L.res);
    // af: arithmetic kinds only
    kIs(K_ADD, K_SUB, K_INC, K_DEC, K_ADC, K_SBB);
    c.push(OP.if, 0x40);
    g(L.a);
    g(L.b);
    c.push(OP.i64xor);
    g(L.r);
    c.push(OP.i64xor);
    i64(16);
    c.push(OP.i64and, OP.wrap);
    orRes(0);
    c.push(OP.end);
    // narrow widths: shift operands up so bit 63 is the sign bit (sh = 64 - 8*width)
    i64(64);
    g(L.fk);
    i32(15);
    c.push(OP.i32and, OP.extu);
    i64(8);
    c.push(OP.i64mul, OP.i64sub);
    s(L.sh);
    for (const l of [L.a, L.b, L.r]) {
      g(l);
      g(L.sh);
      c.push(OP.i64shl);
      s(l);
    }
    g(L.r);
    c.push(OP.i64eqz);
    orRes(6);
    g(L.r);
    bit63();
    orRes(7);
  };
  if (pcmp) {
    // X86-V2-FLAGS: jit/ssex.mjs K_PCMP (only in regions with pcmpXstrX): CF = a != 0, ZF = r != all, SF = b != all,
    // OF = a bit 0, AF PF 0; all = 0xffff (width 1, bytes) or 0xff (width 2, words)
    g(L.fk);
    i32(4);
    c.push(OP.i32shru);
    i32(K_PCMP);
    c.push(OP.i32eq, OP.if, 0x40);
    i64(0xffff);
    i64(0xff);
    g(L.fk);
    i32(15);
    c.push(OP.i32and);
    i32(1);
    c.push(OP.i32eq, OP.select);
    s(L.sh); // all
    g(L.a);
    c.push(OP.i64eqz, OP.i32eqz);
    g(L.r);
    g(L.sh);
    c.push(OP.i64ne);
    i32(6);
    c.push(OP.i32shl, OP.i32or);
    g(L.b);
    g(L.sh);
    c.push(OP.i64ne);
    i32(7);
    c.push(OP.i32shl, OP.i32or);
    g(L.a);
    c.push(OP.wrap);
    i32(1);
    c.push(OP.i32and);
    i32(11);
    c.push(OP.i32shl, OP.i32or, OP.ret, OP.end);
  }
  pfAfZfSf(); // early exits, then pf, af, zf, sf
  const cfFlag = () => {
    // cf
    i32(0);
    s(L.cf);
    kIs(K_ADD, K_ADC);
    c.push(OP.if, 0x40);
    g(L.r);
    g(L.a);
    c.push(OP.i64ltu);
    s(L.cf);
    c.push(OP.end);
    kIs(K_SUB, K_SBB);
    c.push(OP.if, 0x40);
    g(L.a);
    g(L.b);
    c.push(OP.i64ltu);
    s(L.cf);
    c.push(OP.end);
    kIs(K_ADC);
    c.push(OP.if, 0x40);
    g(L.r);
    g(L.a);
    c.push(OP.i64eq);
    g(L.fc);
    c.push(OP.wrap, OP.i32and);
    g(L.cf);
    c.push(OP.i32or);
    s(L.cf);
    c.push(OP.end);
    kIs(K_SBB);
    c.push(OP.if, 0x40);
    g(L.a);
    g(L.b);
    c.push(OP.i64eq);
    g(L.fc);
    c.push(OP.wrap, OP.i32and);
    g(L.cf);
    c.push(OP.i32or);
    s(L.cf);
    c.push(OP.end);
    kIs(K_INC, K_DEC, K_MUL);
    c.push(OP.if, 0x40);
    g(L.fc);
    c.push(OP.wrap);
    s(L.cf);
    c.push(OP.end);
    kIs(K_SHL);
    c.push(OP.if, 0x40);
    g(L.a);
    i64(64);
    g(L.cnt);
    c.push(OP.i64sub, OP.i64shru, OP.wrap);
    i32(1);
    c.push(OP.i32and);
    s(L.cf);
    c.push(OP.end);
    kIs(K_SHR);
    c.push(OP.if, 0x40);
    g(L.a);
    g(L.sh);
    g(L.cnt);
    c.push(OP.i64add);
    i64(1);
    c.push(OP.i64sub, OP.i64shru, OP.wrap);
    i32(1);
    c.push(OP.i32and);
    s(L.cf);
    c.push(OP.end);
    kIs(K_SAR);
    c.push(OP.if, 0x40);
    g(L.a);
    g(L.sh);
    g(L.cnt);
    c.push(OP.i64add);
    i64(1);
    c.push(OP.i64sub, OP.i64shrs, OP.wrap);
    i32(1);
    c.push(OP.i32and);
    s(L.cf);
    c.push(OP.end);
    g(L.cf);
    orRes(0);
  };
  cfFlag(); // cf
  const ofFlag = () => {
    // of
    kIs(K_ADD, K_INC, K_ADC);
    c.push(OP.if, 0x40);
    g(L.a);
    g(L.r);
    c.push(OP.i64xor);
    g(L.b);
    g(L.r);
    c.push(OP.i64xor, OP.i64and);
    bit63();
    orRes(11);
    c.push(OP.end);
    kIs(K_SUB, K_DEC, K_SBB);
    c.push(OP.if, 0x40);
    g(L.a);
    g(L.b);
    c.push(OP.i64xor);
    g(L.a);
    g(L.r);
    c.push(OP.i64xor, OP.i64and);
    bit63();
    orRes(11);
    c.push(OP.end);
    kIs(K_SHL);
    c.push(OP.if, 0x40);
    g(L.r);
    bit63();
    g(L.cf);
    c.push(OP.i32xor);
    orRes(11);
    c.push(OP.end);
    kIs(K_SHR);
    c.push(OP.if, 0x40);
    g(L.a);
    bit63();
    orRes(11);
    c.push(OP.end);
    kIs(K_MUL);
    c.push(OP.if, 0x40);
    g(L.fc);
    c.push(OP.wrap);
    orRes(11);
    c.push(OP.end);
    g(L.res);
    c.push(OP.end);
  };
  ofFlag(); // of
  return [
    ...vec([
      [3, I32],
      [2, I64],
    ]),
    ...c,
  ]; // locals k, res, cf (i32); sh, cnt (i64)
}

// tlbf(A, m) -> linear address. m = ~0xfff | (w - 1). Fast: (A & m) == tag (same page, aligned). Then: same page and
// not crossing it. Else the JS slow path (import 0). Locals: E (i32), T (i64).
export function tlbFuncBody() {
  const c = [],
    i64 = (v) => {
      c.push(OP.i64c);
      sleb(c, BigInt.asIntN(64, BigInt(v)));
    };
  const A = 0,
    M = 1,
    E = 2,
    T = 3;
  const hit = () => {
    c.push(OP.lget, A, OP.lget, E, OP.i64load, 3);
    uleb(c, TLB + 8);
    c.push(OP.i64add, OP.wrap);
  };
  c.push(OP.lget, A);
  i64(12);
  c.push(OP.i64shru);
  i64(TLB_N - 1);
  c.push(OP.i64and, OP.wrap, OP.i32c, 4, OP.i32shl, OP.lset, E);
  c.push(OP.lget, E, OP.i64load, 3);
  uleb(c, TLB);
  c.push(OP.lset, T);
  c.push(OP.lget, A, OP.lget, M, OP.i64and, OP.lget, T, OP.i64eq, OP.if, 0x40);
  hit();
  c.push(OP.ret, OP.end);
  c.push(OP.lget, A);
  i64(~0xfff);
  c.push(OP.i64and, OP.lget, T, OP.i64eq);
  c.push(OP.lget, A);
  i64(0xfff);
  c.push(OP.i64and, OP.lget, M);
  i64(0xfff);
  c.push(OP.i64and, OP.i64add);
  i64(0xfff);
  c.push(OP.i64leu, OP.i32and);
  c.push(OP.if, 0x40);
  hit();
  c.push(OP.ret, OP.end);
  c.push(OP.lget, A, OP.call, 0, OP.end);
  return [
    ...vec([
      [1, I32],
      [1, I64],
    ]),
    ...c,
  ];
}
