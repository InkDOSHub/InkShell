# x86jit — x86-64 → WebAssembly front end (M1)

MIT. Served from `main` since X86-M3 (only through `x86run`, see `docs/ARCHITECTURE.md` 3.2a). The 7-Zip test binary, its pages (`7zip.html`, `sevenzip.mjs`, `7zip-worker.mjs`), its checks and `x86jit.yml` stay on branch `claude/x86-skeleton-1798186134`, so `main` serves only MIT code. Built from `docs/X86-JIT-SPEC.md` (section 3, M1) and the public Intel/AMD manuals only.

## Map

Each file starts with 2-4 lines: what it does and where to look next.

| file | what |
|---|---|
| `core.mjs` | `run()`: interpreter first, hot blocks compiled into regions; re-exports the API below |
| `x86.mjs` | re-exports `cpu/*` and `os/*`, so older importers keep working |
| `cpu/consts.mjs` | memory layout (guest window, CPU state, TLB), lazy-flag kinds, register names |
| `cpu/machine.mjs` | `makeMachine`, `lin` (guest address -> window offset) |
| `cpu/elf.mjs` | ELF64 loader, dynamic loader, start stack |
| `cpu/decode.mjs` | decoder: bytes -> instruction object |
| `cpu/flags.mjs` | lazy flags: `rflags`, `cond` |
| `cpu/interp.mjs` | reference interpreter (`interpBlock`, instruction cache) |
| `cpu/sse.mjs` | SSE/SSE2 in the interpreter |
| `cpu/x87.mjs` | x87 FPU in the interpreter (f64 inside, exact 80-bit copies; state at byte 512 of the CPU area) |
| `os/files.mjs` | in-memory file system, errno |
| `os/fork.mjs` | fork snapshot / restore |
| `os/threads.mjs` | pthreads as green threads: clone(THREAD), futex, switch, deadlock line |
| `os/signals.mjs` | signals, synchronous only: sigaction, SIGCHLD from inside rt_sigsuspend, rt_sigreturn |
| `os/syscalls.mjs` | Linux syscalls (`doSyscall`) |
| `jit/ops.mjs` | which ops the JIT compiles (`jitable`, `SIMD`) |
| `jit/wasm.mjs` | wasm binary writer (LEB128, sections, opcodes) |
| `jit/helpers.mjs` | wasm helper functions in every module: flags, TLB fill |
| `jit/region.mjs` | `compileRegion`: the JIT's driver (block list, block layout, module assembly; section map above it) |
| `jit/emit.mjs` | `Emit`: the state one region shares with every emitter (code, temps, depth, current block); fixed locals; JIT switches |
| `jit/memory.mjs` | operand addresses, TLB page cache and full TLB, read/write, SSE loads/stores |
| `jit/lazyflags.mjs` | lazy flags: set state, carry-in, conditions (`condExpr`), flag liveness (`flagLiveness`) |
| `jit/control.mjs` | jumps between blocks (static, indirect, loop chains); region entry, dispatch loop, exit |
| `jit/ops-int.mjs` | per-op code: mov/lea, ALU, inc/dec, neg/not, adc/sbb, shifts, rotates, cmov, setcc, imul, bsf, bt |
| `jit/ops-flow.mjs` | per-op code: push/pop, call/ret (inlined leaf calls too), indirect call/jmp, jcc, jmp, syscall |
| `jit/ops-sse.mjs` | per-op code: SSE through wasm SIMD (movx, packed ops, pmovmskb, movd/movq, movlp/movhp) |
| `jit/ssex.mjs` | per-op code: SSE4 string compares, pshufb, palignr (`ssex`) and `condExpr` for their flags |
| `jit/wine-mem.mjs` | Wine memory mode (`X86_MEM=wine`) address translation, shared-memory slow path |
| `jit/chain.mjs` | region chaining: a wasm dispatcher calls the next region itself (`call_indirect`), so the JS run loop sees only syscalls, budget exits and misses (`NOCHAIN=1` turns it off) |

The JIT's emitters all take the region's state as one explicit argument `x` (`jit/emit.mjs` `Emit`): the wasm code
buffer, temps, nesting depth, the current block and its flag liveness. A new op = one `emitX(x, I, w, i)` function in
the matching `jit/ops-*.mjs` file, listed in that file's table. Any JIT refactor must keep `tests/region-hash.mjs` (SHA-256 of
every wasm module the JIT emits) the same before and after. Still long, left as they are: `condExpr` (88 lines,
`jit/lazyflags.mjs`), `emitRotate` (84), `finishRegion` (84) and `flagsFuncBody` (235, `jit/helpers.mjs`).

## Where to look

| symptom | look in |
|---|---|
| unknown opcode / `ud` at some rip | `cpu/decode.mjs` (one-byte map, then the 0F map: SSE, cmov, bt, cpuid, fences) |
| wrong only with the JIT (`MODE=interp` is right) | `jit/ops-*.mjs` (per-op code), `jit/memory.mjs` (memory/TLB), `jit/lazyflags.mjs` (flags) |
| wrong in the interpreter too | `cpu/interp.mjs` (step*, shifts, string ops) or `cpu/sse.mjs` (NaN, rounding) |
| wrong branch after cmp/add/sub, carry or parity | `cpu/flags.mjs` (flagsOf, cond), then `jit/lazyflags.mjs` condExpr fast paths |
| bad address, fault below 0x400000 | `cpu/machine.mjs` (lin), `cpu/consts.mjs` (BASE, window), `cpu/elf.mjs` (load bias) |
| won't start, ld.so error, missing segment | `cpu/elf.mjs` (loadElf, elfInterp) |
| ENOSYS or -errno where Linux succeeds | `os/syscalls.mjs` (doSyscall, sysBody*); files `os/files.mjs`; fork `os/fork.mjs` |
| a shell's `wait` or `cmd &` hangs | `os/signals.mjs` + rt_sigsuspend/wait4 in `remote.mjs`; test `tests/wait-x86.c` |
| wrong output or a hang with threads; `x86run: deadlock` | `os/threads.mjs` (next = the switch, futex, cloneThread); test `tests/threads-x86.c` |
| slow: recompiles, TLB misses | `core.mjs` run() (region choice), `jit/region.mjs` (tlbFill, jitProfile), `jit/memory.mjs` (TLB code); `RUNSTATS=1` (run-node) counts region entries, chained hops, interpreted blocks |
| libc picks an odd CPU path | `cpu/interp.mjs` cpuid (plain x86-64 + SSE2; highest leaf 1) |
| Worker, file or pipe traffic in the page | `remote.mjs` and `../x86-worker.js` |

Reproduce outside the browser: `node run-node.mjs <elf> [args]`. Switches: `MODE=interp` (default `jit`) splits JIT bugs
from interpreter bugs; `JITOPS=m1` limits the JIT to the M1 subset; `MEM=tlb`; `SYSLOG=1` logs syscalls; `TRACE=n` on error prints
the last n traced addresses; `STEPLOG=n` single-step log (compare with `tools/steptrace.c`); `PROF=1` profiles.
Guards: `tests/run-insn.mjs` (one case per instruction, native = interpreter = JIT), `tests/remote-node.mjs` (programs,
fork), `tests/region-hash.mjs` (JIT output unchanged), and the x86-m3 workflow (programs, 7-Zip, x86setup in the page).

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

### JIT speed for `7zzs b` (block 3, Node; Chromium similar)

| step | b TLB total (comp/decomp) | b flat total | a 1 MB TLB ms |
|---|---|---|---|
| start | 488 (380/596) | 598 | 10070 |
| merge regions that switch often (4096 hand-offs, up to 1024 blocks) + TLB 256 -> 2048 entries | 617 (284/951) | 858 | 5460 |
| TLB 16384 entries after the window, page cache only in small regions | 685 (373/997) | 904 | 4017 |
| tlbf helper (smaller code, TurboFan 4.9 -> 2.9 s CPU), budget check at the dispatch | 688 (483/892) | 1010 | 3719 |
| inline aligned TLB hit, helper for the rest | 785 (536/1035) | | 3243 |
| SF fast path, flag liveness across blocks | 845 (528/1162) | 1106 | 3478 |
| direct wasm loops for self-looping block chains | 853 (553/1153) | 1115 | 3191 |
| zero-extension tracking for 32-bit registers | 866 (549/1183) | | 3359 |

Merged regions are capped at 256 blocks: with 1024, Chromium's tab crashed in `b` (likely optimizing-compiler memory);
256 and 512 both ran (TLB total 1055 / 1042 in headless Chromium). Native: 6474/5823/6148. Tried and dropped (slower): superblocks past jcc, rsp-only page cache, block-local page
cache, other hot thresholds. Knobs for experiments: env NOLOOPS, NOLIVEX, NOZX, TLBINL=0|1|2, BLOCKC=1, SUPER=n,
BUDGET=n. `m.runStats` and `m.jitProf` (per-block counters, `jitProfile`) show where time goes; in `b`, the CPU
frequency loop is ~12% of the instructions and does not count in the rating.

### Call/ret (X86-NEXT)

Direct calls to a short leaf (straight code of up to 8 instructions ending in `ret`) are inlined into the caller's
block: the call pushes as usual, the leaf's code follows, and its `ret` compares the popped address with the call's
return address (equal: straight on, which also lets the loop become a direct wasm loop; else the dynamic dispatch).
Node: sum_call TLB 1389 -> 2656 MIPS, flat 2836 -> 6533; 7zzs b TLB 853 -> 821 (inside Node's noise). Switch: env
INLINE=0 (or 7zip.html?env=INLINE=0). The deciding numbers are in the x86jit.yml CI run (A/B steps).
