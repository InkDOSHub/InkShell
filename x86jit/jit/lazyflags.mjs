// What: lazy flags in JIT code: set the lazy state, carry-in, conditions (with static fast paths), flag liveness.
// Next: jit/helpers.mjs flags() computes RFLAGS from the lazy state at run time; cpu/flags.mjs is the same in JS.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { K_ADD, K_DEC, K_EXPL, K_INC, K_LOGIC, K_SUB } from '../cpu/consts.mjs?v=3';
import { ENDS } from '../cpu/decode.mjs?v=13';
import { FLAGFN, LF, LIVEX } from './emit.mjs?v=2';
import { PCMPSTR } from './ops.mjs?v=5';
import { K_PCMP, pcmpCond } from './ssex.mjs?v=2';
import { OP } from './wasm.mjs?v=1';

export function mask(x, w) {
  // §5
  if (w < 8) {
    x.i64(w === 4 ? 0xffffffff : w === 2 ? 0xffff : 0xff);
    x.c.push(OP.i64and);
  }
}
export function setLazy(x, kind, w, fa, fb, fr) {
  x.i32(kind * 16 + w);
  x.s(LF.fk);
  fa();
  x.s(LF.fa);
  fb();
  x.s(LF.fb);
  fr();
  x.s(LF.fr);
}
export function carryIn(x, known) {
  // CF of the current flag state as i64 0/1
  if (known && known.w >= 4 && known.kind === K_SUB) {
    x.g(LF.fa);
    x.g(LF.fb);
    if (known.w !== 8) {
      x.i64(0xffffffff);
      x.c.push(OP.i64and);
    }
    x.c.push(OP.i64ltu, OP.extu);
  } else {
    flagsNow(x);
    x.i32(1);
    x.c.push(OP.i32and, OP.extu);
  }
}
export function flagsNow(x) {
  if (x.curSlot) x.curSlot.flagCalls++;
  x.g(LF.fk);
  x.g(LF.fa);
  x.g(LF.fb);
  x.g(LF.fr);
  x.g(LF.fc);
  x.c.push(OP.call, FLAGFN);
}
// condition (i32) from flags; static fast path when the writer kind is known in this block
export function condExpr(x, cc, known) {
  const base = cc >> 1,
    neg = cc & 1;
  if (known && known.kind === K_PCMP) {
    const e = { c: x.c, g: (l) => x.g(l), i32: (v) => x.i32(v), i64: (v) => x.i64(v) };
    return pcmpCond(e, base, neg, known.w); // X86-V2-FLAGS
  }
  if (known && known.w < 4 && known.kind === K_SUB && [1, 2, 3, 6, 7].includes(base)) {
    // 8/16-bit: fa, fb are zero-extended
    const tbl = { 1: ['ltu', 'geu'], 2: ['eq', 'ne'], 3: ['leu', 'gtu'], 6: ['lts', 'ges'], 7: ['les', 'gts'] }[base][
      neg
    ];
    if (base < 6) {
      x.g(LF.fa);
      x.g(LF.fb);
      x.c.push(OP['i64' + tbl]);
      return;
    }
    const sx = known.w === 1 ? 0xc0 : 0xc1; // i32.extend8_s / extend16_s
    x.g(LF.fa);
    x.c.push(OP.wrap, sx);
    x.g(LF.fb);
    x.c.push(OP.wrap, sx);
    x.c.push(OP['i32' + tbl]);
    return;
  }
  if (known && base === 4 && [K_ADD, K_SUB, K_LOGIC, K_INC, K_DEC].includes(known.kind)) {
    // SF = top bit of the (masked) result
    x.g(LF.fr);
    x.i64(known.w * 8 - 1);
    x.c.push(OP.i64shru);
    x.i64(1);
    x.c.push(OP.i64and, OP.wrap);
    if (neg) x.c.push(OP.i32eqz);
    return;
  }
  if (known && known.w < 4 && base === 2 && [K_ADD, K_SUB, K_LOGIC, K_INC, K_DEC].includes(known.kind)) {
    x.g(LF.fr);
    x.c.push(OP.i64eqz);
    if (neg) x.c.push(OP.i32eqz);
    return;
  }
  if (known && known.w >= 4 && known.kind === K_SUB && [1, 2, 3, 6, 7].includes(base)) {
    const w32 = known.w !== 8;
    x.g(LF.fa);
    if (w32) x.c.push(OP.wrap);
    x.g(LF.fb);
    if (w32) x.c.push(OP.wrap);
    const tbl = { 1: ['ltu', 'geu'], 2: ['eq', 'ne'], 3: ['leu', 'gtu'], 6: ['lts', 'ges'], 7: ['les', 'gts'] }[base][
      neg
    ];
    x.c.push(OP[(w32 ? 'i32' : 'i64') + tbl]);
    return;
  }
  if (known && known.w >= 4 && known.kind !== K_EXPL && base === 2) {
    x.g(LF.fr);
    if (known.w !== 8) x.c.push(OP.wrap);
    x.c.push(known.w !== 8 ? OP.i32eqz : OP.i64eqz);
    if (neg) x.c.push(OP.i32eqz);
    return;
  }
  const f = x.t32();
  flagsNow(x);
  x.s(f);
  const bit = (n) => {
    x.g(f);
    x.i32(n);
    x.c.push(OP.i32shru);
    x.i32(1);
    x.c.push(OP.i32and);
  };
  if (base === 0) bit(11);
  else if (base === 1) bit(0);
  else if (base === 2) bit(6);
  else if (base === 3) {
    bit(0);
    bit(6);
    x.c.push(OP.i32or);
  } else if (base === 4) bit(7);
  else if (base === 5) bit(2);
  else if (base === 6) {
    bit(7);
    bit(11);
    x.c.push(OP.i32xor);
  } else {
    bit(6);
    bit(7);
    bit(11);
    x.c.push(OP.i32xor, OP.i32or);
  }
  if (neg) x.c.push(OP.i32eqz);
}

// Flag liveness of one block, backwards from its live-out (outAll: all flags, outCf: CF only).
function analyze(list, outAll, outCf) {
  const need = new Array(list.length).fill(false),
    needCf = new Array(list.length).fill(false);
  let liveAll = outAll,
    liveCf = outCf;
  for (let i = list.length - 1; i >= 0; i--) {
    const I = list[i],
      op = I.op;
    const condShift = ['shl', 'shr', 'sar'].includes(op) && (I.s.k !== 'i' || !(I.s.v & (I.w === 8 ? 63n : 31n)));
    if (op === 'jcc' || op === 'syscall' || op === 'cmov' || op === 'setcc') {
      liveAll = true;
      liveCf = true;
    } else if (op === 'rol' || op === 'ror') {
      need[i] = liveAll || liveCf;
      if (need[i]) {
        liveAll = true;
        liveCf = true;
      }
    } // keep SF ZF PF AF
    else if (op === 'bsf' || op === 'bt') {
      need[i] = true;
      liveAll = true;
      liveCf = true;
    } else if (condShift) {
      need[i] = true;
      liveAll = true;
      liveCf = true;
    } // count may be 0: flags unchanged, so the old state must be there
    else if (op === 'adc' || op === 'sbb') {
      need[i] = liveAll || liveCf;
      needCf[i] = true;
      liveAll = false;
      liveCf = true;
    } else if (
      [
        'add',
        'sub',
        'cmp',
        'and',
        'or',
        'xor',
        'test',
        'neg',
        'shl',
        'shr',
        'sar',
        'imul2',
        'imul3',
        'shld',
        'shrd',
      ].includes(op)
    ) {
      need[i] = liveAll || liveCf;
      liveAll = false;
      liveCf = false;
    } else if (op === 'ssex' && PCMPSTR.has(I.sop)) {
      // X86-V2-JIT: pcmpXstrX write CF ZF SF OF and clear AF PF (pshufb, the other ssex op compiled, writes none)
      need[i] = liveAll || liveCf;
      liveAll = false;
      liveCf = false;
    } else if (op === 'inc' || op === 'dec') {
      need[i] = liveAll || liveCf;
      needCf[i] = need[i];
      liveAll = false; /* liveCf unchanged */
      if (need[i]) liveCf = true;
    }
  }
  return { need, needCf, inAll: liveAll, inCf: liveCf };
}
// §8 flag liveness: which writers must set the lazy state, and whether an inc/dec needs carry-in. Live-out of a block
// is the union of the live-in of its successors in this region (fixpoint); anything else counts as all live.
export function flagLiveness(blocks, index) {
  const succ = blocks.map((list) => {
    const I = list[list.length - 1];
    if (!I) return null;
    const t =
      I.op === 'jcc'
        ? [I.target, I.next]
        : I.op === 'jmp' || I.op === 'call'
          ? [I.target]
          : ENDS.has(I.op)
            ? null
            : [I.next];
    return t && t.every((a) => index.has(a)) ? t.map((a) => index.get(a)) : null;
  });
  let live = blocks.map(() => ({ inAll: false, inCf: false }));
  for (let changed = true; changed; ) {
    // monotone (live sets only grow), so this ends within 2N rounds
    changed = false;
    live = blocks.map((list, k) => {
      let oa = !LIVEX || !succ[k],
        oc = oa;
      if (!oa)
        for (const j of succ[k]) {
          oa ||= live[j].inAll;
          oc ||= live[j].inCf;
        }
      const r = analyze(list, oa, oc);
      if (r.inAll !== live[k].inAll || r.inCf !== live[k].inCf) changed = true;
      return r;
    });
  }
  return live;
}
