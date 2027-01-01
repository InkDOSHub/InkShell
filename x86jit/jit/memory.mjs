// What: guest memory access in JIT code: operand addresses, the TLB (page cache and full TLB), read/write, SSE loads.
// Next: jit/emit.mjs (the Emit context x); jit/region.mjs tlbFill is the JS slow path behind the TLBF helper.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { BASE, TLB, TLB_N, WIN, WIN_SIZE, XMM } from '../cpu/consts.mjs?v=3';
import { AD, CACHE_SLOTS, PG, RL, TLBF, TLBINL, ZX } from './emit.mjs?v=2';
import { I32, OP, uleb } from './wasm.mjs?v=1';
import { wineLinear } from './wine-mem.mjs?v=1';

// §3 push guest address of memory operand (i64)
export function addr(x, o, noSeg) {
  const segAdd = () => {
    if (!o.seg || noSeg) return; // lea: an effective address has no segment base
    // X86-JIT-SEG: + fs/gs base, read from q[22]/q[23] in memory (only arch_prctl changes it; a syscall ends the region)
    x.i32(0);
    x.c.push(OP.i64load, 3);
    uleb(x.c, o.seg * 8);
    x.c.push(OP.i64add);
  };
  if (o.abs || o.base < 0) {
    x.i64(o.disp);
    if (o.base < 0 && o.idx < 0) {
      if (o.a32) {
        x.i64(0xffffffff);
        x.c.push(OP.i64and);
      }
      return segAdd();
    }
  } else {
    x.g(RL(o.base));
    if (o.disp) {
      x.i64(o.disp);
      x.c.push(OP.i64add);
    }
  }
  if (o.idx >= 0) {
    x.g(RL(o.idx));
    if (o.sc > 1) {
      x.i64(o.sc);
      x.c.push(OP.i64mul);
    }
    x.c.push(OP.i64add);
  }
  if (o.abs && o.base >= 0) throw new Error('bad operand');
  if (o.a32) {
    x.i64(0xffffffff);
    x.c.push(OP.i64and);
  } // 67 prefix: 32-bit effective address
  segAdd();
}
const slotOf = (o) => (o.base >= 0 && !o.seg ? o.base : 16); // TLB page-cache slot: fs/gs and absolute share 16
// push linear i32 address for guest address on stack; offset immediate returned for the access
// TLB page cache (spec 4.4): per base register a recently translated page (PG) and its addend (AD), checked at
// run time with one subtract + compare, so writes to the register need no invalidation. Locals 22..55.
function linear(x, w, slot, acc = null) {
  if (x.tlbMode && (x.tlbCache || CACHE_SLOTS.has(slot) || x.blockSlots.has(slot))) {
    const A = x.t64(),
      L = x.t32();
    x.s(A);
    x.g(A);
    x.g(PG(slot));
    x.c.push(OP.i64sub);
    x.i64(4097 - w);
    x.c.push(OP.i64ltu, OP.if, I32);
    x.g(A);
    x.g(AD(slot));
    x.c.push(OP.i64add, OP.wrap);
    x.c.push(OP.else);
    x.g(A);
    fullTlb(x, w);
    x.s(L);
    x.g(L);
    x.c.push(OP.extu);
    x.g(A);
    x.c.push(OP.i64sub);
    x.s(AD(slot));
    x.g(A);
    x.i64(~0xfff);
    x.c.push(OP.i64and);
    x.s(PG(slot));
    x.g(L);
    x.c.push(OP.end);
    return 0;
  }
  if (!x.tlbMode && x.m.mem2) return wineLinear(x, w, acc);
  if (!x.tlbMode) {
    const t = x.t64();
    x.i64(BASE);
    x.c.push(OP.i64sub);
    x.s(t);
    x.g(t);
    x.i64(WIN_SIZE - 16);
    x.c.push(OP.i64geu, OP.if, 0x40, OP.unreachable, OP.end);
    x.g(t);
    x.c.push(OP.wrap);
    return WIN;
  }
  fullTlb(x, w);
  return 0;
}
// TLB entry = { tag: page base address, addend }. Fast path (one compare): the address masked with ~0xfff | (w-1)
// equals the tag, i.e. same page and aligned. Else: same page and not crossing it; else the JS slow path.
function fullTlbHit(x, w) {
  // inline aligned hit, helper for the rest
  const A = x.t64(),
    E = x.t32();
  x.s(A);
  x.g(A);
  x.i64(12);
  x.c.push(OP.i64shru);
  x.i64(TLB_N - 1);
  x.c.push(OP.i64and, OP.wrap);
  x.i32(4);
  x.c.push(OP.i32shl);
  x.s(E);
  x.g(A);
  x.i64(~0xfff | (w - 1));
  x.c.push(OP.i64and);
  x.g(E);
  x.c.push(OP.i64load, 3);
  uleb(x.c, TLB);
  x.c.push(OP.i64eq, OP.if, I32);
  x.g(A);
  x.g(E);
  x.c.push(OP.i64load, 3);
  uleb(x.c, TLB + 8);
  x.c.push(OP.i64add, OP.wrap);
  x.c.push(OP.else);
  x.g(A);
  x.i64(~0xfff | (w - 1));
  x.c.push(OP.call, TLBF);
  x.c.push(OP.end);
}
function fullTlb(x, w) {
  if (TLBINL === 0) {
    x.i64(~0xfff | (w - 1));
    x.c.push(OP.call, TLBF);
    return;
  } // shared helper: smaller code
  if (TLBINL === 2) return fullTlbHit(x, w);
  const A = x.t64(),
    E = x.t32(),
    T = x.t64();
  x.s(A);
  x.g(A);
  x.i64(12);
  x.c.push(OP.i64shru);
  x.i64(TLB_N - 1);
  x.c.push(OP.i64and, OP.wrap);
  x.i32(4);
  x.c.push(OP.i32shl);
  x.s(E);
  x.g(E);
  x.c.push(OP.i64load, 3);
  uleb(x.c, TLB);
  x.s(T);
  x.g(A);
  x.i64(w <= 8 ? ~0xfff | (w - 1) : ~0xfff);
  x.c.push(OP.i64and);
  x.g(T);
  x.c.push(OP.i64eq);
  if (w > 8) {
    x.g(A);
    x.i64(0xfff);
    x.c.push(OP.i64and);
    x.i64(4096 - w);
    x.c.push(OP.i64leu, OP.i32and);
  }
  x.c.push(OP.if, I32);
  x.g(A);
  x.g(E);
  x.c.push(OP.i64load, 3);
  uleb(x.c, TLB + 8);
  x.c.push(OP.i64add, OP.wrap);
  x.c.push(OP.else);
  if (w > 1 && w <= 8) {
    // unaligned: still fast when it stays inside the page
    x.g(A);
    x.i64(~0xfff);
    x.c.push(OP.i64and);
    x.g(T);
    x.c.push(OP.i64eq);
    x.g(A);
    x.i64(0xfff);
    x.c.push(OP.i64and);
    x.i64(4096 - w);
    x.c.push(OP.i64leu, OP.i32and);
    x.c.push(OP.if, I32);
    x.g(A);
    x.g(E);
    x.c.push(OP.i64load, 3);
    uleb(x.c, TLB + 8);
    x.c.push(OP.i64add, OP.wrap);
    x.c.push(OP.else);
    x.g(A);
    x.c.push(OP.call, 0);
    x.c.push(OP.end);
  } else {
    x.g(A);
    x.c.push(OP.call, 0);
  }
  x.c.push(OP.end);
}
export function memOp(x, o, w, kind, valLocal) {
  // kind 'ld' pushes value; 'st' stores valLocal
  addr(x, o);
  const off = linear(x, w, slotOf(o), kind === 'ld' ? null : { st: true, val: valLocal });
  if (kind === 'ld') {
    x.ld(w);
    uleb(x.c, off);
  } else {
    x.g(valLocal);
    x.st(w);
    uleb(x.c, off);
  }
}
export function read(x, o, w) {
  // push i64 value
  if (o.k === 'i') {
    x.i64(BigInt.asUintN(w * 8, o.v));
    return;
  }
  if (o.k === 'r') {
    x.g(RL(o.r));
    if (o.hi) {
      x.i64(8);
      x.c.push(OP.i64shru);
    }
    if (w === 1 || o.hi) {
      x.i64(0xff);
      x.c.push(OP.i64and);
    } else if (w === 4) {
      if (!(ZX && x.zx.has(o.r))) {
        x.i64(0xffffffff);
        x.c.push(OP.i64and);
      }
    } else if (w === 2) {
      x.i64(0xffff);
      x.c.push(OP.i64and);
    }
    return;
  }
  memOp(x, o, w, 'ld');
}
export function write(x, o, w, vl, zext = false) {
  // vl = local holding value; zext: value already zero-extended from 32 bits
  if (o.k === 'r') {
    if (w === 8) {
      x.g(vl);
      x.s(RL(o.r));
      x.zx.delete(o.r);
    } else if (w === 4) {
      x.g(vl);
      if (!(ZX && zext)) {
        x.i64(0xffffffff);
        x.c.push(OP.i64and);
      }
      x.s(RL(o.r));
      x.zx.add(o.r);
    } else if (w === 2) {
      x.g(RL(o.r));
      x.i64(~0xffff);
      x.c.push(OP.i64and);
      x.g(vl);
      x.i64(0xffff);
      x.c.push(OP.i64and, OP.i64or);
      x.s(RL(o.r));
    } else {
      const sh = o.hi ? 8 : 0;
      x.g(RL(o.r));
      x.i64(~(0xff << sh));
      x.c.push(OP.i64and);
      x.g(vl);
      x.i64(0xff);
      x.c.push(OP.i64and);
      if (sh) {
        x.i64(8);
        x.c.push(OP.i64shl);
      }
      x.c.push(OP.i64or);
      x.s(RL(o.r));
    }
    return;
  }
  memOp(x, o, w, 'st', vl);
}
export function simd(x, opc) {
  // §4
  x.c.push(0xfd);
  uleb(x.c, opc);
}
export function vzero(x) {
  simd(x, 0x0c);
  for (let i = 0; i < 16; i++) x.c.push(0);
}
export function vload(x, o) {
  if (o.k === 'x') {
    x.i32(0);
    simd(x, 0);
    x.c.push(4);
    uleb(x.c, XMM + o.r * 16);
  } else {
    addr(x, o);
    const off = linear(x, 16, slotOf(o));
    simd(x, 0);
    x.c.push(0);
    uleb(x.c, off);
  }
}
export function vstore(x, o) {
  // value on the stack; store needs the address first, so park it in a v128 temp
  const t = x.tv();
  x.s(t);
  if (o.k === 'x') {
    x.i32(0);
    x.g(t);
    simd(x, 0x0b);
    x.c.push(4);
    uleb(x.c, XMM + o.r * 16);
  } else {
    addr(x, o);
    const off = linear(x, 16, slotOf(o), { st: true, v: true, val: t });
    x.g(t);
    simd(x, 0x0b);
    x.c.push(0);
    uleb(x.c, off);
  }
}
