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
5. The 20-70x of LIMITS.md (shell loops, awk, gzip) is these costs plus the kernel's (fork, exec, system calls), which
   these benches do not cover.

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
