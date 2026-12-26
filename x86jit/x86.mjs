// x86-64 machine, ELF loader, decoder, reference interpreter and Linux syscalls (MIT).
// Written from docs/X86-JIT-SPEC.md, the Intel/AMD manuals, the System V AMD64 ABI and Linux UAPI headers.
//
// One wasm memory holds the CPU state, a software TLB and a flat guest window:
//   q[0..15] r0..r15  q[16] rip  q[17] fk  q[18] fa  q[19] fb  q[20] fr  q[21] fc  q[22] fs base  q[23] gs base
//   bytes 256..511: xmm0..xmm15     65536..: guest window (WIN_SIZE)     then the TLB (TLB_N x {tag, addend})
// Flags are lazy: fk = kind*16 + width (bytes). K_EXPL keeps the status bits in fr.

export const BASE = 0x400000n,
  WIN = 65536,
  WIN_SIZE = 256 << 20;
export const TLB_N = 16384,
  TLB = WIN + WIN_SIZE,
  XMM = 256,
  PROF_SIZE = 1 << 19; // PROF: JIT profiling counters after the TLB
export const K_ADD = 1,
  K_SUB = 2,
  K_LOGIC = 3,
  K_INC = 4,
  K_DEC = 5,
  K_EXPL = 6,
  K_SHL = 7,
  K_SHR = 8,
  K_SAR = 9,
  K_ADC = 10,
  K_SBB = 11,
  K_MUL = 12;
const M64 = (1n << 64n) - 1n;
export const RNAMES = [
  'rax',
  'rcx',
  'rdx',
  'rbx',
  'rsp',
  'rbp',
  'rsi',
  'rdi',
  'r8',
  'r9',
  'r10',
  'r11',
  'r12',
  'r13',
  'r14',
  'r15',
];
const ALU = ['add', 'or', 'adc', 'sbb', 'and', 'sub', 'xor', 'cmp'];
const SHIFTS = ['rol', 'ror', 'rcl', 'rcr', 'shl', 'shr', 'shl', 'sar'];
const MASK = [0n, 0xffn, 0xffffn, 0n, 0xffffffffn, 0n, 0n, 0n, M64];
const STACK_TOP = BASE + BigInt(WIN_SIZE) - 4096n,
  STACK_SIZE = 8n << 20n;

// ---------------------------------------------------------------- machine
// every TLB entry = {tag M64 (no page), addend 0}: Uint32 stores, 2-3x faster than BigInt DataView stores (X86-FORK-2)
function tlbClear(memory) {
  const tl = new Uint32Array(memory.buffer, TLB, TLB_N * 4);
  tl.fill(0);
  for (let i = 0; i < tl.length; i += 4) tl[i] = tl[i + 1] = 0xffffffff;
}
export function makeMachine(host = {}, clean = null) {
  // X86-FORK-2: a fork child may reuse the Memory of the last child of the same program, once scrubWindow cleaned it
  const memory = clean || new WebAssembly.Memory({ initial: (WIN + WIN_SIZE + TLB_N * 16 + PROF_SIZE) >> 16 });
  const m = {
    memory,
    u8: new Uint8Array(memory.buffer),
    dv: new DataView(memory.buffer),
    q: new BigUint64Array(memory.buffer, 0, 32),
    out: [],
    err: [],
    exited: null,
    icount: 0,
    host,
    fds: new Map(),
    files: new Map(),
    brk: 0n,
    mmapTop: STACK_TOP - STACK_SIZE,
    umask: 0o22n,
    ops: new Map(),
  };
  // every TLB tag = M64 (no page): Uint32 stores, 2-3x faster than BigInt DataView stores (X86-FORK-2)
  if (!clean) tlbClear(memory);
  return m;
}
export const lin = (a) => {
  const t = a - BASE;
  if (t < 0n || t >= BigInt(WIN_SIZE - 16)) throw new Error('fault at 0x' + a.toString(16));
  return Number(t) + WIN;
};
const page = (x) => (x + 4095n) & ~4095n;

// ELF64 loader: static ET_EXEC, or PIE/dynamic (ET_DYN at BASE, PT_INTERP: the interpreter's bytes in `interp`,
// loaded below the stack like an mmap, X86-M4). Copies PT_LOAD, zeroes BSS, builds the stack (argv, envp, auxv; rsp 16-byte aligned).
function elfHead(bytes, what) {
  const b = new Uint8Array(bytes),
    dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 64 || dv.getUint32(0) !== 0x7f454c46 || b[4] !== 2 || b[5] !== 1)
    throw new Error(what + ': not ELF64 LE');
  const type = dv.getUint16(16, true);
  if (type !== 2 && type !== 3) throw new Error(what + ': not ET_EXEC or ET_DYN');
  if (dv.getUint16(18, true) !== 62) throw new Error(what + ': not EM_X86_64');
  const phoff = Number(dv.getBigUint64(32, true)),
    phent = dv.getUint16(54, true),
    phnum = dv.getUint16(56, true);
  const ph = [];
  for (let i = 0; i < phnum; i++) {
    const p = phoff + i * phent;
    ph.push({
      type: dv.getUint32(p, true),
      off: Number(dv.getBigUint64(p + 8, true)),
      va: dv.getBigUint64(p + 16, true),
      fsz: Number(dv.getBigUint64(p + 32, true)),
      msz: Number(dv.getBigUint64(p + 40, true)),
    });
  }
  return { b, type, entry: dv.getBigUint64(24, true), phoff, phent, phnum, ph };
}
/** The PT_INTERP path of an x86-64 ELF, or null (static). */
export function elfInterp(bytes) {
  const h = elfHead(bytes, 'program'),
    p = h.ph.find((x) => x.type === 3);
  if (!p) return null;
  const s = h.b.subarray(p.off, p.off + p.fsz);
  const z = s.indexOf(0);
  return new TextDecoder().decode(z < 0 ? s : s.subarray(0, z));
}
function loadSegs(m, h, bias) {
  let end = 0n;
  for (const p of h.ph) {
    if (p.type !== 1) continue;
    const va = bias + p.va,
      l = lin(va);
    lin(va + BigInt(p.msz));
    m.u8.set(h.b.subarray(p.off, p.off + p.fsz), l);
    m.u8.fill(0, l + p.fsz, l + p.msz);
    if (va + BigInt(p.msz) > end) end = va + BigInt(p.msz);
  }
  return end;
}
export function loadElf(m, bytes, argv = ['prog'], envp = [], interp = null) {
  const h = elfHead(bytes, 'program'),
    dyn = h.type === 3,
    bias = dyn ? BASE : 0n;
  const hasInterp = h.ph.some((x) => x.type === 3);
  if (hasInterp && !interp) throw new Error('dynamic ELF: no interpreter given (PT_INTERP)');
  const end = loadSegs(m, h, bias);
  const pPhdr = h.ph.find((x) => x.type === 6),
    pFirst = h.ph.find((x) => x.type === 1 && x.off === 0);
  const phdr = pPhdr ? bias + pPhdr.va : pFirst ? bias + pFirst.va + BigInt(h.phoff) : 0n;
  const entry = bias + h.entry,
    phent = h.phent,
    phnum = h.phnum;
  m.brk = m.brk0 = page(end);
  let ibase = 0n,
    start = entry;
  if (hasInterp) {
    // the interpreter: its own ET_DYN image, placed like an mmap below the stack
    const ih = elfHead(interp, 'interpreter');
    let span = 0n;
    for (const p of ih.ph) if (p.type === 1 && p.va + BigInt(p.msz) > span) span = p.va + BigInt(p.msz);
    ibase = ih.type === 3 ? mmapAlloc(m, span) : 0n;
    if (ibase === null) throw new Error('no room for the interpreter');
    loadSegs(m, ih, ibase);
    start = ibase + ih.entry;
  }
  // strings at the top, then auxv/envp/argv below
  let sp = STACK_TOP;
  const putStr = (s) => {
    const e = new TextEncoder().encode(s + '\0');
    sp -= BigInt(e.length);
    m.u8.set(e, lin(sp));
    return sp;
  };
  const av = argv.map(putStr),
    ev = envp.map(putStr),
    plat = putStr('x86_64'),
    execfn = av[0];
  sp &= ~15n;
  sp -= 16n;
  const rnd = sp;
  for (let i = 0; i < 16; i++) m.u8[lin(rnd) + i] = (i * 37 + 11) & 255;
  // same order as the Linux kernel (create_elf_tables); no vDSO (AT_SYSINFO_EHDR = 0)
  const aux = [
    [33n, 0n],
    [51n, 2048n],
    [16n, 0x078bfbffn],
    [6n, 4096n],
    [17n, 100n],
    [3n, phdr],
    [4n, BigInt(phent)],
    [5n, BigInt(phnum)],
    [7n, ibase],
    [8n, 0n],
    [9n, entry],
    [11n, 1000n],
    [12n, 1000n],
    [13n, 1000n],
    [14n, 1000n],
    [23n, 0n],
    [25n, rnd],
    [26n, 0n],
    [31n, execfn],
    [15n, plat],
    [0n, 0n],
  ];
  const words = [BigInt(argv.length), ...av, 0n, ...ev, 0n, ...aux.flat()];
  sp -= BigInt(words.length * 8);
  sp &= ~15n;
  words.forEach((w, i) => m.dv.setBigUint64(lin(sp + BigInt(i * 8)), w, true));
  m.q.fill(0n, 0, 32);
  m.u8.fill(0, XMM, XMM + 256);
  m.q[4] = sp;
  m.q[16] = start;
  return start;
}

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
  } else decodeB(rip, rd, s8, s16, s32, p66, rep, b, W, B, w, reg8, modrm, I, imm, immW, bad);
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
  else if (b === 0x90) I.op = 'nop';
  else if (b === 0x98) I.op = 'cext';
  else if (b === 0x99) I.op = 'cwdq';
  else if (b === 0xfc) I.op = 'cld';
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
  } else if ((c === 0xd3 || c === 0xf3 || c === 0xd2 || c === 0xf2 || c === 0xd1 || c === 0xf1) && p66) {
    xx();
    I.op = 'psreg';
    I.sop = { 0xd3: 'psrlq', 0xf3: 'psllq', 0xd2: 'psrld', 0xf2: 'pslld', 0xd1: 'psrlw', 0xf1: 'psllw' }[c];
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
  } else if (c === 0xae) {
    const x = modrm(false);
    const n = x.reg & 7;
    if (n >= 5 && !(x.rm.k === 'm')) I.op = 'nop';
    else if (n === 7 || n === 2 || n === 3) {
      I.op = n === 7 ? 'nop' : n === 2 ? 'ldmxcsr' : 'stmxcsr';
      I.d = x.rm;
    } else badc();
  } else badc();
}

export const ENDS = new Set(['jcc', 'jmp', 'call', 'ret', 'syscall', 'callr', 'jmpr', 'hlt', 'ud2']);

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
const szp = (r, w) => {
  r &= MASK[w];
  return (r === 0n ? 0x40 : 0) | (Number(r >> BigInt(w * 8 - 1)) & 1 ? 0x80 : 0) | (parity(r) << 2);
};
function setFlags(m, kind, w, a, b, r, fc = 0n) {
  const q = m.q;
  q[17] = BigInt(kind * 16 + w);
  q[18] = a;
  q[19] = b;
  q[20] = r;
  q[21] = fc;
}
function setExpl(m, f) {
  setFlags(m, K_EXPL, 8, 0n, 0n, BigInt(f));
}

// ---------------------------------------------------------------- interpreter
const icache = new Map();
export function getIns(m, rip) {
  let i = icache.get(rip);
  if (!i) {
    i = decode(m, rip);
    icache.set(rip, i);
  }
  return i;
}
export function resetCaches() {
  icache.clear();
}

export function iAddr(m, o) {
  let a = o.disp;
  if (o.base >= 0) a += m.q[o.base];
  if (o.idx >= 0) a += m.q[o.idx] * BigInt(o.sc);
  if (o.a32) a = BigInt.asUintN(32, a);
  if (o.seg) a += m.q[o.seg];
  return BigInt.asUintN(64, a);
}
const mget = (m, a, w) => {
  const l = lin(a);
  return w === 8
    ? m.dv.getBigUint64(l, true)
    : w === 4
      ? BigInt(m.dv.getUint32(l, true))
      : w === 2
        ? BigInt(m.dv.getUint16(l, true))
        : BigInt(m.u8[l]);
};
const mset = (m, a, w, v) => {
  const l = lin(a);
  if (w === 8) m.dv.setBigUint64(l, v & M64, true);
  else if (w === 4) m.dv.setUint32(l, Number(v & 0xffffffffn), true);
  else if (w === 2) m.dv.setUint16(l, Number(v & 0xffffn), true);
  else m.u8[l] = Number(v & 0xffn);
};
function iRead(m, o, w) {
  if (o.k === 'i') return BigInt.asUintN(w * 8, o.v);
  if (o.k === 'r') return o.hi ? (m.q[o.r] >> 8n) & 0xffn : m.q[o.r] & MASK[w];
  if (o.k === 'x') return m.dv.getBigUint64(XMM + o.r * 16, true) & MASK[w];
  return mget(m, iAddr(m, o), w);
}
function iWrite(m, o, w, v) {
  v &= MASK[w];
  if (o.k === 'r') {
    if (w === 8 || w === 4) m.q[o.r] = v;
    else if (o.hi) m.q[o.r] = (m.q[o.r] & ~0xff00n) | (v << 8n);
    else m.q[o.r] = (m.q[o.r] & ~MASK[w]) | v;
    return;
  }
  mset(m, iAddr(m, o), w, v);
}
const sx = (v, w) => BigInt.asIntN(w * 8, v);
const push = (m, v) => {
  m.q[4] -= 8n;
  mset(m, m.q[4], 8, v);
};
const pop = (m) => {
  const v = mget(m, m.q[4], 8);
  m.q[4] += 8n;
  return v;
};
// 16-byte xmm/memory access
const xget = (m, o) => {
  if (o.k === 'x') return m.u8.slice(XMM + o.r * 16, XMM + o.r * 16 + 16);
  const l = lin(iAddr(m, o));
  lin(iAddr(m, o) + 15n);
  return m.u8.slice(l, l + 16);
};
const xset = (m, o, v) => {
  if (o.k === 'x') m.u8.set(v, XMM + o.r * 16);
  else {
    const a = iAddr(m, o);
    lin(a + 15n);
    m.u8.set(v, lin(a));
  }
};

// Run one basic block in the interpreter. Returns 'exit' or 'ok'.
export function interpBlock(m) {
  const q = m.q;
  for (;;) {
    const I = getIns(m, q[16]);
    m.icount++;
    if (m.steplog) {
      if (m.steplog.n-- <= 0) throw new Error('steplog done');
      const f = rflags(m) | 0x202;
      m.steplog.out.push(
        [
          q[16],
          q[0],
          q[1],
          q[2],
          q[3],
          q[4],
          q[5],
          q[6],
          q[7],
          q[8],
          q[9],
          q[10],
          q[11],
          q[12],
          q[13],
          q[14],
          q[15],
          BigInt(f),
        ]
          .map((x) => x.toString(16))
          .join(' '),
      );
    }
    if (m.trace) {
      m.trace.push(q[16]);
      if (m.trace.length > 4000) m.trace.splice(0, 2000);
    }
    if (m.prof) m.ops.set(I.op + (I.sop ? ':' + I.sop : ''), (m.ops.get(I.op + (I.sop ? ':' + I.sop : '')) || 0) + 1);
    q[16] = I.next;
    const r = step(m, I);
    if (r) return r;
  }
}

function step(m, I) {
  const q = m.q,
    w = I.w;
  switch (I.op) {
    case 'mov':
      iWrite(m, I.d, w, iRead(m, I.s, w));
      return;
    case 'movzx':
      iWrite(m, I.d, w, iRead(m, I.s, I.sw));
      return;
    case 'movsx':
      iWrite(m, I.d, w, BigInt.asUintN(64, sx(iRead(m, I.s, I.sw), I.sw)));
      return;
    case 'lea':
      iWrite(m, I.d, w, iAddr(m, I.s));
      return;
    case 'add':
    case 'sub':
    case 'cmp':
    case 'and':
    case 'or':
    case 'xor':
    case 'test': {
      const a = iRead(m, I.d, w),
        b = iRead(m, I.s, w),
        mk = MASK[w];
      let r, k;
      if (I.op === 'add') {
        r = (a + b) & mk;
        k = K_ADD;
      } else if (I.op === 'sub' || I.op === 'cmp') {
        r = (a - b) & mk;
        k = K_SUB;
      } else {
        r = I.op === 'xor' ? a ^ b : I.op === 'or' ? a | b : a & b;
        k = K_LOGIC;
      }
      setFlags(m, k, w, a, b, r);
      if (I.op !== 'cmp' && I.op !== 'test') iWrite(m, I.d, w, r);
      return;
    }
    case 'adc':
    case 'sbb': {
      const a = iRead(m, I.d, w),
        b = iRead(m, I.s, w),
        c = BigInt(rflags(m) & 1),
        mk = MASK[w],
        sh = BigInt(w * 8 - 1);
      let r, cf, of;
      r = (I.op === 'adc' ? a + b + c : a - b - c) & mk;
      setFlags(m, I.op === 'adc' ? K_ADC : K_SBB, w, a, b, r, c);
      iWrite(m, I.d, w, r);
      return;
    }
    case 'inc':
    case 'dec': {
      const cf = BigInt(rflags(m) & 1),
        a = iRead(m, I.d, w);
      const r = (I.op === 'inc' ? a + 1n : a - 1n) & MASK[w];
      setFlags(m, I.op === 'inc' ? K_INC : K_DEC, w, a, 1n, r, cf);
      iWrite(m, I.d, w, r);
      return;
    }
    case 'neg': {
      const a = iRead(m, I.d, w),
        r = -a & MASK[w];
      setFlags(m, K_SUB, w, 0n, a, r);
      iWrite(m, I.d, w, r);
      return;
    }
    case 'not':
      iWrite(m, I.d, w, ~iRead(m, I.d, w));
      return;
    case 'xchg': {
      const a = iRead(m, I.d, w),
        b = iRead(m, I.s, w);
      iWrite(m, I.d, w, b);
      iWrite(m, I.s, w, a);
      return;
    }
    case 'cmpxchg': {
      const acc = q[0] & MASK[w],
        d = iRead(m, I.d, w);
      setFlags(m, K_SUB, w, acc, d, (acc - d) & MASK[w]);
      if (acc === d) iWrite(m, I.d, w, iRead(m, I.s, w));
      else iWrite(m, { k: 'r', r: 0 }, w, d);
      return;
    }
    default:
      return step2(m, I);
  }
}

function step2(m, I) {
  const q = m.q,
    w = I.w;
  switch (I.op) {
    case 'xadd': {
      const a = iRead(m, I.d, w),
        b = iRead(m, I.s, w),
        r = (a + b) & MASK[w];
      setFlags(m, K_ADD, w, a, b, r);
      iWrite(m, I.s, w, a);
      iWrite(m, I.d, w, r);
      return;
    }
    case 'bswap': {
      let v = iRead(m, I.d, w),
        r = 0n;
      for (let i = 0; i < w; i++) {
        r = (r << 8n) | (v & 0xffn);
        v >>= 8n;
      }
      iWrite(m, I.d, w, r);
      return;
    }
    case 'cext': {
      // cbw/cwde/cdqe
      const h = w / 2;
      iWrite(m, { k: 'r', r: 0 }, w, BigInt.asUintN(64, sx(q[0] & MASK[h], h)));
      return;
    }
    case 'cwdq': {
      const s = sx(q[0] & MASK[w], w) < 0n;
      iWrite(m, { k: 'r', r: 2 }, w, s ? M64 : 0n);
      return;
    }
    case 'cmov': {
      const v = iRead(m, I.s, w);
      if (cond(I.cc, rflags(m))) iWrite(m, I.d, w, v);
      else if (w === 4) iWrite(m, I.d, 4, q[I.d.r]);
      return;
    }
    case 'setcc':
      iWrite(m, I.d, 1, cond(I.cc, rflags(m)) ? 1n : 0n);
      return;
    case 'rol':
    case 'ror':
    case 'rcl':
    case 'rcr':
    case 'shl':
    case 'shr':
    case 'sar':
      return shift(m, I);
    case 'shld':
    case 'shrd': {
      const bits = BigInt(w * 8),
        cnt = iRead(m, I.s2, 1) & (w === 8 ? 63n : 31n);
      if (!cnt) {
        if (w === 4 && I.d.k === 'r') q[I.d.r] &= 0xffffffffn;
        return;
      }
      const a = iRead(m, I.d, w),
        b = iRead(m, I.s, w),
        mk = MASK[w];
      let r, cf;
      if (I.op === 'shld') {
        r = ((a << cnt) | (b >> (bits - cnt))) & mk;
        cf = (a >> (bits - cnt)) & 1n;
      } else {
        r = ((a >> cnt) | (b << (bits - cnt))) & mk;
        cf = (a >> (cnt - 1n)) & 1n;
      }
      const of = ((r ^ a) >> (bits - 1n)) & 1n;
      setExpl(m, Number(cf) | szp(r, w) | (Number(of) << 11));
      iWrite(m, I.d, w, r);
      return;
    }
    case 'mul1':
    case 'imul1': {
      const a = q[0] & MASK[w],
        b = iRead(m, I.d, w),
        bits = BigInt(w * 8);
      const p = I.op === 'mul1' ? a * b : sx(a, w) * sx(b, w);
      const lo = p & MASK[w],
        hi = (p >> bits) & MASK[w];
      const over = I.op === 'mul1' ? hi !== 0n : sx(lo, w) !== p;
      if (w === 1) q[0] = (q[0] & ~0xffffn) | (p & 0xffffn);
      else {
        iWrite(m, { k: 'r', r: 0 }, w, lo);
        iWrite(m, { k: 'r', r: 2 }, w, hi);
      }
      setExpl(m, (over ? 0x801 : 0) | szp(lo, w));
      return;
    }
    default:
      return step3(m, I);
  }
}

function step3(m, I) {
  const q = m.q,
    w = I.w;
  switch (I.op) {
    case 'imul2':
    case 'imul3': {
      const a = sx(iRead(m, I.op === 'imul2' ? I.d : I.s, w), w),
        b = sx(iRead(m, I.op === 'imul2' ? I.s : I.s2, w), w);
      const p = a * b,
        lo = BigInt.asUintN(w * 8, p);
      setExpl(m, (sx(lo, w) !== p ? 0x801 : 0) | szp(lo, w));
      iWrite(m, I.d, w, lo);
      return;
    }
    case 'div':
    case 'idiv': {
      const bits = BigInt(w * 8),
        d = iRead(m, I.d, w);
      let n = w === 1 ? q[0] & 0xffffn : ((q[2] & MASK[w]) << bits) | (q[0] & MASK[w]);
      if (d === 0n) throw new Error('#DE divide by zero at 0x' + I.rip.toString(16));
      let qq, rr;
      if (I.op === 'div') {
        qq = n / d;
        rr = n % d;
        if (qq > MASK[w]) throw new Error('#DE overflow');
      } else {
        n = BigInt.asIntN(w * 16, n);
        const dd = sx(d, w);
        qq = n / dd;
        rr = n % dd;
        if (qq !== sx(BigInt.asUintN(w * 8, qq), w)) throw new Error('#DE overflow');
      }
      if (w === 1) q[0] = (q[0] & ~0xffffn) | ((BigInt.asUintN(8, rr) << 8n) | BigInt.asUintN(8, qq));
      else {
        iWrite(m, { k: 'r', r: 0 }, w, BigInt.asUintN(64, qq));
        iWrite(m, { k: 'r', r: 2 }, w, BigInt.asUintN(64, rr));
      }
      return;
    }
    case 'bt':
    case 'bts':
    case 'btr':
    case 'btc': {
      let bit,
        o = I.d;
      if (I.s.k === 'i') bit = iRead(m, I.s, 1) & BigInt(w * 8 - 1);
      else if (o.k === 'm') {
        // register bit offset may address outside the operand
        const off = sx(iRead(m, I.s, w), w),
          byteOff = (off >> 3n) & ~BigInt(w - 1);
        o = { ...o, disp: o.disp + byteOff };
        bit = off & BigInt(w * 8 - 1);
      } else bit = iRead(m, I.s, w) & BigInt(w * 8 - 1);
      const v = iRead(m, o, w),
        cf = (v >> bit) & 1n,
        f = rflags(m) & ~1;
      setExpl(m, f | Number(cf));
      if (I.op === 'bts') iWrite(m, o, w, v | (1n << bit));
      else if (I.op === 'btr') iWrite(m, o, w, v & ~(1n << bit));
      else if (I.op === 'btc') iWrite(m, o, w, v ^ (1n << bit));
      return;
    }
    case 'bsf':
    case 'bsr': {
      const v = iRead(m, I.s, w),
        f = rflags(m) & ~0x40;
      if (v === 0n) {
        setExpl(m, f | 0x40);
        return;
      }
      let n = 0n;
      if (I.op === 'bsf') {
        while (!((v >> n) & 1n)) n++;
      } else {
        n = BigInt(v.toString(2).length - 1);
      }
      setExpl(m, f);
      iWrite(m, I.d, w, n);
      return;
    }
    case 'push':
      push(m, I.s.k === 'i' ? BigInt.asUintN(64, I.s.v) : iRead(m, I.s, 8));
      return;
    case 'pop': {
      const v = pop(m);
      iWrite(m, I.d, 8, v);
      return;
    }
    default:
      return step4(m, I);
  }
}

function step4(m, I) {
  const q = m.q,
    w = I.w;
  switch (I.op) {
    case 'leave':
      q[4] = q[5];
      q[5] = pop(m);
      return;
    case 'pushf':
      push(m, BigInt(rflags(m) | 0x202));
      return;
    case 'popf':
      setExpl(m, Number(pop(m) & 0x8d5n));
      return;
    case 'nop':
    case 'cld':
    case 'ldmxcsr':
      return;
    case 'stmxcsr':
      mset(m, iAddr(m, I.d), 4, 0x1f80n);
      return;
    case 'jcc':
      if (cond(I.cc, rflags(m))) q[16] = I.target;
      return 'ok';
    case 'jmp':
      q[16] = I.target;
      return 'ok';
    case 'call':
      push(m, I.next);
      q[16] = I.target;
      return 'ok';
    case 'callr': {
      const t = iRead(m, I.d, 8);
      push(m, I.next);
      q[16] = t;
      return 'ok';
    }
    case 'jmpr':
      q[16] = iRead(m, I.d, 8);
      return 'ok';
    case 'ret':
      q[16] = pop(m);
      if (I.pop) q[4] += BigInt(I.pop);
      return 'ok';
    case 'syscall':
      return doSyscall(m);
    case 'cpuid':
      cpuid(m);
      return;
    case 'rdtsc': {
      const t = BigInt(Math.floor(performance.now() * 1e6));
      q[0] = t & 0xffffffffn;
      q[2] = (t >> 32n) & 0xffffffffn;
      return;
    }
    case 'movs':
    case 'stos':
    case 'cmps':
    case 'scas':
    case 'lods':
      return stringOp(m, I);
    case 'hlt':
    case 'ud2':
      throw new Error(`${I.op} at 0x${I.rip.toString(16)}`);
    default:
      return sse(m, I);
  }
}

function shift(m, I) {
  const w = I.w,
    bits = w * 8,
    mk = MASK[w];
  let cnt = Number(iRead(m, I.s, 1) & (w === 8 ? 63n : 31n));
  if (I.op === 'rcl' || I.op === 'rcr') cnt %= bits + 1;
  if (!cnt) {
    if (w === 4 && I.d.k === 'r') m.q[I.d.r] &= 0xffffffffn;
    return;
  } // count 0: no flag change, but a 32-bit register is still written
  const a = iRead(m, I.d, w),
    f0 = rflags(m),
    B = BigInt(bits),
    c = BigInt(cnt);
  let r, cf, of;
  switch (I.op) {
    case 'shl':
      r = (a << c) & mk;
      cf = cnt <= bits ? (a >> (B - c)) & 1n : 0n;
      of = ((r >> (B - 1n)) & 1n) ^ cf;
      break;
    case 'shr':
      r = a >> c;
      cf = (a >> (c - 1n)) & 1n;
      of = (a >> (B - 1n)) & 1n;
      break;
    case 'sar':
      r = BigInt.asUintN(bits, sx(a, w) >> c);
      cf = (sx(a, w) >> (c - 1n)) & 1n;
      of = 0n;
      break;
    case 'rol': {
      const k = c % B;
      r = ((a << k) | (a >> (B - k))) & mk;
      cf = r & 1n;
      of = ((r >> (B - 1n)) & 1n) ^ cf;
      break;
    }
    case 'ror': {
      const k = c % B;
      r = ((a >> k) | (a << (B - k))) & mk;
      cf = (r >> (B - 1n)) & 1n;
      of = ((r >> (B - 1n)) ^ (r >> (B - 2n))) & 1n;
      break;
    }
    case 'rcl': {
      const x = (BigInt(f0 & 1) << B) | a,
        M = (1n << (B + 1n)) - 1n;
      const y = ((x << c) | (x >> (B + 1n - c))) & M;
      r = y & mk;
      cf = y >> B;
      of = ((r >> (B - 1n)) & 1n) ^ cf;
      break;
    }
    case 'rcr': {
      const x = (BigInt(f0 & 1) << B) | a,
        M = (1n << (B + 1n)) - 1n;
      const y = ((x >> c) | (x << (B + 1n - c))) & M;
      r = y & mk;
      cf = y >> B;
      of = ((r >> (B - 1n)) ^ (r >> (B - 2n))) & 1n;
      break;
    }
  }
  if (I.op[0] === 'r')
    setExpl(m, (f0 & ~0x801) | Number(cf) | (Number(of) << 11)); // rotates keep SF ZF PF AF
  else if (w >= 4)
    setFlags(m, I.op === 'shl' ? K_SHL : I.op === 'shr' ? K_SHR : K_SAR, w, a, c, r); // lazy, same as the JIT
  else setExpl(m, Number(cf) | szp(r, w) | (Number(of) << 11));
  iWrite(m, I.d, w, r);
}

function stringOp(m, I) {
  const q = m.q,
    w = I.w,
    W = BigInt(w),
    rep = I.rep;
  if (rep && q[1] === 0n) return;
  for (;;) {
    switch (I.op) {
      case 'movs':
        mset(m, q[7], w, mget(m, q[6], w));
        q[6] += W;
        q[7] += W;
        break;
      case 'stos':
        mset(m, q[7], w, q[0]);
        q[7] += W;
        break;
      case 'lods':
        iWrite(m, { k: 'r', r: 0 }, w, mget(m, q[6], w));
        q[6] += W;
        break;
      case 'cmps': {
        const a = mget(m, q[6], w),
          b = mget(m, q[7], w);
        setFlags(m, K_SUB, w, a, b, (a - b) & MASK[w]);
        q[6] += W;
        q[7] += W;
        break;
      }
      case 'scas': {
        const a = q[0] & MASK[w],
          b = mget(m, q[7], w);
        setFlags(m, K_SUB, w, a, b, (a - b) & MASK[w]);
        q[7] += W;
        break;
      }
    }
    if (!rep) return;
    q[1]--;
    m.icount++;
    if (q[1] === 0n) return;
    if (I.op === 'cmps' || I.op === 'scas') {
      const zf = (rflags(m) >> 6) & 1;
      if (rep === 0xf3 ? !zf : zf) return;
    }
  }
}

// CPUID: a plain x86-64 CPU up to SSE2 (spec 1, rule 4).
function cpuid(m) {
  const q = m.q,
    leaf = Number(q[0] & 0xffffffffn);
  const str = (s) =>
    [0, 4, 8].map(
      (i) =>
        BigInt(
          s.charCodeAt(i) | (s.charCodeAt(i + 1) << 8) | (s.charCodeAt(i + 2) << 16) | (s.charCodeAt(i + 3) << 24),
        ) & 0xffffffffn,
    );
  let a = 0n,
    b = 0n,
    c = 0n,
    d = 0n;
  if (leaf === 0) {
    a = 1n;
    [b, d, c] = str('GenuineIntel');
  } else if (leaf === 1) {
    a = 0x000006f6n;
    b = 0x00010800n;
    c = 0n;
    d = 0x078bfbffn & ~(1n << 28n);
  } else if (leaf === 0x80000000) a = 0x80000001n;
  else if (leaf === 0x80000001) {
    c = 1n;
    d = (1n << 11n) | (1n << 20n) | (1n << 29n);
  }
  q[0] = a;
  q[3] = b;
  q[1] = c;
  q[2] = d;
}

// SSE2 integer ops on 16-byte lanes.
function sse(m, I) {
  const q = m.q;
  switch (I.op) {
    case 'movx':
      xset(m, I.d, xget(m, I.s));
      return;
    case 'movsd_ss': {
      const n = I.sw;
      if (I.d.k === 'm') {
        const v = xget(m, I.s);
        const a = iAddr(m, I.d);
        lin(a + BigInt(n - 1));
        m.u8.set(v.subarray(0, n), lin(a));
        return;
      }
      if (I.s.k === 'm') {
        const a = iAddr(m, I.s),
          v = new Uint8Array(16);
        v.set(m.u8.subarray(lin(a), lin(a) + n));
        xset(m, I.d, v);
        return;
      }
      const v = xget(m, I.d);
      v.set(xget(m, I.s).subarray(0, n));
      xset(m, I.d, v);
      return;
    }
    case 'movd_to': {
      const v = new Uint8Array(16);
      new DataView(v.buffer).setBigUint64(0, iRead(m, I.s, I.w), true);
      xset(m, I.d, v);
      return;
    }
    case 'movd_from':
      iWrite(m, I.d, I.w, m.dv.getBigUint64(XMM + I.s.r * 16, true) & MASK[I.w]);
      return;
    case 'movq_x': {
      if (I.d.k === 'm') {
        mset(m, iAddr(m, I.d), 8, m.dv.getBigUint64(XMM + I.s.r * 16, true));
        return;
      }
      const v = new Uint8Array(16);
      v.set(xget(m, I.s).subarray(0, 8));
      xset(m, I.d, v);
      return;
    }
    case 'movlp':
    case 'movhp': {
      const off = I.op === 'movhp' ? 8 : 0;
      if (I.d.k === 'm') {
        const a = iAddr(m, I.d);
        m.u8.set(xget(m, I.s).subarray(off, off + 8), lin(a));
        return;
      }
      const v = xget(m, I.d),
        a = iAddr(m, I.s);
      v.set(m.u8.subarray(lin(a), lin(a) + 8), off);
      xset(m, I.d, v);
      return;
    }
    case 'movhlps':
    case 'movlhps': {
      const v = xget(m, I.d),
        s = xget(m, I.s);
      if (I.op === 'movhlps') v.set(s.subarray(8, 16), 0);
      else v.set(s.subarray(0, 8), 8);
      xset(m, I.d, v);
      return;
    }
    case 'pmovmskb': {
      const v = xget(m, I.s);
      let r = 0;
      for (let i = 0; i < 16; i++) r |= (v[i] >> 7) << i;
      iWrite(m, I.d, 4, BigInt(r));
      return;
    }
    case 'pshufd': {
      const s = new Uint32Array(xget(m, I.s).buffer),
        o = new Uint32Array(4),
        im = Number(I.s2.v & 0xffn);
      for (let i = 0; i < 4; i++) o[i] = s[(im >> (2 * i)) & 3];
      xset(m, I.d, new Uint8Array(o.buffer));
      return;
    }
    default:
      return sse2(m, I);
  }
}

function sse2(m, I) {
  const q = m.q;
  switch (I.op) {
    case 'pshuflw':
    case 'pshufhw': {
      const s = new Uint16Array(xget(m, I.s).buffer),
        o = new Uint16Array(s),
        im = Number(I.s2.v & 0xffn),
        base = I.op === 'pshufhw' ? 4 : 0;
      for (let i = 0; i < 4; i++) o[base + i] = s[base + ((im >> (2 * i)) & 3)];
      xset(m, I.d, new Uint8Array(o.buffer));
      return;
    }
    case 'shufp': {
      const d = xget(m, I.d),
        s = xget(m, I.s),
        im = Number(I.s2.v & 0xffn),
        o = new Uint8Array(16);
      if (I.pd) {
        o.set(d.subarray((im & 1) * 8, (im & 1) * 8 + 8), 0);
        o.set(s.subarray(((im >> 1) & 1) * 8, ((im >> 1) & 1) * 8 + 8), 8);
      } else {
        const D = new Uint32Array(d.buffer),
          S = new Uint32Array(s.buffer),
          O = new Uint32Array(o.buffer);
        O[0] = D[im & 3];
        O[1] = D[(im >> 2) & 3];
        O[2] = S[(im >> 4) & 3];
        O[3] = S[(im >> 6) & 3];
      }
      xset(m, I.d, o);
      return;
    }
    case 'psimm':
    case 'psreg': {
      const v = xget(m, I.d),
        n =
          I.op === 'psimm'
            ? Number(I.s.v & 0xffn)
            : Number(
                new DataView(xget(m, I.s).buffer).getBigUint64(0, true) > 255n
                  ? 255n
                  : new DataView(xget(m, I.s).buffer).getBigUint64(0, true),
              );
      xset(m, I.d, packedShift(v, I.sop, n));
      return;
    }
    case 'sse':
      xset(m, I.d, packedOp(I.sop, xget(m, I.d), xget(m, I.s)));
      return;
    case 'cvtsi2f': {
      const v = xget(m, I.d),
        x = new DataView(v.buffer),
        n = Number(sx(iRead(m, I.s, I.w), I.w));
      if (I.sz === 8) x.setFloat64(0, n, true);
      else x.setFloat32(0, n, true);
      xset(m, I.d, v);
      return;
    }
    case 'cvtf2si': {
      const f = fget(m, I.s, I.sz);
      let r = I.trunc ? Math.trunc(f) : roundEven(f);
      const lim = I.w === 8 ? 2 ** 63 : 2 ** 31;
      iWrite(
        m,
        I.d,
        I.w,
        !Number.isFinite(r) || r >= lim || r < -lim ? 1n << BigInt(I.w * 8 - 1) : BigInt.asUintN(I.w * 8, BigInt(r)),
      );
      return;
    }
    case 'fcom': {
      // ZF PF CF: unordered 111, less 001, equal 100, greater 000
      const a = fget(m, I.d, I.sz),
        b = fget(m, I.s, I.sz);
      setExpl(m, Number.isNaN(a) || Number.isNaN(b) ? 0x45 : a < b ? 0x1 : a === b ? 0x40 : 0);
      return;
    }
    case 'cvtf2f': {
      const f = fget(m, I.s, I.sz),
        v = xget(m, I.d),
        x = new DataView(v.buffer);
      if (I.sz === 8) x.setFloat32(0, f, true);
      else x.setFloat64(0, f, true);
      xset(m, I.d, v);
      return;
    }
    default:
      return sse3(m, I);
  }
}

function sse3(m, I) {
  const q = m.q;
  switch (I.op) {
    case 'movmsk': {
      const v = xget(m, I.s);
      let r = 0;
      for (let i = 0; i < 16 / I.sz; i++) r |= (v[(i + 1) * I.sz - 1] >> 7) << i;
      iWrite(m, I.d, 4, BigInt(r));
      return;
    }
    case 'fp': {
      const a = fget(m, I.d, I.sz),
        b = fget(m, I.s, I.sz),
        R = I.sz === 4 ? Math.fround : (x) => x;
      // min/max return the second operand when either is NaN or both are zero (Intel)
      const r = {
        add: () => a + b,
        sub: () => a - b,
        mul: () => a * b,
        div: () => a / b,
        sqrt: () => Math.sqrt(b),
        min: () => (a < b ? a : b),
        max: () => (a > b ? a : b),
      }[I.sop]();
      const v = xget(m, I.d),
        x = new DataView(v.buffer);
      if (I.sz === 8) x.setFloat64(0, R(r), true);
      else x.setFloat32(0, R(r), true);
      xset(m, I.d, v);
      return;
    }
    default:
      throw new Error(`no interpreter for ${I.op} at 0x${I.rip.toString(16)}`);
  }
}
function fget(m, o, sz) {
  const v =
    o.k === 'x'
      ? xget(m, o)
      : (() => {
          const a = iAddr(m, o),
            b = new Uint8Array(16);
          b.set(m.u8.subarray(lin(a), lin(a) + sz));
          return b;
        })();
  const x = new DataView(v.buffer);
  return sz === 8 ? x.getFloat64(0, true) : x.getFloat32(0, true);
}
function roundEven(f) {
  const r = Math.round(f);
  return Math.abs(f % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}
function packedShift(v, op, n) {
  const o = new Uint8Array(16);
  if (op === 'psrldq' || op === 'pslldq') {
    if (n > 15) return o;
    if (op === 'psrldq') o.set(v.subarray(n), 0);
    else o.set(v.subarray(0, 16 - n), n);
    return o;
  }
  const lane = { w: 2, d: 4, q: 8 }[op[op.length - 1]],
    bits = lane * 8,
    dvI = new DataView(v.buffer),
    dvO = new DataView(o.buffer);
  for (let i = 0; i < 16; i += lane) {
    let x =
        lane === 8 ? dvI.getBigUint64(i, true) : BigInt(lane === 4 ? dvI.getUint32(i, true) : dvI.getUint16(i, true)),
      r;
    if (op.startsWith('psrl')) r = n >= bits ? 0n : x >> BigInt(n);
    else if (op.startsWith('psll')) r = n >= bits ? 0n : (x << BigInt(n)) & ((1n << BigInt(bits)) - 1n);
    else r = BigInt.asUintN(bits, BigInt.asIntN(bits, x) >> BigInt(Math.min(n, bits - 1)));
    if (lane === 8) dvO.setBigUint64(i, r, true);
    else if (lane === 4) dvO.setUint32(i, Number(r), true);
    else dvO.setUint16(i, Number(r), true);
  }
  return o;
}
function packedOp(op, d, s) {
  const o = new Uint8Array(16);
  const lanes = (L, f, signed = false) => {
    const A = new (
      signed ? { 1: Int8Array, 2: Int16Array, 4: Int32Array }[L] : { 1: Uint8Array, 2: Uint16Array, 4: Uint32Array }[L]
    )(d.buffer);
    const B = new A.constructor(s.buffer),
      O = new A.constructor(o.buffer);
    for (let i = 0; i < 16 / L; i++) O[i] = f(A[i], B[i]);
  };
  const inter = (L, hi) => {
    const n = 8 / L,
      off = hi ? 8 : 0;
    for (let i = 0; i < n; i++) {
      o.set(d.subarray(off + i * L, off + i * L + L), 2 * i * L);
      o.set(s.subarray(off + i * L, off + i * L + L), (2 * i + 1) * L);
    }
  };
  const sat = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
  switch (op) {
    case 'pxor':
      for (let i = 0; i < 16; i++) o[i] = d[i] ^ s[i];
      break;
    case 'por':
      for (let i = 0; i < 16; i++) o[i] = d[i] | s[i];
      break;
    case 'pand':
      for (let i = 0; i < 16; i++) o[i] = d[i] & s[i];
      break;
    case 'pandn':
      for (let i = 0; i < 16; i++) o[i] = ~d[i] & s[i];
      break;
    case 'pcmpeqb':
      lanes(1, (a, b) => (a === b ? 0xff : 0));
      break;
    case 'pcmpeqw':
      lanes(2, (a, b) => (a === b ? 0xffff : 0));
      break;
    case 'pcmpeqd':
      lanes(4, (a, b) => (a === b ? 0xffffffff : 0));
      break;
    case 'pcmpgtb':
      lanes(1, (a, b) => (a > b ? -1 : 0), true);
      break;
    case 'pcmpgtw':
      lanes(2, (a, b) => (a > b ? -1 : 0), true);
      break;
    case 'pcmpgtd':
      lanes(4, (a, b) => (a > b ? -1 : 0), true);
      break;
    case 'pminub':
      lanes(1, (a, b) => Math.min(a, b));
      break;
    case 'pmaxub':
      lanes(1, (a, b) => Math.max(a, b));
      break;
    case 'paddb':
      lanes(1, (a, b) => a + b);
      break;
    case 'paddw':
      lanes(2, (a, b) => a + b);
      break;
    case 'paddd':
      lanes(4, (a, b) => a + b);
      break;
    case 'psubb':
      lanes(1, (a, b) => a - b);
      break;
    case 'psubw':
      lanes(2, (a, b) => a - b);
      break;
    case 'psubd':
      lanes(4, (a, b) => a - b);
      break;
    case 'psubusb':
      lanes(1, (a, b) => Math.max(a - b, 0));
      break;
    case 'psubusw':
      lanes(2, (a, b) => Math.max(a - b, 0));
      break;
    case 'paddusb':
      lanes(1, (a, b) => Math.min(a + b, 255));
      break;
    case 'paddusw':
      lanes(2, (a, b) => Math.min(a + b, 65535));
      break;
    case 'pavgb':
      lanes(1, (a, b) => (a + b + 1) >> 1);
      break;
    case 'pmullw':
      lanes(2, (a, b) => Math.imul(a, b));
      break;
    case 'pmulhuw':
      lanes(2, (a, b) => (a * b) >>> 16);
      break;
    default:
      return packedOp2(op, d, s);
  }
  return o;
}

function packedOp2(op, d, s) {
  const o = new Uint8Array(16);
  const lanes = (L, f, signed = false) => {
    const A = new (
      signed ? { 1: Int8Array, 2: Int16Array, 4: Int32Array }[L] : { 1: Uint8Array, 2: Uint16Array, 4: Uint32Array }[L]
    )(d.buffer);
    const B = new A.constructor(s.buffer),
      O = new A.constructor(o.buffer);
    for (let i = 0; i < 16 / L; i++) O[i] = f(A[i], B[i]);
  };
  const inter = (L, hi) => {
    const n = 8 / L,
      off = hi ? 8 : 0;
    for (let i = 0; i < n; i++) {
      o.set(d.subarray(off + i * L, off + i * L + L), 2 * i * L);
      o.set(s.subarray(off + i * L, off + i * L + L), (2 * i + 1) * L);
    }
  };
  const sat = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
  switch (op) {
    case 'paddq':
    case 'psubq':
    case 'pmuludq': {
      const A = new BigUint64Array(d.buffer),
        B = new BigUint64Array(s.buffer),
        O = new BigUint64Array(o.buffer);
      for (let i = 0; i < 2; i++)
        O[i] =
          op === 'paddq' ? A[i] + B[i] : op === 'psubq' ? A[i] - B[i] : (A[i] & 0xffffffffn) * (B[i] & 0xffffffffn);
      break;
    }
    case 'psadbw': {
      const dv = new DataView(o.buffer);
      for (let h = 0; h < 2; h++) {
        let t = 0;
        for (let i = 0; i < 8; i++) t += Math.abs(d[h * 8 + i] - s[h * 8 + i]);
        dv.setUint16(h * 8, t, true);
      }
      break;
    }
    case 'punpcklbw':
      inter(1, false);
      break;
    case 'punpckhbw':
      inter(1, true);
      break;
    case 'punpcklwd':
      inter(2, false);
      break;
    case 'punpckhwd':
      inter(2, true);
      break;
    case 'punpckldq':
      inter(4, false);
      break;
    case 'punpckhdq':
      inter(4, true);
      break;
    case 'punpcklqdq':
      inter(8, false);
      break;
    case 'punpckhqdq':
      inter(8, true);
      break;
    case 'packuswb': {
      const A = new Int16Array(d.buffer),
        B = new Int16Array(s.buffer);
      for (let i = 0; i < 8; i++) {
        o[i] = sat(A[i], 0, 255);
        o[i + 8] = sat(B[i], 0, 255);
      }
      break;
    }
    case 'packsswb': {
      const A = new Int16Array(d.buffer),
        B = new Int16Array(s.buffer),
        O = new Int8Array(o.buffer);
      for (let i = 0; i < 8; i++) {
        O[i] = sat(A[i], -128, 127);
        O[i + 8] = sat(B[i], -128, 127);
      }
      break;
    }
    case 'packssdw': {
      const A = new Int32Array(d.buffer),
        B = new Int32Array(s.buffer),
        O = new Int16Array(o.buffer);
      for (let i = 0; i < 4; i++) {
        O[i] = sat(A[i], -32768, 32767);
        O[i + 4] = sat(B[i], -32768, 32767);
      }
      break;
    }
    default:
      throw new Error('sse op ' + op);
  }
  return o;
}

// ---------------------------------------------------------------- Linux syscalls
// File access goes through m.host (Node: read-only host files). Unknown calls return -ENOSYS and are logged.
const E = { ENOENT: 2, EBADF: 9, ENOMEM: 12, EACCES: 13, EFAULT: 14, EINVAL: 22, ENOTTY: 25, ENOSYS: 38, ENOTDIR: 20 };
const cstr = (m, a) => {
  let l = lin(a),
    e = l;
  while (m.u8[e]) e++;
  return new TextDecoder().decode(m.u8.subarray(l, e));
};
function writeStat(m, a, st) {
  const l = lin(a);
  lin(a + 143n);
  m.u8.fill(0, l, l + 144);
  const dv = m.dv,
    ns = BigInt(st.mtimeNs || 0n);
  dv.setBigUint64(l + 8, BigInt(st.ino || 1), true);
  dv.setBigUint64(l + 16, 1n, true);
  dv.setUint32(l + 24, st.mode, true);
  dv.setUint32(l + 28, st.uid || 0, true);
  dv.setUint32(l + 32, st.gid || 0, true);
  dv.setBigUint64(l + 40, BigInt(st.rdev || 0), true);
  dv.setBigUint64(l + 48, BigInt(st.size || 0), true);
  dv.setBigUint64(l + 56, 4096n, true);
  dv.setBigUint64(l + 64, BigInt(Math.ceil((st.size || 0) / 512)), true);
  const at = st.atimeNs !== undefined ? BigInt(st.atimeNs) : ns,
    ct = st.ctimeNs !== undefined ? BigInt(st.ctimeNs) : ns;
  for (const [off, t] of [
    [72, at],
    [88, ns],
    [104, ct],
  ]) {
    dv.setBigUint64(l + off, t / 1000000000n, true);
    dv.setBigUint64(l + off + 8, t % 1000000000n, true);
  }
}
const STDIO_STAT = { mode: 0o20666, rdev: 0x103 }; // like /dev/null

// ---- file system: host files (read-only, through m.host) overlaid by an in-memory layer (m.files: path -> node).
// node = { dir, data, size, entries (host dirs), st: {mode, ino, mtimeNs, ...} }. A null entry marks a deleted path.
const S_IFREG = 0o100000,
  S_IFDIR = 0o40000;
let inoNext = 1n << 40n;
function resolvePath(m, path, dirfd = -100) {
  let base = m.cwd || '/';
  if (dirfd !== -100 && !path.startsWith('/')) {
    const f = m.fds.get(dirfd);
    if (f) base = f.path;
  }
  const parts = (path.startsWith('/') ? path : base + '/' + path).split('/'),
    out = [];
  for (const x of parts) {
    if (!x || x === '.') continue;
    if (x === '..') out.pop();
    else out.push(x);
  }
  return '/' + out.join('/');
}
function lookup(m, abs) {
  if (m.files.has(abs)) return m.files.get(abs);
  const h = m.host.open ? m.host.open(abs) : null;
  if (!h) return null;
  const node = h.dir
    ? { dir: true, entries: h.entries, st: h.stat }
    : { data: h.data, size: h.data.length, st: h.stat };
  m.files.set(abs, node);
  return node;
}
function nodeStat(n) {
  return { ...n.st, size: n.dir ? 4096 : n.size };
}
function newNode(m, dir, mode) {
  const t = BigInt(Date.now()) * 1000000n;
  return dir
    ? { dir: true, entries: [], st: { mode: S_IFDIR | (mode & 0o7777), ino: inoNext++, mtimeNs: t } }
    : {
        data: new Uint8Array(4096),
        size: 0,
        st: { mode: S_IFREG | (mode & 0o7777 & ~Number(m.umask)), ino: inoNext++, mtimeNs: t },
      };
}
function dirEntries(m, abs, n) {
  const seen = new Map((n.entries || []).map((e) => [e[0], e]));
  const pre = abs === '/' ? '/' : abs + '/';
  for (const [k, v] of m.files) {
    if (!k.startsWith(pre) || k.length === pre.length || k.slice(pre.length).includes('/')) continue;
    const name = k.slice(pre.length);
    if (v === null) seen.delete(name);
    else seen.set(name, [name, v.dir ? 4 : 8]);
  }
  if (!seen.has('.')) seen.set('.', ['.', 4]);
  if (!seen.has('..')) seen.set('..', ['..', 4]);
  return [...seen.values()];
}
function fileWrite(n, pos, bytes) {
  const end = pos + bytes.length;
  if (end > n.data.length) {
    const d = new Uint8Array(Math.max(end, n.data.length * 2));
    d.set(n.data.subarray(0, n.size));
    n.data = d;
  }
  if (pos > n.size) n.data.fill(0, n.size, pos);
  n.data.set(bytes, pos);
  if (end > n.size) n.size = end;
  n.st = { ...n.st, mtimeNs: BigInt(Date.now()) * 1000000n };
}
function truncate(n, len) {
  if (len > n.data.length) {
    const d = new Uint8Array(len);
    d.set(n.data.subarray(0, n.size));
    n.data = d;
  } else if (len > n.size) n.data.fill(0, n.size, len);
  n.size = len;
}
const parentOk = (m, abs) => {
  const p = abs.slice(0, abs.lastIndexOf('/')) || '/';
  const n = lookup(m, p);
  return n && n.dir;
};
export function exportFiles(m) {
  // files written by the guest: path -> bytes
  const o = {};
  for (const [k, v] of m.files) if (v && !v.dir && v.written) o[k] = v.data.slice(0, v.size);
  return o;
}
// X86-M5: fork. The CPU state (bytes 0..WIN) and only the used parts of the window, as plain buffers that a
// postMessage can transfer: [BASE, brk) (the ELF images and the heap), [mmapTop, stack low) (mmaps) and the stack from
// below rsp (all of it when rsp is elsewhere). restoreFork(s) makes the child's machine from them (rax = 0).
export function forkSnapshot(m) {
  const end = BASE + BigInt(WIN_SIZE),
    stackLo = STACK_TOP - STACK_SIZE,
    rsp = m.q[4],
    spLo = rsp > stackLo && rsp <= end ? (rsp - 4096n) & ~4095n : stackLo;
  const parts = [];
  for (const [lo, hi] of [
    [BASE, m.brk],
    [m.mmapTop, stackLo],
    [spLo, end],
  ]) {
    if (hi <= lo) continue;
    const o = WIN + Number(lo - BASE);
    parts.push({ at: o, bytes: m.u8.slice(o, o + Number(hi - lo)) });
  }
  const cpu = m.u8.slice(0, WIN);
  return { cpu, parts, brk: m.brk, brk0: m.brk0, mmapTop: m.mmapTop, umask: m.umask, exe: m.exe };
}
/** X86-FORK-2: zero all that an ended fork child may have written (CPU state, [BASE, brk), every mmap and the whole
 *  stack [mmapTop, end), its MAP_FIXED ranges, the PROF counters) and clear the TLB, so the next fork child of the same
 *  program can reuse its Memory (restoreFork's `clean`) with nothing of this one left. Returns that Memory. */
export function scrubWindow(m) {
  const u = m.u8,
    lin0 = (a) => WIN + Number(a - BASE);
  u.fill(0, 0, WIN);
  u.fill(0, WIN, lin0(m.brk));
  u.fill(0, lin0(m.mmapTop), WIN + WIN_SIZE);
  for (const [o, n] of m.fixed || []) u.fill(0, o, o + n);
  u.fill(0, TLB + TLB_N * 16, TLB + TLB_N * 16 + PROF_SIZE);
  tlbClear(m.memory);
  return m.memory;
}
export function forkBytes(s) {
  return s.cpu.length + s.parts.reduce((n, p) => n + p.bytes.length, 0);
}
/** The child's machine from snapshot s; `clean` = a Memory from scrubWindow to reuse (X86-FORK-2), else a new one. */
export function restoreFork(s, host = {}, clean = null) {
  const m = makeMachine(host, clean);
  m.u8.set(s.cpu, 0);
  for (const p of s.parts) m.u8.set(p.bytes, p.at);
  Object.assign(m, { brk: s.brk, brk0: s.brk0, mmapTop: s.mmapTop, umask: s.umask, exe: s.exe });
  m.q[0] = 0n; // fork() returns 0 in the child
  const c = s.child || {};
  if (c.stack) m.q[4] = c.stack; // clone(flags, stack, ...): the child's stack
  if (c.tls) m.q[22] = c.tls; // CLONE_SETTLS: the child's FS base
  if (c.ctid) m.dv.setInt32(lin(c.ctid), c.pid, true); // CLONE_CHILD_SETTID
  return m;
}
function mmapAlloc(m, len) {
  m.mmapTop = (m.mmapTop - page(len)) & ~4095n;
  if (m.mmapTop <= m.brk) return null;
  return m.mmapTop;
}

export function doSyscall(m) {
  const q = m.q,
    nr = Number(q[0]);
  const [a0, a1, a2, a3] = [q[7], q[6], q[2], q[10]];
  q[1] = q[16];
  q[11] = BigInt(rflags(m) | 0x202);
  const ret = (v) => {
    q[0] = BigInt.asUintN(64, BigInt(v));
    return 'ok';
  };
  const fd = Number(BigInt.asIntN(32, a0 & 0xffffffffn));
  m.sys = m.sys || new Map();
  m.sys.set(nr, (m.sys.get(nr) || 0) + 1);
  if (m.syslog) {
    const r = sysBody(m, nr, a0, a1, a2, a3, ret, fd);
    m.syslog(`sys ${nr}(${[a0, a1, a2, a3].map((x) => x.toString(16)).join(',')}) = ${BigInt.asIntN(64, q[0])}`);
    return r;
  }
  return sysBody(m, nr, a0, a1, a2, a3, ret, fd);
}
function sysBody(m, nr, a0, a1, a2, a3, ret, fd) {
  const q = m.q;
  if (m.remote) {
    const r = m.remote(m, nr, [a0, a1, a2, a3, q[8], q[9]]);
    if (r !== undefined) return ret(r);
  } // X86-M3 (remote.mjs)
  switch (nr) {
    case 0:
    case 17: {
      // read, pread64
      const f = m.fds.get(fd);
      if (!f || f.node.dir) return ret(-E.EBADF);
      const n = f.node,
        pos = nr === 17 ? Number(a3) : f.pos,
        cnt = Math.max(0, Math.min(Number(a2), n.size - pos));
      lin(a1 + a2);
      m.u8.set(n.data.subarray(pos, pos + cnt), lin(a1));
      if (nr === 0) f.pos += cnt;
      return ret(cnt);
    }
    case 1:
    case 18: {
      // write, pwrite64
      const len = Number(a2),
        l = lin(a1);
      lin(a1 + a2);
      if (fd >= 3) {
        const f = m.fds.get(fd);
        if (!f || f.node.dir || !(f.flags & 3)) return ret(-E.EBADF);
        const pos = nr === 18 ? Number(a3) : f.flags & 0o2000 ? f.node.size : f.pos;
        fileWrite(f.node, pos, m.u8.slice(l, l + len));
        f.node.written = true;
        if (nr === 1) f.pos = pos + len;
        return ret(len);
      }
      if (m.rawOut && fd === 1) {
        m.rawOut.push(m.u8.slice(l, l + len));
        return ret(len);
      }
      const s = new TextDecoder().decode(m.u8.slice(l, l + len));
      if (fd === 1) m.out.push(s);
      else if (fd === 2) m.err.push(s);
      else return ret(-E.EBADF);
      return ret(len);
    }
    case 20: {
      // writev
      let n = 0;
      for (let i = 0n; i < a2; i++) {
        const base = mget(m, a1 + i * 16n, 8),
          len = mget(m, a1 + i * 16n + 8n, 8);
        const s = new TextDecoder().decode(m.u8.slice(lin(base), lin(base) + Number(len)));
        (fd === 2 ? m.err : m.out).push(s);
        n += Number(len);
      }
      return ret(n);
    }
    case 3:
      return ret(m.fds.delete(fd) || fd <= 2 ? 0 : -E.EBADF); // close
    case 8: {
      // lseek
      const f = m.fds.get(fd);
      if (!f) return ret(-E.EBADF);
      const off = Number(BigInt.asIntN(64, a1));
      const p = a2 === 0n ? off : a2 === 1n ? f.pos + off : (f.node.size || 0) + off;
      if (p < 0) return ret(-E.EINVAL);
      f.pos = p;
      return ret(p);
    }
    default:
      return sysBody2(m, nr, a0, a1, a2, a3, ret, fd);
  }
}

function sysBody2(m, nr, a0, a1, a2, a3, ret, fd) {
  const q = m.q;
  switch (nr) {
    case 2:
    case 257: {
      // open, openat
      const path = cstr(m, nr === 2 ? a0 : a1),
        flags = Number(nr === 2 ? a1 : a2),
        mode = Number(nr === 2 ? a2 : a3);
      const abs = resolvePath(m, path, nr === 2 ? -100 : fd);
      let n = lookup(m, abs);
      if (n && (flags & 0o300) === 0o300) return ret(-17); // EEXIST
      if (!n) {
        if (!(flags & 0o100)) return ret(-E.ENOENT);
        if (!parentOk(m, abs)) return ret(-E.ENOENT);
        n = newNode(m, false, mode);
        n.written = true;
        m.files.set(abs, n);
      }
      if (flags & 0o200000 && !n.dir) return ret(-E.ENOTDIR);
      if (n.dir && flags & 3) return ret(-21); // EISDIR
      if (flags & 0o1000 && flags & 3) {
        truncate(n, 0);
        n.written = true;
      }
      let k = 3;
      while (m.fds.has(k)) k++;
      m.fds.set(k, { node: n, pos: 0, path: abs, flags });
      return ret(k);
    }
    case 4:
    case 6:
    case 262: {
      // stat, lstat, newfstatat
      let st,
        path = cstr(m, nr === 262 ? a1 : a0);
      if (nr === 262 && path === '' && Number(a3) & 0x1000) {
        const f = m.fds.get(fd);
        st = fd <= 2 ? STDIO_STAT : f ? nodeStat(f.node) : null;
        if (!st) return ret(-E.EBADF);
      } else {
        const n = lookup(m, resolvePath(m, path, nr === 262 ? fd : -100));
        if (!n) return ret(-E.ENOENT);
        st = nodeStat(n);
      }
      writeStat(m, nr === 262 ? a2 : a1, st);
      return ret(0);
    }
    case 5: {
      const f = m.fds.get(fd);
      const st = fd <= 2 ? STDIO_STAT : f ? nodeStat(f.node) : null;
      if (!st) return ret(-E.EBADF);
      writeStat(m, a1, st);
      return ret(0);
    } // fstat
    case 217: {
      // getdents64
      const f = m.fds.get(fd);
      if (!f || !f.node.dir) return ret(-E.EBADF);
      if (!f.entries) f.entries = dirEntries(m, f.path, f.node);
      let off = 0;
      const cap = Number(a2);
      while (f.pos < f.entries.length) {
        const [name, type] = f.entries[f.pos],
          nb = new TextEncoder().encode(name),
          reclen = (19 + nb.length + 1 + 7) & ~7;
        if (off + reclen > cap) break;
        const l = lin(a1 + BigInt(off));
        m.u8.fill(0, l, l + reclen);
        m.dv.setBigUint64(l, BigInt(f.pos + 1), true);
        m.dv.setBigUint64(l + 8, BigInt(f.pos + 1), true);
        m.dv.setUint16(l + 16, reclen, true);
        m.u8[l + 18] = type;
        m.u8.set(nb, l + 19);
        off += reclen;
        f.pos++;
      }
      return ret(off);
    }
    case 77: {
      const f = m.fds.get(fd);
      if (!f || f.node.dir) return ret(-E.EBADF);
      truncate(f.node, Number(a1));
      f.node.written = true;
      return ret(0);
    } // ftruncate
    case 74:
    case 75:
      return ret(0); // fsync, fdatasync
    case 72:
      return ret(a1 === 1n || a1 === 3n ? (a1 === 3n ? (m.fds.get(fd) || {}).flags || 0 : 0) : 0); // fcntl
    default:
      return sysBody3(m, nr, a0, a1, a2, a3, ret, fd);
  }
}

function sysBody3(m, nr, a0, a1, a2, a3, ret, fd) {
  const q = m.q;
  switch (nr) {
    case 82:
    case 264:
    case 316: {
      // rename, renameat, renameat2
      const from = resolvePath(m, cstr(m, nr === 82 ? a0 : a1), nr === 82 ? -100 : fd);
      const to = resolvePath(
        m,
        cstr(m, nr === 82 ? a1 : a3),
        nr === 82 ? -100 : Number(BigInt.asIntN(32, a2 & 0xffffffffn)),
      );
      const n = lookup(m, from);
      if (!n) return ret(-E.ENOENT);
      m.files.set(to, n);
      m.files.set(from, null);
      n.written = true;
      return ret(0);
    }
    case 87:
    case 263:
    case 84: {
      // unlink, unlinkat, rmdir
      const abs = resolvePath(m, cstr(m, nr === 263 ? a1 : a0), nr === 263 ? fd : -100);
      if (!lookup(m, abs)) return ret(-E.ENOENT);
      m.files.set(abs, null);
      return ret(0);
    }
    case 83:
    case 258: {
      // mkdir, mkdirat
      const abs = resolvePath(m, cstr(m, nr === 83 ? a0 : a1), nr === 83 ? -100 : fd);
      if (lookup(m, abs)) return ret(-17);
      if (!parentOk(m, abs)) return ret(-E.ENOENT);
      m.files.set(abs, newNode(m, true, Number(nr === 83 ? a1 : a2)));
      return ret(0);
    }
    case 90:
    case 91:
    case 268: {
      // chmod, fchmod, fchmodat
      const n =
        nr === 91
          ? (m.fds.get(fd) || {}).node
          : lookup(m, resolvePath(m, cstr(m, nr === 90 ? a0 : a1), nr === 90 ? -100 : fd));
      if (!n) return ret(-E.ENOENT);
      const md = Number(nr === 268 ? a2 : a1);
      n.st = { ...n.st, mode: (n.st.mode & ~0o7777) | (md & 0o7777) };
      return ret(0);
    }
    case 280: {
      // utimensat(dirfd, path, times, flags)
      const n = a1 ? lookup(m, resolvePath(m, cstr(m, a1), fd)) : (m.fds.get(fd) || {}).node;
      if (!n) return ret(-E.ENOENT);
      if (a2) {
        const sec = mget(m, a2 + 16n, 8),
          nsec = mget(m, a2 + 24n, 8);
        if (nsec !== 0x3ffffffen)
          n.st = { ...n.st, mtimeNs: nsec === 0x3fffffffn ? BigInt(Date.now()) * 1000000n : sec * 1000000000n + nsec };
      }
      return ret(0);
    }
    case 100: {
      // times: report wall time as user CPU time (one guest thread), 100 ticks/s
      const t = BigInt(Math.floor(performance.now() / 10));
      if (a0) {
        m.u8.fill(0, lin(a0), lin(a0) + 32);
        mset(m, a0, 8, t);
      }
      return ret(t);
    }
    case 99: {
      // sysinfo: 4 GiB RAM
      const l = lin(a0);
      m.u8.fill(0, l, l + 112);
      m.dv.setBigUint64(l + 32, 4n << 30n, true);
      m.dv.setBigUint64(l + 40, 3n << 30n, true);
      m.dv.setUint32(l + 104, 1, true);
      return ret(0);
    }
    default:
      return sysBody4(m, nr, a0, a1, a2, a3, ret, fd);
  }
}

function sysBody4(m, nr, a0, a1, a2, a3, ret, fd) {
  const q = m.q;
  switch (nr) {
    case 89: {
      const s = new TextEncoder().encode(m.exe || '/prog');
      const n = Math.min(s.length, Number(a2));
      m.u8.set(s.subarray(0, n), lin(a1));
      return ret(n);
    } // readlink
    case 267: {
      const s = new TextEncoder().encode(m.exe || '/prog');
      const n = Math.min(s.length, Number(a3));
      m.u8.set(s.subarray(0, n), lin(a2));
      return ret(n);
    } // readlinkat
    case 12: {
      // brk
      if (a0 === 0n || a0 < m.brk0) return ret(m.brk);
      if (a0 >= m.mmapTop) return ret(m.brk);
      const old = m.brk;
      m.brk = a0;
      if (page(a0) > page(old)) {
        const l0 = lin(page(old)),
          l1 = lin(page(a0) - 1n) + 1;
        m.u8.fill(0, l0, l1);
      }
      return ret(m.brk);
    }
    case 9: {
      // mmap(addr, len, prot, flags, fd, off); MAP_FIXED(_NOREPLACE) = the address asked (the window is always there)
      const len = a1,
        flags = Number(a3),
        mfd = Number(BigInt.asIntN(32, q[8] & 0xffffffffn)),
        off = Number(q[9]);
      if (len === 0n) return ret(-E.EINVAL);
      let at;
      if (flags & 0x100010) {
        if (a0 & 4095n) return ret(-E.EINVAL);
        at = a0;
        try {
          lin(at);
          lin(at + len - 1n);
        } catch {
          return ret(-E.ENOMEM);
        }
        // X86-FORK-2: scrubWindow zeroes it too when it is out of [BASE, brk) and [mmapTop, end)
        if (at < m.mmapTop && at + len > m.brk) (m.fixed ||= []).push([lin(at), Number(page(len))]);
      } else {
        at = mmapAlloc(m, len);
        if (!at) return ret(-E.ENOMEM);
      }
      const l = lin(at),
        n = Number(len);
      m.u8.fill(0, l, l + Number(page(len)));
      if (!(flags & 0x20)) {
        if (m.mmapFile) {
          const r = m.mmapFile(m, mfd, off, n, at, Number(a2), flags);
          if (r < 0) return ret(r);
        } else {
          const f = m.fds.get(mfd);
          if (!f || f.node.dir) return ret(-E.EBADF);
          m.u8.set(f.node.data.subarray(off, Math.min(f.node.size, off + n)), l);
        }
      }
      return ret(at);
    }
    default:
      return sysBody4b(m, nr, a0, a1, a2, a3, ret, fd);
  }
}

function sysBody4b(m, nr, a0, a1, a2, a3, ret, fd) {
  const q = m.q;
  switch (nr) {
    case 11:
    case 10:
    case 28:
      return ret(0); // munmap (leaked), mprotect, madvise
    case 25:
      return ret(-E.ENOMEM); // mremap
    case 158: {
      // arch_prctl
      if (a0 === 0x1002n) {
        q[22] = a1;
        return ret(0);
      }
      if (a0 === 0x1001n) {
        q[23] = a1;
        return ret(0);
      }
      if (a0 === 0x1003n) {
        mset(m, a1, 8, q[22]);
        return ret(0);
      }
      return ret(-E.EINVAL);
    }
    case 63: {
      // uname
      const l = lin(a0);
      m.u8.fill(0, l, l + 390);
      ['Linux', 'inkshell', '6.1.0', '#1 SMP', 'x86_64', '(none)'].forEach((s, i) =>
        m.u8.set(new TextEncoder().encode(s), l + i * 65),
      );
      return ret(0);
    }
    case 218:
      return ret(1000); // set_tid_address
    case 39:
    case 186:
    case 102:
    case 104:
    case 107:
    case 108:
    case 110:
      return ret(1000); // getpid gettid getuid getgid geteuid getegid getppid
    case 273:
      return ret(0); // set_robust_list
    case 334:
      return ret(-E.ENOSYS); // rseq
    default:
      return sysBody5(m, nr, a0, a1, a2, a3, ret, fd);
  }
}

function sysBody5(m, nr, a0, a1, a2, a3, ret, fd) {
  const q = m.q;
  switch (nr) {
    case 13: {
      if (a2) m.u8.fill(0, lin(a2), lin(a2) + 32);
      return ret(0);
    } // rt_sigaction
    case 14: {
      if (a2) m.u8.fill(0, lin(a2), lin(a2) + 8);
      return ret(0);
    } // rt_sigprocmask
    case 302: {
      // prlimit64(pid, res, new, old)
      if (a3) {
        const lim = { 3: [8n << 20n, M64], 7: [20000n, 20000n] }[Number(a1)] || [M64, M64];
        mset(m, a3, 8, lim[0]);
        mset(m, a3 + 8n, 8, lim[1]);
      }
      return ret(0);
    }
    case 97: {
      const lim = { 3: [8n << 20n, M64], 7: [20000n, 20000n] }[Number(a0)] || [M64, M64];
      mset(m, a1, 8, lim[0]);
      mset(m, a1 + 8n, 8, lim[1]);
      return ret(0);
    } // getrlimit
    case 318: {
      for (let i = 0; i < Number(a1); i++) m.u8[lin(a0) + i] = (i * 151 + 7) & 255;
      return ret(Number(a1));
    } // getrandom
    case 202:
      return ret(0); // futex (single thread)
    case 16:
      return ret(-E.ENOTTY); // ioctl
    case 95: {
      const o = m.umask;
      m.umask = a0 & 0o777n;
      return ret(o);
    } // umask
    case 204: {
      if (a1 >= 8n) {
        mset(m, a2, 8, 0xfn);
        return ret(8);
      }
      return ret(-E.EINVAL);
    } // sched_getaffinity
    case 228: {
      const t = BigInt(Math.floor(Date.now() * 1e6));
      mset(m, a1, 8, t / 1000000000n);
      mset(m, a1 + 8n, 8, t % 1000000000n);
      return ret(0);
    } // clock_gettime
    case 96: {
      const t = Date.now();
      mset(m, a0, 8, BigInt(Math.floor(t / 1000)));
      mset(m, a0 + 8n, 8, BigInt((t % 1000) * 1000));
      return ret(0);
    } // gettimeofday
    case 79: {
      const s = new TextEncoder().encode((m.cwd || '/') + '\0');
      m.u8.set(s, lin(a0));
      return ret(s.length);
    } // getcwd
    case 21:
    case 269:
      return ret(lookup(m, resolvePath(m, cstr(m, nr === 21 ? a0 : a1), nr === 21 ? -100 : fd)) ? 0 : -E.ENOENT); // access, faccessat
    case 60:
    case 231:
      m.exited = Number(a0 & 0xffn);
      return 'exit';
    default:
      m.unknownSys = m.unknownSys || new Map();
      m.unknownSys.set(nr, (m.unknownSys.get(nr) || 0) + 1);
      return ret(-E.ENOSYS);
  }
}
