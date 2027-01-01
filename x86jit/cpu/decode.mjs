// What: the x86-64 decoder: bytes at rip -> one instruction object {op, w, d, s, len, ...} (one-byte map, 0F map, SSE tables).
// Next: cpu/interp.mjs runs the objects (getIns caches them); jit/ops.mjs says which ones the JIT compiles. ENDS = ops that end a block.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { ALU, SHIFTS } from './consts.mjs?v=3';
import { lin } from './machine.mjs?v=5';

// ---------------------------------------------------------------- decoder
// Returns {rip, len, next, op, w, d, s, s2, cc, target, rep, ...}.
// Operands: {k:'r', r, hi} | {k:'m', base, idx, sc, disp, abs, seg} | {k:'i', v} | {k:'x', r}.
export function decode(m, rip) {
  let p = rip;
  const rd = () => m.u8[lin(p++)];
  const s8 = () => BigInt.asIntN(8, BigInt(rd()));
  const s16 = () => {
    const v = rd() | (rd() << 8);
    return BigInt.asIntN(16, BigInt(v));
  };
  const s32 = () => {
    let v = 0;
    for (let i = 0; i < 4; i++) v |= rd() << (8 * i);
    return BigInt(v | 0);
  };
  let p66 = false,
    rep = 0,
    seg = 0,
    lock = false,
    a32 = false,
    b = rd();
  for (;;) {
    if (b === 0x66) p66 = true;
    else if (b === 0xf2 || b === 0xf3) rep = b;
    else if (b === 0xf0) lock = true;
    else if (b === 0x64) seg = 22;
    else if (b === 0x65) seg = 23;
    else if (b === 0x67) a32 = true;
    else if (![0x2e, 0x3e, 0x26, 0x36].includes(b)) break;
    b = rd();
  }
  let rex = 0;
  if ((b & 0xf0) === 0x40) {
    rex = b;
    b = rd();
  }
  const W = rex & 8,
    R = (rex >> 2) & 1,
    X = (rex >> 1) & 1,
    B = rex & 1;
  const w = W ? 8 : p66 ? 2 : 4;
  const reg8 = (r) => (!rex && r >= 4 && r < 8 ? { k: 'r', r: r - 4, hi: true } : { k: 'r', r });
  let ripRel = null;
  const modrm = (byteOp, xmmReg = false, xmmRm = false, fullReg = false) => {
    const x = rd(),
      mod = x >> 6,
      reg = ((x >> 3) & 7) | (R << 3),
      rm = x & 7;
    const regop = xmmReg ? { k: 'x', r: reg } : byteOp && !fullReg ? reg8(reg) : { k: 'r', r: reg };
    if (mod === 3) {
      const r = rm | (B << 3);
      return { reg, regop, rm: xmmRm ? { k: 'x', r } : byteOp ? reg8(r) : { k: 'r', r } };
    }
    const o = { k: 'm', base: -1, idx: -1, sc: 1, disp: 0n, seg };
    if (a32) o.a32 = true; // 67 prefix: the effective address wraps to 32 bits
    if (rm === 4) {
      const sib = rd(),
        ix = ((sib >> 3) & 7) | (X << 3),
        bs = sib & 7;
      if (ix !== 4) {
        o.idx = ix;
        o.sc = 1 << (sib >> 6);
      }
      if (bs === 5 && mod === 0) o.disp = s32();
      else o.base = bs | (B << 3);
    } else if (rm === 5 && mod === 0) {
      o.disp = s32();
      ripRel = o;
    } else o.base = rm | (B << 3);
    if (mod === 1) o.disp = s8();
    else if (mod === 2) o.disp = s32();
    return { reg, regop, rm: o };
  };
  const I = { rip, w, rep, lock };
  const imm = (v) => ({ k: 'i', v });
  const immW = (ww) => imm(ww === 1 ? s8() : ww === 2 ? s16() : s32());
  const bad = () => {
    throw new Error(`opcode ${b.toString(16)} at 0x${rip.toString(16)} not decoded`);
  };
  if (b < 0x40 && (b & 7) < 6) {
    const o = b & 7;
    I.op = ALU[b >> 3];
    if (o === 4) {
      I.w = 1;
      I.d = { k: 'r', r: 0 };
      I.s = imm(s8());
    } else if (o === 5) {
      I.d = { k: 'r', r: 0 };
      I.s = immW(w);
    } else {
      const x = modrm(!(o & 1));
      if (!(o & 1)) I.w = 1;
      if (o < 2) {
        I.d = x.rm;
        I.s = x.regop;
      } else {
        I.d = x.regop;
        I.s = x.rm;
      }
    }
  } else if (b >= 0x80 && b <= 0x83 && b !== 0x82) {
    const x = modrm(b === 0x80);
    I.op = ALU[x.reg & 7];
    I.d = x.rm;
    if (b === 0x80) I.w = 1;
    I.s = b === 0x81 ? immW(w) : imm(s8());
  } else if (b === 0x84 || b === 0x85) {
    const x = modrm(b === 0x84);
    I.op = 'test';
    if (b === 0x84) I.w = 1;
    I.d = x.rm;
    I.s = x.regop;
  } else if (b >= 0xd8 && b <= 0xdf) {
    // x87 escape (cpu/x87.mjs decodes the rest from the raw ModRM byte); mem: the operand when mod != 3
    I.op = 'x87';
    I.esc = b;
    I.mb = m.u8[lin(p)];
    const x = modrm(false);
    if (I.mb < 0xc0) I.mem = x.rm;
  } else decodeB(rip, rd, s8, s16, s32, p66, rep, b, W, B, w, reg8, modrm, I, imm, immW, bad);
  if (I.op === 'jrcxz') I.a32 = a32;
  I.next = p;
  I.len = Number(p - rip);
  if (ripRel) {
    ripRel.disp += p;
    ripRel.abs = true;
  }
  if (I.rel !== undefined) I.target = BigInt.asUintN(64, p + I.rel);
  return I;
}

function decodeB(rip, rd, s8, s16, s32, p66, rep, b, W, B, w, reg8, modrm, I, imm, immW, bad) {
  if (b === 0xa8) {
    I.op = 'test';
    I.w = 1;
    I.d = { k: 'r', r: 0 };
    I.s = imm(s8());
  } else if (b === 0xa9) {
    I.op = 'test';
    I.d = { k: 'r', r: 0 };
    I.s = immW(w);
  } else if (b === 0x86 || b === 0x87) {
    const x = modrm(b === 0x86);
    I.op = 'xchg';
    if (b === 0x86) I.w = 1;
    I.d = x.rm;
    I.s = x.regop;
  } else if (b >= 0x91 && b <= 0x97) {
    I.op = 'xchg';
    I.d = { k: 'r', r: 0 };
    I.s = { k: 'r', r: (b & 7) | (B << 3) };
  } else if (b === 0x88 || b === 0x89) {
    const x = modrm(b === 0x88);
    I.op = 'mov';
    if (b === 0x88) I.w = 1;
    I.d = x.rm;
    I.s = x.regop;
  } else if (b === 0x8a || b === 0x8b) {
    const x = modrm(b === 0x8a);
    I.op = 'mov';
    if (b === 0x8a) I.w = 1;
    I.d = x.regop;
    I.s = x.rm;
  } else if (b === 0x8c) {
    // X86-WINE-NEXT: mov r/m, Sreg. The selectors are Linux x86-64's user ones (es, cs, ss, ds, fs, gs; fs and gs are 0,
    // their bases come from arch_prctl), so it is a mov of a constant: a register gets it zero-extended to the operand
    // size (16 bits with 66), memory always 16 bits. Sreg 6 and 7 do not exist (#UD).
    const x = modrm(false),
      sr = (x.reg & 7) < 6 ? [0, 0x33, 0x2b, 0, 0, 0][x.reg & 7] : bad();
    I.op = 'mov';
    if (x.rm.k === 'm') I.w = 2;
    I.d = x.rm;
    I.s = imm(BigInt(sr));
  } else if (b === 0x8d) {
    const x = modrm(false);
    I.op = 'lea';
    I.d = x.regop;
    I.s = x.rm;
  } else if (b === 0x8f) {
    const x = modrm(false);
    I.op = 'pop';
    I.w = 8;
    I.d = x.rm;
  } else if (b === 0x63) {
    const x = modrm(false);
    I.op = 'movsx';
    I.sw = 4;
    I.d = x.regop;
    I.s = x.rm;
  } else if (b === 0xc6 || b === 0xc7) {
    const x = modrm(b === 0xc6);
    I.op = 'mov';
    if (b === 0xc6) I.w = 1;
    I.d = x.rm;
    I.s = b === 0xc6 ? imm(s8()) : immW(w);
  } else if (b >= 0xb8 && b <= 0xbf) {
    I.op = 'mov';
    I.d = { k: 'r', r: (b & 7) | (B << 3) };
    if (W) {
      let v = 0n;
      for (let i = 0; i < 8; i++) v |= BigInt(rd()) << BigInt(8 * i);
      I.s = imm(v);
    } else I.s = imm(BigInt.asUintN(w * 8, w === 2 ? s16() : s32()));
  } else if (b >= 0xb0 && b <= 0xb7) {
    I.op = 'mov';
    I.w = 1;
    I.d = reg8((b & 7) | (B << 3));
    I.s = imm(s8());
  } else if (b === 0xfe || b === 0xff) {
    const x = modrm(b === 0xfe),
      n = x.reg & 7;
    I.d = x.rm;
    if (b === 0xfe) I.w = 1;
    if (n === 0) I.op = 'inc';
    else if (n === 1) I.op = 'dec';
    else if (b === 0xff && n === 2) {
      I.op = 'callr';
      I.w = 8;
    } else if (b === 0xff && n === 4) {
      I.op = 'jmpr';
      I.w = 8;
    } else if (b === 0xff && n === 6) {
      I.op = 'push';
      I.w = 8;
      I.s = x.rm;
    } else bad();
  } else decodeC(rip, rd, s8, s16, s32, p66, rep, b, B, w, modrm, I, imm, immW, bad);
}

function decodeC(rip, rd, s8, s16, s32, p66, rep, b, B, w, modrm, I, imm, immW, bad) {
  if (b === 0xf6 || b === 0xf7) {
    const x = modrm(b === 0xf6),
      n = x.reg & 7;
    I.d = x.rm;
    if (b === 0xf6) I.w = 1;
    I.op = ['test', 'test', 'not', 'neg', 'mul1', 'imul1', 'div', 'idiv'][n];
    if (n < 2) I.s = b === 0xf6 ? imm(s8()) : immW(I.w);
  } else if ([0xc0, 0xc1, 0xd0, 0xd1, 0xd2, 0xd3].includes(b)) {
    const x = modrm(!(b & 1));
    I.op = SHIFTS[x.reg & 7];
    I.d = x.rm;
    if (!(b & 1)) I.w = 1;
    I.s = b <= 0xc1 ? imm(BigInt(rd())) : b <= 0xd1 ? imm(1n) : { k: 'r', r: 1, cl: true };
  } else if (b >= 0x50 && b <= 0x57) {
    I.op = 'push';
    I.w = 8;
    I.s = { k: 'r', r: (b & 7) | (B << 3) };
  } else if (b >= 0x58 && b <= 0x5f) {
    I.op = 'pop';
    I.w = 8;
    I.d = { k: 'r', r: (b & 7) | (B << 3) };
  } else if (b === 0x68) {
    I.op = 'push';
    I.w = 8;
    I.s = imm(s32());
  } else if (b === 0x6a) {
    I.op = 'push';
    I.w = 8;
    I.s = imm(s8());
  } else if (b === 0x69 || b === 0x6b) {
    const x = modrm(false);
    I.op = 'imul3';
    I.d = x.regop;
    I.s = x.rm;
    I.s2 = b === 0x69 ? immW(w) : imm(s8());
  } else if (b >= 0x70 && b <= 0x7f) {
    I.op = 'jcc';
    I.cc = b & 15;
    I.rel = s8();
  } else if (b === 0xe3) {
    I.op = 'jrcxz'; // jecxz with the 0x67 prefix (decode sets a32)
    I.rel = s8();
  } else if (b === 0xeb) {
    I.op = 'jmp';
    I.rel = s8();
  } else if (b === 0xe9) {
    I.op = 'jmp';
    I.rel = s32();
  } else if (b === 0xe8) {
    I.op = 'call';
    I.rel = s32();
  } else if (b === 0xc3) I.op = 'ret';
  else if (b === 0xc2) {
    I.op = 'ret';
    I.pop = Number(s16()) & 0xffff;
  } else if (b === 0xc9) I.op = 'leave';
  else if (b === 0xcf && w === 8)
    I.op = 'iretq'; // X86-WINE-NEXT: Wine's syscall dispatcher returns a full context with it (cpu/interp.mjs)
  else if (b === 0x90) I.op = 'nop';
  else if (b === 0x9b)
    I.op = 'nop'; // fwait: x87 exceptions are all masked, none is ever pending
  else if (b === 0x98) I.op = 'cext';
  else if (b === 0x99) I.op = 'cwdq';
  else if (b === 0x9e || b === 0x9f || b === 0xf5 || b === 0xf8 || b === 0xf9)
    I.op = { 0x9e: 'sahf', 0x9f: 'lahf', 0xf5: 'cmc', 0xf8: 'clc', 0xf9: 'stc' }[b]; // cpu/ssex.mjs
  else if (b === 0xfc || b === 0xfd)
    I.op = b === 0xfc ? 'cld' : 'std'; // X86-STD-DF
  else if (b === 0x9c) {
    I.op = 'pushf';
    I.w = 8;
  } else if (b === 0x9d) {
    I.op = 'popf';
    I.w = 8;
  } else if (b === 0xf4 || b === 0xcc) I.op = 'hlt';
  else if (b === 0xa4 || b === 0xa5) {
    I.op = 'movs';
    if (b === 0xa4) I.w = 1;
  } else if (b === 0xaa || b === 0xab) {
    I.op = 'stos';
    if (b === 0xaa) I.w = 1;
  } else if (b === 0xa6 || b === 0xa7) {
    I.op = 'cmps';
    if (b === 0xa6) I.w = 1;
  } else if (b === 0xae || b === 0xaf) {
    I.op = 'scas';
    if (b === 0xae) I.w = 1;
  } else if (b === 0xac || b === 0xad) {
    I.op = 'lods';
    if (b === 0xac) I.w = 1;
  } else if (b === 0x0f) decode0f(I, rd, s8, s32, modrm, w, p66, rep, B, bad, imm, rip);
  else bad();
}

// SSE ops handled on 16-byte lanes: name by (prefix, opcode)
const SSE66 = {
  0x60: 'punpcklbw',
  0x61: 'punpcklwd',
  0x62: 'punpckldq',
  0x6c: 'punpcklqdq',
  0x68: 'punpckhbw',
  0x69: 'punpckhwd',
  0x6a: 'punpckhdq',
  0x6d: 'punpckhqdq',
  0x64: 'pcmpgtb',
  0x65: 'pcmpgtw',
  0x66: 'pcmpgtd',
  0x74: 'pcmpeqb',
  0x75: 'pcmpeqw',
  0x76: 'pcmpeqd',
  0xd4: 'paddq',
  0xda: 'pminub',
  0xde: 'pmaxub',
  0xdb: 'pand',
  0xdf: 'pandn',
  0xeb: 'por',
  0xef: 'pxor',
  0xf8: 'psubb',
  0xf9: 'psubw',
  0xfa: 'psubd',
  0xfb: 'psubq',
  0xfc: 'paddb',
  0xfd: 'paddw',
  0xfe: 'paddd',
  0x67: 'packuswb',
  0x63: 'packsswb',
  0x6b: 'packssdw',
  0xd8: 'psubusb',
  0xd9: 'psubusw',
  0xdc: 'paddusb',
  0xdd: 'paddusw',
  0xe0: 'pavgb',
  0xd5: 'pmullw',
  0xf4: 'pmuludq',
  0xe4: 'pmulhuw',
  0xf6: 'psadbw',
  0x14: 'punpcklqdq', // unpcklpd: 64-bit lanes (without 66, unpcklps is punpckldq: SSEPS)
  0x15: 'punpckhqdq', // unpckhpd
};
// shifts by xmm/m128 count (66 0F)
const PSREG = {
  0xd1: 'psrlw',
  0xd2: 'psrld',
  0xd3: 'psrlq',
  0xe1: 'psraw',
  0xe2: 'psrad',
  0xf1: 'psllw',
  0xf2: 'pslld',
  0xf3: 'psllq',
};
const SSEPS = { 0x57: 'pxor', 0x54: 'pand', 0x55: 'pandn', 0x56: 'por', 0x14: 'punpckldq', 0x15: 'punpckhdq' }; // integer-equivalent bit ops on ps/pd

function decode0f(I, rd, s8, s32, modrm, w, p66, rep, B, bad, imm, rip) {
  const c = rd();
  const badc = () => {
    throw new Error(
      `opcode 0f ${c.toString(16)}${p66 ? ' (66)' : ''}${rep ? ' (' + rep.toString(16) + ')' : ''} at 0x${rip.toString(16)} not decoded`,
    );
  };
  const xx = () => {
    const x = modrm(false, true, true);
    I.d = x.regop;
    I.s = x.rm;
    return x;
  };
  if (c === 0x05) I.op = 'syscall';
  else if (c === 0x0b) I.op = 'ud2';
  else if (c === 0xa2) I.op = 'cpuid';
  else if (c === 0x31) I.op = 'rdtsc';
  else if (c >= 0x80 && c <= 0x8f) {
    I.op = 'jcc';
    I.cc = c & 15;
    I.rel = s32();
  } else if (c === 0x1f || c === 0x18 || c === 0x0d || (c >= 0x19 && c <= 0x1e)) {
    modrm(false);
    I.op = 'nop';
  } // nop, prefetch, endbr64 (f3 0f 1e fa)
  else if (c >= 0x40 && c <= 0x4f) {
    const x = modrm(false);
    I.op = 'cmov';
    I.cc = c & 15;
    I.d = x.regop;
    I.s = x.rm;
  } else if (c >= 0x90 && c <= 0x9f) {
    const x = modrm(true);
    I.op = 'setcc';
    I.cc = c & 15;
    I.w = 1;
    I.d = x.rm;
  } else if (c === 0xb6 || c === 0xb7 || c === 0xbe || c === 0xbf) {
    const x = modrm(!(c & 1), false, false, true);
    I.op = c < 0xb8 ? 'movzx' : 'movsx';
    I.sw = c & 1 ? 2 : 1;
    I.d = x.regop;
    I.s = x.rm;
  } else if (c === 0xaf) {
    const x = modrm(false);
    I.op = 'imul2';
    I.d = x.regop;
    I.s = x.rm;
  } else if (c === 0xc7) {
    // group 9: cmpxchg8b/16b m64/m128 (/1), rdrand/rdseed r (/6, /7)
    const x = modrm(false),
      r = x.regop.r & 7,
      mem = x.rm.k !== 'r';
    if (mem && r === 1) I.op = w === 8 ? 'cmpxchg16b' : 'cmpxchg8b';
    else if (!mem && (r === 6 || r === 7)) I.op = r === 6 ? 'rdrand' : 'rdseed';
    else bad();
    I.d = x.rm;
  } else if (c === 0xb0 || c === 0xb1) {
    const x = modrm(c === 0xb0);
    I.op = 'cmpxchg';
    if (c === 0xb0) I.w = 1;
    I.d = x.rm;
    I.s = x.regop;
  } else if (c === 0xc0 || c === 0xc1) {
    const x = modrm(c === 0xc0);
    I.op = 'xadd';
    if (c === 0xc0) I.w = 1;
    I.d = x.rm;
    I.s = x.regop;
  } else if (c >= 0xc8 && c <= 0xcf) {
    I.op = 'bswap';
    I.d = { k: 'r', r: (c & 7) | (B << 3) };
  } else if (c === 0xa3 || c === 0xab || c === 0xb3 || c === 0xbb) {
    const x = modrm(false);
    I.op = { 0xa3: 'bt', 0xab: 'bts', 0xb3: 'btr', 0xbb: 'btc' }[c];
    I.d = x.rm;
    I.s = x.regop;
  } else if (c === 0xba) {
    const x = modrm(false);
    const n = x.reg & 7;
    if (n < 4) badc();
    I.op = ['bt', 'bts', 'btr', 'btc'][n - 4];
    I.d = x.rm;
    I.s = imm(BigInt(rd()));
  } else if (c === 0xbc || c === 0xbd) {
    const x = modrm(false);
    I.op = c === 0xbc ? 'bsf' : 'bsr';
    I.d = x.regop;
    I.s = x.rm;
  } // tzcnt/lzcnt run as bsf/bsr: no BMI1/ABM in CPUID
  else if (c === 0xa4 || c === 0xac) {
    const x = modrm(false);
    I.op = c === 0xa4 ? 'shld' : 'shrd';
    I.d = x.rm;
    I.s = x.regop;
    I.s2 = imm(BigInt(rd()));
  } else decode0fB(I, rd, modrm, w, p66, rep, imm, c, badc, xx);
}

function decode0fB(I, rd, modrm, w, p66, rep, imm, c, badc, xx) {
  if (c === 0xa5 || c === 0xad) {
    const x = modrm(false);
    I.op = c === 0xa5 ? 'shld' : 'shrd';
    I.d = x.rm;
    I.s = x.regop;
    I.s2 = { k: 'r', r: 1, cl: true };
  }
  // SSE / SSE2
  else if (c === 0x6f || c === 0x7f) {
    if (!p66 && rep !== 0xf3) badc(); // MMX not supported
    const x = modrm(false, true, true);
    I.op = 'movx';
    if (c === 0x6f) {
      I.d = x.regop;
      I.s = x.rm;
    } else {
      I.d = x.rm;
      I.s = x.regop;
    }
  } else if (c === 0x10 || c === 0x11 || c === 0x28 || c === 0x29) {
    const x = modrm(false, true, true);
    if (rep) {
      I.op = 'movsd_ss';
      I.sw = rep === 0xf3 ? 4 : 8;
    } else I.op = 'movx';
    if (!(c & 1)) {
      I.d = x.regop;
      I.s = x.rm;
    } else {
      I.d = x.rm;
      I.s = x.regop;
    }
  } else if (c === 0xe7 || c === 0x2b) {
    const x = modrm(false, true, true);
    I.op = 'movx';
    I.d = x.rm;
    I.s = x.regop;
  } else if (c === 0x6e) {
    if (!p66) badc();
    const x = modrm(false, true, false);
    I.op = 'movd_to';
    I.w = w === 8 ? 8 : 4;
    I.d = x.regop;
    I.s = x.rm;
  } else if (c === 0x7e) {
    if (rep === 0xf3) {
      const x = modrm(false, true, true);
      I.op = 'movq_x';
      I.d = x.regop;
      I.s = x.rm;
    } else {
      if (!p66) badc();
      const x = modrm(false, true, false);
      I.op = 'movd_from';
      I.w = w === 8 ? 8 : 4;
      I.d = x.rm;
      I.s = x.regop;
    }
  } else if (c === 0xd6 && p66) {
    const x = modrm(false, true, true);
    I.op = 'movq_x';
    I.d = x.rm;
    I.s = x.regop;
  } else if ((c === 0x12 || c === 0x16) && rep && !p66) {
    // movddup (F2 0F 12: low double twice), movsldup (F3 0F 12: even singles twice), movshdup (F3 0F 16: odd singles twice)
    const x = modrm(false, true, true);
    I.op = rep === 0xf2 ? (c === 0x12 ? 'movddup' : badc()) : c === 0x12 ? 'movsldup' : 'movshdup';
    I.d = x.regop;
    I.s = x.rm;
  } else if ((c === 0x12 || c === 0x13 || c === 0x16 || c === 0x17) && !rep) {
    const x = modrm(false, true, true);
    I.op = c < 0x16 ? 'movlp' : 'movhp';
    if (c & 1) {
      I.d = x.rm;
      I.s = x.regop;
    } else {
      I.d = x.regop;
      I.s = x.rm;
    }
    if (x.rm.k === 'x' && !(c & 1)) I.op = c === 0x12 ? 'movhlps' : 'movlhps';
  } else if (c === 0xd7 && p66) {
    const x = modrm(false, false, true);
    I.op = 'pmovmskb';
    I.d = x.regop;
    I.s = x.rm;
  } else decode0fC(I, rd, modrm, w, p66, rep, imm, c, badc, xx);
}

function decode0fC(I, rd, modrm, w, p66, rep, imm, c, badc, xx) {
  if (c === 0x70 && p66) {
    xx();
    I.op = 'pshufd';
    I.s2 = imm(BigInt(rd()));
  } else if (c === 0x70 && rep) {
    xx();
    I.op = rep === 0xf2 ? 'pshuflw' : 'pshufhw';
    I.s2 = imm(BigInt(rd()));
  } else if ((c === 0x71 || c === 0x72 || c === 0x73) && p66) {
    const x = modrm(false, true, true);
    const n = x.reg & 7;
    I.d = x.rm;
    I.s = imm(BigInt(rd()));
    const t = {
      0x71: { 2: 'psrlw', 4: 'psraw', 6: 'psllw' },
      0x72: { 2: 'psrld', 4: 'psrad', 6: 'pslld' },
      0x73: { 2: 'psrlq', 3: 'psrldq', 6: 'psllq', 7: 'pslldq' },
    }[c][n];
    if (!t) badc();
    I.op = 'psimm';
    I.sop = t;
  } else if (PSREG[c] && p66) {
    xx();
    I.op = 'psreg';
    I.sop = PSREG[c];
  } else if (p66 && SSE66[c]) {
    xx();
    I.op = 'sse';
    I.sop = SSE66[c];
  } else if (!rep && SSEPS[c]) {
    xx();
    I.op = 'sse';
    I.sop = SSEPS[c];
  } else if (c === 0xc6 && !rep) {
    xx();
    I.op = 'shufp';
    I.pd = p66;
    I.s2 = imm(BigInt(rd()));
  }
  // scalar SSE/SSE2 floating point (sd with f2, ss with f3); comis/ucomis by 66 (double) or none (single)
  else if (c === 0x2a && rep) {
    const x = modrm(false, true, false);
    I.op = 'cvtsi2f';
    I.sz = rep === 0xf2 ? 8 : 4;
    I.w = w === 8 ? 8 : 4;
    I.d = x.regop;
    I.s = x.rm;
  } else if ((c === 0x2c || c === 0x2d) && rep) {
    const x = modrm(false, false, true);
    I.op = 'cvtf2si';
    I.trunc = c === 0x2c;
    I.sz = rep === 0xf2 ? 8 : 4;
    I.w = w === 8 ? 8 : 4;
    I.d = x.regop;
    I.s = x.rm;
  } else if ((c === 0x2e || c === 0x2f) && !rep) {
    xx();
    I.op = 'fcom';
    I.sz = p66 ? 8 : 4;
  } else if (c === 0x5a && rep) {
    xx();
    I.op = 'cvtf2f';
    I.sz = rep === 0xf2 ? 8 : 4;
  } else if (c === 0x50 && !rep) {
    const x = modrm(false, false, true);
    I.op = 'movmsk';
    I.sz = p66 ? 8 : 4;
    I.d = x.regop;
    I.s = x.rm;
  } else if ([0x51, 0x58, 0x59, 0x5c, 0x5d, 0x5e, 0x5f].includes(c) && rep) {
    xx();
    I.op = 'fp';
    I.sop = { 0x51: 'sqrt', 0x58: 'add', 0x59: 'mul', 0x5c: 'sub', 0x5d: 'min', 0x5e: 'div', 0x5f: 'max' }[c];
    I.sz = rep === 0xf2 ? 8 : 4;
  } else if ([0x54, 0x55, 0x56, 0x57].includes(c) && p66) {
    xx();
    I.op = 'sse';
    I.sop = { 0x54: 'pand', 0x55: 'pandn', 0x56: 'por', 0x57: 'pxor' }[c];
  } else if (c === 0xc2) {
    // cmpps (none), cmppd (66), cmpss (f3), cmpsd (f2): xmm, xmm/m, imm8 predicate (cpu/fpstate.mjs)
    xx();
    I.op = 'cmpf';
    I.sz = p66 || rep === 0xf2 ? 8 : 4;
    I.scalar = !!rep;
    I.s2 = imm(BigInt(rd()));
  } else if (c === 0xae) {
    // group 15: fences (register forms 5..7) are nops, clflush (/7 m) too; the memory forms save or load SSE state
    const x = modrm(false);
    const n = x.reg & 7;
    if (n >= 5 && !(x.rm.k === 'm')) I.op = 'nop';
    else if (x.rm.k === 'm' && n <= 3 && !rep && !p66) {
      I.op = ['fxsave', 'fxrstor', 'ldmxcsr', 'stmxcsr'][n];
      I.d = x.rm;
    } else if (n === 7) {
      I.op = 'nop';
      I.d = x.rm;
    } else badc();
  } else decode0fD(I, rd, modrm, w, p66, rep, imm, c, badc, xx);
}

// cpu/ssex.mjs ops. 66 0F map: the rest of SSE2 integer
const SSE66X = {
  0xe3: 'pavgw',
  0xe5: 'pmulhw',
  0xe8: 'psubsb',
  0xe9: 'psubsw',
  0xea: 'pminsw',
  0xec: 'paddsb',
  0xed: 'paddsw',
  0xee: 'pmaxsw',
  0xf5: 'pmaddwd',
};
// packed float (none: ps, 66: pd) and SSE3 (66: pd, f2: ps)
const FPX = { 0x51: 'sqrt', 0x58: 'add', 0x59: 'mul', 0x5c: 'sub', 0x5d: 'min', 0x5e: 'div', 0x5f: 'max' };
// 66 0F 38 map (SSSE3, SSE4.1, pcmpgtq): name, or [name, memory bytes] for the pmovsx/pmovzx loads
const T38 = {
  0x00: 'pshufb',
  0x01: 'phaddw',
  0x02: 'phaddd',
  0x03: 'phaddsw',
  0x04: 'pmaddubsw',
  0x05: 'phsubw',
  0x06: 'phsubd',
  0x07: 'phsubsw',
  0x08: 'psignb',
  0x09: 'psignw',
  0x0a: 'psignd',
  0x0b: 'pmulhrsw',
  0x10: 'pblendvb',
  0x14: 'blendvps',
  0x15: 'blendvpd',
  0x17: 'ptest',
  0x1c: 'pabsb',
  0x1d: 'pabsw',
  0x1e: 'pabsd',
  0x20: ['pmovsxbw', 8],
  0x21: ['pmovsxbd', 4],
  0x22: ['pmovsxbq', 2],
  0x23: ['pmovsxwd', 8],
  0x24: ['pmovsxwq', 4],
  0x25: ['pmovsxdq', 8],
  0x28: 'pmuldq',
  0x29: 'pcmpeqq',
  0x2a: 'movntdqa',
  0x2b: 'packusdw',
  0x30: ['pmovzxbw', 8],
  0x31: ['pmovzxbd', 4],
  0x32: ['pmovzxbq', 2],
  0x33: ['pmovzxwd', 8],
  0x34: ['pmovzxwq', 4],
  0x35: ['pmovzxdq', 8],
  0x37: 'pcmpgtq',
  0x38: 'pminsb',
  0x39: 'pminsd',
  0x3a: 'pminuw',
  0x3b: 'pminud',
  0x3c: 'pmaxsb',
  0x3d: 'pmaxsd',
  0x3e: 'pmaxuw',
  0x3f: 'pmaxud',
  0x40: 'pmulld',
  0x41: 'phminposuw',
};
// 66 0F 3A map (all with imm8): xmm, xmm/m ops; [name, memory bytes] for the scalar rounds
const T3A = {
  0x08: 'roundps',
  0x09: 'roundpd',
  0x0a: ['roundss', 4],
  0x0b: ['roundsd', 8],
  0x0c: 'blendps',
  0x0d: 'blendpd',
  0x0e: 'pblendw',
  0x0f: 'palignr',
  0x21: ['insertps', 4],
  0x40: 'dpps',
  0x41: 'dppd',
  0x42: 'mpsadbw',
  0x60: 'pcmpestrm',
  0x61: 'pcmpestri',
  0x62: 'pcmpistrm',
  0x63: 'pcmpistri',
};

function decode0fD(I, rd, modrm, w, p66, rep, imm, c, badc, xx) {
  const ib = () => (I.s2 = imm(BigInt(rd())));
  const ssex = (name, msz) => {
    xx();
    I.op = 'ssex';
    I.sop = name;
    if (msz) I.msz = msz;
  };
  if (c === 0x38 || c === 0x3a) {
    const c2 = rd(),
      bad2 = () => {
        const pre = (p66 ? ' (66)' : '') + (rep ? ' (' + rep.toString(16) + ')' : '');
        throw new Error(`opcode 0f ${c.toString(16)} ${c2.toString(16)}${pre} at 0x${I.rip.toString(16)} not decoded`);
      };
    if (c === 0x38 && rep === 0xf2 && (c2 === 0xf0 || c2 === 0xf1)) {
      // crc32 r32/r64, r/m8 (f0) or r/m16/32/64 (f1)
      const x = modrm(c2 === 0xf0, false, false, true);
      I.op = 'crc32';
      I.sz = c2 === 0xf0 ? 1 : w;
      I.d = x.regop;
      I.s = x.rm;
      return;
    }
    if (!p66 || rep) bad2();
    if (c === 0x38) {
      const t = T38[c2];
      if (!t) bad2();
      if (Array.isArray(t)) ssex(t[0], t[1]);
      else ssex(t);
      return;
    }
    const t = T3A[c2];
    if (t) {
      if (Array.isArray(t)) ssex(t[0], t[1]);
      else ssex(t);
      ib();
      return;
    }
    if (c2 >= 0x14 && c2 <= 0x17) {
      // pextrb/pextrw/pextrd/pextrq/extractps r/m, xmm, imm8
      const x = modrm(false, true, false);
      I.op = 'ssex';
      I.sop = c2 === 0x14 ? 'pextrb' : c2 === 0x15 ? 'pextrw' : c2 === 0x16 ? 'pextrd' : 'extractps';
      I.sz = c2 === 0x14 ? 1 : c2 === 0x15 ? 2 : c2 === 0x16 && w === 8 ? 8 : 4;
      I.d = x.rm;
      I.s = x.regop;
      ib();
      return;
    }
    if (c2 === 0x20 || c2 === 0x22) {
      // pinsrb/pinsrd/pinsrq xmm, r/m, imm8
      const x = modrm(false, true, false);
      I.op = 'ssex';
      I.sop = c2 === 0x20 ? 'pinsrb' : 'pinsrd';
      I.sz = c2 === 0x20 ? 1 : w === 8 ? 8 : 4;
      I.d = x.regop;
      I.s = x.rm;
      ib();
      return;
    }
    bad2();
  }
  if (c === 0xb8 && rep === 0xf3) {
    const x = modrm(false);
    I.op = 'popcnt';
    I.d = x.regop;
    I.s = x.rm;
  } else if (c === 0xc4 && p66) {
    const x = modrm(false, true, false);
    I.op = 'ssex';
    I.sop = 'pinsrw';
    I.sz = 2;
    I.d = x.regop;
    I.s = x.rm;
    ib();
  } else if (c === 0xc5 && p66) {
    const x = modrm(false, false, true);
    I.op = 'ssex';
    I.sop = 'pextrw';
    I.sz = 2;
    I.d = x.regop;
    I.s = x.rm;
    ib();
  } else if (p66 && SSE66X[c]) ssex(SSE66X[c]);
  else if (FPX[c] && !rep) ssex(FPX[c] + (p66 ? 'pd' : 'ps'));
  else if (c === 0x5a && !rep) ssex(p66 ? 'cvtpd2ps' : 'cvtps2pd', p66 ? 0 : 8);
  else if (c === 0x5b) ssex(rep === 0xf3 ? 'cvttps2dq' : p66 ? 'cvtps2dq' : rep ? badc() : 'cvtdq2ps');
  else if (c === 0xe6 && (p66 || rep))
    ssex(rep === 0xf3 ? 'cvtdq2pd' : p66 ? 'cvttpd2dq' : 'cvtpd2dq', rep === 0xf3 ? 8 : 0);
  else if ((c === 0x7c || c === 0x7d) && (p66 || rep === 0xf2))
    ssex((c === 0x7c ? 'hadd' : 'hsub') + (p66 ? 'pd' : 'ps'));
  else if (c === 0xd0 && (p66 || rep === 0xf2)) ssex(p66 ? 'addsubpd' : 'addsubps');
  else if (c === 0xf0 && rep === 0xf2) ssex('lddqu');
  else badc();
}

export const ENDS = new Set(['jcc', 'jrcxz', 'jmp', 'call', 'ret', 'iretq', 'syscall', 'callr', 'jmpr', 'hlt', 'ud2']);
