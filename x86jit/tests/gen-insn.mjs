// Single-instruction differential tests (spec 5.2 layer 1). A jmp before each case starts a new block, so the
// JIT (hot = 1) compiles the case itself. Generates tests/insn.s: each case loads registers,
// memory and flags, runs one instruction (or a short fixed sequence), then dumps rax..r8, the defined flags,
// [r13] and xmm0..xmm1 into a buffer that is written to stdout at the end. The same binary runs natively and
// under the interpreter and the JIT; outputs must match byte for byte. usage: node tests/gen-insn.mjs
import { writeFileSync } from 'node:fs';
const V = [
  0n,
  1n,
  2n,
  0x7fn,
  0x80n,
  0xffn,
  0x7fffn,
  0x8000n,
  0xffffn,
  0x7fffffffn,
  0x80000000n,
  0xffffffffn,
  0x100000000n,
  0x7fffffffffffffffn,
  0x8000000000000000n,
  0xffffffffffffffffn,
  0x123456789abcdef0n,
  0xfedcba9876543210n,
  0x3fn,
  0x40n,
  0x21n,
];
let seed = 12345;
const rnd = (n) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed % n;
};
const F_ALL = 0x8d5,
  F_NOAF = 0x8c5,
  F_CO = 0x801,
  F_C = 0x1,
  F_Z = 0x40;
const FLAGS = [0x0, 0x1, 0x40, 0x80, 0x800, 0x881, 0x8c5, 0x41, 0x84, 0x804, 0xc0, 0x845];
const cases = [];
const add = (insn, mask, opt = {}) => {
  for (let k = 0; k < (opt.n || 12); k++) {
    const a = V[rnd(V.length)],
      b = V[rnd(V.length)],
      c = opt.c !== undefined ? opt.c[k % opt.c.length] : V[rnd(V.length)];
    const d = opt.d !== undefined ? opt.d : V[rnd(V.length)];
    if (opt.ok && !opt.ok(a, b, c, d)) continue;
    cases.push({ insn, mask, a, b, c, d, f: FLAGS[rnd(FLAGS.length)], pre: opt.pre || '' });
  }
};
const W = { q: ['rax', 'rbx', 'qword'], d: ['eax', 'ebx', 'dword'], w: ['ax', 'bx', 'word'], b: ['al', 'bl', 'byte'] };
for (const op of ['add', 'or', 'adc', 'sbb', 'and', 'sub', 'xor', 'cmp']) {
  const m = ['and', 'or', 'xor'].includes(op) ? F_NOAF : F_ALL;
  for (const [, [A, B, P]] of Object.entries(W)) {
    add(`${op} ${A}, ${B}`, m);
    add(`${op} ${P} ptr [r13], ${B}`, m);
    add(`${op} ${A}, ${P} ptr [r13]`, m);
    add(`${op} ${A}, 0x7f`, m, { n: 4 });
    add(`${op} ${A}, -1`, m, { n: 4 });
    add(`${op} ${A}, -128`, m, { n: 4 });
  }
  add(`${op} ah, bl`, m);
  add(`${op} bh, ah`, m);
  add(`${op} sil, dil`, m);
}
for (const [, [A, , P]] of Object.entries(W)) {
  add(`test ${A}, ${A === 'rax' ? 'rbx' : A === 'eax' ? 'ebx' : A === 'ax' ? 'bx' : 'bl'}`, F_NOAF);
  for (const op of ['inc', 'dec', 'neg']) {
    add(`${op} ${A}`, F_ALL);
    add(`${op} ${P} ptr [r13]`, F_ALL);
  }
  add(`not ${A}`, F_ALL);
  add(`not ${P} ptr [r13]`, F_ALL);
}
for (const [, [A, , P]] of Object.entries(W)) {
  const bits = { rax: 64, eax: 32, ax: 16, al: 8 }[A];
  for (const op of ['shl', 'shr', 'sar', 'rol', 'ror', 'rcl', 'rcr']) {
    for (const n of [0, 1, 3, bits - 1, bits, bits + 1])
      add(`${op} ${A}, ${n}`, n === 1 || n === 0 ? F_NOAF : F_NOAF & ~0x800, { n: 3 });
    add(`${op} ${A}, cl`, F_NOAF & ~0x800, { c: [0n, 1n, 2n, 7n, 8n, 15n, 16n, 31n, 32n, 33n, 63n, 64n] });
    add(`${op} ${A}, 1`, F_NOAF, { n: 4 });
    add(`${op} ${P} ptr [r13], 5`, F_NOAF & ~0x800, { n: 3 });
  }
}
for (const [, [A, B]] of Object.entries(W)) {
  add(`mul ${B}`, F_CO);
  add(`imul ${B}`, F_CO);
  if (A !== 'al') {
    add(`imul ${A}, ${B}`, F_CO);
    add(`imul ${A}, ${B}, 0x1234`, F_CO, { n: 6 });
    add(`imul ${A}, ${B}, -3`, F_CO, { n: 6 });
  }
}
const MASK = { 1: 0xffn, 2: 0xffffn, 4: 0xffffffffn, 8: (1n << 64n) - 1n };
const sx = (v, w) => BigInt.asIntN(w * 8, v & MASK[w]);
for (const [w, B] of [
  [8, 'rbx'],
  [4, 'ebx'],
  [2, 'bx'],
  [1, 'bl'],
]) {
  // div/idiv: d = rdx; filter out #DE
  const okDiv = (signed) => (a, b, c, d) => {
    const bits = BigInt(w * 8);
    const den = signed ? sx(b, w) : b & MASK[w];
    if (den === 0n) return false;
    const num =
      w === 1
        ? signed
          ? sx(a, 2)
          : a & 0xffffn
        : signed
          ? BigInt.asIntN(w * 16, ((d & MASK[w]) << bits) | (a & MASK[w]))
          : ((d & MASK[w]) << bits) | (a & MASK[w]);
    const qt = num / den;
    return signed ? qt === sx(qt, w) : qt <= MASK[w];
  };
  add(`div ${B}`, 0, { ok: okDiv(false), n: 30 });
  add(`idiv ${B}`, 0, { ok: okDiv(true), n: 30 });
  add(`div ${B}`, 0, { ok: okDiv(false), n: 30, d: 0n });
  add(`idiv ${B}`, 0, { ok: okDiv(true), n: 30, d: 0n });
}
for (const s of [
  'movzx eax, bl',
  'movzx eax, bh',
  'movzx ebx, ah',
  'movzx rax, bx',
  'movzx edi, bl',
  'movzx ax, bl',
  'movsx eax, bl',
  'movsx rax, bx',
  'movsx rax, bl',
  'movsx edi, ah',
  'movsxd rax, ebx',
  'movsx ax, bl',
  'movsx edi, byte ptr [r13]',
  'movzx esi, word ptr [r13]',
  'cbw',
  'cwde',
  'cdqe',
  'cwd',
  'cdq',
  'cqo',
  'bswap eax',
  'bswap rax',
  'xchg rax, rbx',
  'xchg eax, ebx',
  'xchg al, bh',
  'xchg [r13], rbx',
  'xchg ax, bx',
  'lea rax, [rbx + rcx*4 + 0x10]',
  'lea eax, [rbx + rcx*8 - 1]',
  'lea rax, [rcx + rcx]',
  'lea edi, [ebx - 8]',
  'lea esi, [esi + ecx*2 + 0x7fffffff]',
  'mov ah, bl',
  'mov bh, ah',
  'mov ax, bx',
  'mov word ptr [r13], bx',
  'mov byte ptr [r13], dil',
  'mov eax, ebx',
  'mov rax, -2',
  'mov al, -2',
  'mov ax, 0x1234',
])
  add(s, F_ALL, { n: 4 });
for (let cc = 0; cc < 16; cc++) {
  const n = ['o', 'no', 'b', 'ae', 'e', 'ne', 'be', 'a', 's', 'ns', 'p', 'np', 'l', 'ge', 'le', 'g'][cc];
  add(`cmov${n} rax, rbx`, F_ALL, { n: 6 });
  add(`cmov${n} eax, ebx`, F_ALL, { n: 6 });
  add(`cmov${n} eax, dword ptr [r13]`, F_ALL, { n: 3 });
  add(`set${n} al`, F_ALL, { n: 6 });
  add(`set${n} byte ptr [r13]`, F_ALL, { n: 3 });
}
for (const [, [A, B, P]] of Object.entries(W)) {
  add(
    `cmpxchg ${A === 'al' ? 'bl' : B}, ${A === 'rax' ? 'rcx' : A === 'eax' ? 'ecx' : A === 'ax' ? 'cx' : 'cl'}`,
    F_ALL,
  );
  add(`cmpxchg ${P} ptr [r13], ${A === 'rax' ? 'rcx' : A === 'eax' ? 'ecx' : A === 'ax' ? 'cx' : 'cl'}`, F_ALL, {
    pre: `mov ${A}, ${P} ptr [r13]`,
  });
  add(`xadd ${A}, ${B}`, F_ALL);
  add(`xadd ${P} ptr [r13], ${B}`, F_ALL);
}
for (const [A, B] of [
  ['rax', 'rbx'],
  ['eax', 'ebx'],
  ['ax', 'bx'],
]) {
  add(`bsf ${A}, ${B}`, F_Z);
  add(`bsr ${A}, ${B}`, F_Z);
  add(`bsf ${A}, ${B}`, F_Z, { pre: `xor ebx, ebx`, n: 2 });
  for (const op of ['bt', 'bts', 'btr', 'btc']) {
    add(`${op} ${A}, ${B}`, F_C);
    add(`${op} ${A}, 5`, F_C, { n: 3 });
    add(`${op} ${A}, ${A === 'ax' ? 15 : 31}`, F_C, { n: 3 });
    add(`${op} ${A === 'rax' ? 'qword' : A === 'eax' ? 'dword' : 'word'} ptr [r13], ${B}`, F_C, {
      pre: `and ${B}, 63`,
    });
  }
  add(`shld ${A}, ${B}, 3`, F_NOAF & ~0x800);
  add(`shrd ${A}, ${B}, 3`, F_NOAF & ~0x800);
  add(`shld ${A}, ${B}, 1`, F_NOAF);
  add(`shrd ${A}, ${B}, 1`, F_NOAF);
  add(`shld ${A}, ${B}, cl`, F_NOAF & ~0x800, { c: [0n, 1n, 5n, 15n] });
  add(`shrd ${A}, ${B}, cl`, F_NOAF & ~0x800, { c: [0n, 1n, 5n, 15n] });
}
// string ops on the scratch area: rsi = r13, rdi = r13 + 16, small counts (rcx = 0 leaves flags unchanged)
for (const s of [
  'rep stosb',
  'rep stosq',
  'rep movsb',
  'rep movsq',
  'repe cmpsb',
  'repne cmpsb',
  'repe scasb',
  'repne scasb',
  'stosd',
  'movsw',
  'lodsb',
  'lodsq',
  'cmpsq',
  'scasd',
])
  add(s, F_ALL, { pre: 'lea rsi, [r13]\n  lea rdi, [r13 + 16]', c: [0n, 1n, 2n, 3n], n: 8 });
// SSE2 integer ops: xmm0 = (rax, rbx), xmm1 = (rcx, rdx)
const X =
  'movq xmm0, rax\n  movq xmm2, rbx\n  punpcklqdq xmm0, xmm2\n  movq xmm1, rcx\n  movq xmm2, rdx\n  punpcklqdq xmm1, xmm2';
for (const op of [
  'pxor',
  'por',
  'pand',
  'pandn',
  'pcmpeqb',
  'pcmpeqw',
  'pcmpeqd',
  'pcmpgtb',
  'pcmpgtw',
  'pcmpgtd',
  'pminub',
  'pmaxub',
  'psubb',
  'psubw',
  'psubd',
  'psubq',
  'paddb',
  'paddw',
  'paddd',
  'paddq',
  'punpcklbw',
  'punpcklwd',
  'punpckldq',
  'punpcklqdq',
  'punpckhbw',
  'punpckhwd',
  'punpckhdq',
  'punpckhqdq',
  'psubusb',
  'paddusb',
  'pavgb',
  'pmullw',
  'packuswb',
  'packsswb',
  'pmuludq',
  'psadbw',
  'xorps',
  'andps',
  'orps',
])
  add(`${op} xmm0, xmm1`, F_ALL, { pre: X, n: 6 });
for (const s of [
  'pshufd xmm0, xmm1, 0x1b',
  'pshufd xmm0, xmm1, 0xe4',
  'psrldq xmm0, 3',
  'pslldq xmm0, 5',
  'psrlq xmm0, 7',
  'psllq xmm0, 63',
  'psrld xmm0, 9',
  'pslld xmm0, 1',
  'psraw xmm0, 3',
  'psrlw xmm0, 4',
  'pmovmskb eax, xmm0',
  'movd eax, xmm1',
  'movq rax, xmm1',
  'movd xmm0, ebx',
  'movdqa xmm0, xmm1',
  'movdqu xmm0, [r13]',
  'movdqu [r13], xmm1',
  'movq xmm0, qword ptr [r13]',
  'movq qword ptr [r13], xmm1',
  'movhps xmm0, qword ptr [r13]',
  'movlps xmm0, qword ptr [r13]',
  'movhps qword ptr [r13], xmm1',
  'shufps xmm0, xmm1, 0x4e',
  'pshuflw xmm0, xmm1, 0x1b',
])
  add(s, F_ALL, { pre: X, n: 4 });

// short sequences: flag liveness and fused compares inside one JIT block
for (const s of [
  'sub eax, ebx\n  cmovb eax, ecx',
  'cmp eax, ebx\n  setl al\n  sbb ecx, ecx',
  'shr eax, cl\n  adc ebx, 0',
  'imul rax, rbx\n  setc cl',
  'test eax, eax\n  bsf ecx, ebx',
  'add rax, rbx\n  shl rcx, cl\n  setz dl',
  'cmp rax, rbx\n  adc rcx, rdx\n  sbb rsi, rsi',
  'bt rax, rbx\n  cmovc rcx, rdx',
  'xor eax, eax\n  sar ebx, cl\n  cmovs eax, ecx',
  'cmp bl, al\n  movzx eax, bl\n  setb ch',
  'dec cx\n  inc ax\n  setne dl',
  'neg rbx\n  cmovge rax, rbx',
  'imul eax, ebx, 7\n  seto cl',
  'movsx eax, bl\n  shl eax, 3\n  cmp eax, ecx\n  cmova eax, ecx',
])
  add(s, /imul/.test(s) ? F_CO : /bsf/.test(s) ? F_Z : F_NOAF & ~0x800, { n: 12 });
// jcc in the middle of a block (superblocks) and 8/16-bit compare fast paths
for (const cc of ['b', 'be', 'l', 'le', 'e', 'ne', 'a', 'g', 'ge', 's', 'o', 'p'])
  for (const r of [
    ['al', 'bl'],
    ['ax', 'bx'],
    ['byte ptr [r13]', 'cl'],
  ])
    add(`cmp ${r[0]}, ${r[1]}\n  j${cc} 2f\n  mov ecx, 7\n2:`, F_ALL, { n: 6 });
add(
  'cmp eax, ebx\n  jb 2f\n  add eax, ecx\n  cmp ax, bx\n  jge 2f\n  inc edx\n  test dl, 1\n  jz 2f\n  sub esi, edi\n2:',
  F_ALL,
  { n: 12 },
);
// loops inside one block chain (direct wasm loops in the JIT)
add('mov ecx, 5\n3:\n  add eax, ebx\n  dec ecx\n  jnz 3b', F_ALL, { n: 6 });
add('mov ecx, 4\n3:\n  add eax, ebx\n  cmp eax, edx\n  jb 4f\n  sub eax, edx\n4:\n  dec ecx\n  jnz 3b', F_ALL, {
  n: 8,
});
add('mov ecx, 3\n3:\n  movzx esi, byte ptr [r13+rcx]\n  cmp sil, al\n  je 4f\n  dec ecx\n  jnz 3b\n4:', F_ALL, {
  n: 8,
});
// scalar SSE floating point (values from integers, so no NaN payload questions; comis also on raw bit patterns)
const FI = 'cvtsi2sd xmm0, rax\n  cvtsi2sd xmm1, rbx',
  FS = 'cvtsi2ss xmm0, eax\n  cvtsi2ss xmm1, ebx';
for (const op of ['addsd', 'subsd', 'mulsd', 'divsd', 'minsd', 'maxsd'])
  add(`${op} xmm0, xmm1`, F_ALL, { pre: FI, n: 6, ok: (a, b) => b !== 0n });
for (const op of ['addss', 'subss', 'mulss', 'divss', 'minss', 'maxss'])
  add(`${op} xmm0, xmm1`, F_ALL, { pre: FS, n: 6, ok: (a, b) => (b & 0xffffffffn) !== 0n });
for (const s of [
  'cvttsd2si rax, xmm0',
  'cvtsd2si rax, xmm0',
  'cvttsd2si eax, xmm1',
  'cvtsd2ss xmm0, xmm1',
  'cvtss2sd xmm0, xmm1',
  'movmskpd eax, xmm0',
  'comisd xmm0, xmm1',
  'ucomisd xmm0, xmm1',
  'cvtsi2sd xmm0, qword ptr [r13]',
  'sqrtsd xmm0, xmm1',
  'andpd xmm0, xmm1',
  'xorpd xmm0, xmm1',
])
  add(s, F_ALL, {
    pre:
      FI + (s.includes('ss2sd') ? '\n  cvtsd2ss xmm1, xmm1' : '') + (s.includes('sqrt') ? '\n  andpd xmm1, xmm1' : ''),
    n: 6,
    ok: (a, b) => !(s.includes('sqrt') && BigInt.asIntN(64, b) < 0n),
  });
for (const s of ['comisd xmm0, xmm1', 'ucomisd xmm0, xmm1', 'comiss xmm0, xmm1', 'movmskps eax, xmm0'])
  add(s, F_ALL, { pre: X, n: 8 });
// fix 2: SSE compares (every predicate, raw bit patterns: NaN, -0, denormals; and integer-made doubles), unpcklpd/unpckhpd
// (64-bit lanes), MXCSR and the FXSAVE area (cpu/fpstate.mjs). Appended last so the cases above keep their values.
for (const op of ['cmpsd', 'cmppd', 'cmpss', 'cmpps'])
  for (let p = 0; p < 8; p++) {
    add(`${op} xmm0, xmm1, ${p}`, F_ALL, { pre: X, n: 3 });
    if (op.endsWith('d')) add(`${op} xmm0, xmm1, ${p}`, F_ALL, { pre: FI, n: 2 });
  }
for (const s of [
  'cmpsd xmm0, qword ptr [r13], 1',
  'cmpss xmm0, dword ptr [r13], 6',
  'unpcklpd xmm0, xmm1',
  'unpckhpd xmm0, xmm1',
])
  add(s, F_ALL, { pre: X, n: 4 });
// stmxcsr default (x86jit keeps no exception flags: earlier cases leave some set natively); ldmxcsr round trip (FZ +
// DAZ + round toward zero, then back); fxsave fields, then fxrstor brings back MXCSR and xmm1 after both were changed.
// MXCSR_MASK (fxsave +28): only its 16 architectural bits are compared. Above them the mask is per vendor (AMD Zen sets
// bit 17, MM, its misaligned-SSE mode); x86jit models the 16 bits, so it reports 0xffff whatever the host is.
// rsp moves to a 16-byte aligned 512-byte area on the stack (before the case's flags are set) and back.
const MX = (v) => `mov dword ptr [r13], ${v}\n  ldmxcsr [r13]`;
add('stmxcsr [r13]\n  and dword ptr [r13], 0xffc0', F_ALL, { n: 1 }); // control bits: the 6 sticky exception flags are not kept
add(`${MX('0xffc0')}\n  stmxcsr [r13 + 16]\n  ${MX('0x1f80')}`, F_ALL, { n: 1 });
add(
  [
    MX('0x7f80'),
    'fxsave [rsp]\n  mov eax, [rsp + 24]\n  movzx ebx, word ptr [rsp + 28]\n  movzx ecx, word ptr [rsp]\n  movdqu xmm0, [rsp + 176]',
    MX('0x1f80'),
    'pxor xmm1, xmm1\n  fxrstor [rsp]\n  stmxcsr [r13 + 16]',
    MX('0x1f80'),
    'mov rsp, r15',
  ].join('\n  '),
  F_ALL,
  { pre: X + '\n  mov r15, rsp\n  and rsp, -16\n  sub rsp, 512', n: 2 }, // in pre: the flags 'and' leaves follow ASLR's rsp
);
const hex = (v) => '0x' + v.toString(16);
let s = `# generated by gen-insn.mjs: ${cases.length} cases\n  .intel_syntax noprefix\n  .text\n  .globl _start\n_start:\n  lea r12, [rip + outbuf]\n`;
cases.forEach((t, i) => {
  s += `# case ${i}: ${t.insn.replace(/\n/g, ' ; ')}\n  lea r13, [rip + scratch]\n  movabs r14, ${hex(t.b ^ 0x5a5a5a5a5a5a5a5an)}\n`;
  s += `  mov [r13], r14\n  mov [r13 + 8], r14\n  mov [r13 + 16], r14\n  mov [r13 + 24], r14\n`;
  s += `  movabs rax, ${hex(t.a)}\n  movabs rbx, ${hex(t.b)}\n  movabs rcx, ${hex(t.c)}\n  movabs rdx, ${hex(t.d)}\n`;
  s += `  movabs rsi, ${hex(t.a ^ t.b)}\n  movabs rdi, ${hex((t.b + 7n) & ((1n << 64n) - 1n))}\n  xor r8d, r8d\n`;
  if (t.pre) s += `  ${t.pre}\n`;
  s += `  push ${t.f}\n  popfq\n  jmp 1f\n1:\n  ${t.insn}\n  pushfq\n  pop r14\n  and r14, ${t.mask}\n  call dump\n`;
});
s += `  mov rdx, r12\n  lea rsi, [rip + outbuf]\n  sub rdx, rsi\n  mov edi, 1\n  mov eax, 1\n  syscall\n  xor edi, edi\n  mov eax, 60\n  syscall\n`;
s += `dump:\n  mov [r12], rax\n  mov [r12 + 8], rbx\n  mov [r12 + 16], rcx\n  mov [r12 + 24], rdx\n`;
s += `  mov [r12 + 32], rsi\n  mov [r12 + 40], rdi\n  mov [r12 + 48], r14\n`;
s += `  mov r15, [r13]\n  mov [r12 + 56], r15\n  mov r15, [r13 + 16]\n  mov [r12 + 64], r15\n`;
s += `  movdqu [r12 + 72], xmm0\n  movdqu [r12 + 88], xmm1\n  add r12, 104\n  ret\n`;
s += `  .section .bss\n  .balign 16\nscratch: .skip 64\noutbuf: .skip ${cases.length * 104 + 64}\n`;
const dir = new URL('.', import.meta.url).pathname;
writeFileSync(dir + 'insn.s', s);
writeFileSync(dir + 'insn-cases.json', JSON.stringify(cases.map((c) => c.insn)));
console.log(cases.length, 'cases');
