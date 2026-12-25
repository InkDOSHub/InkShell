# X86-JIT-SPEC: x86-64 → WebAssembly front end

**Status:** design spec (owner 25/12). An external study agent wrote it from public sources. The manager reviewed it: it holds only prose, tables and the study's own pseudocode, with no source code copied from any project.

## Rules for the builders (clean room, owner 24/12)

- **Allowed sources:**
  - this spec;
  - the public Intel and AMD manuals;
  - the System V AMD64 ABI;
  - the Linux UAPI headers and syscall tables;
  - InkShell's own JIT2 and engine.
- **Do not open the source code of:** InkSoC, box64, FEX, v86, Blink, QEMU, or the old x86 JIT of InkShell PR #66. Ideas reach you only through this spec. Write everything from scratch.
- **Order and caps (owner):**
  - M1 first. Stop at the first correct program or after about 3–4 h, then report.
  - M2 (static 7-Zip) starts only after the owner has seen M1.
- **Fast local loop:**
  - Build x86 test programs with `as`/`gcc` in the session's own x86-64 container.
  - Compare native runs with the JIT in Node and Chromium.
  - No GitHub CI until the path is minimally viable.
  - WebKit check only at milestones: once in CI, or on the owner's iPad through D. D uses a local test page served by `node` on 127.0.0.1, with files fetched from the branch.
- **Where the code goes:**
  - M1/M2 live in `x86jit/`, outside the kernel. It is our own code (MIT), not served and not merged.
  - M3 works on the kernel side: the GPL-2.0 engine, which is the authorized engine.

## Manager notes

1. **M0 is the X86-LOOP measure already in the queue:** `qemu-x86_64` in the guest plus a native run.
2. **Items marked [V] must be checked before anyone relies on them:**
   - memory64 cost in Safari 27.3;
   - which self-modifying-code mechanism JIT2 relies on;
   - how the SMP kernel's shared memory reaches kwemu.
3. **The study did not read InkShell's ARCHITECTURE, ROADMAP or JIT2 source.** Its InkShell facts come from PR descriptions. Check them against the code before building on them.

---

*The study follows as delivered.*

# Design study: an x86-64 → WebAssembly front end for the InkShell engine

Date: 25 December 2026. Target: Safari on iPhone and iPad (iPhone 11 and later).

**Evidence tags used below**

- **[M]** measured by the cited project (not re-measured for this study)
- **[D]** stated in documentation or well-established specification
- **[E]** estimate or recommendation of this study
- **[V]** must be verified before relying on it

Numbers in brackets such as [S3] point to section 6.

---

## 1. Summary

Add x86-64 as a **second front end inside the same CPU emulator that runs ARM64 today**. The x86 side has its own decoder, interpreter and lowering to WebAssembly. It shares everything below that: the WebAssembly byte writer, the inline software TLB, region forming, the block cache and slot table, exits, profiling and the kernel link. It does **not** first convert x86 into ARM-shaped operations, so ARM speed is not affected.

Keep four rules from the start:

1. **An interpreter comes first.** It runs cold and rare instructions and is the reference the JIT is tested against.
2. **Flags are lazy,** and removed altogether when nothing reads them.
3. **No dependence on tail calls, memory64 or hardware memory-ordering modes.**
4. **Advertise only a plain x86-64 CPU** (up to SSE2) in CPUID.

**Honest speed expectation [E]:** tight integer loops about 1.5–3x slower than native x86; real programs about 6–20x; branch- and call-heavy programs can be worse. The main costs are memory translation and jumps between compiled modules, not decoding.

### 1.1 Three facts that change the brief

- **"One module per block" is no longer current.** JIT2 puts several blocks in one module: 16 seats originally, 12 by default with learned jumps since app 535 [M, S3–S5].
- **The engine lives inside the kernel module.** unkernel runs user programs on `kwemu`, an AArch64 CPU written in Zig and linked into the kernel; it walks the kernel's real page tables, and syscalls return straight to the kernel [D, S9]. So M3 is kernel work, not a host-page shim. The kernel patches are GPL-2.0-only [D, S9].
- **Safari 27.3 has memory64,** but WebKit says it costs performance compared with 32-bit memory [D, S16].

### 1.2 What this study did not verify

- InkShell's `docs/ARCHITECTURE.md`, `docs/graph/SUMMARY.md`, `ROADMAP.md` and JIT2 source were not read. InkShell facts come from pull request descriptions.
- InkSoC's `jit.rs` was not read. Only its README summary and a pull request were.
- No source of box64, FEX or v86's translator was read; only docs and release notes.
- The `7zzs` binary was not downloaded or disassembled. The 7-Zip instruction list in 4.2 is a **prediction** with a method to measure it.
- x86 encoding, flag and Linux ABI facts are written from established knowledge of the references [S24–S26], not re-read for this study. The differential tests are the check.

---

## 2. Architecture

```
                +--------------------------- Web Worker (one per CPU) ---------------------------+
                |  unkernel.wasm                                                                  |
                |                                                                                 |
                |   ARM64 process                              x86-64 process                     |
                |        |                                          |                             |
                |  +-----v---------+                         +------v--------+                    |
                |  | A64 decoder   |                         | x86 decoder   |                    |
                |  | interpreter   |                         | interpreter   |                    |
                |  | A64 lowering  |                         | flag analysis |                    |
                |  +-----+---------+                         | x86 lowering  |                    |
                |        |                                   +------+--------+                    |
                |        +------------------+   +-------------------+                             |
                |                           v   v                                                 |
                |        SHARED BACK END: region former, wasm writer, SoftTLB emit,               |
                |        code cache + slots, page-write invalidation, profiler, exits             |
                |                           |                              |                      |
                |  Linux kernel (wasm): MMU/page tables, scheduler, VFS    |                      |
                |    syscall entry: arm64 table | x86-64 translation layer |                      |
                +---------------------------|------------------------------|----------------------+
                                            v                              v
                             OPFS (disk, swap, cache)       new WebAssembly.Module per region
                             WebGPU / WebGL / WebCodecs                    |
                             (guest devices)                               v
                                                     WebKit: interpreter -> BBQ -> OMG -> ARM64

   M4 (optional): x86 library stub --special instruction--> engine intrinsic or ARM64 helper
```

---

## 3. Milestone plan

### M0 (a few days): baselines, before any engine code

1. In today's InkShell, run `qemu-x86_64` (Alpine package) on the two M2 test programs. This is the x86 → ARM → wasm path, the number to beat. **[V]** that JIT2 handles code that QEMU generates and rewrites; if it does not, record that.
2. Run the same programs on a real x86-64 Linux machine.
3. Dump the 7-Zip instruction histogram (4.2).

**Done when:** a table holds native time, qemu-in-guest time and an opcode list.

### M1: tiny static program, outside the kernel

**Scope**

- Loader for a static, non-PIE ELF64: check `EM_X86_64`, copy `PT_LOAD` segments, zero BSS, build a stack.
- Guest address space is a flat window of one wasm memory: `linear = guest_address - guest_base + window_start`, with a bounds check.
- Decoder, interpreter and JIT. `write` and `exit` handled by the page.
- A switch that routes memory access through a JIT2-style TLB lookup, so the first speed number also shows the real memory cost.

**Instructions (about 15):** `mov`, `lea`, `add`, `sub`, `and`, `xor`, `inc`, `dec`, `cmp`, `test`, `jcc`, `jmp`, `call`/`ret`, `push`/`pop`, `syscall`.

**Syscalls:** `write` (1), `exit` (60). Arguments are in `rdi, rsi, rdx, r10, r8, r9`; the number is in `rax`; `syscall` overwrites `rcx` and `r11`.

**Tests**

- Sum 1..10^9 and print it: the result must be 500000000500000000.
- A variant with the sum kept in memory, so loads and stores are exercised.
- A variant with a called function in the loop.
- Each under interpreter and JIT, with identical final registers and defined flags.

**Done when:** all three print the native result on an iPhone in Safari, and a report gives MIPS for interpreter, JIT with flat memory, JIT with TLB, and M0's qemu path.

### M2: static 7-Zip

**Scope:** still outside the kernel. In-memory file system in the page. Run single-threaded (`-mmt1`) first.

**Instructions:** the integer set and SSE2 subset of 4.2, `rep movs/stos`, `lock` forms, `cpuid`, `rdtsc`.

**Loader additions:** initial stack with `argc`, `argv`, `envp` and the auxiliary vector (`AT_PHDR`, `AT_PHENT`, `AT_PHNUM`, `AT_PAGESZ`, `AT_ENTRY`, `AT_HWCAP`, `AT_RANDOM`), `rsp` 16-byte aligned at entry. No vDSO.

**Syscalls (starting list; let an "unknown syscall" log drive the rest):** `read`, `write`, `openat`/`open`, `close`, `stat`/`fstat`/`lstat`/`newfstatat`, `lseek`, `mmap`, `mprotect`, `munmap`, `brk`, `mremap`, `rt_sigaction`, `rt_sigprocmask`, `ioctl` (terminal queries), `readlink`, `uname`, `arch_prctl`, `set_tid_address`, `set_robust_list`, `rseq` (may return `-ENOSYS`), `prlimit64`, `getrandom`, `futex`, `clock_gettime`, `gettimeofday`, `times`, `sysinfo`, `sched_getaffinity`, `getdents64`, `mkdir`, `unlink`, `rename`, `utimensat`, `exit_group`.

**Tests, in this order**

1. `7zzs i` prints the same text as native.
2. Compress a small file, extract it, compare CRC-32 and bytes.
3. Native-made archives extract correctly in the JIT, and the reverse.
4. `7zzs b -mmt1`.
5. Then threads (4.4) and `7zzs b` with 2 and 4 threads.

**Done when:** tests 1–3 pass on device; the benchmark rating is reported against native; and it is at least **3x** M0's qemu-in-guest rating [E: a gate, to adjust after M0].

### M3: x86 programs inside our Linux

**Scope**

- Kernel ELF loader accepts x86-64 and tags the task's ISA.
- The CPU chooses the front end per task. Page walk, scheduler and task switching are unchanged.
- A syscall translation layer (4.6) in the kernel.
- x86-64 signal frames, `clone`, `execve` across both ISAs.
- Code-page write tracking keyed by physical page (4.5).

**Tests:** static x86-64 BusyBox shell scripts; `fork`/`execve` mixing ARM and x86; `SIGSEGV`, `SIGFPE`, `SIGINT` handlers; a pthread mutex stress test; a program that writes code and runs it; then dynamic musl x86-64 programs with an x86 root directory.

**Done when:** from the Alpine prompt, `./7zzs b` runs like any command, the BusyBox test set matches native output, and ARM benchmarks are within 2% of the pre-change build.

### M4: wrapped libraries

See 4.7. Intrinsics first, then a few self-contained libraries. **Done when:** for each wrapped function, a test compares results with the emulated version, and at least one real program is measurably faster.

---

## 4. Design decisions

### 4.1 Architecture: how the front end plugs in

| Option | ARM speed cost [E] | x86 quality | Work and risk |
|---|---|---|---|
| A. x86 decoder emits JIT2's existing internal ops | Low to medium: ops and flag model must widen for x86 (partial registers, more flag kinds, memory operands), which touches the ARM hot path | Poor to fair: one x86 instruction becomes several ARM-shaped ones, and lazy-flag information is lost | Small start, grows awkward |
| B. New shared IR for both guests | Compile time may rise 10–30%; run speed could move either way | Best long term | Largest; rewrites a working, fuzzed ARM path |
| **C. Separate front end and lowering over shared back-end services** | **About zero** (ARM code path untouched) | Good: x86-specific analysis where it matters | Medium; some duplication |

**Recommendation: C.** Define a narrow interface the x86 lowering calls: *emit guest load/store*, *emit helper call*, *emit region exit (constant or computed target)*, *register code page*, *get or put guest register*. If JIT2 does not have this boundary, extract it first and prove with the ARM fuzzer that output is unchanged.

Inside the x86 front end, do use a small per-block list of micro-operations (decode → list → flag liveness → emit). QEMU's design (many front ends, one IR, one back end) [D, S22] and FEX's SSA IR [D, S19] show the value of an IR, but both optimise a native back end. Here WebKit's compiler already does register allocation and most optimisation, so the pass we need is mainly flag removal.

**Keep the guest's registers in wasm locals** within a region: 16 `i64` for GPRs, 16 `v128` for XMM. Load only registers the region uses; at every exit, fault path and helper call that can observe state, write back the dirty ones. InkSoC did this [D, S7, S8].

**What to keep from InkSoC** [D, S7]: locals for registers, fused `cmp`+`jcc`, a self-loop as a wasm `loop`, inline software TLB, interpreter fallback, write-back of registers and lazy flags before a fault leaves a block [D, S8]. **What was Windows-specific:** PE loading, the NT system call layer, Wine's Unix side, exception dispatch, and its own page table and scheduler. Linux and unkernel replace all of these. An earlier x86 JIT in InkShell also found that importing the function table into every block module for tail calls inflated memory badly in V8; returning the next function index to a loop fixed it [M, S6].

### 4.2 Decoder

**Order of bytes**

```
[legacy prefixes] [REX] [opcode: 1 byte | 0F xx | 0F 38 xx | 0F 3A xx] [ModRM] [SIB] [disp] [imm]
```

**Rules that cause bugs**

- Legacy prefixes: `F0` lock, `F2`/`F3` repeat or opcode selector, `66` operand size or selector, `67` 32-bit address, `26 2E 36 3E` ignored in 64-bit mode, `64`/`65` FS/GS base.
- REX (`40`–`4F`) counts only if it is **immediately** before the opcode. W = 64-bit, R/X/B extend reg, index, base.
- For SSE opcodes, `66`/`F2`/`F3` select a different instruction. `F2`/`F3` win over `66`.
- ModRM `rm=100` (memory forms) means a SIB byte follows. This applies to `r12` too.
- `mod=00, rm=101` is **RIP-relative**: target = address of the **next** instruction (after any immediate) + disp32. It applies with REX.B set too, so `[r13]` is encoded with a zero disp8.
- SIB `index=100` with REX.X=0 means no index; with REX.X=1 it is `r12`. SIB `base=101` with `mod=00` means disp32 and no base.
- Without REX, 8-bit register codes 4–7 are `ah ch dh bh`. With any REX they are `spl bpl sil dil`.
- Most 64-bit immediates are 32 bits sign-extended. Only `B8+r` with REX.W carries 8 bytes.
- `push`, `pop` and near branches are 64-bit by default.
- `lea` never adds a segment base.
- Instructions are at most 15 bytes and may cross a page. Fetch the second page only if needed, so a fault is raised only when real.

**Make decoding table-driven** and generate the table and test stubs from one description, as v86 does [D, S11].

**Set (a), tiny program:** the M1 list.

**Set (b), 7-Zip (predicted [E]; measure before coding)**

- *Integer:* all ALU forms including `adc`/`sbb`, `neg`, `not`; shifts and rotates, `shld`/`shrd`; `mul`, `imul`, `div`, `idiv`; `movzx`, `movsx`, `movsxd`, `cbw/cwde/cdqe`, `cwd/cdq/cqo`; `cmovcc`, `setcc`; `bt/bts/btr/btc`, `bsf`, `bsr`, `bswap`; `xchg`, `xadd`, `cmpxchg`; `pushf/popf`, `leave`, `cld`; `rep movs/stos`, `repe/repne cmps/scas`; `nop` (including multi-byte `0F 1F`), `endbr64`, `pause`, `mfence`, `cpuid`, `rdtsc`, `syscall`.
- *SSE/SSE2 moves:* `movd/movq`, `movdqa/movdqu`, `movaps/movups`, `movss/movsd`, `movlps/movhps`, `movhlps/movlhps`.
- *SSE2 integer:* `pxor/por/pand/pandn`, `padd*`, `psub*`, `psubus*`, `pcmpeq*`, `pcmpgt*`, `pmovmskb`, `punpck*`, `pack*`, `pshufd/pshuflw/pshufhw`, immediate shifts, `psrldq/pslldq`, `pmuludq`, `pmullw`, `pminub/pmaxub`.
- *Scalar float* (progress and timing arithmetic): `cvtsi2sd`, `cvttsd2si`, `addsd`, `subsd`, `mulsd`, `divsd`, `comisd/ucomisd`.

7-Zip ships hand-written x86 assembly for LZMA decoding, match finding, CRC-32, CRC-64, sorting, AES and SHA [D, S13]. The LZMA decoder and match finder kernels are integer code, so **the hot path is mostly scalar** [E]. AES and SHA kernels need CPU features we do not advertise, so the C fallbacks should run [E].

**How to measure:** disassemble `7zzs` for the static list, then trace a native run of `i`, `a`, `x` and `b` (with a CPUID-masking emulator so it takes our code paths) to get the *executed* list. A static list includes code that never runs.

**CPUID:** advertise FPU, TSC, CX8, CMOV, MMX, FXSR, SSE, SSE2, SYSCALL, NX, long mode. Hide SSE3 and later, AVX, BMI, CX16, AES, SHA, PCLMUL. These programs then choose baseline code.

**x87:** a baseline x86-64 program uses it mainly for `long double`. Do not build it for M2 unless the trace shows it. If needed later, exact 80-bit behaviour is a separate soft-float library (InkSoC had one [D, S7]).

### 4.3 Flags

**State:** `(kind, width, a, b, result)` plus an optional materialised value, kept in locals and stored to the CPU structure at exits. `kind` says how to compute each flag (add, adc, sub, sbb, logic, inc, dec, shl, shr, sar, mul, explicit).

**Two passes per block**

1. Walk backwards: for each flag-writing instruction, note which of CF, PF, AF, ZF, SF, OF can be read before being overwritten.
2. Walk forwards: emit nothing for dead flags; fuse a writer with an adjacent reader (`cmp a,b; jl` → one signed compare).

At a region exit assume **all flags live** unless the successor is in the same region and was analysed. box64 exposes settings for how far it trusts that `call`/`ret` do not need flags [D, S17]. Start strict.

**Readers**

| Condition or instruction | Reads |
|---|---|
| O/NO; B/AE; E/NE; BE/A | OF; CF; ZF; CF, ZF |
| S/NS; P/NP; L/GE; LE/G | SF; PF; SF, OF; ZF, SF, OF |
| `adc`, `sbb`, `rcl`, `rcr`, `cmc` | CF |
| `lahf` / `pushf`, signal delivery, exceptions | five status flags / everything |
| string instructions | DF |

**Partial and conditional writers**

- `inc`/`dec` keep CF.
- Shift and rotate counts are masked to 5 bits (6 for 64-bit). **A masked count of 0 changes no flag**; with `cl` this is only known at run time.
- Rotates change only CF and OF. OF after shifts and rotates is defined only for count 1.
- `mul`/`imul` define CF and OF; `div` defines none; `bt*` define CF and leave ZF alone; logic ops clear CF and OF.
- `comisd/ucomisd` set ZF, PF, CF and clear OF, SF, AF. PF means "unordered" and compilers branch on it.
- `repe cmps` with `rcx=0` leaves flags unchanged.

PF is the parity of the low 8 bits; compute it only when read (`i32.popcnt`). Rosetta 2 uses an unused-flags pass, and relies on a private Apple CPU feature for cheap PF and AF [D, S23]; wasm cannot reach that. box64's release notes record repeated fixes to flag propagation and shift/rotate flags [D, S18], so test this area hardest.

### 4.4 Memory and ordering

**Address translation**

- M1/M2: flat window with a bounds check.
- M3: the kernel's page tables through the same inline software TLB JIT2 uses. x86 pages are 4 KiB.

A TLB entry should answer in one compare: page matches, access allowed, and (for stores) page holds no translated code. v86 keeps a similar table with read-only and has-code bits and sends everything else to a slow path [D, S11]. x86 allows unaligned access anywhere, so the fast path must also reject accesses that cross a page and let the slow path split them. A 16-byte store that faults on its second page must not have written its first.

**Cheap wins [E]:** treat `rsp`-relative accesses as a candidate for a cached translation of the current stack page; reuse one translation for several accesses through the same unchanged base register in a block. Both must be invalidated by any helper call or syscall.

This matters most: JIT2 measures load/store at **6.4x** native and byte loops at 7.8x, against 1.2x for ALU loops [M, S2].

**memory64:** stay on 32-bit linear memory. Guest addresses are 64-bit and are translated anyway.

**Ordering (TSO).** x86 keeps loads in order with loads and stores with stores; ARM does not by default. Wasm plain accesses promise no ordering between threads; wasm atomics are sequentially consistent and **trap when unaligned** [D, S27].

| Option | Cost | Use |
|---|---|---|
| One thread | none | default |
| Pin all threads of a multithreaded x86 process to one CPU | loses parallelism | M2 and first M3 |
| Fences or atomics on non-stack accesses once a second thread exists, then retranslate | large [E: 1.5–3x on memory-heavy code] | per-program option |
| Ignore ordering | none, rare silent corruption | never by default |

Rosetta 2 gets TSO from a hardware mode [D, S28]; we have none. FEX and box64 treat ordering as a costly, tunable setting [D, S17, S20].

**Locked instructions:** aligned `lock` operations and `xchg` with memory (locked even without the prefix) map to wasm atomic read-modify-write. Unaligned ones take a global lock in the slow path; other paths that may race with them must respect it. **[V]** how the SMP kernel's shared memory exposes this to kwemu. Do not advertise `cmpxchg16b`: wasm has no 128-bit compare-exchange.

### 4.5 Blocks, regions, cache

**What the measurements say**

- Real programs take 110–168 jumps per 1,000 instructions, almost none of them self-loops, and code spread over many modules made the same instructions cost up to 25x more [M, S3a].
- Jumps to another module were 37–86 per 1,000 instructions, about 20–50% of run time [M, S4].
- Choosing region members from sampled jump edges cut this sharply (gzip 86 → 6–14) [M, S5, S5a].

**So:** use regions from day one, with the same former, slot table and edge sampling as JIT2. Do not choose a different x86 region size without measuring. v86 compiles a hot page plus directly reachable pages into one function with a `br_table`, and reports that large ones make memory use blow up, so it keeps the limit low [D, S11]; it also notes that modules have memory overhead, limiting them to a few thousand.

**Block rules:** end at any branch, `syscall`, `cpuid`, or instruction the JIT does not translate; cap length; key by (ISA, physical page, offset, mode). Jumping into the middle of an x86 instruction is legal and simply makes another block.

**Hot threshold:** start with JIT2's value, then tune. Count block entries and loop back-edges. unkernel notes that code run only a few times stays on the interpreter [D, S9], which is right: WebKit compiles each module again, and that is not free.

**Control transfers without tail calls:** the region function returns the next slot index (or "miss") to a small dispatch loop. Tail calls crashed an iPad tab and are off on iOS by default, with an opt-in rule for Safari 27.3 and later [M/D, S10, S10a]. Make them an optimisation only. `ret` should check a small shadow stack or an inline cache before the general lookup.

**Self-modifying code.** x86 programs need no cache-flush instruction after writing code. ARM programs do. **[V]** which of these JIT2 relies on; for x86 you must track writes:

- Mark physical pages that hold translated code; stores to them take the slow path.
- On a write, drop all regions touching that page. A store into the *currently running* region must exit after the store.
- Also invalidate on kernel writes into the page (`read` into a buffer), `munmap`, `mprotect` and page reuse.
- A page both written and executed often should fall back to interpretation for a while (box64 calls this a hot page [D, S17]).

**Keeping translations between sessions:** store the generated wasm **bytes** in OPFS, keyed by engine version, guest page content hash and configuration; recompile on load. Do not count on storing compiled `WebAssembly.Module` objects. InkShell already has a compiled program cache [D, S14], and box64 has an on-disk dynarec cache [D, S17]. Do this after M3, and only if profiling shows translation (ours, not WebKit's) is a real cost [E].

**WebKit tiers:** code starts in an interpreter and moves to the BBQ and OMG compilers; WebKit is still changing the tier-up rules (Technology Preview 259) [D, S15]. So benchmark on device, after warm-up, and record the Safari version.

### 4.6 Syscalls on an ARM64 kernel

Translate in the kernel, at the point where kwemu returns for a syscall. Use an explicit table; an unknown number logs once and returns `-ENOSYS`.

**Numbers differ completely** (arm64 uses the generic table):

| Call | x86-64 | arm64 | Call | x86-64 | arm64 |
|---|---|---|---|---|---|
| read | 0 | 63 | mmap | 9 | 222 |
| write | 1 | 64 | mprotect | 10 | 226 |
| close | 3 | 57 | brk | 12 | 214 |
| fstat | 5 | 80 | rt_sigaction | 13 | 134 |
| lseek | 8 | 62 | ioctl | 16 | 29 |
| clone | 56 | 220 | futex | 202 | 98 |
| execve | 59 | 221 | exit_group | 231 | 94 |
| exit | 60 | 93 | openat | 257 | 56 |

**Legacy calls with no arm64 number** must be rewritten: `open`→`openat`, `stat`/`lstat`→`newfstatat`, `poll`→`ppoll`, `access`→`faccessat`, `pipe`→`pipe2`, `dup2`→`dup3` (but equal descriptors must succeed), `fork`/`vfork`→`clone`, `mkdir`, `rmdir`, `unlink`, `rename`, `link`, `symlink`, `readlink`, `chmod`, `chown` → their `*at` forms. `arch_prctl` has no equivalent: set or get the task's FS or GS base.

**Layout and value differences**

- `struct stat`: 144 bytes on x86-64, 128 on arm64, fields reordered. Convert.
- `open` flags: `O_DIRECT`, `O_LARGEFILE`, `O_DIRECTORY`, `O_NOFOLLOW` have different bit values. Translate in both directions, including `fcntl`.
- `epoll_event`: packed, 12 bytes on x86-64; 16 elsewhere [D, S21].
- `clone` argument order: x86-64 passes `child_tid` before `tls`; arm64 the reverse.
- `uname` must say `x86_64` to x86 tasks.

**`brk`/`mmap`:** the kernel does these. Keep its page size and address limit, and check `MAP_FIXED` requests.

**Signals:** build the x86-64 `ucontext`, `siginfo` and FP state on the guest stack; honour `SA_RESTORER`, `sigaltstack` and the 128-byte red zone below `rsp`; implement `rt_sigreturn`. Deliver at instruction boundaries with registers and flags materialised. A fault inside a region must report the exact guest `rip`, so keep a map from each faultable access to its instruction, or write `rip` in the slow path. Compiled loops need a periodic check so signals and preemption get in.

**Threads:** `clone` with `CLONE_SETTLS` sets FS base; `set_tid_address` and futex wake on exit work as in the kernel.

**vDSO:** do not provide one at first; C libraries fall back to syscalls, which are cheap here (about 170 ns for `getppid` under Node) [M, S9].

**Smallest sets:** M1 is `write` and `exit`. 7-Zip is the list under M2.

### 4.7 Wrapped libraries

box64 runs x86 programs that call native ARM libraries through per-function wrappers: a signature says how to move arguments from emulated registers and stack to the native call, and callbacks and structures need extra hand-written work [D, S29, S30]. FEX calls the same idea thunks [D, S19].

**Our situation is different.** box64 is itself a native process that can load host libraries. Our emulator is inside the kernel, so "native ARM64" means JIT2-compiled ARM code **in the same guest process**: that needs an ARM loader, a second C library, and agreement about heap, TLS, `errno` and signals. Wrapping libc this way is a long road [E].

**Recommended order**

1. **Engine intrinsics** for hot pure functions: `memcpy`, `memmove`, `memset`, `memcmp`, `strlen`. No ABI bridge. In a static program they need pattern or symbol detection; `rep movs/stos` gets this for free.
2. **Graphics through devices, not wrappers.** unkernel already forwards guest GL to WebGL2 and Vulkan to WebGPU through guest drivers [D, S9]. Install x86-64 builds of those drivers in the x86 root. Their CPU cost is emulated, but no ABI bridge is needed.
3. **Self-contained compute libraries** (zlib, zstd, codecs, crypto): an x86 stub library containing a reserved instruction the engine recognises, plus an ARM64 helper.
4. **libc, SDL:** only with evidence from a profile.

Wrapping pays when time inside the function is large compared with the cost of crossing, and not for tiny, frequent calls or callback-heavy APIs. The boundary needs: System V x86-64 → AAPCS64 argument mapping (including FP registers, variadics and struct returns), struct layout conversion, callbacks via generated x86 stubs that re-enter the x86 CPU, and unwinding rules. Alpine uses musl; do not expect glibc-oriented wrapper tables to fit.

### 4.8 Testing

**Layers**

1. **Single instruction:** random encodings and operand values with edge bias; run natively on x86-64 through a small harness that loads and saves all state; compare registers, XMM, memory and *defined* flags.
2. **Random blocks:** interpreter against JIT. InkShell's ARM fuzzer ran 33 million programs and caught planted bugs [M, S31]. Copy that method, including the planted bugs.
3. **Lock-step:** trace a native run at block boundaries and compare. Mask undefined flags. Fix `rdtsc`, `cpuid`, `AT_RANDOM`, addresses and time.
4. **Whole programs:** output, exit code and file hashes.

Run every layer with regions on and off, flag removal on and off, and on WebKit as well as Node. box64 has a mode that runs the interpreter beside the dynarec and reports differences [D, S17]; build the same switch early.

Test cases are listed in section 5.2.

### 4.9 Known pitfalls

See section 5.1.

### 4.10 Speed estimate

**Measured today, ARM64 guest** [M]

| What | Value |
|---|---|
| JIT2 against native ARM64: ALU / unpredictable branch / load-store / call-return / indirect call | 1.2x / 1.9x / 6.4x / 7.3x / 5.5x [S2] |
| Real programs before the jump work | 18–50x [S3a] |
| After the jump work, geometric mean against app 533 | 0.70–0.81 of the time [S5a] |
| Interpreter against JIT on class tests | 13–20x slower [S2] |

**x86-64 direct, against native x86-64 on a comparable core [E]**

| Workload | Range |
|---|---|
| Tight integer loop in registers | 1.5–3x |
| Memory-heavy loops (LZMA, match finding) | 4–10x |
| Typical real programs, including `7zzs b` | 6–20x |
| Branch and indirect-call heavy (interpreters, shells) | 15–40x |
| Scalar SSE float | 3–8x |
| Threads with full TSO | add 1.5–3x on memory-heavy code |

Reasoning: x86 pays the same translation and jump costs as ARM. It pays somewhat more for flags and partial registers, and more memory accesses per instruction because it has fewer registers. 7-Zip's long, loop-based kernels should do better than shells.

**Against x86 → ARM → wasm [E]:** expect the direct path to be **3–10x faster**. A user-mode translator emits several ARM instructions per x86 one, each then pays our ARM → wasm cost, and its generated code makes our JIT compile and invalidate a second time. M0 replaces this estimate with a measurement.

---

## 5. Pitfalls and test cases

### 5.1 Pitfalls, with prevention

| Pitfall | Source | Prevent by |
|---|---|---|
| Many modules and jumps between them dominate run time | [S3a, S4] | Regions and sampled edges from the start; report jumps per 1,000 instructions |
| Very large `br_table` functions blow up memory | [S11] | Cap region size |
| Too many modules | [S11] | Bounded slot table with eviction; count live modules |
| A hot module evicted because internal entries did not count | fixed in JIT2 [S32] | Define the recency clock precisely; test with more hot regions than slots |
| Tail calls crash iOS tabs | [S10] | Never require them |
| Table import per block module inflates memory in V8 | [S6] | Return the next index to a loop |
| Fault leaves a block with stale registers or flags | [S8] | One write-back path shared by every exit |
| Vector access across a page end falls to the interpreter every time | fixed in JIT2 [S32] | Split in the slow path, stay compiled |
| Flag bugs around shifts, rotates, bit scans | [S18] | Fuzz each with count 0, 1, width-1, width |
| Trusting that `call`/`ret` never need flags | [S17] | Start with flags live at exits |
| Missed self-modifying code | [S11, S17] | Physical-page write tracking, including kernel writes |
| 32-bit struct and packed-struct mismatches | [S21] | Layout assertions per converted struct |
| Code compiled before profiling had enough samples, so tests missed the new path | [S5] | Force low and high thresholds in fuzzing |

**Traps specific to WebAssembly [D/E]**

- `memory.copy` behaves like `memmove`. Forward `rep movs` with overlap must **repeat** the pattern. Use bulk copy only when ranges cannot overlap that way, both are within checked pages, and DF=0; update `rsi/rdi/rcx` so a fault can resume.
- `div_s` traps on `MIN / -1` and on zero; x86 raises `SIGFPE`. Check first. `rem_s` of `MIN, -1` returns 0 silently, where x86 faults.
- No 64×64→128 multiply or 128/64 divide: write helpers.
- Wasm shift counts wrap; SSE shift counts at or above the width give zero (or all sign bits).
- `trunc_sat` gives 0 or a clamped value; `cvttsd2si` gives `0x80000000` (or `0x8000000000000000`) for NaN and overflow.
- x86 `min`/`max` return the second operand on NaN or two zeros. With destination `d` and source `s`, use `pmin(s, d)` and `pmax(s, d)`, not `f64.min/max`.
- NaN bit patterns are not guaranteed; x86's default NaN has the sign bit set.
- MXCSR rounding modes and flush-to-zero have no wasm equivalent: detect changes and interpret.

**Other x86 traps [D]**

- `F3 0F BC` is `tzcnt` with BMI1 and plain `bsf` without. Compilers emit it on purpose, so execute it as `bsf` when BMI1 is hidden.
- A 32-bit `cmov` clears the upper half even when the condition is false.
- `xor eax,eax` is extremely common: special-case it.
- `push rsp` pushes the old value.

### 5.2 Test cases

| # | Code | Expect |
|---|---|---|
| 1 | `rax=-1; mov eax,1` | `rax=1` |
| 2 | `rax=0x1122334455667788; mov ah,0` | `0x1122334455660088` |
| 3 | `eax=0x80000000; movsxd rbx,eax` | `rbx=0xFFFFFFFF80000000` |
| 4 | `movsx eax, byte 0x80` | `rax=0x00000000FFFFFF80` |
| 5 | `al=0x7F; add al,1` | OF=1 SF=1 ZF=0 CF=0 AF=1 PF=0 |
| 6 | `stc; mov eax,-1; inc eax` | ZF=1, CF=1 |
| 7 | `cmp 1,2; mov cl,32; shl eax,cl` | `eax` and flags unchanged; record native upper half |
| 8 | `eax=0x40000000; ecx=4; imul eax,ecx` | `eax=0`, CF=OF=1 |
| 9 | `edx:eax` = sign-extended INT_MIN; `idiv` by -1 | `SIGFPE` |
| 10 | `div` with high half ≥ divisor | `SIGFPE` |
| 11 | `mul` of two `2^64-1` | `rdx=0xFFFFFFFFFFFFFFFE`, `rax=1` |
| 12 | `rep movsb`, `rdi=rsi+1`, `rcx=16` | first byte repeated |
| 13 | `rep movsq` with DF=1; `rep stos` with `rcx=0` | native result; no write |
| 14 | `repe cmpsb` with `rcx=0` after a `cmp` | flags unchanged |
| 15 | `movsd xmm0,[mem]` vs `movsd xmm0,xmm1` | load clears upper half; register move keeps it |
| 16 | `cvttsd2si` of NaN, 1e30 | integer indefinite value |
| 17 | `ucomisd` with NaN then `jp`, `je`, `jb` | all taken |
| 18 | RIP-relative store with an immediate | address counts from the end of the instruction |
| 19 | `[r12]`, `[r13]`, `[rsp+r12*8]` | correct effective address |
| 20 | Store across a page boundary into a read-only page | fault, first page unchanged |
| 21 | Loop that patches its own next instruction | new instruction runs |
| 22 | Two threads: message passing through plain stores | no stale data in 10^7 rounds |

---

## 6. Sources

**InkShell, InkSoC, unkernel** (under https://github.com/InkDOSHub unless noted)

- S2: cost per instruction class, InkShell/pull/758
- S3: region design, InkShell/pull/805 · S3a: jump cost, InkShell/pull/793
- S4: jumps counted, InkShell/pull/803
- S5: learned jumps trial, InkShell/pull/882 · S5a: app 535, InkShell/pull/896
- S6: earlier x86 JIT and tail calls, InkShell/pull/66
- S7: InkSoC README, https://github.com/InkDOSHub/InkSoC · S8: InkSoC/pull/27
- S9: https://github.com/pithings/unkernel (README.md)
- S10: tail calls on iOS, InkShell/pull/813 · S10a: InkShell/pull/805
- S14: InkShell/releases/tag/v1.0.0-beta.1
- S31: InkShell/pull/800 · S32: InkShell/pull/802

**Prior art**

- S11: https://github.com/copy/v86/blob/master/docs/how-it-works.md
- S13: 7-Zip source file list, https://fossies.org/windows/misc/7z2600-src.7z/index_o.html · binaries: https://www.7-zip.org/download.html
- S17: https://raw.githubusercontent.com/ptitSeb/box64/main/docs/USAGE.md
- S18: https://github.com/ptitSeb/box64/blob/main/docs/CHANGELOG.md and https://github.com/ptitSeb/box64/releases/tag/v0.4.4
- S19: https://github.com/FEX-Emu/FEX/blob/main/FEXCore/docs/IR.md
- S20: https://github.com/FEX-Emu/FEX/releases/tag/FEX-2405
- S21: https://wiki.fex-emu.com/index.php/Development:32Bit_Syscall_Woes
- S22: https://www.qemu.org/docs/master/devel/tcg.html (cited from established knowledge)
- S23: Rosetta 2 write-up, https://dougallj.wordpress.com/2022/11/09/why-is-rosetta-2-fast/ (read through the excerpt at https://mjtsai.com/blog/2022/11/29/why-rosetta-2-is-fast)
- S28: https://en.wikipedia.org/wiki/Rosetta_2
- S29: https://box86.org/2021/08/a-deep-dive-into-library-wrapping/
- S30: https://github.com/ptitSeb/box64/pull/4940
- Blink, a small user-mode x86-64 Linux emulator with a JIT (about 600 instructions and 180 syscalls at version 1.0): https://github.com/jart/blink/releases

**Specifications and platform**

- S15: https://webkit.org/blog/18688/release-notes-for-safari-technology-preview-259/
- S16: https://webkit.org/blog/18661/webkit-features-for-safari-27-3/
- S24: https://www.intel.com/sdm
- S25: https://www.amd.com/en/search/documentation/hub.html
- S26: System V AMD64 ABI and the Linux kernel's syscall tables and UAPI headers
- S27: https://webassembly.github.io/spec/
