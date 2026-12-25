# x86jit — x86-64 → WebAssembly front end (M1)

MIT. Not served, not merged. Built from `docs/X86-JIT-SPEC.md` (section 3, M1) and the public Intel/AMD manuals only.

## What it is

- `core.mjs`: static non-PIE ELF64 loader, flat guest window (`linear = guest - 0x400000 + 65536`, bounds check), decoder,
  BigInt reference interpreter, and a JIT that compiles all hot blocks into one wasm function
  (`loop { br_table }` dispatch, registers in locals, lazy flags with per-block liveness, fused `cmp`+`jcc`).
  `tlb: true` routes every memory access through a 256-entry inline software TLB (tag compare + page-cross check, JS slow path).
- Instructions: `mov lea add sub and or xor cmp test inc dec jcc jmp call ret push pop syscall nop` (32/64-bit; 8-bit `mov`).
- Syscalls by the host: `write` (1), `exit` (60). `syscall` sets `rcx` = next rip and `r11` = rflags.
- `tests/`: three programs (sum 1..N in registers, in memory, with a call), built with `as`/`ld` for N = 1e3, 1e7, 1e9.
  Printing uses only the M1 list (subtracting powers of ten). `nativeregs.c` runs a program under ptrace and dumps its registers at exit.

## Run

```
tests/build.sh            # x86-64 host with binutils + gcc
node bench-node.mjs       # native vs interpreter vs JIT flat vs JIT TLB, compares registers
node chromium.mjs         # same bench in headless Chromium (Playwright)
node serve.mjs 8150       # then open http://127.0.0.1:8150/page.html (iPad: same, via the local server)
```

The page POSTs its result to `/result`; `serve.mjs` prints it. `tests/bin/` holds prebuilt ELFs, so the page and
server need only Node, not binutils.

## Checks

- Interpreter (N=1e7) = JIT flat = JIT TLB: same output, same 16 registers, rip and status flags.
- JIT (N=1e9) = native: prints 500000000500000000, same registers except `rax` (native shows -ENOSYS at the exit event) and `rsp`.

## M2 (in progress)

- `x86.mjs`: machine, loader (argv, envp, kernel-order auxv, 16-byte rsp), decoder for the general-purpose set
  (8/16/32/64-bit ALU, shifts/rotates, mul/div, bit ops, cmov/setcc, string ops with rep, cmpxchg/xadd/bswap, FS/GS
  base) and SSE2 integer ops, BigInt reference interpreter, CPUID (plain x86-64 + SSE2), Linux syscalls with
  an in-memory writable file system over read-only host files, scalar SSE floating point. `core.mjs` JITs the hot
  general-purpose ops and the SSE2 integer moves/ops (wasm SIMD) and falls back to the interpreter per block.
- `7zzs i` (7-Zip 25.01 static, from github.com/ip7z/7zip releases) prints the same text as native under the
  interpreter, the JIT and the JIT with TLB: `MODE=jit node run-node.mjs ./7zzs i`.
- `7zip.html` (+ `7zip-worker.mjs`, `sevenzip.mjs`; Node: `node tests/7zip-node.mjs`): `7zzs i`, `a -mmt1` of a generated
  1 MB file (archive SHA-256 = native), `x` (bytes = input), `b 1 -mmt1 -md18` rating vs native, in JIT TLB and flat.
  The binary is in `third_party/7zip/` (test input on this branch only, LGPL, see its README).
- `tests/ax-7z.sh`: `a`/`x` cross-check against native 7zzs (each extracts the other's archive).
- `tests/run-insn.mjs`: 5929 single-instruction cases (spec 5.2 layer 1), native = interpreter = JIT.
- `tools/steptrace.c` + `tools/tracediff.py`: native single-step trace (CPUID answered like the emulator) and a
  diff against the emulator's `STEPLOG=n` trace; found the movzx/bh decoder bug.
- `tlbcache.mjs`: TLB page cache per base register (spec 4.4) before/after.
- `M2-OPCODES.md`: static histogram, decoder coverage, executed list for `7zzs i`.
