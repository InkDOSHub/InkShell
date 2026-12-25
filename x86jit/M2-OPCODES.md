# M2 opcodes: static 7-Zip (7zzs 25.01, Linux x64)

Binary: `7z2501-linux-x64.tar.xz` from the official 7-Zip GitHub releases (the 7-zip.org host is blocked from the
build container). `7zzs` is a static glibc ET_EXEC at 0x400000 (3.7 MB, 728 470 instructions per objdump).

## Static histogram (objdump, top 60 of 293 mnemonics)

mov 237733, call 47760, cmp 40110, je 36728, test 36575, lea 36025, jmp 29383, jne 28418, add 26133, nop 25948,
pop 18758, xor 18176, sub 16311, push 15322, endbr64 11622, movzx 11110, ret 9896, and 5506, shl 5351, movdqa 4472,
ja 4393, movaps 3935, jbe 3923, shr 3855, xchg 3152, (cs nop) 2886, or 2551, movdqu 2250, jae 2034, jb 1843,
pcmpeqb 1611, palignr 1422, movsxd 1385, pand 1254, movups 1235, pmovmskb 1207, pcmpgtb 1200, js 1097, pxor 983,
jg 863, movabs 799, por 787, jle 782, imul 735, cmova 683, lddqu 572, vmovdqa 561, setne 537, sete 531,
notrack jmp 527, cmove 499, bswap 499, psubb 492, sbb 462, sar 413, psrldq 411, not 408, movsx 402, neg 391, syscall 364.

The top 30 mnemonics are 95% of the static code.

## Decoder coverage (`tools/coverage.mjs`)

99.07% of instruction addresses decode (721 705 / 728 470). The 6 765 that do not are all behind CPU features we
do not advertise (CPUID = plain x86-64 + SSE2), plus a little scalar floating point and x87:

- SSSE3/SSE4: palignr 1422, pcmpistri 165, ptest 136, pshufb 38, pinsrd, pminud, pmaxud, popcnt, movbe
- SSE3: lddqu 572
- AVX/AVX2/AVX-512: vmovdqa/vmovdqu/vpcmp*/vpmovmskb/vzeroupper... (~3 400)
- AES-NI, SHA-NI: aesenc/aesdec*, sha1*/sha256* (~250)
- scalar SSE floating point: cvtsi2sd 20, mulsd 12, comisd 12, cvttsd2si 12, divsd 8, ucomisd, movmskps/pd, ...
- x87: fld 47, fstp 28, fnstcw, fmulp, fucomip, fxam, ... (~120)
- system: xgetbv, xsave/xrstor/xsavec, fxsave/fxrstor, xend, std, jrcxz

## Executed by `7zzs i` (interpreter count, 1 479 885 instructions, 74 op kinds)

mov 382451, jcc 211373, cmp 102460, test 91255, lea 81402, push 72960, pop 72413, add 52454, and 43593, nop 42806,
xor 42531, sub 37922, shr 31617, movzx 31437, jmp 30633, ret 27047, call 26342, neg 14148, movdqa/movdqu/movaps 12692,
shl 12280, or 11295, cmovcc 6872, pxor 6604, jmp reg/mem 5882, pcmpeqb 4089, pmovmskb 3691, sar 2646, bsf 2045,
setcc 1470, bt 1346, psubb 1196, pcmpeqd 1147, movsx 1098, movd 960, movhpd 919, movlpd 846, pcmpgtb 776, pand 776,
por 739, call reg/mem 709, inc 709, punpcklqdq 580, not 447, cmpxchg 434, punpcklbw 338, pshufd 299, sbb 285, movq 273,
rep movs 263, dec 215, imul 214, punpcklwd 150, syscall 111, pminub 111, xchg 91, pslldq 87, cmps 64, div 60,
cbw/cwde/cdqe 56, paddq 56, stos 19, rol 14, bsr 13, bts 12, cpuid 11, ror 11, punpckldq 4, adc 4, mul 2, imul3 2,
psrldq 2, cqo 1, idiv 1.

The M1 JIT subset (mov lea add sub and or xor cmp test inc dec push pop jcc jmp call ret) is ~85% of that count;
the rest runs in the interpreter (the JIT ends a block before any other instruction).

`a`/`x` executed lists were not measured: native single-stepping runs at ~15k instructions/s in this VM, and the
emulator has no writable file system yet. Next: an in-memory writable FS, then `a -mmt1`/`x` with PROF=1.

## Syscalls `7zzs i` makes (all emulated in x86.mjs)

arch_prctl (SET_FS; 0x3001 -> EINVAL), uname, brk, set_tid_address, set_robust_list, rseq (ENOSYS), rt_sigaction,
rt_sigprocmask, prlimit64, readlink(/proc/self/exe), mprotect, umask, openat/read/fstat/close (host files, read-only),
futex, ioctl (ENOTTY), getdents64 (/sys/devices/system/cpu -> Threads:4), newfstatat, write, exit_group.
