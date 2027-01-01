// What: JIT address translation for the Wine memory mode (X86_MEM=wine, cpu/mem2.mjs), with the shared-memory slow path.
// Next: jit/memory.mjs linear() calls wineLinear with the region's context x (jit/emit.mjs Emit).
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { WIN } from '../cpu/consts.mjs?v=3';
import { I32, OP, uleb } from './wasm.mjs?v=1';

export function wineLinear(x, w, acc) {
  const { m, c } = x;
  // X86-WINE-MEM2 (cpu/mem2.mjs, X86_MEM=wine only): area L first (one subtract + compare, as the flat check), then
  // area H (a second subtract + compare and an add); any other address traps like the flat check. The flat layout
  // never comes here, so its modules stay byte-identical.
  const lay = m.mem2;
  // X86-BRIDGE-SHM (os/shm.mjs): with a shared map, the fast windows end below the lowest one in area L and start
  // above the highest one in area H (same check, other constants); any other address calls shAcc (import 0, which
  // the Wine layout never uses for the TLB). Without one: the constants and code of before, byte for byte.
  const shm = !!(m.shm && m.shm.maps.length),
    fL = shm ? lay.fastL : lay.lEnd,
    fH = shm ? lay.fastH : lay.hBase;
  const t = x.t64(),
    lb = lay.lBase; // X86-WINE-WEBKIT: area L's first guest address (linear WIN); BASE unless X86_WINE_L shrinks it
  x.i64(lb);
  c.push(OP.i64sub);
  x.s(t);
  x.g(t);
  x.i64(fL - lb - 16n);
  c.push(OP.i64ltu, OP.if, I32);
  x.g(t);
  c.push(OP.wrap);
  c.push(OP.else);
  x.g(t);
  x.i64(fH - lb);
  c.push(OP.i64sub);
  x.s(t);
  x.g(t);
  x.i64(lay.end - fH - 16n);
  if (!shm) {
    c.push(OP.i64geu, OP.if, 0x40, OP.unreachable, OP.end);
    x.g(t);
    c.push(OP.wrap);
    x.i32(lay.hDelta);
    c.push(OP.i32add);
  } else {
    c.push(OP.i64ltu, OP.if, I32);
    x.g(t);
    c.push(OP.wrap);
    x.i32((lay.hDelta + Number(fH - lay.hBase)) | 0);
    c.push(OP.i32add);
    c.push(OP.else);
    shmSlow(x, w, acc, t, fH);
  }
  c.push(OP.end);
  return WIN;
}

// X86-BRIDGE-SHM: the part of wineLinear outside the fast windows (guest address - fH in t): a shared byte calls shAcc,
// the rest is translated inline. Leaves the access's i32 address (linear - WIN) on the stack.
function shmSlow(x, w, acc, t, fH) {
  const { m, c } = x,
    lay = m.mem2;
  // outside the windows: the guest address again; in a shared map (each one's bounds are constants here, as
  // any change of the maps recompiles) or up to 16 bytes below it: shAcc; else the program's own memory, inline
  x.g(t);
  x.i64(fH);
  c.push(OP.i64add);
  x.s(t);
  c.push(OP.block, I32);
  const sw = (lay.scr - WIN) | 0;
  for (const r of m.shm.maps) {
    x.g(t);
    x.i64(r.lo - 16n);
    c.push(OP.i64sub);
    x.i64(r.hi - r.lo + 16n);
    c.push(OP.i64ltu, OP.if, 0x40);
    // the access's width and kind at scratch + 24, a store's value at the scratch, then shAcc(guest address)
    x.i32(sw);
    x.i32(w | (acc && acc.st ? 256 : 0));
    c.push(0x36, 2);
    uleb(c, WIN + 24);
    if (acc && acc.st) {
      x.i32(sw);
      x.g(acc.val);
      if (acc.v) {
        c.push(0xfd);
        uleb(c, 0x0b); // v128.store
        c.push(0);
      } else x.st(w);
      uleb(c, WIN);
    }
    x.g(t);
    c.push(OP.call, 0, OP.br, 1, OP.end);
  }
  x.g(t);
  x.i64(lay.lBase);
  c.push(OP.i64sub);
  x.s(t);
  x.g(t);
  x.i64(lay.lSize - 16n);
  c.push(OP.i64ltu, OP.if, I32);
  x.g(t);
  c.push(OP.wrap, OP.else);
  x.g(t);
  x.i64(lay.hBase - lay.lBase);
  c.push(OP.i64sub);
  x.s(t);
  x.g(t);
  x.i64(lay.hSize - 16n);
  c.push(OP.i64geu, OP.if, 0x40, OP.unreachable, OP.end);
  x.g(t);
  c.push(OP.wrap);
  x.i32(lay.hDelta);
  c.push(OP.i32add, OP.end, OP.end, OP.end);
}
