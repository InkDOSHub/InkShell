// What: the shared layout of the machine: guest window (BASE, WIN), CPU state and TLB offsets, lazy-flag kinds K_*, register names.
// Next: cpu/machine.mjs builds a machine on this layout; jit/region.mjs emits wasm that reads the same offsets.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.
//
// One wasm memory holds the CPU state, a software TLB and a flat guest window:
//   q[0..15] r0..r15  q[16] rip  q[17] fk  q[18] fa  q[19] fb  q[20] fr  q[21] fc  q[22] fs base  q[23] gs base
//   bytes 256..511: xmm0..xmm15     65536..: guest window (WIN_SIZE)     then the TLB (TLB_N x {tag, addend})
//   bytes 512..: x87 state (cpu/x87.mjs)     4096..36863: region lookup cache of the run loop (jit/chain.mjs)
// Flags are lazy: fk = kind*16 + width (bytes). K_EXPL keeps the status bits in fr.

// BASE is the lowest guest address: Linux's default vm.mmap_min_addr (64 KiB), so a program linked low (busybox-style
// -Ttext-segment=0x10000, as some static builds are) loads, and page 0..15 still faults like a null pointer.
// PIE_BIAS is where an ET_DYN program goes (cpu/elf.mjs): 0x400000, as before, away from the null page.
export const BASE = 0x10000n,
  PIE_BIAS = 0x400000n,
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
export const M64 = (1n << 64n) - 1n;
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
export const ALU = ['add', 'or', 'adc', 'sbb', 'and', 'sub', 'xor', 'cmp'];
export const SHIFTS = ['rol', 'ror', 'rcl', 'rcr', 'shl', 'shr', 'shl', 'sar'];
export const MASK = [0n, 0xffn, 0xffffn, 0n, 0xffffffffn, 0n, 0n, 0n, M64];
export const STACK_TOP = BASE + BigInt(WIN_SIZE) - 4096n,
  STACK_SIZE = 8n << 20n;
