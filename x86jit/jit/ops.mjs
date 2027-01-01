// What: which decoded instructions the JIT compiles (jitable); everything else ends the block and runs in cpu/interp.mjs.
// Next: jit/region.mjs emits the code for each op listed here; SIMD maps SSE ops to wasm SIMD opcodes.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

// The JIT translates the M1 subset; anything else ends the block and runs in the interpreter.
const JOPS = new Set([
  'mov',
  'lea',
  'add',
  'sub',
  'cmp',
  'and',
  'or',
  'xor',
  'test',
  'inc',
  'dec',
  'push',
  'pop',
  'nop',
  'jcc',
  'jmp',
  'call',
  'ret',
  'syscall',
  'movzx',
  'movsx',
  'shl',
  'shr',
  'sar',
  'cmov',
  'setcc',
  'neg',
  'not',
  'imul2',
  'imul3',
  'adc',
  'sbb',
  'callr',
  'jmpr',
  'rol',
  'ror',
  'movx',
  'sse',
  'pmovmskb',
  'movd_to',
  'movd_from',
  'movq_x',
  'movlp',
  'movhp',
  'bsf',
  'bt',
  'shld',
  'shrd',
  'leave',
]);
// SSE2 ops the JIT emits with wasm SIMD: [opcode after 0xfd, swap operands]
export const SIMD = {
  pxor: [0x51],
  por: [0x50],
  pand: [0x4e],
  pandn: [0x4f, true],
  pcmpeqb: [0x23],
  pcmpeqw: [0x2d],
  pcmpeqd: [0x37],
  pcmpgtb: [0x27],
  pcmpgtw: [0x31],
  pcmpgtd: [0x3b],
  psubb: [0x71],
  psubw: [0x91],
  psubd: [0xb1],
  psubq: [0xd1],
  paddb: [0x6e],
  paddw: [0x8e],
  paddd: [0xae],
  paddq: [0xce],
  pminub: [0x77],
  pmaxub: [0x79],
};
const W48 = new Set(['lea', 'rol', 'ror', 'imul2', 'imul3', 'cmov', 'movzx', 'movsx']);
// X86-JIT-SEG: fs/gs memory operands are compiled (the base is read from q[22]/q[23] at run time; glibc and python
// read the thread pointer as mov %fs:..., which kept those blocks in the interpreter); lea ignores the segment (no base
// is added to an effective address), like the interpreter
const plainOp = (o) => !o || o.k === 'r' || o.k === 'i' || o.k === 'x' || o.k === 'm';
const M1OPS = new Set([
  'mov',
  'lea',
  'add',
  'sub',
  'cmp',
  'and',
  'or',
  'xor',
  'test',
  'inc',
  'dec',
  'push',
  'pop',
  'nop',
  'jcc',
  'jmp',
  'call',
  'ret',
  'syscall',
]);
let m1Only = false; // run({ jitOps: 'm1' }) limits the JIT to the M1 subset, for before/after numbers
export const setM1Only = (v) => {
  m1Only = v;
};
const NOJIT = new Set((globalThis.process?.env?.JITNO || '').split(',').filter(Boolean)); // debugging: keep these ops in the interpreter
// X86-V2-JIT: the ssex ops the JIT compiles: the SSE4.2 string compares, pshufb and palignr (glibc's string and memmove
// functions with CPUID v2), and SSE4.1 ops that are one wasm SIMD op ([opcode after 0xfd]); the others stay in the
// interpreter
export const PCMPSTR = new Set(['pcmpestri', 'pcmpestrm', 'pcmpistri', 'pcmpistrm']);
export const SSEX_SIMD = {
  pminsb: 0x76,
  pmaxsb: 0x78,
  pminuw: 0x97,
  pmaxuw: 0x99,
  pmulld: 0xb5,
  pminsd: 0xb6,
  pminud: 0xb7,
  pmaxsd: 0xb8,
  pmaxud: 0xb9,
};
const SSEX_JIT = (op) => PCMPSTR.has(op) || op === 'pshufb' || op === 'palignr' || SSEX_SIMD[op] !== undefined;
export function jitable(I) {
  if (NOJIT.has(I.op) || NOJIT.has(I.sop)) return false;
  if (I.op === 'ssex') return !m1Only && SSEX_JIT(I.sop) && I.d.k === 'x' && (I.s.k === 'x' || I.s.k === 'm');
  if (!JOPS.has(I.op) || I.pop) return false; // (string ops with rep are not in JOPS)
  if (m1Only && (!M1OPS.has(I.op) || (I.op === 'mov' ? I.w === 2 : I.w < 4))) return false;
  if (W48.has(I.op) && I.w !== 4 && I.w !== 8) return false;
  if (['shl', 'shr', 'sar'].includes(I.op) && I.w < 4 && !(I.w === 2 && I.s.k === 'i' && (I.s.v & 31n) < 16n))
    return false; // 16-bit only with a small immediate
  if (I.op === 'sse' && !SIMD[I.sop]) return false;
  // X86-JIT-SEG: shld/shrd (clang's 64-bit rotate in siphash) with a non-zero immediate count, 32 or 64 bits
  if ((I.op === 'shld' || I.op === 'shrd') && (I.w < 4 || I.s2.k !== 'i' || !(I.s2.v & (I.w === 8 ? 63n : 31n))))
    return false;
  if (I.op === 'bt' && I.d.k === 'm' && I.s.k !== 'i') return false;
  if (I.op === 'bsf' || I.op === 'bt') {
    if (I.w < 4) return false;
  }
  if ((I.op === 'push' || I.op === 'pop') && (I.s || I.d).k !== 'r') return false;
  if (I.op === 'leave' && I.w === 2) return false; // X86-V2-FLAGS: 66 c9 (16-bit leave) stays in the interpreter
  return plainOp(I.d) && plainOp(I.s);
}
