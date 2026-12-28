// What: the ELF64 loader: segments, the dynamic loader (PT_INTERP), and the start stack (argv, envp, auxv) like the kernel.
// Next: core.mjs run() starts at the entry point it sets; os/syscalls.mjs maps memory after the program (brk, mmap).
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { PIE_BIAS, STACK_SIZE, STACK_TOP, XMM } from './consts.mjs?v=3';
import { lin, page } from './machine.mjs?v=5';
import { mmapAlloc } from '../os/syscalls.mjs?v=19';
import { wineZero } from './mem2.mjs?v=3';

// ELF64 loader: static ET_EXEC, or PIE/dynamic (ET_DYN at PIE_BIAS, PT_INTERP: the interpreter's bytes in `interp`,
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
    bias = dyn ? (m.mem2 ? m.mem2.pie : PIE_BIAS) : 0n;
  const hasInterp = h.ph.some((x) => x.type === 3);
  if (hasInterp && !interp) throw new Error('dynamic ELF: no interpreter given (PT_INTERP)');
  const end = loadSegs(m, h, bias);
  // the lowest mapped page: fork copies [lo, brk) and not the empty window below a program loaded high (os/fork.mjs)
  m.lo = h.ph.filter((x) => x.type === 1).reduce((a, x) => (bias + x.va < a ? bias + x.va : a), end) & ~4095n;
  const pPhdr = h.ph.find((x) => x.type === 6),
    pFirst = h.ph.find((x) => x.type === 1 && x.off === 0);
  const phdr = pPhdr ? bias + pPhdr.va : pFirst ? bias + pFirst.va + BigInt(h.phoff) : 0n;
  const entry = bias + h.entry,
    phent = h.phent,
    phnum = h.phnum;
  m.brk = m.brk0 = page(end);
  m.maps = [[m.lo, m.brk0]]; // the program's image (os/syscalls.mjs mapHit)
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
    if (m.mem2 && ibase) wineZero(m, ibase, page(ibase + span)); // X86-WINE-MEM2: no longer clean (cpu/mem2.mjs)
  }
  if (m.mem2) {
    wineZero(m, m.lo, m.brk0);
    wineZero(m, m.mem2.stackTop - STACK_SIZE, m.mem2.end);
  }
  // strings at the top, then auxv/envp/argv below
  let sp = m.mem2 ? m.mem2.stackTop : STACK_TOP;
  const putStr = (s) => {
    const e = new TextEncoder().encode(s + '\0');
    sp -= BigInt(e.length);
    m.u8.set(e, lin(sp));
    return sp;
  };
  // X86-WINE-NEXT: argv then envp strings in ascending order, as the kernel copies them (wine-preloader takes
  // argv[1] - argv[0] as the length of argv[0] when it drops itself from argv); same total size, so rsp is unchanged
  const strs = [...argv, ...envp].map((s) => new TextEncoder().encode(s + '\0'));
  sp -= BigInt(strs.reduce((n, e) => n + e.length, 0));
  let at = sp;
  const ptrs = strs.map((e) => {
    m.u8.set(e, lin(at));
    at += BigInt(e.length);
    return at - BigInt(e.length);
  });
  const av = ptrs.slice(0, argv.length),
    ev = ptrs.slice(argv.length),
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
