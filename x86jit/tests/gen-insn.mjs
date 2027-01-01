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
  'movddup xmm0, xmm1',
  'movddup xmm0, qword ptr [r13]',
  'movsldup xmm0, xmm1',
  'movshdup xmm0, xmm1',
  'movsldup xmm0, xmmword ptr [r13]',
  'movshdup xmm0, xmmword ptr [r13]',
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
// X86-X87 (cpu/x87.mjs). Each case starts from fninit and leaves the stack empty. Operands are 32-bit integers (exact in
// f64), and the arithmetic runs with precision control = double (fldcw 0x27f), where the x87 rounds as f64 does.
// FSW is masked to C3 C2 C1 C0 and TOP: x86jit keeps no exception flags.
const CW = (v) => `mov word ptr [r13 + 40], ${v}\n  fldcw [r13 + 40]`,
  L2 = 'fninit\n  mov [r13 + 32], eax\n  mov [r13 + 36], ebx\n  fild dword ptr [r13 + 32]\n  fild dword ptr [r13 + 36]',
  P2 = `${L2}\n  ${CW('0x27f')}`,
  S2 = 'fstp qword ptr [r13]\n  fstp qword ptr [r13 + 16]',
  SW = (mask) => `fnstsw ax\n  and eax, ${mask}`,
  B0 = (a, b) => (b & 0xffffffffn) !== 0n;
for (const op of ['fadd', 'fsub', 'fsubr', 'fmul', 'fdiv', 'fdivr']) {
  add(`${op} st, st(1)\n  ${S2}`, F_ALL, { pre: P2, n: 4 });
  add(`${op} st(1), st\n  ${S2}`, F_ALL, { pre: P2, n: 4 });
  add(`${op}p st(1), st\n  fstp qword ptr [r13]`, F_ALL, { pre: P2, n: 4 });
  add(`fi${op.slice(1)} dword ptr [r13 + 32]\n  ${S2}`, F_ALL, { pre: P2, n: 3 });
  add(`fld st(0)\n  fstp qword ptr [r13 + 48]\n  ${op} qword ptr [r13 + 48]\n  ${S2}`, F_ALL, { pre: P2, n: 3 });
}
for (const op of ['fcomi', 'fucomi']) {
  add(`${op} st, st(1)\n  ${S2}`, F_ALL, { pre: P2, n: 6 });
  add(`${op}p st, st(1)\n  fstp qword ptr [r13]`, F_ALL, { pre: P2, n: 3 });
}
add(`fcom st(1)\n  ${SW('0x7d00')}\n  ${S2}`, F_ALL, { pre: P2, n: 6 });
add(`fcomp st(1)\n  ${SW('0x7d00')}\n  fstp qword ptr [r13]`, F_ALL, { pre: P2, n: 4 });
add(`fucompp\n  ${SW('0x7d00')}`, F_ALL, { pre: P2, n: 4 });
add(`fcompp\n  ${SW('0x7d00')}`, F_ALL, { pre: P2, n: 4 });
add(`fsub st, st\n  fdiv st, st\n  fldz\n  fucomip st, st(1)\n  fstp qword ptr [r13]`, F_ALL, { pre: P2, n: 2 }); // NaN: ZF PF CF
add(`ftst\n  ${SW('0x7d00')}\n  ${S2}`, F_ALL, { pre: P2, n: 4 });
add(`fxam\n  ${SW('0x7f00')}\n  ${S2}`, F_ALL, { pre: P2, n: 4 });
add(`fchs\n  fxam\n  ${SW('0x7f00')}\n  fstp st(0)\n  fxam\n  ${SW('0x7f00')}\n  fstp qword ptr [r13]`, F_ALL, {
  pre: P2,
  n: 3,
});
for (const s of [
  'fxch st(1)',
  'fld st(1)\n  fstp qword ptr [r13 + 48]',
  'fst st(1)',
  'fchs',
  'fabs\n  fsqrt',
  'frndint',
])
  add(`${s}\n  ${S2}`, F_ALL, { pre: P2, n: 3 });
add(`fstp st(1)\n  fstp qword ptr [r13]`, F_ALL, { pre: P2, n: 3 });
for (const c of ['fld1', 'fldz', 'fldpi', 'fldl2e', 'fldl2t', 'fldlg2', 'fldln2'])
  add(`${c}\n  fstp qword ptr [r13]\n  ${S2}`, F_ALL, { pre: L2, n: 1 });
for (const c of ['fld1', 'fldl2t', 'fldl2e', 'fldpi', 'fldlg2', 'fldln2', 'fldz']) // the 80-bit values themselves
  add(`${c}\n  fstp tbyte ptr [r13]\n  movzx eax, word ptr [r13 + 8]\n  ${S2}`, F_ALL, { pre: L2, n: 1 });
// jrcxz / jecxz (glibc's strtold reaches it)
add('jrcxz 3f\n  inc eax\n3:', F_ALL, { n: 4, c: [0n, 1n, 0x100000000n, 5n] });
add('jecxz 3f\n  inc eax\n3:', F_ALL, { n: 4, c: [0n, 1n, 0x100000000n, 5n] });
for (const cc of ['b', 'e', 'be', 'u', 'nb', 'ne', 'nbe', 'nu'])
  add(`fcmov${cc} st, st(1)\n  ${S2}`, F_ALL, { pre: P2, n: 3 });
// rounding control: integer stores and frndint after an inexact divide; fisttp truncates whatever RC says
for (const rc of ['0x27f', '0x67f', '0xa7f', '0xe7f'])
  for (const s of [
    'fist dword ptr [r13]\n  fistp qword ptr [r13 + 16]',
    'fistp word ptr [r13]',
    'frndint\n  fstp qword ptr [r13]',
    'fisttp dword ptr [r13]',
  ])
    add(`fdivp st(1), st\n  ${CW(rc)}\n  ${s}`, F_ALL, { pre: P2, n: 3, ok: B0 });
add('fdivp st(1), st\n  fld st(0)\n  fisttp qword ptr [r13]\n  fisttp word ptr [r13 + 16]', F_ALL, {
  pre: P2,
  n: 3,
  ok: B0,
});
add('fprem\n  fnstsw ax\n  and eax, 0x4700\n  fstp qword ptr [r13]\n  fstp qword ptr [r13 + 16]', F_ALL, {
  pre: P2,
  n: 4,
  ok: B0,
});
add('fprem1\n  fnstsw ax\n  and eax, 0x4700\n  fstp qword ptr [r13]\n  fstp qword ptr [r13 + 16]', F_ALL, {
  pre: P2,
  n: 4,
  ok: B0,
});
add(`fscale\n  ${S2}`, F_ALL, {
  pre: L2.replace('[r13 + 32], eax', 'dword ptr [r13 + 32], 7') + `\n  ${CW('0x27f')}`,
  n: 3,
});
add(`fxtract\n  ${S2}`, F_ALL, { pre: P2, n: 3, ok: B0 });
// 64-bit integers up to 2^53 load exactly; fild m16 sign-extends
add(
  'fild qword ptr [r13 + 32]\n  fistp qword ptr [r13]\n  fild word ptr [r13 + 32]\n  fistp qword ptr [r13 + 16]',
  F_ALL,
  {
    pre: 'fninit\n  mov [r13 + 32], rax',
    n: 8,
    ok: (a) => BigInt.asIntN(64, a) < 2n ** 53n && BigInt.asIntN(64, a) > -(2n ** 53n),
  },
);
// fld/fstp m80 copies are exact (64-bit mantissa), also through fld st(i), fxch and fxsave/fxrstor
const T80 =
  'fninit\n  mov [r13 + 32], rbx\n  or byte ptr [r13 + 39], 0x80\n  mov word ptr [r13 + 40], 0xc005\n  fld tbyte ptr [r13 + 32]';
add(
  'fld st(0)\n  fxch st(1)\n  fstp tbyte ptr [r13]\n  fstp tbyte ptr [r13 + 16]\n  movzx eax, word ptr [r13 + 8]',
  F_ALL,
  { pre: T80, n: 4 },
);
add('fld tbyte ptr [r13 + 32]\n  faddp st(1), st\n  fstp tbyte ptr [r13]\n  movzx eax, word ptr [r13 + 8]', F_ALL, {
  pre: T80 + `\n  ${CW('0x27f')}`,
  n: 2,
});
// fnstcw/fldcw (bit 6 reads 1); fnstenv (then all masked) and fldenv; fnsave (then fninit) and frstor; fxsave fields
add('fnstcw [r13]\n  mov [r13 + 40], cx\n  fldcw [r13 + 40]\n  fnstcw [r13 + 16]\n  fninit', F_ALL, {
  n: 4,
  c: [0n, 0xffffn, 0x1234n, 0xc3fn],
});
const ENV = 'mov r15, rsp\n  and rsp, -16\n  sub rsp, 512',
  OUT = 'mov rsp, r15',
  J = (...l) => l.join('\n  '),
  HDR = J('mov eax, [rsp]', 'mov ebx, [rsp + 4]', 'mov ecx, [rsp + 8]'); // FCW, FSW, tag word of fnstenv/fnsave
add(
  J(
    CW('0xa72'),
    'fnstenv [rsp]',
    HDR,
    'fnstcw [r13]',
    'fldenv [rsp]',
    'fnstcw [r13 + 16]',
    'fstp qword ptr [r13 + 48]',
    'fninit',
    OUT,
  ),
  F_ALL,
  {
    pre: ENV + '\n  fninit\n  fld1\n  fldz',
    n: 2,
  },
);
add(
  J(
    'fnsave [rsp]',
    HDR,
    'mov rdx, [rsp + 28]',
    'fnstcw [r13 + 16]',
    'frstor [rsp]',
    'fstp qword ptr [r13]',
    'fninit',
    OUT,
  ),
  F_ALL,
  {
    pre: ENV + `\n  ${L2}\n  ${CW('0x67f')}`,
    n: 2,
  },
);
const FXH = J(
  'movzx eax, word ptr [rsp]',
  'movzx ebx, word ptr [rsp + 2]',
  'movzx ecx, byte ptr [rsp + 4]',
  'mov rdx, [rsp + 32]',
);
add(
  J(
    'fxsave [rsp]',
    FXH,
    'mov rsi, [rsp + 48]',
    'fninit',
    'fxrstor [rsp]',
    'fstp tbyte ptr [r13]',
    'fstp qword ptr [r13 + 16]',
    'fninit',
    OUT,
  ),
  F_ALL,
  {
    pre: ENV + `\n  ${T80.replace('fninit', `fninit\n  ${CW('0x67f')}\n  fld1`)}`,
    n: 2,
  },
);
// cmpxchg8b/16b (0f c7 /1; steamcmd reaches cmpxchg16b): equal (stores rcx:rbx) and not equal (loads into rdx:rax)
const RD = 'mov rsi, [r13 + 8]';
for (const [ins, eqPre] of [
  ['lock cmpxchg16b [r13]', 'mov rax, [r13]\n  mov rdx, [r13 + 8]'],
  ['cmpxchg16b [r13]', 'mov rax, [r13]\n  mov rdx, [r13 + 8]\n  inc rdx'],
  ['lock cmpxchg8b [r13]', 'mov eax, [r13]\n  mov edx, [r13 + 4]'],
  ['cmpxchg8b [r13]', 'mov eax, [r13]\n  mov edx, [r13 + 4]\n  not eax'],
]) {
  add(`${ins}\n  ${RD}`, F_ALL, { pre: eqPre, n: 3 });
  add(`${ins}\n  ${RD}`, F_ALL, { n: 3 });
}
// rdrand/rdseed: the value is random, so only CF=1 and the other flags (0) are compared; a real CPU can return CF=0
// (no entropy yet), so retry until it succeeds
for (const r of ['rax', 'eax', 'ax'])
  for (const op of ['rdrand', 'rdseed']) add(`3:\n  ${op} ${r}\n  jnc 3b\n  mov rax, 0`, F_ALL, { n: 2 });
// X86-SWEEP (cpu/ssex.mjs): packed float, the rest of SSE2 integer, SSE3, SSSE3, SSE4.1, pcmpgtq, crc32, popcnt. Raw bit
// patterns (NaN, -0, denormals) and integer-made values; the ops that read xmm0 as a mask write xmm1. Appended last.
const PD = [
    'cvtsi2sd xmm0, rax',
    'cvtsi2sd xmm2, rbx',
    'unpcklpd xmm0, xmm2',
    'cvtsi2sd xmm1, rcx',
    'cvtsi2sd xmm2, rdx',
    'unpcklpd xmm1, xmm2',
  ].join('\n  '),
  PS = [
    'cvtsi2ss xmm0, eax',
    'cvtsi2ss xmm2, ebx',
    'unpcklps xmm0, xmm2',
    'cvtsi2ss xmm1, ecx',
    'cvtsi2ss xmm2, edx',
    'unpcklps xmm1, xmm2',
    'movlhps xmm0, xmm1',
    'movlhps xmm1, xmm0',
  ].join('\n  '),
  // xmm0 / 4 in every lane: quarters, so the rounding cases see .25, .5 and .75
  Q4 = (p) =>
    p === PD
      ? `${p}\n  mov r8d, 4\n  cvtsi2sd xmm2, r8d\n  unpcklpd xmm2, xmm2\n  divpd xmm0, xmm2`
      : `${p}\n  mov r8d, 4\n  cvtsi2ss xmm2, r8d\n  shufps xmm2, xmm2, 0\n  divps xmm0, xmm2`;
for (const k of ['add', 'sub', 'mul', 'div', 'min', 'max', 'sqrt']) {
  add(`${k}pd xmm0, xmm1`, F_ALL, { pre: X, n: 4 });
  add(`${k}pd xmm0, xmm1`, F_ALL, { pre: PD, n: 3 });
  add(`${k}ps xmm0, xmm1`, F_ALL, { pre: X, n: 4 });
  add(`${k}ps xmm0, xmm1`, F_ALL, { pre: PS, n: 3 });
}
add('addpd xmm0, xmmword ptr [r13]', F_ALL, { pre: X, n: 2 });
for (const s of [
  'cvtps2pd xmm0, xmm1',
  'cvtps2pd xmm0, qword ptr [r13]',
  'cvtpd2ps xmm0, xmm1',
  'cvtdq2ps xmm0, xmm1',
  'cvtdq2pd xmm0, xmm1',
  'cvtdq2pd xmm0, qword ptr [r13]',
  'cvtps2dq xmm0, xmm1',
  'cvttps2dq xmm0, xmm1',
  'cvtpd2dq xmm0, xmm1',
  'cvttpd2dq xmm0, xmm1',
  'haddpd xmm0, xmm1',
  'hsubpd xmm0, xmm1',
  'haddps xmm0, xmm1',
  'hsubps xmm0, xmm1',
  'addsubpd xmm0, xmm1',
  'addsubps xmm0, xmm1',
])
  for (const pre of [X, s.includes('pd') && !s.startsWith('cvtpd') && !s.startsWith('cvttpd') ? PD : PS])
    add(s, F_ALL, { pre, n: 3 });
for (const s of ['cvtps2dq xmm0, xmm0', 'cvtpd2dq xmm0, xmm0', 'cvtpd2ps xmm0, xmm0'])
  add(s, F_ALL, { pre: Q4(s.includes('pd') ? PD : PS), n: 4 });
for (const s of ['cvtpd2dq xmm0, xmm0', 'cvtps2dq xmm0, xmm0'])
  for (const rc of ['0x3f80', '0x5f80', '0x7f80'])
    add(`${MX(rc)}\n  ${s}\n  ${MX('0x1f80')}`, F_ALL, { pre: Q4(s.includes('pd') ? PD : PS), n: 2 });
for (const op of [
  'pavgw',
  'pmulhw',
  'psubsb',
  'psubsw',
  'paddsb',
  'paddsw',
  'pminsw',
  'pmaxsw',
  'pmaddwd',
  'psraw',
  'psrad',
  'pshufb',
  'phaddw',
  'phaddd',
  'phaddsw',
  'phsubw',
  'phsubd',
  'phsubsw',
  'pmaddubsw',
  'psignb',
  'psignw',
  'psignd',
  'pmulhrsw',
  'pabsb',
  'pabsw',
  'pabsd',
  'pmuldq',
  'pmulld',
  'pcmpeqq',
  'pcmpgtq',
  'packusdw',
  'pminsb',
  'pminsd',
  'pminuw',
  'pminud',
  'pmaxsb',
  'pmaxsd',
  'pmaxuw',
  'pmaxud',
  'phminposuw',
  'pmovsxbw',
  'pmovsxbd',
  'pmovsxbq',
  'pmovsxwd',
  'pmovsxwq',
  'pmovsxdq',
  'pmovzxbw',
  'pmovzxbd',
  'pmovzxbq',
  'pmovzxwd',
  'pmovzxwq',
  'pmovzxdq',
])
  add(`${op} xmm0, xmm1`, F_ALL, { pre: X, n: 5 });
for (const s of [
  'pmovzxbd xmm0, dword ptr [r13]',
  'pmovsxwq xmm0, dword ptr [r13]',
  'pmovzxbq xmm0, word ptr [r13]',
  'pmovsxbw xmm0, qword ptr [r13]',
  'pshufb xmm0, xmmword ptr [r13]',
  'pmulld xmm0, xmmword ptr [r13]',
  'lddqu xmm0, [r13]',
  'movntdqa xmm0, [r13]',
  'pblendvb xmm1, xmm2',
  'blendvps xmm1, xmm2',
  'blendvpd xmm1, xmm2',
  'ptest xmm0, xmm1',
  'ptest xmm0, xmm0',
  'ptest xmm1, xmmword ptr [r13]',
  'palignr xmm0, xmm1, 0',
  'palignr xmm0, xmm1, 5',
  'palignr xmm0, xmm1, 16',
  'palignr xmm0, xmm1, 27',
  'palignr xmm0, xmm1, 40',
  'pblendw xmm0, xmm1, 0xa5',
  'blendps xmm0, xmm1, 0x6',
  'blendpd xmm0, xmm1, 0x2',
  'mpsadbw xmm0, xmm1, 0x5',
  'mpsadbw xmm0, xmm1, 0x2',
  'insertps xmm0, xmm1, 0x9c',
  'insertps xmm0, xmm1, 0x61',
  'insertps xmm0, dword ptr [r13], 0x30',
  'pextrb eax, xmm1, 5',
  'pextrb byte ptr [r13], xmm1, 15',
  'pextrw eax, xmm1, 6',
  'pextrw word ptr [r13], xmm1, 3',
  'pextrd eax, xmm1, 3',
  'pextrd dword ptr [r13], xmm1, 1',
  'pextrq rax, xmm1, 1',
  'pextrq qword ptr [r13], xmm1, 0',
  'extractps eax, xmm1, 2',
  'pinsrb xmm0, ebx, 9',
  'pinsrb xmm0, byte ptr [r13], 0',
  'pinsrw xmm0, ecx, 7',
  'pinsrw xmm0, word ptr [r13], 2',
  'pinsrd xmm0, ebx, 1',
  'pinsrd xmm0, dword ptr [r13], 3',
  'pinsrq xmm0, rbx, 1',
  'pinsrq xmm0, qword ptr [r13], 0',
  'popcnt rax, rbx',
  'popcnt eax, ebx',
  'popcnt ax, bx',
  'popcnt rax, qword ptr [r13]',
  'crc32 eax, bl',
  'crc32 eax, bx',
  'crc32 eax, ebx',
  'crc32 rax, rbx',
  'crc32 eax, byte ptr [r13]',
  'crc32 rax, qword ptr [r13]',
])
  add(s, F_ALL, { pre: X, n: 4 });
for (const p of [PD, PS])
  for (const k of ['p', 's'])
    for (const imm of [0, 1, 2, 3, 4, 8, 9, 0xc]) {
      const op = `round${k}${p === PD ? 'd' : 's'}`;
      add(`${op} xmm1, xmm0, ${imm}`, F_ALL, { pre: Q4(p), n: 3 });
      if (imm === 4) add(`${MX('0x5f80')}\n  ${op} xmm1, xmm0, ${imm}\n  ${MX('0x1f80')}`, F_ALL, { pre: Q4(p), n: 2 });
    }
add('roundsd xmm1, qword ptr [r13], 1', F_ALL, { pre: X, n: 3 });
add('roundps xmm1, xmm0, 2', F_ALL, { pre: X, n: 4 });
add('dpps xmm0, xmm1, 0xff', F_ALL, { pre: PS, n: 3 });
add('dpps xmm0, xmm1, 0x73', F_ALL, { pre: PS, n: 3 });
add('dppd xmm0, xmm1, 0x31', F_ALL, { pre: PD, n: 3 });
add('dppd xmm0, xmm1, 0x22', F_ALL, { pre: PD, n: 3 });
// X86-JIT-SEG: fs memory operands (fs base = scratch + 32, set once in _start) and shld/shrd with more immediate counts
// and a memory destination, now compiled by the JIT
for (const s of [
  'mov rax, qword ptr fs:[-32]',
  'mov qword ptr fs:[-16], rbx',
  'mov rax, qword ptr fs:[r8 - 24]',
  'mov eax, dword ptr fs:[r8 + r8*4 - 28]',
  'mov byte ptr fs:[-31], bl',
  'mov word ptr fs:[-14], bx',
  'movzx eax, word ptr fs:[-26]',
  'movsx rax, byte ptr fs:[-25]',
  'add rax, qword ptr fs:[-32]',
  'sub qword ptr fs:[-32], rbx',
  'cmp qword ptr fs:[-24], rbx',
  'test dword ptr fs:[-32], ebx',
  'movdqu xmm0, xmmword ptr fs:[-32]',
  'movdqu xmmword ptr fs:[-32], xmm1',
])
  add(s, F_ALL, { n: 3 });
// lea with an fs/gs prefix (written as a .byte: the assembler warns that it is ineffectual): the effective address has
// no segment base; native leaves the fs base (scratch + 32, non-zero) out
for (const s of [
  '.byte 0x64\n  lea rax, [rbx + 8]',
  '.byte 0x64\n  lea rax, [-32]',
  '.byte 0x64\n  lea rcx, [rbx + rdx*4 - 28]',
  '.byte 0x64\n  lea eax, [rbx + 100]',
  '.byte 0x64\n  lea rax, [rip + scratch]\n  sub rax, r13',
  '.byte 0x65\n  lea rdx, [rsi + rdi]',
  '.byte 0x64\n  lea rax, [rax + rax*2]\n  add rax, rbx',
])
  add(s, F_ALL, { n: 3 });
for (const [A, B, P] of [W.q, W.d]) {
  for (const n of [5, 13, 17, 31, 63, 64])
    for (const op of ['shld', 'shrd']) add(`${op} ${A}, ${B}, ${n}`, F_NOAF & ~0x800, { n: 3 });
  add(`shld ${P} ptr [r13], ${B}, 7`, F_NOAF & ~0x800, { n: 3 });
  add(`shrd ${P} ptr [r13], ${B}, 9`, F_NOAF & ~0x800, { n: 3 });
  add(`shld ${A}, ${A}, 13`, F_NOAF & ~0x800, { n: 3 });
}
// X86-WINE-NEXT: mov r/m, Sreg (8c), as Wine reads cs: the selectors Linux x86-64 gives a process (cs 0x33, ss 0x2b, the
// others 0), zero-extended into a register, 16 bits into memory (the 6 bytes after it keep their value)
for (const ins of [
  'mov eax, cs',
  'mov rax, ss',
  'mov ax, ds',
  'mov ebx, es',
  'mov ecx, fs',
  'mov rdx, gs',
  'mov r8d, cs',
  'mov word ptr [r13], cs',
  'mov word ptr [r13 + 2], ss',
  'mov word ptr [r13], gs',
])
  add(ins, F_ALL, { n: 2 });
// iretq (48 cf) in user mode: a frame of the label, cs 0x33, the flags with the arithmetic ones flipped, rsp, ss 0x2b
add(
  'mov r11, rsp\n  lea r10, [rip + 4f]\n  push 0x2b\n  push r11\n  pushfq\n  xor qword ptr [rsp], 0x8d5\n  push 0x33\n' +
    '  push r10\n  iretq\n4:',
  F_ALL,
  { n: 6 },
);
// X86-WEBKIT-MEM: rep movs that overlap (forward: the pattern repeats; backward) and longer rep stos, against native
add('rep movsb', F_ALL, { pre: 'lea rsi, [r13]\n  lea rdi, [r13 + 1]', c: [5n, 9n, 15n], n: 3 });
add('rep movsb', F_ALL, { pre: 'lea rsi, [r13 + 9]\n  lea rdi, [r13 + 2]', c: [7n, 20n], n: 2 });
add('rep movsq', F_ALL, { pre: 'lea rsi, [r13 + 8]\n  lea rdi, [r13]', c: [2n, 3n], n: 2 });
add('rep movsd', F_ALL, { pre: 'lea rsi, [r13]\n  lea rdi, [r13 + 4]', c: [3n, 5n], n: 2 });
add('rep stosw', F_ALL, { pre: 'lea rdi, [r13 + 16]', c: [5n, 9n], n: 2 });
add('rep stosd', F_ALL, { pre: 'lea rdi, [r13 + 12]', c: [3n, 7n], n: 2 });
// X86-WEBKIT-MEM: rep stos/movs long enough for the bulk path (16 elements or more) on a 12 KB area ('big', filled
// with a byte pattern first): counts 0, 1, 16 and in the thousands, ranges that cross 4 KB pages, movs that overlap both
// ways and disjoint ones. After the op, [r13] and [r13 + 16] get two sums of the whole area (flags kept for the dump).
const BIG_INIT = [
  'lea r10, [rip + big]',
  'xor r9d, r9d',
  '2:',
  'imul r11d, r9d, 7',
  'add r11d, 13',
  'mov [r10 + r9], r11b',
  'inc r9d',
  'cmp r9d, 12288',
  'jb 2b',
].join('\n  ');
const BIG_SUM = [
  'pushfq',
  'xor r8d, r8d',
  'xor r15d, r15d',
  'xor r9d, r9d',
  '3:',
  'mov r11, [r10 + r9 * 8]',
  'imul r8, r8, 31',
  'add r8, r11',
  'xor r15, r11',
  'inc r9d',
  'cmp r9d, 1536',
  'jb 3b',
  'mov [r13], r8',
  'mov [r13 + 16], r15',
  'popfq',
].join('\n  ');
for (const [op, src, dst, c] of [
  ['rep stosb', 0, 4059, [0n, 1n, 16n, 17n, 100n, 4100n]],
  ['rep stosw', 0, 4091, [16n, 33n, 2049n]],
  ['rep stosd', 0, 8186, [16n, 1000n]],
  ['rep stosq', 0, 4072, [16n, 512n, 1000n]],
  ['rep movsb', 0, 6000, [16n, 4100n, 5000n]], // disjoint, both cross pages
  ['rep movsb', 100, 4046, [16n, 4000n]], // forward overlap (dst inside the source): the element loop
  ['rep movsb', 4100, 4000, [16n, 3000n]], // backward overlap
  ['rep movsw', 4090, 9000, [17n, 1500n]],
  ['rep movsd', 0, 4, [16n, 2000n]], // forward overlap
  ['rep movsq', 8, 0, [16n, 1000n]], // backward overlap
  ['rep movsq', 4000, 8100, [16n, 500n]],
])
  add(`${op}\n  ${BIG_SUM}`, F_ALL, {
    pre: `${BIG_INIT}\n  lea rsi, [r10 + ${src}]\n  lea rdi, [r10 + ${dst}]`,
    c,
    n: c.length,
  });
const hex = (v) => '0x' + v.toString(16);
// X86-V2: lahf/sahf (x86-64-v2), cmc/clc/stc, alone and next to ops whose flags the JIT keeps lazily. Appended last.
for (const s of [
  'lahf',
  'sahf',
  'cmc',
  'clc',
  'stc',
  'add rax, rbx\n  lahf',
  'sub eax, ebx\n  lahf\n  mov rbx, rax',
  'sahf\n  adc rax, rbx',
  'sahf\n  setbe cl\n  setp dl',
  'cmp rax, rbx\n  sahf\n  sbb rcx, rdx',
  'stc\n  adc rax, rbx',
  'cmp rax, rbx\n  cmc\n  setb cl',
])
  add(s, F_ALL, { n: 6 });
// X86-V2: pcmpestri/pcmpestrm/pcmpistri/pcmpistrm, every imm8 mode (bits 0..6) for each op, on string pairs that hit the
// length and terminator edges: zero in the middle, none at all, empty, a needle cut off at the end, signed bytes,
// words with a zero word. xmm0 = first operand, xmm1 = second; the e forms get both lengths from a list with
// negative, zero, short, exact, too long and 32-bit-only values.
const STR = [
  ['aeiou', 'hello world\0xyz!'],
  ['azAZ09', 'Hi, Zed 42\0abcde'],
  ['hello world\0xyz!', 'hello wOrld\0xyz?'],
  ['lo', 'hello world, lo!'],
  ['abcdefghijklmnop', 'abcdefghijklmnop'],
  ['', 'xyz'],
  ['\x80\xff\x01\x7f\x90\x10', '\x85\x01\xfe\x7f\x80\x11\x20\xa0\xff\x02\x03\x04\x05\x06\x07\x08'],
  ['a\0b\0\0\xff\0\x80\x01\x01', 'b\0\0\x80\x01\0\xff\x7fa\0\x01\x01\0\0zz'],
  ['xyz!', 'abcdefghijklmxyz'],
  ['ab', ''],
  ['ab\0\0\0\0\0\0\0\0\0\0\0\0\0\x01', 'ababab\0\0ab\0\0\0\0\0\x01'],
];
const LENS = [-3, 0, 2, 5, 8, 15, 16, 17, -20, 1000, 1, 7];
const v128 = (str) => {
  const b = Buffer.alloc(16);
  Buffer.from(str, 'latin1').copy(b);
  return [b.readBigUInt64LE(0), b.readBigUInt64LE(8)];
};
const SX = (a, b, la, lb) => {
  const [a0, a1] = v128(a),
    [b0, b1] = v128(b);
  return [
    `movabs r8, ${hex(a0)}\n  movq xmm0, r8\n  movabs r8, ${hex(a1)}\n  movq xmm2, r8\n  punpcklqdq xmm0, xmm2`,
    `movabs r8, ${hex(b0)}\n  movq xmm1, r8\n  movabs r8, ${hex(b1)}\n  movq xmm2, r8\n  punpcklqdq xmm1, xmm2`,
    `mov rax, ${la}\n  mov rdx, ${lb}`,
  ].join('\n  ');
};
for (const [k, op] of ['pcmpestri', 'pcmpestrm', 'pcmpistri', 'pcmpistrm'].entries())
  for (let imm = 0; imm < 128; imm++)
    for (const t of [(imm + k) % STR.length, (imm * 7 + k * 3 + 5) % STR.length]) {
      const [a, b] = STR[t];
      add(`${op} xmm0, xmm1, ${hex(imm)}`, F_ALL, {
        n: 1,
        pre: SX(a, b, LENS[(imm + t) % LENS.length], LENS[(imm * 5 + t + k) % LENS.length]),
      });
    }
// signed ranges and compares: the same bits read as signed or unsigned give other answers
for (const op of ['pcmpestri', 'pcmpestrm', 'pcmpistri', 'pcmpistrm'])
  for (const imm of [0x04, 0x06, 0x07, 0x46, 0x47, 0x16, 0x36, 0x02, 0x0e])
    for (const [a, b] of [
      STR[6],
      STR[7],
      ['\x01\x80\xff\xff', '\x00\x80\x7f\x80\x00\x01\xff\x7f\x01\x00\xfe\xff\x80\x00\x02\x80'],
      ['\x81\x05', '\x05\x05\x80\x81\x90\x00\x81\x05\xff\x7f\x10\x00\x81\x05\x01\x01'],
    ])
      add(`${op} xmm0, xmm1, ${hex(imm)}`, F_ALL, { n: 1, pre: SX(a, b, 4, 16) });
add('sahf', F_ALL, { n: 12, pre: 'mov ah, 0xd5' });
// bit 7 of imm8 is ignored; memory second operand; REX.W lengths (rax/rdx, not eax/edx)
for (const op of ['pcmpestri', 'pcmpestrm', 'pcmpistri', 'pcmpistrm']) {
  add(`${op} xmm0, xmm1, 0xcc`, F_ALL, { n: 2, pre: SX(...STR[3], 2, 16) });
  add(`${op} xmm0, xmmword ptr [r13], 0x1a`, F_ALL, { n: 4, pre: SX(...STR[0], 5, 13) });
  add(`${op} xmm0, xmmword ptr [r13], 0x44`, F_ALL, { n: 4, pre: SX(...STR[1], 6, 16) });
}
for (const [i, c] of [0x61, 0x60].entries())
  for (const [la, lb] of [
    ['0x100000005', '0xffffffff00000003'],
    ['-5', '-0x100000000'],
    ['0x7fffffff', '0x80000000'],
  ])
    for (const rex of [0x48, 0x40]) {
      add(`.byte 0x66, ${hex(rex)}, 0x0f, 0x3a, ${hex(c)}, 0xc1, ${i ? '0x48' : '0x0c'}`, F_ALL, {
        n: 1,
        pre: SX(...STR[i ? 0 : 3], la, lb),
      });
    }
// X86-V2-JIT: pcmpXstrX flags read by setcc in the same block (the JIT reads them straight from its explicit flag
// state there); pshufb with indexes 16..127 (low 4 bits used) next to ones with bit 7 set (zero); palignr shift
// edges and a memory source; SSE4.1 min/max/mul with memory and in a pair. Appended last.
for (const [k, op] of ['pcmpistri', 'pcmpestri', 'pcmpistrm', 'pcmpestrm'].entries())
  for (const [t, imm] of [0x00, 0x0c, 0x1a, 0x3a, 0x44, 0x12, 0x08, 0x72, 0x18, 0x4c].entries()) {
    const [a, b] = STR[(t * 3 + k) % STR.length];
    add(
      `${op} xmm0, xmm1, ${hex(imm)}\n  setb bl\n  sete bh\n  sets sil\n  seto dil\n  setbe dl\n  setl dh\n  seta ah`,
      F_ALL,
      { n: 1, pre: SX(a, b, LENS[(t + k) % LENS.length], LENS[(t * 5 + k) % LENS.length]) },
    );
  }
add('pshufb xmm0, xmm1', F_ALL, {
  pre: X,
  c: [0x8f7f3f1f0f10ff80n, 0x1f2e3d4c5b6a7988n, 0x0001020304050607n, 0xf0e1d2c3b4a59687n],
  d: 0x707172737475767fn,
  n: 4,
});
for (const s of ['xmm1, 1', 'xmm1, 15', 'xmm1, 17', 'xmm1, 31', 'xmm1, 32', 'xmm1, 255', 'xmmword ptr [r13], 9'])
  add(`palignr xmm0, ${s}`, F_ALL, { pre: X, n: 2 });
for (const op of ['pminud', 'pmaxsd', 'pmulld', 'pminsb', 'pmaxuw'])
  add(`${op} xmm0, xmmword ptr [r13]\n  ${op} xmm1, xmm0`, F_ALL, { pre: X, n: 2 });
// X86-STD-DF: the direction flag. std (and popfq with bit 10) makes string ops step down, as natively; pushfq, syscall's
// r11 and the dump's flags show DF (mask F_DF). Single ops on the scratch area, rep ones on the 12 KB area above (rsi
// and rdi point at the last element: overlap both ways, counts 0 to 4,100, across 4 KB pages), and cld after std.
const F_DF = F_ALL | 0x400;
for (const s of [
  'movsb',
  'movsw',
  'movsd',
  'movsq',
  'stosb',
  'stosq',
  'lodsb',
  'lodsd',
  'cmpsb',
  'cmpsq',
  'scasb',
  'scasw',
])
  add(`std\n  ${s}`, F_DF, { pre: 'lea rsi, [r13 + 8]\n  lea rdi, [r13 + 24]', n: 3 });
for (const s of ['rep movsb', 'rep stosd', 'repe cmpsb', 'repne cmpsb', 'repe scasb', 'repne scasb', 'rep lodsw'])
  add(`std\n  ${s}`, F_DF, { pre: 'lea rsi, [r13 + 15]\n  lea rdi, [r13 + 31]', c: [0n, 1n, 2n, 3n, 7n], n: 5 });
add('std\n  cld\n  stosq', F_DF, { pre: 'lea rdi, [r13 + 8]', n: 2 });
add('pushfq\n  or qword ptr [rsp], 0x400\n  popfq\n  stosw', F_DF, { pre: 'lea rdi, [r13 + 16]', n: 2 });
add('std\n  pushfq\n  pop rbx\n  and rbx, 0xcd5', F_DF, { n: 2 });
add('std\n  mov eax, 1000\n  syscall\n  mov rbx, r11\n  and rbx, 0xcd5', F_DF, { n: 2 }); // -ENOSYS; r11 = rflags
for (const [op, src, dst, c] of [
  ['rep stosb', 0, 8000, [0n, 16n, 17n, 4100n]],
  ['rep stosq', 0, 8184, [16n, 1000n]],
  ['rep movsb', 4000, 9000, [16n, 4100n]], // disjoint
  ['rep movsb', 4100, 4000, [16n, 3000n]], // src below dst: the loop copies down without repeating, copyWithin
  ['rep movsb', 4000, 4100, [16n, 3000n]], // src above dst (inside it going down): the element loop
  ['rep movsd', 8000, 8004, [16n, 1000n]],
  ['rep movsq', 8004, 8000, [16n, 900n]],
  ['rep movsw', 4090, 12000, [17n, 1500n]],
])
  add(`std\n  ${op}\n  ${BIG_SUM}`, F_DF, {
    pre: `${BIG_INIT}\n  lea rsi, [r10 + ${src}]\n  lea rdi, [r10 + ${dst}]`,
    c,
    n: c.length,
  });
add(`pushfq\n  or qword ptr [rsp], 0x400\n  popfq\n  rep movsq\n  ${BIG_SUM}`, F_DF, {
  pre: `${BIG_INIT}\n  lea rsi, [r10 + 6000]\n  lea rdi, [r10 + 11000]`,
  c: [300n],
  n: 1,
});
// X86-V2-FLAGS: pcmpXstrX lazy flags (K_PCMP in a JIT region): read after other instructions in the block, by a jcc
// that ends the block (both edges, flags read again after it), by adc/sbb/inc (carry-in through flags()), rol and a
// count-0 shift (old state kept), overwritten before a read, and in a loop like glibc's strcmp; the block exit right
// after each case's op (pushfq) is the exit conversion. leave on stack frames, a scratch frame, a 32-bit rbp before
// it, in an inlined leaf (leave; ret) and next to flag readers. Appended last.
const PF = [
  'lea rdx, [rdx + 16]\n  jbe 2f\n  setb bl\n2:\n  seto bh',
  'lea rdx, [rdx + 16]\n  ja 2f\n  sets bl\n2:\n  setl bh',
  'mov r9, rax\n  movdqa xmm2, xmm1\n  paddb xmm2, xmm2\n  setbe bl\n  setp bh\n  setge sil\n  setg dil',
  'adc rbx, rcx\n  setz sil',
  'sbb rbx, 0x11\n  seto dil',
  'inc rbx\n  setb cl\n  setle dl',
  'rol rbx, 1\n  sets cl\n  setz dl',
  'mov cl, 0\n  shl rbx, cl\n  setb cl\n  sets dl',
  'cmp rax, rbx\n  setb cl\n  sete dl',
  'cmovbe rbx, rcx\n  cmovs rsi, rdx\n  cmovo rdi, rax',
  'jno 2f\n  jmp 3f\n2:\n  setnz bl\n3:',
];
for (const [k, op] of ['pcmpistri', 'pcmpestri', 'pcmpistrm', 'pcmpestrm'].entries())
  for (const [t, imm] of [0x1a, 0x3a, 0x0c, 0x44, 0x12, 0x72, 0x09, 0x18].entries())
    for (const [j, tail] of PF.entries()) {
      if ((t + j + k) % 2) continue;
      const [a, b] = STR[(t * 5 + j + k) % STR.length];
      add(`${op} xmm0, xmm1, ${hex(imm)}\n  ${tail}`, F_ALL, {
        n: 1,
        pre: SX(a, b, LENS[(t + j) % LENS.length], LENS[(t * 3 + k + j) % LENS.length]),
      });
    }
// a loop: pcmpistri, lea, jbe out, count down (dec writes flags in between), as glibc's strcmp; then jae and setcc
for (const [t, imm] of [0x1a, 0x18, 0x08, 0x3a].entries())
  for (const st of [0, 2, 4, 9])
    add(
      [
        'mov r9d, 3\n2:',
        `pcmpistri xmm0, xmm1, ${hex(imm)}`,
        'lea rdx, [rdx + 16]\n  jbe 3f\n  dec r9d\n  jnz 2b\n3:',
        'jae 4f\n  setc bl\n  seto bh\n4:\n  sets sil',
      ].join('\n  '),
      F_ALL,
      { n: 1, pre: SX(...STR[(st + t) % STR.length], 0, 0) },
    );
const LV = 'mov r15, rsp';
for (const [pre, insn] of [
  [LV + '\n  mov rbp, r13', 'leave\n  mov rsi, rsp\n  sub rsi, r13\n  mov rdi, rbp\n  mov rsp, r15'],
  [LV + '\n  lea rbp, [r13 + 16]', 'leave\n  lea rsi, [rsp - 24]\n  sub rsi, r13\n  mov rdi, rbp\n  mov rsp, r15'],
  [
    LV + '\n  push rax\n  mov rbp, rsp\n  push rbx\n  push rcx',
    'leave\n  mov rsi, rsp\n  sub rsi, r15\n  mov rdi, rbp\n  mov rsp, r15',
  ],
  [LV + '\n  mov ebp, r13d', 'leave\n  mov ecx, ebp\n  mov edx, esp\n  sub edx, r13d\n  mov rsp, r15'],
  [LV + '\n  mov ebp, r13d', 'add ebp, 0\n  leave\n  add ebp, 0\n  mov rdi, rbp\n  mov rsp, r15'],
  [LV, 'mov ebp, r13d\n  leave\n  shr ebp, 1\n  mov rdi, rbp\n  mov rsp, r15'],
  [LV, 'mov ebp, r13d\n  leave\n  mov ecx, ebp\n  mov rsp, r15'],
  [
    LV + '\n  push rdx\n  mov rbp, rsp',
    'cmp rax, rbx\n  leave\n  setb cl\n  setl dl\n  mov rsi, rsp\n  sub rsi, r15\n  mov rsp, r15',
  ],
  [
    '',
    'call 2f\n  jmp 3f\n2:\n  push rbp\n  mov rbp, rsp\n  sub rsp, 32\n  mov [rbp - 8], rax\n  add rax, [rbp - 8]\n  leave\n  ret\n3:\n  mov rsi, rbp',
  ],
])
  add(insn, /\bshr\b/.test(insn) ? F_NOAF : F_ALL, { pre, n: 3 }); // AF after a shift is undefined: F_NOAF, as every shift case above
let s = `# generated by gen-insn.mjs: ${cases.length} cases\n  .intel_syntax noprefix\n  .text\n  .globl _start\n_start:\n  lea r12, [rip + outbuf]\n`;
s += `  mov edi, 0x1002\n  lea rsi, [rip + scratch + 32]\n  mov eax, 158\n  syscall\n`; // arch_prctl(ARCH_SET_FS)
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
s += `  .section .bss\n  .balign 16\nscratch: .skip 64\noutbuf: .skip ${cases.length * 104 + 64}\n  .balign 4096\nbig: .skip 12288\n`;
const dir = new URL('.', import.meta.url).pathname;
writeFileSync(dir + 'insn.s', s);
writeFileSync(dir + 'insn-cases.json', JSON.stringify(cases.map((c) => c.insn)));
console.log(cases.length, 'cases');
