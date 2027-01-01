// What: JIT code for stack and control-flow instructions: push/pop, leave, call/ret (also inlined leaf calls), indirect
// call/jmp, jcc, jmp, syscall.
// Next: jit/control.mjs goStatic/goDynamic make the jumps; jit/region.mjs emitBlock calls these through EMIT.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { depthX, goDynamic, goStatic } from './control.mjs?v=2';
import { RL } from './emit.mjs?v=2';
import { condExpr } from './lazyflags.mjs?v=2';
import { memOp, read } from './memory.mjs?v=2';
import { OP, uleb } from './wasm.mjs?v=1';

const TOP = { k: 'm', base: 4, idx: -1, sc: 1, disp: 0n }; // the stack top, [rsp] (read only, so shared)

function emitPush(x, I) {
  const v = x.t64();
  x.g(RL(I.s.r));
  x.s(v);
  x.g(RL(4));
  x.i64(8);
  x.c.push(OP.i64sub);
  x.s(RL(4));
  memOp(x, TOP, 8, 'st', v);
}

function emitPop(x, I) {
  const v = x.t64();
  memOp(x, TOP, 8, 'ld');
  x.s(v);
  x.g(RL(4));
  x.i64(8);
  x.c.push(OP.i64add);
  x.s(RL(4));
  x.g(v);
  x.s(RL(I.d.r));
}

// X86-V2-FLAGS: mov rsp, rbp; pop rbp (64-bit; the load first, so nothing changes before it)
function emitLeave(x) {
  const v = x.t64();
  memOp(x, { k: 'm', base: 5, idx: -1, sc: 1, disp: 0n }, 8, 'ld');
  x.s(v);
  x.g(RL(5));
  x.i64(8);
  x.c.push(OP.i64add);
  x.s(RL(4));
  x.g(v);
  x.s(RL(5));
}

function emitCall(x, I) {
  const v = x.t64();
  x.i64(I.next);
  x.s(v);
  x.g(RL(4));
  x.i64(8);
  x.c.push(OP.i64sub);
  x.s(RL(4));
  memOp(x, TOP, 8, 'st', v);
  if (!I.inl) goStatic(x, x.k, I.target);
}

function emitRet(x, I) {
  const v = x.t64();
  memOp(x, TOP, 8, 'ld');
  x.s(v);
  x.g(RL(4));
  x.i64(8);
  x.c.push(OP.i64add);
  x.s(RL(4));
  if (I.inlRet !== undefined) {
    x.g(v);
    x.i64(I.inlRet);
    x.c.push(OP.i64ne, OP.if, 0x40);
    x.depth++;
    goDynamic(x, x.k, v);
    x.depth--;
    x.c.push(OP.end);
    goStatic(x, x.k, I.inlRet, true);
  } else goDynamic(x, x.k, v);
}

function emitCallr(x, I) {
  const t = x.t64(),
    v = x.t64();
  read(x, I.d, 8);
  x.s(t);
  x.i64(I.next);
  x.s(v);
  x.g(RL(4));
  x.i64(8);
  x.c.push(OP.i64sub);
  x.s(RL(4));
  memOp(x, TOP, 8, 'st', v);
  goDynamic(x, x.k, t);
}

function emitJmpr(x, I) {
  const t = x.t64();
  read(x, I.d, 8);
  x.s(t);
  goDynamic(x, x.k, t);
}

function emitJcc(x, I, w, i) {
  condExpr(x, I.cc, x.known);
  x.c.push(OP.if, 0x40);
  x.depth++;
  goStatic(x, x.k, I.target);
  x.depth--;
  x.c.push(OP.end);
  if (i === x.list.length - 1) goStatic(x, x.k, I.next, true); // else fall through into the rest of the superblock
}

function emitJmp(x, I) {
  goStatic(x, x.k, I.target, true);
}

function emitSyscall(x, I) {
  x.i64(I.next);
  x.s(x.NRIP);
  x.i32(1);
  x.s(x.REASON);
  x.c.push(OP.br);
  uleb(x.c, depthX(x, x.k));
}

export const FLOW_OPS = {
  push: emitPush,
  pop: emitPop,
  leave: emitLeave,
  call: emitCall,
  ret: emitRet,
  callr: emitCallr,
  jmpr: emitJmpr,
  jcc: emitJcc,
  jmp: emitJmp,
  syscall: emitSyscall,
};
