# tools/jit2: the engine's bundle built from source (items JIT-BUILD, JIT2)

`build.sh base` builds unkernel's `unkernel.wasm` (Linux kernel + kwemu, the aarch64 CPU with its JIT, + base initramfs)
from upstream [pithings/unkernel](https://github.com/pithings/unkernel) at the vendored commit `8c60aa6`, with the steps
of upstream's `release.yml`. Upstream builds are reproducible, so the result must equal the npm package's `unkernel.wasm` (sha256 462be42a…).

`build.sh jit2` builds the same commit plus `patches/*.patch` into `vendor/unkernel-jit2/unkernel.wasm`, the bundle the
page loads. The patches touch kwemu's sources (`src/`), plus kernel patches at the end of the series (0005, 0011).
`include/kw_emu.h` keeps ABI 6 (0011 only adds two `KW_ISA_*` bits), so the bundle pairs with the vendored `web.mjs`.

`build.sh trial` and `trialstats` build the jit2 and stats trees plus `trial/*.patch`: patches being measured, never served (none now).

`build.sh stats` builds the jit2 tree with kwemu's counters (`-Dkwemu-stats`, 1 CPU), for measuring only (JIT-HOPS). It
stays a CI artifact (`jit-build.yml`, `modes=["stats"]`) and is never served.

**The engine before it (JIT1).** The default until app 528; it left the code in app 533 (owner, 23/12). It is kept as the branch
`claude/jit-reference-1797901650` (main e2813f7, `vendor/unkernel/` VERSION 0.3.0-261211-8c60aa6): never delete that branch.

| Patch | What | Upstream's own number |
| --- | --- | --- |
| 0001 | upstream b6e533c (#323, 14/12): SoftTLB check coalescing, structured regions, 4-way block table, transfer cache | work-bench -17.8% main-thread cycles (x64, Node) |
| 0002 | upstream 580e63d (#371, 17/12): scalar FP kept in v128, FMULX/FRECPS/FRSQRTS compiled | - |
| 0003 | InkShell (JIT2 step 1): LDAR/LDAPR/STLR/LDXR/STXR share the plain accesses' SoftTLB check clustering and loop hoisting (only the check: order, atomics on SMP and alignment faults kept); off with `kwemu.ldarc=0` | kwemu microbench: LDAR loop 3.0-3.35 -> 0.64-0.69 ns, STLR x2 4.0-4.7 -> 1.2-1.3, lock/unlock -15% |
| 0004 | InkShell (JIT2 step 1): a spin-wait loop (<= 8 instructions, loads/compares/branch, no stores, no carried value) stops to the kernel after 128 passes; off with `kwemu.spin=0` | - (needs the real kernel to measure) |

| 0005 | InkShell (JIT2 step 1): a kernel patch at the end of the series, so the task calls `yield()` after a 0004 spin stop (on one CPU the task it waits for can then run); off with `kwemu.yield=0` | - |
| 0006 | InkShell (docs/JIT-REVIEW.md): a module entered only from other modules is no longer evicted after one sweep of the 1,024 slots (no instruction added to the jump); a vector load across a page end from a constant address stays compiled; scalar `FCM<cc> #0.0` compiles; JIT-FUZZ's one mismatch (a pair load of XZR and its own base, unpredictable on Arm) now matches the interpreter; a build-time guard `max_plan_ops >= max_block` | not measured: rare cases, each with a kwemu test; a local JIT-FUZZ run (120 M instructions) found no mismatch |
| 0007 | InkShell (docs/JIT2-JUMPS.md): a region starts with at most `kwemu.seats=N` blocks (1-16), the other seats are for the hot targets it grows towards | with 0008: below |
| 0008 | InkShell (docs/JIT2-JUMPS.md): the interpreter samples one jump in 16, and a region takes the blocks its members really jump to; no change in compiled code; off with `kwemu.edges=0` | RAW-SET, geometric mean of 10 programs, time against 0006: WebKit without tail calls 0.72 and 0.70, Chromium 0.81 and 0.81 |
| 0009 | InkShell: 0007 with 12 seats and 0008 are the default; `?kwemu=edges=0.seats=16` is the engine before them | - |
| 0010 | upstream 9ed4458 (#342), ported: without tail calls a v1 module chains through a loop in `enter` (no `return_call_indirect`); on with `kwemu.chain=1` (`?kwemu=chain=1`), off by default until the iPad check | to measure (JIT2-CHAIN-LOOP) |
| 0011 | InkShell (X86-LSE2): FEAT_LSE2: LDAR, LDAPR, STLR, LDXR, STXR, CAS, SWP and LD<op> may be unaligned inside their 16-byte granule (across one, and the pairs, still an alignment fault); reported as `uscat` (HWCAP, ID_AA64MMFR2_EL1.AT = 1), and LDAPR as `lrcpc`; a kernel patch lists both (`kw.isa=-uscat,-lrcpc` turns them off). Aligned accesses take the same path; the JIT hands a misaligned atomic back to the interpreter as before. A second kernel patch gives an alignment fault's SIGBUS an `esr_context` record (DFSC 0x21), as arm64 does: Wine raises EXCEPTION_DATATYPE_MISALIGNMENT only from it, and FEX then runs an access that crosses 16 bytes. Why: FEX (x86 emulator for Wine) turns x86 loads into LDAPR and expects LSE2 | ua.c probe in the page: faults before, none after |
| 0012 | InkShell (SMP-IRQ, trial): compiled code polls the interrupt word with a plain `i32.load` on a shared memory too (was `i32.atomic.load`, ~5.6 ns each in JavaScriptCore, at every back edge and checked member entry), as upstream's `tier.epochNow` does for the code epoch. A hoisted load would still be read again when the loop's budget (at most the kernel's slice) ends. Why: the SMP build ran single tasks 1.3-1.7x slower even on 1 CPU in WebKit (SMP-COST); measured by `tests/smp-irq.mjs` (`smp-irq.yml`) | - |

The page passes the switches as `?kwemu=ldarc=0,spin=0,yield=0` (kernel command line, read by kwemu; `unkernel.js`).

InkShell's own JIT changes (item JIT2) go here as later patches, measured with `tests/jit-cost.mjs` (JIT-BRIEF), and are
offered upstream. License: GPL-2.0-or-later (upstream's LICENSE), like the engine; THIRD_PARTY_LICENSES.md has the row.

## First build (JIT-BUILD run 50792045142)

| | bytes | sha256 |
|---|---|---|
| base (upstream 8c60aa6, rebuilt here) | 13346400 | 82173a3e… |
| npm `unkernel.wasm` (upstream release) | 13346400 | 462be42a… |
| jit2 (+ 2 patches) → vendor/unkernel-jit2/unkernel.wasm | 13403738 | 53171530… |

- base and vendor differ in 172 bytes, all from the compiler's version string. The kernel's banner embeds clang's git commit 3 times, 40 bytes each. That commit is e4d41d6 from apt.llvm.org here, and 7e959b5 upstream. The other 52 bytes are in a 64-byte compressed block, most likely the gzipped kernel config, which holds the same string. No code differs, so the build reproduces upstream.
- A build takes about 40 min (the patched lld is built from source).
