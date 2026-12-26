# JIT-COST: where the engine's CPU time goes, per instruction class (item JIT-BRIEF, 21/12)

Measurement only. `tests/jit-cost.mjs` + `tests/jit-cost/bench.c` (workflow `jit-cost.yml`, run 50791612781, 21/12):
the same C, built three ways, each bench doubling its count until one run takes at least 0.4 s.

- **guest JIT**: aarch64 static binary in the page's Linux (unkernel 0.3.0-261211-8c60aa6, CI Chromium, 1 vCPU)
- **?ukjit=0**: the same, with the engine's JIT off (interpreter)
- **wasm**: wasm32 build run as plain WebAssembly by the same page (the catalog's model)
- **native arm64**: the aarch64 binary on GitHub's ubuntu-24.04-arm runner; native x86-64 on the x86 runner for reference

ns per iteration (smaller is better):

| class | native x86-64 | native arm64 | wasm | guest JIT | ?ukjit=0 | JIT / arm64 | JIT / wasm |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ALU loop (mul, add, xor, shift) | 0.86 | 1.18 | 1.09 | 1.41 | 18 | 1.2x | 1.3x |
| load/store (16K u32 array) | 0.60 | 0.75 | 0.74 | 4.79 | 34 | 6.4x | 6.5x |
| byte loop (volatile ldrb compare, musl-memcmp-like) | 0.21 | 0.52 | 0.32 | 4.07 | 22 | 7.8x | 12.7x |
| atomic add (ldaxr/stlxr loop) | 2.03 | 4.72 | 0.04 * | 8.14 | 92 | 1.7x | - |
| atomic load (ldar) | 0.14 | 0.29 | 0.27 | 2.57 | 37 | 8.7x | 9.4x |
| call/return (BL/RET) | 1.37 | 0.89 | 0.82 | 6.56 | 41 | 7.3x | 8.0x |
| indirect call (BLR through a table) | 6.16 | 1.77 | 1.20 | 9.72 | 66 | 5.5x | 8.1x |
| unpredictable branch | 1.09 | 0.70 | 1.20 | 1.30 | 27 | 1.9x | 1.1x |

\* wasm32 without the threads feature has no atomic instructions: the compiler made it a plain add. Not comparable.

## What it says

1. **Register arithmetic and branches are near native** (1.2-1.9x): the JIT's code for them is good.
2. **Memory access costs 6-9x** (load/store, byte loads, ldar): each guest load/store goes through the engine's software
   TLB check. Loops of loads and stores (memcmp, memcpy fallbacks, interpreters, emulators) pay it on every access.
3. **Calls and returns cost 5-7x**: BL/RET/BLR end a compiled block; the jump to the next block (a "transfer") costs
   about 190 host instructions on upstream's x64 numbers (`.agents/kwemu.md`, Numbers).
4. **The interpreter is 13-20x slower than the JIT**: keep the JIT on.
5. **Corrected 22/12 (JIT-SPLIT, below):** these ratios do not add up to the 20-50x of real programs, and the kernel is
   not the rest: a shell loop, gzip and python3 spend almost no time in it. Each bench is a tiny loop in one compiled module.
   Real programs jump between modules all the time, and that is not in this table.

## JIT-SPLIT: why real programs are 18-50x slower when no class is over 9x (22/12)

**The jump shares in parts 3 and 4 are superseded by the count in JIT-HOPS below** (20-50%, not 70-85%).

RAW-SET (#791) measured 18-52x on unmodified programs. The class table above cannot give that. The manager objected to the JIT2 plan for this reason, and the objection holds.

**Method.** The engine's own Node CLI (Node 24, x86-64, 2.8 GHz) with the `vendor/unkernel-jit2` bundle; the same Alpine packages, the same gzip input (same output checksum as RAW-SET) and the same python3 script. Guest instructions come from the engine's instruction samples, native and guest seconds from RAW-SET (job 157280323398, Chromium, arm64). Host time comes from `node --cpu-prof`. The instruction mix comes from a QEMU trace of smaller inputs (`tests/jit-split/mix.py`). One run each. WebKit and the iPhone were not measured.

### 1. Where the time goes

Once warm, 90-96% is inside compiled guest code. Nothing outside it dominates.

| share of the kernel thread, warm part of the run | sh loop | gzip | python3 |
| --- | --- | --- | --- |
| compiled guest code (jumps between modules included) | 90-93% | 93-94% | 92-96% |
| `kw_run` (interpreter and block lookup) | 3-4% | 1-2% | 1-3% |
| decode, compile, V8 | 1-3% | 1-3% | 1-2% |
| other engine and kernel code (TLB misses, faults, system calls) | 0.6-1.2% | 0.7-1.2% | 0.4-0.9% |

- `sys` time is 0.00-0.04 s of 5-95 s in RAW-SET.
- **Warm-up** (compiled code under about 80% of the time) lasts about 5 s in the shell loop and up to 14 s in python3. Whole runs, boot and Node's start included: 80% compiled for 14 s of shell loop, 81% for 41 s of python3. It matters for short commands, not for the 20-50x.

### 2. Cost per guest instruction

| | sh loop | gzip | python3 | class benches |
| --- | --- | --- | --- | --- |
| guest instructions | 19.8 G (scaled from 2.0 G) | 1.48 G | 12.1 G | |
| native, ns per instruction | 0.09 | 0.17 | 0.08 | 0.06 (load/store) - 0.20 (ALU) |
| `?jit2=1`, ns per instruction | 3.7 | 3.2 | 2.0 | 0.3 (ALU) - 0.6 (byte loop) |
| loads + stores per 1000 instructions | 316 | 293 | 374 | |
| taken jumps per 1000 | **168** | **139** | **110** | |
| of them to the same block (a self-loop) | 7 | 16 | 2 | |

A real program's instruction costs 4-15 times what a class bench's does.

### 3. What makes the difference: jumps

`tests/jit-split/shape.py` runs the same five-instruction block, left by a branch that is never or always taken, laid out in random order (ns per instruction, smaller is better; default / `?jit2=1`):

| blocks | never taken | always taken | never taken, with a load | always taken, with a load |
| --- | --- | --- | --- | --- |
| 8 | 0.44 / 0.48 | 1.1 / 0.9 | 0.72 / 0.63 | 1.6 / 1.4 |
| 64 | 0.33 / 0.27 | 5.9 / 2.6 | 0.61 / 0.59 | 4.3 / 3.6 |
| 512 | 0.45 / 0.44 | 11.3 / 11.1 | 0.85 / 0.92 | 14.8 / 17.7 |

- A load adds about 0.3-0.5 ns per instruction here, one load in five. A taken jump adds 0.4 ns when all the code fits one module, and 2-11 ns when it does not: about 2 ns per jump inside a module, 12 to 50 ns between modules.
- At 512 blocks compiled code is hardly faster than the interpreter (9.2 against 10.8 ns).
- Random layout is a worst case: a module holds at most 16 blocks, chosen along both sides of each branch. Real code is kinder. So these are bounds, not a program's cost.

**Estimated split for the programs** (class cost for ALU and memory, the rest per taken jump; a residual, not a direct count):

| | ALU | memory | jumps and what comes with them (register reload, checks, instruction-cache and branch misses) |
| --- | --- | --- | --- |
| sh loop | ~5% | ~10% | ~85%, 18 ns per jump |
| gzip | ~6% | ~10% | ~85%, 19 ns per jump |
| python3 | ~10% | ~20% | ~70%, 13 ns per jump |

gzip is the least certain: 90% of its instructions are in 53 blocks, so few jumps should leave a module, and mispredicted data-dependent branches may be a large part (natively it is also the slowest per instruction).

### 4. What the planned steps can remove at most

| step | sh loop | gzip | python3 | verdict |
| --- | --- | --- | --- | --- |
| 3. loop versioning (self-loops only) | ~1% | a few % | ~0% | **hold**: only for memcpy/memcmp-heavy programs such as GZDoom; measure there first |
| 4. anon fast region (all memory cost gone) | ~10% | ~10% | ~20% | **hold**: 6-10 weeks for that ceiling |
| 5. profile cache | warm-up only | warm-up only | warm-up only | keep, judged by short commands and program start, not by these |
| 6. FPCR per block, ctz, NaN compare | ~0% | ~0% | ~0% (float loop only) | small wins, last |
| 6. fewer polls on forward hops | part of the jump cost | same | same | move up |
| **new: cheaper jumps** | up to ~85% | up to ~85% (uncertain) | up to ~70% | **first** |

Upstream already tried larger regions, registers as parameters and a second module format, and lost cycles to code size (`.agents/kwemu.md`, Rejected designs). So "cheaper jumps" is a direction, not yet a design. The next step is a count, not a patch: per program, jumps that stay in a module, chain to another, or return to `run`, and which rule stopped the region (16 members, page end, bytes, not decoded yet). The stats build (`-Dkwemu-stats`) already has most of these counters.

## JIT-HOPS: the jumps counted (22/12)

JIT-SPLIT estimated by residual that jumps take 70-85% of the time. **The count says less: about 20-50%, and at least a third in gzip.** Warm part only (size 3 minus size 1), median of 3 runs, `tests/jit-split/hops.sh` with the counting engine (`tools/jit2/build.sh stats`, patches 0001-0006) in Node 24.

| per 1000 guest instructions | sh loop | gzip | python3 |
| --- | --- | --- | --- |
| jumps to another module (chained) | **65** | **86** | **37** |
| jumps inside a module | 63 | 28 | 48 |
| back to `run` | 1.1 | 0.05 | ~0 |
| hand-backs | 0.4 | 0.01 | 0.01 |
| recompiles, evictions, TLB fills | 0 | 0 | 0 |

python3 varies between runs (28-38 chained); the other two do not.

**Which module the jump leaves** (sums to the first row):

| | sh loop | gzip | python3 |
| --- | --- | --- | --- |
| a full region (16 members) | 39 | 45 | 31 |
| a self-loop's own module | 16 | **38** | 0.2 |
| a region still open | 8 | 3 | 8 |
| a region closed because the module got too big | 2 | 0 | 0.1 |

A self-loop always has a module of its own, so each exit from one also needs a jump into it. In gzip that makes entering and leaving small loops up to about 76 of the 86 jumps, and most of its "full region" row can be those entries.

**What one jump costs** (`tests/jit-cost.mjs`, run 50978492011, `?jit2=1`, smaller is better; between a small and a large set of modules):

| | 64 blocks | 512 blocks |
| --- | --- | --- |
| Chromium | 9 ns | 17 ns |
| WebKit | 15 ns | 44 ns |

**Correction, same day: do not read the two rows against each other.** They ran on different machines. A second run (51049931550) gave WebKit 9 and 12 ns, and Chromium 9 and 16. So "WebKit pays twice as much" is not shown.

**Without tail calls, the iPhone's and iPad's setting** (`?jittail=0`; each jump goes back through `run`; run 51049931550, both columns on one machine per browser):

| ns per jump, 64 / 512 blocks | with tail calls | without | times dearer |
| --- | --- | --- | --- |
| Chromium | 8.6 / 16 | 19 / 46 | 2.2 / 2.9 |
| WebKit | 9.4 / 12 | 16 / 27 | 1.7 / 2.3 |

The iPhone itself was not measured.

**Share of the time**, programs and jumps timed on the same machine (Node, x86-64, fastest of 5; the range is the 64-block and the 512-block cost, 14 and 41 ns there):

| | ns per instruction | jumps between modules |
| --- | --- | --- |
| sh loop | 5.0 | 18-53% |
| gzip | 3.2 | 36% or more (the 512-block cost would give over 100%, so it does not apply to gzip) |
| python3 | 3.1 | 16-47% |

**gzip and branch misses:** a simulated predictor (gshare, on a QEMU trace) gives 13 mispredicted branches per 1000 instructions, about 3% of the time at 20 cycles each. A simulation of the guest's branches, not a measurement of the host's.

**What this means for a design.** The rest, half or more in the shell and python, is inside the modules. Upstream's attempts at fewer jumps (bigger regions, registers as parameters, per-target links, format v2, regions from recorded edges) lost to more code. The counts point at something they did not try: **which** 16 blocks a region holds. A full region is closed for good, even when its hot exits go to blocks outside it and some of its members are cold, and small loops are never members of a first region. Replacing cold members by hot targets would not add code. Not designed or built yet.

## What upstream already did after our version

Upstream commit b6e533c (#323, 14/12; not in the vendored 8c60aa6): SoftTLB check coalescing and hoisting, structured
regions, a 4-way block table and a transfer cache: the two classes above. Upstream measured -17.8% main-thread cycles
on its work-bench (x64, Node). `tools/jit2/` (item JIT-BUILD) builds it behind `?jit2=1`; the same benches then say how
much of it reaches the browser.

## WebKit (JavaScriptCore), the iPhone's engine family (run 50793409095, 21/12)

The same benches in CI WebKit (Playwright, Linux x86-64: JavaScriptCore, not the iPhone's ARM build) next to a Chromium
rerun. JIT / native arm64, smaller is better:

| class | Chromium | WebKit |
| --- | --- | --- |
| ALU loop | 1.5x | 1.3x |
| load/store | 6.6x | 4.5x |
| byte loop | 7.6x | 6.2x |
| atomic add (ldaxr/stlxr) | 1.7x | 1.0x |
| atomic load (ldar) | 8.9x | 6.0x |
| call/return | 7.5x | 3.8x |
| indirect call | 5.7x | 4.9x |
| unpredictable branch | 1.8x | 1.6x |

JavaScriptCore runs the engine's code faster than V8 in every class here; transfers are not worse (call/return 3.8x vs
7.5x), although upstream turns tail-call chaining off on the iPhone's JSC (`.agents/kwemu.md`, bit 7). The iPhone itself
(ARM JSC) is still to be measured. Order kept: atomics first (ldar 6-9x), then the RET cache.

## Why not a new JIT from scratch (JIT-STUDY, 21/12)

A read of upstream's notes (`.agents/kwemu.md`, `.agents/a64/jit.md`, `.agents/a64/performance.md` at 8c60aa6+) and of
public prior art:

- The memory and call costs come from WebAssembly itself plus the kernel's MMU in wasm, not from kwemu's code: no page
  faults inside wasm (so a software TLB check, about 22 wasm ops per access, 40% of module bytes), no pinned registers
  and no jump into the middle of code (a block transfer is about 190 host instructions, 16-25% of cycles on Perl), and a
  front-end-bound host (every redesign that added code measured slower upstream).
- Prior art in the browser: CheerpX/WebVM reports 2-10x native but runs user mode with no Linux kernel
  (https://labs.leaningtech.com/blog/cx-10); v86 and QEMU's wasm TCG backend also use a software TLB and publish nothing
  faster (https://github.com/copy/v86/blob/master/docs/how-it-works.md). kwemu runs 7-Zip at about 7.4x native.
- Mapping guest addresses 1:1 into wasm memory (no TLB) does not fit a real Linux MMU (shared pages, copy-on-write, fork,
  page protection): it means a CheerpX-style rewrite without the kernel, about 2-3 person-years.
- A new JIT with the same kernel: 18-30 person-months to match kwemu's coverage, ceiling about 1.2-1.5x.
- Patches to kwemu behind `?jit2=1` (1-3 weeks each, 10-30% on memory/call-heavy code): 1. atomics (LDAR/STLR/exclusives)
  get the plain accesses' check clustering and hoisting; 2. a RET prediction cache in the chained exit (a 64-entry
  shadow stack predicts 68-86% of returns upstream); 3. a flat VA-to-offset table instead of the tagged TLB check
  (measure first: upstream's victim TLB way cost 7-15%). Upstream already rejected: guest BL/RET as wasm call/return,
  per-site TLB page caches in self-loops, registers as wasm parameters, a victim TLB way, module format v2.

**Lesson from InkSoC's x86 JIT** (ROADMAP-until-2026-12-14 rows 10 and 40, #26 and #66): chaining ret/call/indirect exits
through an inline cache worked (row 40: exits to the dispatcher on sort 416M to ~0, sort 10.0x to 6.5x native), but calls
(fib) stayed ~26x, because the cost was inside the block (push/pop/ret through memory); regions holding ret with resident
registers gave nothing (row 10). kwemu already chains through a transfer cache (#323), so for JIT2 the RET cache is judged
by call/return in the benches, and the memory side of calls (stack loads/stores, i.e. the TLB check) may matter more.

## Next measures

- The same table for the `?jit2=1` bundle, and on the iPhone (WebKit, where the engine runs without JSPI).
- Per class, the share of real programs' time (GZDoom: 32% spin loop on ldar, 27% memcmp, 18% memcpy; PERF-CPU2).

## ROSETTA-STUDY: which of Rosetta 2's techniques transfer to aarch64 → wasm (21/12)

The owner asked for "Rosetta-level" efficiency. Rosetta 2 runs x86 code at about 1.28x native (Geekbench). Here, "Rosetta level" means ≤1.4x native arm64 in every class.

This is a read-only study with two parts:
- upstream's notes at unkernel 59106a3 (two commits past #323);
- public sources, linked in each part.

"est." marks a figure from an instruction-count model fitted to the benches above. Nothing in this study has been built or measured yet.

### Verdict per class (JIT / native arm64, smaller is better)

| class | today (Chromium / WebKit) | after the ?jit2=1 work below, est. | ≤1.4x in a browser? |
| --- | --- | --- | --- |
| ALU | 1.2x / 1.3x | 1.05-1.1x (poll every N loop passes) | yes |
| unpredictable branch | 1.9x / 1.6x | 1.5-1.8x (`select` for short diamonds) | close: the floor is the browser's own wasm compiler (plain wasm runs this bench at 1.7x) |
| atomic load (ldar) | 8.7x / 6.0x | 1.5-2x (LDAR/STLR join check clustering and hoisting; plain loads on 1 CPU) | yes on 1 CPU; on several CPUs, JSC makes an atomic load a read-modify-write |
| atomic add | 1.7x / 1.0x | same | yes (native exclusives are slow too) |
| load/store, byte loop: streaming loops (memcpy, memcmp, strlen, spin) | 6.4-7.8x / 4.5-6.2x | 1.5-2x (WebKit 1.2-1.6x) with page-chunked loop versioning | only where checks can be amortised per 4 KB page |
| load/store: random access (hash, pointer chasing, dispatch) | 6.4x / 4.5x | 2.7-3x (WebKit 2-2.3x) | no: wasm has no page faults, so a software check of ≥3 host instructions remains |
| call/return across modules, indirect call | 7.3x / 3.8x, 5.5x / 4.9x | 3-6x | no: wasm has no jump into compiled code and no pinned registers |

### Why Rosetta's main techniques don't transfer

Rosetta's speed comes from four things the hardware gives it:
- the MMU (guest memory is host memory);
- the native stack and return predictor;
- TSO;
- flag instructions.

A browser gives none of these, and an AOT cache does not bring them back. Taking the techniques one by one:

1. **Memory without a soft TLB: not as the whole design.**
   - What it would take: a flat 1:1 memory per process.
   - What it costs:
     - Swap is lost; swap is InkShell's main RAM lever.
     - MAP_SHARED and wayland shm are lost.
     - mprotect and PROT_NONE are lost, and with them SIGSEGV behaviour.
     - Memory can never be given back.
     - Fork becomes an eager copy: 0.2-0.4 ms for the shell, 4-8 ms and +40 MB for python3.
   - iOS limits:
     - JSC allows only 3 guard-page wasm memories, inside a 16 GB cage.
     - Multi-memory is only in Safari Technology Preview.
     - Memory64 shipped in Safari 27.3 but pays explicit bounds checks.
     - memory-control is at phase 1, with no engine work. Its `virtual` mode is the only proposal that would remove the TLB.
   - What remains: a partial "fast region" for private anonymous memory (heap and stack). Est. load/store 6.4x → ~3x, for 6-10 person-weeks. The 85-95% hit rate is a guess and has to be measured first.
2. **AOT translation plus a persistent cache: no, but a profile cache fits.**
   - Whole-binary AOT is 40-80x the aarch64 bytes: 10 MB of code becomes 200-800 MB.
   - Safari keeps no compiled wasm between sessions.
   - A hot-block list per file hash fits: 50-200 KB, written once per app version. Est. startup and short commands -15 to -35%.
   - Warm-up is mostly interpreted code (2.4x slower), not compiling, which is 4-4.6% of a run.
3. **Calls and returns: the bench mostly measures hops inside one region, about 15-18 cycles each.** A module transfer costs about 65 cycles.
   - RET cache: real programs -1 to -4%.
   - Wasm tail calls: upstream turns them off on iPhone for speed. **Correction 22/12:** for us there is also a bug: with them on, the iPad's tab died about 2 s into every start (IPAD-JIT, #556, iPadOS 27.2.1). Test them on a phone only without the user's disk. **JITTAIL-IOS (22/12):** the page can now try them on 27.3 or newer and turn them off by itself after a crash; still off by default (`docs/DEVICE-CHECK.md`).
     - Upstream measured on an iPhone: Perl 2-11% faster, the regex test 13% slower.
     - It can be tested without a rebuild by setting the global `KW_JIT_TAIL=1`.
   - Guest BL/RET as wasm call/return loses even with AOT.
     - Every system call, fault, IRQ poll and context switch must unwind the nested wasm frames.
     - A mismatched return costs 200 cycles at depth 8 and 2200 at depth 64.
     - A matched return saves only about 41 cycles.
4. **Registers and flags: already Rosetta-like inside a module.** Registers live in wasm locals and flags are lazy. Upstream's census caps any further register-traffic gain at 1.8-6.7% of host instructions.
5. **TSO and atomics: fine.** Both ARM and wasm have weak memory models, so plain accesses need no fences, and wasm's seq_cst atomics cover acquire/release. ldar is 8.7x only because each LDAR does its own alignment test and full TLB check, outside the clustering and hoisting that plain loads get.

### Order proposed (all behind `?jit2=1`; no default-path change, no disk writes except the profile cache)

| # | step | class it moves (est.) | effort | risk |
| --- | --- | --- | --- | --- |
| 1 | LDAR/STLR in check clusters and hoisting; plain loads on 1 CPU | ldar 8.7x → 1.5-2x; GZDoom's 32% spin loop | 1-2 pw | low |
| 2 | Count accesses by mapping type (anon/heap/stack/file/shared) | gives the real hit rate for step 4 | 1 pw | none |
| 3 | Page-chunked loop versioning (one check per 4 KB, then a check-free inner loop) | streaming memory 6-8x → 1.5-2x; GZDoom's memcmp 27% + memcpy 18% | 3-5 pw | code growth (upstream found extra code costly) |
| 4 | Anon fast region (one range check, stores locked after fork until exec) | random memory 6.4x → ~3x | 6-10 pw | medium |
| 5 | Profile cache | startup -15 to -35% | 2-3 pw | low |
| 6 | Poll every N loop passes; `select` diamonds; `KW_JIT_TAIL=1` test on the iPhone | ALU 1.1x, branch 1.7x, Perl ±10% | 1-2 pw | low |

**Superseded for whole programs by JIT-SPLIT above:** the table and ceiling here hold per class, in one-module loops. For real programs, steps 3 and 4 are on hold and jumps come first.

**Honest ceiling:** with steps 1, 3 and 4, the memory classes go from 6-9x to ~1.5-2x in streaming loops and ~3x in random access. That is 12-18 person-weeks.
- **Can reach Rosetta level:** ALU and atomics (on 1 CPU).
- **Close:** branches.
- **Only for loops whose checks can be amortised:** memory.
- **Not in a browser today:** random memory access, cross-module calls and indirect calls.

The reason is the same in each case: wasm exposes no MMU and no jump into compiled code. This changes only when memory-control's `virtual` mode ships in Safari, and it is at phase 1 today.

The two parts in full follow.

### Part 1: Rosetta-level memory access in an aarch64-to-wasm browser engine: what can replace the soft TLB (research, 21/12)

Read-only study. Baseline from `docs/JIT-COST.md` (JIT / native arm64, smaller is better): load/store 6.4x (WebKit CI 4.5x), byte loop 7.8x (6.2x), ldar 8.7x (6.0x), ALU 1.2x. A plain wasm32 build of the same C runs load/store at **1.0x** native (0.74 vs 0.75 ns), the byte loop at 0.6x and ldar at 0.9x. So the wasm engine itself is not the limit. The limit is the ~22 wasm ops of the TLB check in front of each access.

**Cost model used for every estimate below.** The host is front-end bound (upstream: every redesign that added code measured slower), so time scales with host instructions. The load/store bench loop is about 4 arm64 instructions native at 0.75 ns, and 4.79 ns under the JIT. That is about 25 instruction-equivalents: 4 x 1.2 for the ALU part plus about 10 per access for 2 accesses. V8 and JSC fold the ~22 wasm ops into about 10-12 arm64 instructions: shift, mask, address the TLB entry, load the tag, compare, branch, load the addend, add, wrap, then the access. The wasm bounds check itself is free on 32-bit "fast memory" (signal handler). Ratio ≈ (4.8 + 2·k) / 4, where k is the extra host instructions per access. A ratio of 1.4x needs k ≤ about 0.4 per access, which means **no per-access check at all** on the common path.

#### 1. Flat 1:1 user address space per process in its own wasm Memory

Idea: each process gets its own `WebAssembly.Memory` that holds its user VA 1:1 (wasm32 with a 4 GiB reservation, or memory64). The kernel keeps page tables only for bookkeeping. A guest `ldr` becomes one wasm load whose bounds check comes from guard pages. On a hit this matches the plain-wasm numbers: about **1.0-1.3x** for all three memory classes (ALU-style overhead only).

Problems, one by one:

| Linux need | In a per-process wasm Memory | Cost / verdict |
| --- | --- | --- |
| VA layout | wasm32 holds 4 GiB. Alpine aarch64 uses a 48-bit VA (mmap and stack near 2^47). The kernel must cap TASK_SIZE at 4 GiB, like compat mode. | Breaks programs that reserve big VA ranges: V8/node's pointer cage (4 GiB+), Go arenas. memory64 removes the cap, but V8 caps memory64 at 16 GiB and every access then pays an explicit bounds check: 10% to over 100% slower ([SpiderMonkey](https://spidermonkey.dev/blog/2025/01/15/is-memory64-actually-worth-using.html)) |
| Number of Memories on iPhone | JSC gives at most **3** fast (guard-page) memories on iOS (`maxNumWasmFastMemories = hasCapacityToUseLargeGigacage() ? 8 : 3`, false on IOS_FAMILY) inside a **16 GB** primitive gigacage ([OptionsList.h](https://github.com/WebKit/WebKit/blob/main/Source/JavaScriptCore/runtime/OptionsList.h), [Gigacage.h](https://github.com/WebKit/WebKit/blob/main/Source/bmalloc/bmalloc/Gigacage.h)) | The kernel's own Memory takes one, so 2 processes get guard pages. Every other Memory gets explicit bounds checks (about 2 instructions, still far below 10). 16 GB / 4 GiB caps the whole tab at about 3 full-size Memories. Hard blocker on iPhone |
| fork / COW | wasm has no page faults, so no lazy COW. The child gets an eager copy of the parent's mapped pages (the kernel knows the RSS). | memcpy about 5-10 GB/s: busybox ash (1-2 MB RSS) 0.2-0.4 ms per fork, which is fine; python3 (40 MB) 4-8 ms and +40 MB RAM until exec. Lazy copy needs either a fault (none in wasm) or slow-path accesses in both parent and child until the copy is done, which brings the TLB back. Most forks in a shell are fork+exec: the copy is thrown away. musl `posix_spawn` uses CLONE_VFORK, so it copies nothing |
| Shared pages (shared libs, shm, MAP_SHARED) | One physical page cannot appear in two Memories. JS can alias only through a SharedArrayBuffer (that is, one shared Memory) | Read-only library pages: copy into each process (musl libc about 0.6 MB, busybox about 1 MB, so about 0.1-0.2 ms and 1-3 MB RAM per exec). Writable shared mappings (wayland shm buffers in `wland`, SysV shm, Postgres, MAP_SHARED files): "copy plus sync on msync/munmap" breaks two concurrent writers. The only correct workaround is a slow path into kernel memory through the existing TLB |
| mprotect, PROT_NONE, guard pages | wasm has no per-page protection. memory-control is phase 1, with no implementation | Without a check: stack guards, malloc guard pages and RELRO stop faulting, so bugs corrupt memory silently. Programs that depend on SIGSEGV break: the JVM (polling page, implicit null checks), V8/node's trap-based wasm bounds checks inside the guest, Boehm GC incremental mode, Wine, fastmem emulators. A per-page permission bitmap check brings back about 4 instructions per access |
| Faults the kernel uses: demand paging, swap, dirty tracking, userfaultfd | Anonymous zero pages: free (the OS commits them lazily). File demand paging: must copy before first access. Swap: a page cannot be evicted from a Memory (no `memory.discard`). Soft-dirty, KSM, userfaultfd: impossible | **Swap is lost**, and swap is InkShell's main RAM lever (S3: 820 MB memtest on 384 MB RAM; zram + OPFS swap). RSS also only grows (no discard): a process that frees 500 MB keeps it until exit |
| mmap of files, page cache coherence | MAP_PRIVATE read-only: copy at mmap time. It is a snapshot (Linux would show later writes; few programs rely on that). Big mappings (100 MB) cost a full read and the RAM up front. MAP_SHARED: needs coherence with write() | Slow path |
| JIT code sharing | Code imports one memory. Each process needs its own instance of every block module, or multi-memory with slot-indexed code | Thousands of instantiations per process (about 10-50 µs each). Multi-memory is **not in shipped Safari** (see 3) |

**Verdict.** A full flat model is infeasible under real Linux semantics (swap, MAP_SHARED, mprotect, more than 3 processes on iOS). It would mean the 2-3 person-year CheerpX-style rewrite already rejected in JIT-COST.

**Partial scheme: "fast path for private anonymous memory".** Private anonymous pages (heap: brk plus malloc's mmap, stacks, anonymous mmap, and COW'd .data/.bss once written) live 1:1 in a per-process region. Everything else (file-backed, shared, PROT_NONE/read-only, swapped-out) takes today's TLB path. Each access needs one range test (`sub; cmp; b.hs`), about 3 instructions, plus a writable limit for stores that the kernel sets to 0 after fork until the child execs or exits. That gives COW correctness without faults.

Hit rate, estimated (not measured): for memcpy/memcmp/interpreters/emulators on heap buffers plus stack spills, **85-95%** of dynamic accesses. Globals in .data/.bss, .rodata tables and GOT loads are the misses, about 5-15%. Shared-memory-heavy code (Wayland clients drawing into shm) can drop below 50%. One week of instrumentation (count accesses per VMA type in the JIT) would replace this guess with a number.

Ratio: hits at k ≈ 3, so (4.8+6)/4 ≈ 2.7x; with 10% misses at 6.4x, about **3.0x**. Placing the region inside the kernel's existing Memory (an "extent" in the next section) gives the same ratio without multi-memory or extra Memories, so that is the variant to build.

Per-process-Memory version: gain 6.4x to about 3x (hybrid) or about 1.3x (fast-path hits with no range check: not reachable, see above). Effort 20-40 person-weeks (kernel MM in the wasm arch, kwemu, host JS, fork copy). Risk: high (swap loss, RSS ratchet, the iOS Memory limit). iPhone RAM: worse (copies per process, no swap). Disk: none. `?jit2=1`: only for Chromium, because it needs multi-memory or per-process instances.

#### 2. Prior art

- **CheerpX/WebVM** (closed source): x86-to-wasm JIT plus a Linux syscall emulator, and no Linux kernel ("does not run the Linux kernel itself"). It reports 2-3x native for binaries that use its most optimized instructions and 5-10x for complex applications, with a stated goal of ≤5x ([CX 1.0](https://labs.leaningtech.com/blog/cx-10)). No public description of its address translation; WebVM posts mention multiprocessing and an `mmap` implementation Wine would need changed ([WebVM](https://labs.leaningtech.com/blog/webvm-server-less-x86-virtual-machines-in-the-browser)). Being user-mode only, it controls the layout and avoids kernel MMU semantics. Still, its best case is 2-3x, not 1.4x.
- **v86**: a software TLB, "a 4 MB cache that acts like a tlb" holding the physical address and flags. The JIT emits an inline lookup with `safe_read_jit_slow` on a miss. It lists "no mmap (paging needs to be fully emulated)" among the wasm limits. No published speed numbers ([how-it-works](https://github.com/copy/v86/blob/master/docs/how-it-works.md)).
- **QEMU TCG wasm backend** (Kohei Tokunaga): a 33-patch series, v4 in January 2026, with "tcg/wasm32/64: Enable TLB lookup". Loads and stores do the softmmu TLB lookup the same way as the other backends, and it cannot use ldst labels (patchew.org/QEMU, series "tcg/wasm32/64"). Merge status not confirmed; no speed numbers.
- **Wasmer/WASIX**: `proc_fork(copy_memory)`. With true, the whole linear memory is copied. With false it is vfork-like: the parent waits until `proc_exec` ([docs.rs](https://docs.rs/wasix/0.11.65/i686-unknown-linux-gnu/fn.proc_fork.html)). The WASI discussion notes that fork "basically mandates COW memory to avoid terrible performance" ([zulip](https://bytecodealliance.github.io/zulip-archive/stream/219900-wasi/topic/Process.20model.3F.html)). Same eager-copy cost as in section 1.
- **Browsix** (ASPLOS 2017): one Web Worker plus one memory per process. fork works only for Emscripten C programs, by copying the heap and resuming through the emterpreter ([paper](https://arxiv.org/abs/1611.07862)). So the per-process-Memory model has been tried, and its price was limited fork and no shared memory.
- **Box64/FEX on 16K-page hosts**: x86 needs 4K pages. Box64 "implements hacks to support a limited subset of x86_64 apps on a 16k page-size kernel". Asahi/Fedora instead run FEX inside **muvm**, a microVM with a 4K-page guest kernel, because Linux cannot mix page sizes ([Fedora](https://docs.fedoraproject.org/ca/fedora-asahi-remix/x86-support/), [Asahi](https://asahilinux.org/docs/sw/broken-software/)). Lesson: when the host cannot express the guest's page semantics, the projects that kept full compatibility added an emulation layer instead of faking it. Rosetta 2 can skip the TLB only because the host OS and MMU give it real pages and faults (and the CPU gives it a TSO mode).

#### 3. Wasm proposals and browser status (21/12/2026)

Sources: [proposals list](https://github.com/WebAssembly/proposals), [finished](https://github.com/WebAssembly/proposals/blob/main/finished-proposals.md), [webassembly.org features.json](https://github.com/WebAssembly/website/blob/main/features.json), Safari release notes.

| proposal | stage | Chrome | Firefox | Safari / iOS | Helps? |
| --- | --- | --- | --- | --- | --- |
| memory-control (`memory.discard`, static protection, `mappable`, `virtual` mode) | **Phase 1**. Its overview says the sub-proposals "are expected to change, merge, and/or disappear before moving to phase 2" ([Overview](https://github.com/WebAssembly/memory-control/blob/main/proposals/memory-control/Overview.md)) | not started | not started | not started | `virtual` mode (per-page map/unmap and protection) is exactly what would remove the TLB. It is years away |
| multi-memory | Finished, Wasm 3.0 (WG 2024-07) | 120 | 125 | **STP 250 only** (13/08/2026, [notes](https://webkit.org/blog/18191/release-notes-for-safari-technology-preview-250/)). Not in any shipped Safari notes through 27.3; features.json lists no Safari version | Needed for per-process Memories in one module. **Not on iPhone yet** |
| memory64 | Finished, Wasm 3.0 (WG 2025-07) | 133 | 134 | **Shipped in Safari 27.3** ("Added support for WebAssembly Memory64") | Big VA, but explicit bounds checks (10% to over 100% slower) |
| custom page sizes | **Phase 3** | no | no | no (Wasmtime and wasm2c behind a flag) | Only 1-byte and 64 KiB pages are valid ([Overview](https://github.com/WebAssembly/custom-page-sizes/blob/main/proposals/custom-page-sizes/Overview.md)). No 4 KiB granularity, so it does not help paging |
| shared-everything threads | **Phase 1** | V8 prototype behind a flag only | no | no | Shared tables and functions; does nothing for page aliasing |
| JS resizable buffers / transfer | ES2024, shipped | yes | yes | Resizable ArrayBuffer 16.4, `transfer` 17.4, `Memory.toResizableBuffer()` 26.2 | Lowers host-side copies only. No aliasing or protection |

Nothing shipped or flagged on iOS gives page-level mapping, protection or faults. The best case is memory-control's `virtual` mode reaching browsers, which is not expected before 2028 at phase 1 today.

#### 4. Cheaper soft-TLB variants (fallback, all inside kwemu, all fit `?jit2=1`)

| variant | wasm ops / access (today ~22) | host instr k | load/store | byte loop | ldar | effort (pw) | RAM / risk |
| --- | --- | --- | --- | --- | --- | --- | --- |
| a. Coalescing + hoisting (upstream b6e533c) | 22 per check, fewer checks (ldp/stp, neighbouring offsets) | ~10, but about 20-30% of checks merged | ~5x | ~6.5x (per-byte checks stay) | 8.7x; ~6x if atomics join the clustering (JIT-COST plan 1) | 0.5-1 (port) + 1-2 (atomics) | none / low; upstream −17.8% cycles |
| b. Flat VA→offset table (one level) | ~5: shr, load, add, sentinel test, access | ~4 | ~3.2x | ~3.5x | ~3.5x | 3-4 + kernel cap of TASK_SIZE | 4 MB per process per table for 4 GiB of VA (R plus W = 8 MB); impossible for 48-bit VA. Too much RAM on iPhone. Upstream: even a victim way cost 7-15%, so measure first |
| c. Per-loop base caching (same page as last time?) | ~5: xor, shr, br_if, add | ~4 | ~3.3x | ~3.5x | ~3.5x | 2-3 | Upstream already **rejected** "per-site TLB page caches in self-loops" (code growth) |
| d. Two-level direct table | ~8: shr, load L1, extract, load L2, add, test | ~6-7 | ~4.3x | ~4.8x | ~4.8x | 4-6: the kernel must mirror every PTE change (set_pte, TLB flush) | L1 1 MB per process (39-bit), L2 2 KB per 2 MB mapped (0.1% of RSS). Low gain for the work |
| e. Linear "extent" in kernel memory for private anon heap+stack (the partial scheme of section 1) | ~4: sub, lt_u, br_if, add | ~3 | ~2.7x hits, ~3.0x with misses | ~3x | ~3x | 6-10 (kernel MM in the wasm arch + JIT) | Extent pages pinned or capped (e.g. 64 MB per process) so zram/swap still work for the rest. Fragmentation of the 256 MB guest RAM. Breaks if the writable limit is wrong after fork |
| f. Page-chunked loop versioning (one check per page per loop, then an unchecked inner loop up to the page end) | ~0.01 amortised for streaming loops (1 check per 4 KB) | ~0.1-0.5 | **~1.3-1.6x** streaming, unchanged for random access | **~1.3-2x** (memcmp/memcpy/strlen-like) | ~1.5x in spin loops on one address | 3-5 | Code growth (upstream sensitivity). Needs induction-variable detection. A page crossing exits to the checked path |

Reasoning per class. Native pays 0 extra instructions per access. Every TLB form pays k ≥ 3 when it cannot be amortised, which gives (4.8 + 6)/4 ≥ 2.7x on a 2-access loop. The byte loop is worse (1 access per ~3 native instructions, so (3.6+3)/3 ≈ 2.2x at best only after removing the volatile reload costs). ldar is a plain i32 load in wasm on 1 vCPU, so it gets the same k as a plain load once it shares the plain path. JSC (CI WebKit) already shows lower baselines (4.5/6.2/6.0x), so scale each value by about 0.7 for WebKit. Only (f) beats k ≈ 3: it moves the check out of the loop, not into a faster form. GZDoom's 27% memcmp + 18% memcpy + 32% ldar spin are exactly the streaming and one-address cases (f) covers.

Disk impact for every row: none (no extra writes). The flag bundle is cached only with `?jit2=1`.

#### 5. Honest ceiling

- **With (a) coalescing/hoisting + atomics clustering + (f) page-chunked loop versioning + (e) an anon-heap extent**, the memory classes go from 6.4/7.8/8.7x to about **1.5-2x for streaming loops** (memcpy, memcmp, strlen, spin on ldar) and about **2.7-3x for random access** (hash tables, pointer chasing, interpreter dispatch). On WebKit that is about 1.2-1.6x and 2-2.3x. Total effort about 12-18 person-weeks, all behind `?jit2=1`, with no default-path change and no disk cost.
- **≤1.4x for memory in general: not reachable in a browser today**, and not on iPhone before memory-control's `virtual` mode ships (phase 1, no engine work). The only way to make an unamortised access cost ~1 instruction is a raw wasm load with guard-page bounds, that is, a flat per-process Memory. In Linux that loses swap, MAP_SHARED, mprotect and SIGSEGV semantics. On iOS it is also capped at 3 fast Memories in a 16 GB cage, and it needs multi-memory, which shipped Safari does not have. ≤1.4x is reachable **only for loops whose checks can be amortised** (option f). Rosetta reaches it because the host MMU does the check in hardware for free; wasm exposes no MMU.

### Part 2: Rosetta-level (<=1.4x native) for kwemu: AOT, calls/returns, registers, atomics (research, 21/12)

Read-only study. Sources are upstream's own notes at 22624a2 (#323) and 59106a3 (`.agents/kwemu.md`, `.agents/a64/jit.md`,
`.agents/a64/performance.md`, `js/core/jit.ts`, `src/a64/jit/atomic.zig`), `docs/JIT-COST.md`, `tests/jit-cost/bench.c`,
and the public web sources listed at the end. "Est." marks my estimates. Every other number is a measured one with its source.

#### 0. Two facts that change the picture

1. **The call/return bench probably measures hops inside a region, not module transfers.** `b_call` is a loop around a
   noinline leaf `f0`. It costs 6.56 ns per iteration against 0.89 native, so about 5.7 ns, or roughly 15-18 host cycles,
   for one BL plus one RET. A chained module transfer costs about 65 cycles (kwemu.md, Numbers). Two of those would be
   about 45 ns. So the loop and `f0` are members of one region: BL is a member hop, and RET is compared against the
   region's call return sites. The 7.3x is the member-hop machinery: loop head, `br_table`, checked entry, `*irqp` poll,
   budget charge. The 190-instruction transfer is not in it. In real programs the transfer cost is real but spread out:
   transfers are 16-25% of cycles on Perl, 9% on node/bun, 5% on claude, and 0.4% on the shell loop.
2. **Tail calls being off on iPhone is a performance choice, not a bug.** `jit.ts` `jitTail()` says: "Measured with
   /jit-probe.html on 2026-12-01 ... Safari 27.2 on an M4 10-16% faster on five of six [Perl kernels] and none slower;
   Safari 27.3 on an iPhone 2-11% faster on five but the regex kernel 13% slower (a hop costs 7.5 ns there against 3.3
   on the Mac), so phones stay off." The test keys on `Mobile/` in the UA. iPad Safari sends a desktop (Macintosh) UA
   by default, so **the iPad probably already chains**. That still needs checking on the owner's iPad.
   Safari shipped wasm tail calls in 18.2 (Dec 2024, caniuse). Two WebKit bugs touch them afterwards: 279949 (tail
   calls/GC "still somewhat broken" on iOS 18) and 284752 (stack-overflow RangeError on 18.2). Upstream's own reason is
   the measurement above.

#### A. AOT translation plus a persistent cache

**What warm-up costs today** (upstream, A64, V8, x64):
- Compiling is 4-4.6% of a later run: `jit.compileMs` 142 of 3113 ms on `claude --help`. "Even if compiling were free,
  shell commands would gain 2.4% and `npx --version` 4.5%."
- Warm-up is mostly not compiling. It is code running in the decoded tier while a block counts down to the threshold.
  That tier costs 25-30 cycles per guest instruction, against 10-12 compiled, so about 2.4x more.
  - On `claude --help` later runs only 63-72% of guest instructions are compiled.
  - apk's host profile: compiled code 30%, `runOps` 29%, `kw_run` loop 17%, compiles 2.5%.
- Est.: for short commands and startups, warm-up (decoded tier plus run loop plus compile) is about 30-50% of host time.
  In a steady GZDoom frame it is about 0%: the hot loop is compiled and stays compiled.
- No GZDoom startup split exists in the repo. A `?ukprof=1` run of GZDoom startup would give one.

**Size: whole-binary AOT does not fit on the device.**
- Module bytes average 1601 per member (block), or 1175 with upstream's unmerged byte cuts. Data-TLB checks are 40% of
  those bytes.
- Est.: blocks are about 5-8 aarch64 instructions (20-32 bytes), so the wasm is about 40-80x the aarch64 bytes. Even an
  AOT emitter that coalesces checks lands at about 20x.
- 10 MB of aarch64 (busybox + musl + gzdoom) therefore becomes 200-800 MB of wasm, before JSC's own machine code.
  The page's OPFS quota is 1000 MB (ARCHITECTURE.md, M8).
- Rosetta's expansion is about 1.64x (x86 to arm64, sqlite3, Dougall Johnson). It is cheap because Rosetta needs no
  software TLB and no block-exit bookkeeping.

**What a cache can and cannot keep, per engine:**
- V8 caches TurboFan code only for `WebAssembly.compileStreaming` of a URL, and only for resources of 128 kB or more.
  Liftoff code is not cached (v8.dev "Code caching for WebAssembly developers").
  - Our modules are 12 KiB each and generated at runtime. Using V8's cache would mean batching into large modules and
    serving them through Cache Storage plus the service worker.
- Storing `WebAssembly.Module` in IndexedDB is deprecated and not available everywhere.
- JavaScriptCore has no documented persistent wasm code cache (only JS bytecode on disk since Safari 12.1). It compiles
  in the constructor: `new Module` takes 145 µs per mean module in Safari 27.2, against 60-80 µs in V8.
- So on iPhone a cache of wasm bytes saves only kwemu's own gather and emit. JSC compiles again every session.

**What fits the disk rule: a profile cache, not a code cache.**
- Store only the list of hot blocks, keyed by file content hash plus file offset rather than by virtual address. With
  guest ASLR on, 63-81% of recompiled members were code already compiled at another address (kwemu.md).
- On the next run, compile those blocks at first execution instead of after the countdown. That removes most of the
  decoded-tier time.
- Size, est.: about 8 bytes per block, 5-20 thousand blocks per app set, so 50-200 KB written once per app version,
  and never rewritten unless the binary changes.
- A full wasm-bytes cache would be about 10-50 MB per app set (upstream compiles 39-51 MiB of module bytes per boot,
  recompiles included), and it saves nothing extra on JSC.
- Upstream already tried a lower threshold with no profile (2^13): apk rows were 5-25% slower, because compiling cold
  blocks costs more. The profile avoids that by compiling only blocks proven hot.

**Self-modifying code and JITs inside the guest.** kwemu already sends stores into marked code pages to the
interpreter and retires generations. Profile entries are hints: a block is compiled from the current bytes and checked
like any other block. Anonymous executable memory (node or LuaJIT JITs) gets no profile entry and keeps today's JIT.
FEX-2609's disk cache warns it "can technically grow unbounded" for apps that JIT, and has no stale-entry removal.
That is a reason to key by file hash and cap the size.

**Prior art:**

| system | what it does | numbers |
| --- | --- | --- |
| Rosetta 2 | AOT of the whole text segment, cached by oahd in `/var/db/oah` (hash of the binary) | M1: 78-79% of native in Geekbench 5 single-core (1313 vs 1687), i.e. about 1.28x |
| Box64 0.3.8 | DynaCache, Oct 2025, per binary in `~/.cache/box64` | Factorio load 39 s, then 29 s on the 2nd run (-25%); first run no gain |
| FEX-2609 | experimental disk cache (`FEX_DISKCACHE=1`); offline code-cache generation since 2512 | no published numbers; no size limit yet |
| QEMU TCG | no persistent cache upstream | - |
| CheerpX | interpreter plus optimizing JIT to wasm; supports self-modifying code; no published cross-session code cache | 2-3x best case, 5-10x on complex apps |
| WAMR AOT | `wamrc` wasm to native: not applicable (we cannot emit native code on iOS) | - |

Hangover runs x86 Windows apps on ARM64 through FEX or Box64 and inherits their caches.

**Verdict.**
- Whole-binary AOT: no. Size is 20-80x, iOS keeps no compiled cache, and it gives no hot-code quality gain the region
  JIT cannot also reach.
- Profile cache: yes.
  - Gain, est.: -15 to -35% on startup and short commands, 0% on steady loops. No per-class change in JIT-COST, whose
    benches are steady state.
  - Effort 2-3 person-weeks (hook in `kw_run`/`noteHot`, host-side store in OPFS, invalidation by file hash).
  - Risk low: hints only.
  - Fits behind `?jit2=1`: yes, as a flag of its own.

#### B. Calls and returns

**B1. RET prediction cache or shadow stack in the chained exit.**
- A 64-entry shadow stack predicts 68-86% of Perl's RET transfers (apps 41-78%).
- But upstream measured that the lookup's instructions are "nearly free". A transfer's cost is the module boundary:
  prologue, epilogue, frame, tail call, about 27-29% of the main thread on Perl. The transfer cache, which replaced the
  lookup, gained only -3.0%.
- A shadow stack predicts which module to enter. It does not remove entering one.
- Est.: the call/return bench gains about 0 (it hops inside a region). Real programs gain -1 to -4% on RET-heavy rows.
  Effort 1-2 person-weeks, risk low, fits `?jit2=1`. The class stays at about 7x.

**B2. Wasm tail calls on iPhone.**
- Already built. `KW_JIT_TAIL=1` as a global turns chaining on without a rebuild.
- Measured on iPhone: +2 to +11% on 5 of 6 Perl kernels, -13% on regex. The bench class does not move (in-region).
- Est.: worth a `?jit2=1` A/B on the owner's iPhone on GZDoom and shell rows: a few days, risk low.
- Also check whether the iPad already gets it through its desktop UA.

**B3. A wasm call per guest function (BL as `call`, RET as `return`, the return verified).**
- Upstream synthetic (kwemu.md, Rejected designs): a matched return saves about 41 cycles, and an unmatched return costs
  about 200 cycles at depth 8 and 2200 at depth 64.
- Break-even needs at least 83% matched returns at depth 8, and more than 98% at depth 64.
- In the M4 model a call/return was slower than a tail call once returns miss (4.1-5.9 ns vs 2.2 in Chrome).
- JSC also charges for parameters: a tail call costs 5.7 ns with 4 registers, 7.1 ns with 16 and 11.0 ns with 31.

Why it fails here, beyond longjmp, setcontext, coroutines, C++ unwinding and signals:
- **Every hand-back unwinds the whole nest.** Syscalls, page faults, data-TLB misses (each about 900 cycles), IRQ polls
  (at most 64 instructions apart), budget end and a context switch to another task all return to `run` through every
  nested wasm frame.
- **Stack depth.** Guest recursion is bounded by the guest stack. The wasm stack is bounded by the engine (Safari 18.2
  RangeError bug 284752). A depth cap is needed, and past it the code falls back to transfers.

What AOT changes, and what it leaves:
- With AOT, function boundaries are known (symbols, `.eh_frame`), and a mismatch can fall back. So AOT removes the
  "re-entry in the middle" problem.
- It does not remove the unwinding: those hand-backs are kernel events, not guest control flow.
- An exception-based unwind trades many cheap status checks for a rare, expensive throw. No published per-throw cost
  exists for V8/JSC, and Mozilla bug 1860808 says engines walk the whole wasm stack per throw. Est.: microseconds per
  throw, paid at every syscall and timer tick. Upstream measured a wasm *trap* at 33-43 µs.
- Making this pay needs the kernel to run on the guest's wasm stack, with stack switching per task (JSPI or the
  stack-switching proposal). That is a CheerpX-scale redesign.

Est. for the class:
- Best case in the bench: 7.3x to about 2-3x (the plain wasm build itself calls at 0.92x native).
- Real programs with hand-backs: neutral to negative.
- Effort 8-16 person-weeks for a capped, verified variant. Risk high. Only as a separate experiment, not a `?jit2=1`
  patch.

**B4 (cheaper, not on the owner's list): clone small leaf callees into the caller's region at the BL site.**
- A leaf callee is one with no stack writes and 16 or fewer instructions. Cloning it means its RET needs no compare.
- Est.: bench call/return to about 1.5-2.5x (like ALU plus the poll), real code -1 to -3%.
- Risk medium: upstream's host is front-end bound, and every change that added code lost. It needs a strict size cap.
- 2-3 person-weeks, fits `?jit2=1`.

#### C. Register mapping and flags

kwemu already does what Rosetta does inside a module:
- Guest registers live in i64 locals.
- NZCV is lazy (operands kept in `l_alu`, packed only at exits, about 20 wasm ops when materialised).
- Liveness is per member (a64/jit.md).

What remains:
- **Spills at every exit.** The prologue loads the union of all members' registers (17.3 loads on average, 21.7 with 8
  or more members). The epilogue stores the same union.
  - Upstream's census says a *perfect* scheme saves only 1.8-6.7% of host instructions on Perl, because 42-88% of runs
    hop to further members.
  - Registers as wasm parameters were measured slower: +3.9 to +4.3% cycles, and +10.6 to +14.8% with per-target links.
  - Cross-block allocation needs regions, which exist already (up to 16 members). Bigger regions lost: 32 and 64
    members gave +10.3% and +17.5% cycles.
- **ALU 1.2x (WebKit 1.3x).**
  - The plain wasm build runs this loop at 0.92x native, so the 0.3x left is kwemu's per-pass `*irqp` poll and budget
    charge, plus 64-bit locals.
  - Est.: polling and charging once every 4-8 passes in self-loops (charged exactly at the exit) gives about 1.05-1.1x.
  - 1 person-week, risk medium: IRQ latency and the exact `icount` must stay correct. Fits `?jit2=1`.
- **Unpredictable branch 1.9x (WebKit 1.6x).**
  - JIT/wasm is already 1.1x. The rest is the host engine compiling wasm (the wasm build itself is 1.7x native), so
    kwemu cannot go much below about 1.7x on V8 or 1.5x on JSC.
  - Est.: at most -0.1 to -0.2x, by emitting `select` for short guest diamonds (if V8/JSC lower it to cmov/csel).
    1 person-week.

#### D. TSO and atomics

**No fences for plain accesses: confirmed.**
- The guest is weakly ordered aarch64. Wasm plain accesses are unordered. Wasm atomics are all seq_cst (in wasm 3.0
  without the shared-everything/relaxed proposals), which is stronger than ARM's RCsc acquire/release.
- So LDAR/STLR as wasm `atomic.load`/`atomic.store` is correct. On one CPU kwemu uses plain loads/stores (atomic.zig:
  "One CPU: plain wasm loads and stores"). There is no TSO problem: that is an x86-guest issue.
- Caveats:
  - Wasm promises no address-dependency ordering, which ARM gives. Engines do not break it in practice.
  - kwemu's DMB is a seq_cst RMW on `fence_word`. It acts as a full barrier on real hardware. Formally it orders only
    against accesses to that word.

**Cost of wasm atomics.**
- V8 lowers `atomic.load` to a plain `mov` on x64 and to `ldar` on arm64.
- A seq_cst `atomic.store` is `xchg` on x64 (about 20 cycles on Intel) and `stlr` on arm64. Est. from V8's
  instruction selection: not measured here.
- JavaScriptCore: upstream notes `i32.atomic.load` is "a read-modify-write in JavaScriptCore" (kwemu.md, JIT on
  several CPUs). An SMP build on iPhone would turn every LDAR into an RMW. Est.: 10-20 cycles each.

**Why LDAR is 8.7x.** In `b_atomic_load` the address is a constant (`&at`).
- A plain load there would be hoisted: `loopPreheader` checks the TLB once outside the loop.
- LDAR goes through `atomic.zig`'s own `address()` on every pass: an alignment test (`and`/`eqz`/`if`) plus a full
  `tlbCheck` (about 22 wasm ops, about 55 bytes), outside the clustering and hoisting of `planMember`.
- So the cost is the missed coalescing, as suspected, not the atomic itself. That was on CI 1 vCPU, where the load may
  be plain or atomic depending on the build.

**Fix.**
- Let LDAR/STLR/LDXR join clusters and preheader hoisting.
- Drop the alignment test when the base is a constant root with an aligned offset.
- When only one CPU is online, emit plain accesses even in an SMP build: flush the JIT when a second CPU comes up.

**Est. after fix.**
- ldar 8.7x to about 1.5-2x on V8 (hoisted check plus a load and an add per pass).
- On JSC SMP it stays high (10x or more) unless the one-CPU plain path is used.
- 1-2 person-weeks, risk low-medium (SMP ordering tests already exist: kwstorm, kwmmstress). Fits `?jit2=1`.
  Already first in JIT-COST's order.
- Plain load/store (6.4x) and the byte loop (7.8x) are the bigger classes for GZDoom (memcmp 27%, memcpy 18%). Their
  floor is the software TLB check on accesses whose index changes. No technique here brings them near 1.4x.

#### Summary table (est. unless marked)

| technique | class: today -> after | effort (pw) | risk | `?jit2=1` |
| --- | --- | --- | --- | --- |
| Profile cache (hot-block list, about 50-200 KB written once) | startup -15 to -35%; steady classes 0 | 2-3 | low | yes |
| Whole-binary AOT plus wasm code cache | not viable: 200-800 MB, no JSC cache | 20+ | high | no |
| RET shadow stack in chained exit | call/ret about 7.3x (bench in-region); real -1 to -4% | 1-2 | low | yes |
| Tail calls on iPhone (`KW_JIT_TAIL=1`) | measured +2 to +11%, -13% regex; bench 0 | <1 | low | yes, no rebuild |
| Guest BL/RET as wasm call/return, verified | bench 7.3x -> 2-3x; real neutral or worse | 8-16 | high | no, separate study |
| Clone tiny leaf callees at BL | bench 7.3x -> 1.5-2.5x; real -1 to -3% | 2-3 | medium | yes |
| Poll/charge every N self-loop passes | ALU 1.2x -> 1.05-1.1x | 1 | medium | yes |
| `select` for short diamonds | branch 1.9x -> 1.7-1.8x | 1 | low | yes |
| LDAR/STLR in clusters and hoisting, plain on one CPU | ldar 8.7x -> 1.5-2x (V8) | 1-2 | low-med | yes |

#### Which classes can reach <=1.4x in a browser

- **Can:** ALU (1.2x now, about 1.1x with poll hoisting).
- **Close:** unpredictable branch (about 1.5-1.7x). The floor is the host's wasm compiler, which runs the plain wasm
  build at 1.7x on this bench.
- **Can on one CPU:** ldar after the cluster fix (1.5-2x, possibly below 1.4x on JSC with plain loads), and atomic add
  (already 1.0-1.7x, because native exclusives are slow).
- **Can't:**
  - load/store, byte loop and indirect call, because wasm has no page faults: every access whose index changes pays a
    software TLB check of about 22 ops.
  - call/return as a class across modules, because wasm has no jump into compiled code and no pinned registers, so a
    module transfer costs about 190 host instructions.

Rosetta reaches about 1.28x because the hardware gives it the MMU (guest memory = host memory), the native stack and
return predictor, TSO and flag instructions. A browser gives none of those, and an AOT cache does not bring them back.
Realistic browser target: about 1.1-2x for compute and branch classes, and about 3-6x for memory, call and
indirect-call classes.

Sources:
- [Dougall Johnson, Why is Rosetta 2 fast?](https://dougallj.wordpress.com/2022/11/09/why-is-rosetta-2-fast/)
- [MacRumors, M1 Rosetta Geekbench](https://www.macrumors.com/2020/11/15/m1-chip-emulating-x86-benchmark/)
- [Eclectic Light, Rosetta 2 and OAH](https://eclecticlight.co/2021/01/22/running-intel-code-on-your-m1-mac-rosetta-2-and-oah/)
- [Project Champollion part 2](https://ffri.github.io/ProjectChampollion/part2)
- [Box64 v0.3.8 (DynaCache)](https://box86.org/2025/10/new-box64-v0-3-8-released/)
- [FEX-2609](https://fex-emu.com/FEX-2609/)
- [Phoronix FEX-2609](https://phoronix.com/news/FEX-2609-Released)
- [CheerpX 1.0](https://labs.leaningtech.com/blog/cx-10)
- [Leaning Tech, tail calls](https://labs.leaningtech.com/blog/fantastic-tail-calls-and-how-to-implement-them)
- [caniuse wasm tail calls](https://caniuse.com/wf-wasm-tail-call-optimization)
- [WebKit bug 215275](https://bugs.webkit.org/show_bug.cgi?id=215275)
- [WebKit bug 279949](https://bugs.webkit.org/show_bug.cgi?id=279949)
- [WebKit bug 284752](https://bugs.webkit.org/show_bug.cgi?id=284752)
- [V8 wasm code caching](https://v8.dev/blog/wasm-code-caching)
- [Mozilla bug 1860808](https://bugzilla.mozilla.org/show_bug.cgi?id=1860808)

## JIT2-WHERE: where today's engine spends its warm time (25/12)
Measure only. The counts come from the counting engine (`tools/jit2/stats/`, jit-build run
[51847898384](https://github.com/InkDOSHub/InkShell/actions/runs/51847898384), sha256 f0f34d09…). Time split and
jump cost come from today's engine (`vendor/unkernel-jit2`, 8c60aa6+9p cd3027f4cdfa). Every number below is from
jit2-where.yml run [51852236832](https://github.com/InkDOSHub/InkShell/actions/runs/51852236832): Node 24 on x86-64,
median of 3, size 3 minus size 1 (warm only). Programs: the sh loop, gzip (control), python3, and GBA (mGBA libretro
core running a pinned homebrew ROM). Tools: `tests/jit-split/hops.sh`, `prof.sh`, `jumpcost.sh`.

**Time split** (share of warm time, from cpu-prof samples):

| | sh | gz | py | gb |
|---|---|---|---|---|
| compiled guest code | 97.3% | 98.5% | 98.0% | 96.7% |
| kw_run + interpreter | 1.2% | 0.9% | 0.7% | 1.4% |
| compile | 0.3% | 0.1% | 0.4% | 0.4% |
| rest (kernel, V8, GC, JS) | 1.2% | 0.6% | 1.4% | 1.2% |

Almost all the time is inside compiled modules. A gain has to come from what that code does, not from the dispatcher,
the compiler or the kernel.

**Events per 1000 guest instructions** (smaller is better):

| | sh | gz | py | gb |
|---|---|---|---|---|
| jumps to another module (chained) | 21.4 | 5.7 | 22.2 | 9.0 |
| … left by RET | 6.31 | 0.39 | 10.19 | 2.71 |
| … left by BR + BLR | 1.18 | 0.00 | 6.18 | 2.81 |
| … left by BL | 2.78 | 0.13 | 1.94 | 0.67 |
| … left by B, B.cond, CBZ/TBZ | 1.65 | 0.32 | 1.94 | 0.24 |
| … side branches taken, left | 7.71 | 4.46 | 2.99 | 2.89 |
| … left from a self-loop module | 2.65 | 0.82 | 0.18 | 0.39 |
| … left from a full region (16 blocks) | 3.26 | 1.71 | 8.31 | 1.23 |
| jumps that stay in the module (terminators) | 58.9 | 30.7 | 38.0 | 50.8 |
| side branches taken, stayed | 60.4 | 99.1 | 21.6 | 34.9 |
| SoftTLB checks (read + write) | 211.5 | 231.5 | 244.4 | 194.5 |

RET, BR and BLR are counted when they run, so "left" here is runs minus stayed. Size 3 − size 1 can give small
negatives (shown in the run log); they mean zero within noise.

**Unit cost** (shape bench in today's engine, ns, smaller is better):

| | 8 blocks (one module) | 64 blocks | 512 blocks |
|---|---|---|---|
| per taken jump, ALU block | 7.3 | 7.5 | 11.2 |
| per taken jump, load block | 2.7 | 10.7 | 16.4 |
| per load (TLB check + load), from the fall-through rows (1 load in 5 instructions) | 0.79 | 0.92 | 1.68 |

**Ceilings** (ns saved per 1000 guest instructions, at most, if the event became free; larger is better). These are
upper bounds: counted events times 7.5–16.4 ns per jump between modules (the 64- and 512-block rows, more blocks
than one region holds), or times 0.79–1.68 ns per load for the SoftTLB row.

| candidate | removes | sh | gz | py | gb | adds hot code? |
|---|---|---|---|---|---|---|
| RET shadow stack | RET leaving a module | 47–103 | 3–6 | 76–167 | 20–44 | yes, a push at every BL |
| BR/BLR inline cache | BR/BLR leaving a module | 9–19 | 0 | 46–101 | 21–46 | yes, a compare at every BR/BLR |
| self-loop entry and exit | ×2 the self-loop exits | 40–87 | 12–27 | 3–6 | 6–13 | small |
| bigger regions (16 → 32 blocks) | exits from a full region | 24–53 | 13–28 | 62–136 | 9–20 | **no**, compile time only |
| page-chunked loop versioning / anon fast region | part of each SoftTLB check | below 167–355 | below 183–389 | below 193–411 | below 154–327 | yes, a second code path |

The SoftTLB row is the largest bound, but it prices the whole load, and the load stays. Only the check's share
(about 22 wasm ops of it) can go, and either design adds a second hot path. The RET shadow stack has the largest jump
ceiling, but it adds a push to every BL. That push runs 3–18 times per 1000 instructions (all BLs), against the 0.4–10
RET exits it removes.

**Next patch: bigger regions** (raise the region cap from 16 blocks so hot code that leaves through a full region stays
in one module). It is the largest ceiling that adds no hot code (python3 62–136 ns per 1000 instructions), it costs
only compile time (0.1–0.4% of warm time today), and it sets up the RET shadow stack and the BR/BLR cache, because
more callers and callees then sit in the same module. Measure: the same three tools, with hops' "left: full region"
row as the test that must fall.
