# JIT-FUZZ: random programs, the JIT against the interpreter

kwemu (the engine's AArch64 CPU) has a reference interpreter (one instruction at a time) and a JIT (AArch64 to
WebAssembly). `tests/jit-fuzz/` runs the same random program from the same start state on both and compares everything
a guest can see. Two engines: **base** = the source of the shipped engine (0.3.0-261211-8c60aa6), **jit2** = the same
plus `tools/jit2/patches`.

**Result, 22/12: no wrong result in code that Arm defines, in either engine.** One difference, in jit2 only, on an
instruction whose result Arm leaves open (below).

## Method
- **Forms**: `forms.txt`, 3,313 encodings from LLVM 18's AArch64 tables (all but SVE and SME). The interpreter
  implements 2,526; the others (FP16, MTE, PAuth, ...) and raw random words are a few percent of the words, to compare
  the UNDEFINED case too. Half the words are drawn from one decode group per program, so small groups get their share.
- **Programs**: one instruction (35%) or 2-8, a quarter of all as a counted loop; few registers, so that they use each
  other's results. Branches stay near the program. Some are LDXR ... STXR.
- **States**: 32 per program. Integer edges (0, 1, all ones, sign boundaries), FP values (both zeros, denormals,
  infinities, quiet and signalling NaNs, conversion limits) as 64, 32 and 16 bit lanes, random NZCV, FPCR (FZ, DN,
  rounding, AHP) and FPSR. TLB empty, full, or as the last run left it.
- **Memory**: 4 writable pages (not neighbours in physical memory), one unmapped, one read-only. Bases are often within
  40 bytes of a page end. After a fault, UNDEFINED or BRK both sides are compared, step over the word and go on.
- **Compared at every stop**: X, SP, PC, V, NZCV, FPCR, FPSR, TPIDR, the event and its address, the number of retired
  instructions, all data pages, the exclusive monitor.
- **Engine set-ups**, in turn: chaining (the default), no fused multiply-add (Safari), no SIMD, regions v2, no tail
  calls; and the kernel's single-CPU and SMP builds of kwemu. Every block is compiled on its first entry.
- A mismatch is reduced (words, then registers and flags) and printed with seed and case. Words that Arm calls
  CONSTRAINED UNPREDICTABLE are marked and do not fail the run.

## Numbers
| | base | jit2 |
|---|---|---|
| CI run 50967854257 (4 jobs x 4 seeds x 20 min each) | 18,753,200 programs, 600 M runs, 5.8 G instructions | 14,282,394 programs, 457 M runs, 4.4 G instructions |
| faults compared | 300 M | 228 M |
| forms tested / implemented | 2,526 / 2,526 | 2,526 / 2,526 |
| forms with JIT code of their own (the others call the interpreter) | 2,240 | 2,260 |
| least tested form | CASPAW, 5,486 programs | CASPALX, 4,166 programs |
| mismatches | 0 | 1 (UNPREDICTABLE, below) |
| local run after it, better generator (7 min) | 190,000 programs, 0 mismatches | 187,600 programs, 0 mismatches |

The CI run's one find came from two raw random words, which showed a gap: the generator seldom loaded into its own base
register or moved a base between two accesses, which is what jit2's address planner reasons about. The generator now
does both. **Only the short local run has used that version**; the next dispatch is the long one.

| Decode group | implemented forms | own code, base | own code, jit2 |
|---|---|---|---|
| immediate | 32 | 32 | 32 |
| register | 101 | 101 | 101 |
| branch, system | 60 | 43 | 43 |
| load/store | 410 | 394 | 394 |
| SIMD load/store | 340 | 244 | 244 |
| scalar FP | 141 | 139 | 139 |
| SIMD move | 147 | 147 | 147 |
| SIMD arithmetic | 1,273 | 1,118 | 1,138 (FMULX, FRECPS, FRSQRTS) |
| crypto | 22 | 22 | 22 |

## In JavaScriptCore (WebKit)
`jsc.mjs` runs the same programs in Playwright's WebKit and again in V8 (Node), in the build and set-up the page uses.
Two checks: JIT against interpreter inside each engine, and a hash of every program's states (registers, memory, faults,
retired instructions) in one engine against the other. The second one also sees a wasm engine that compiles kwemu itself
wrongly. A difference only in the payload or sign of a NaN would be reported as its own kind (`NAN`).

**Result, 22/12, x86-64: no mismatch, no program with another result in JavaScriptCore than in V8, no NaN difference.**

What the page picks on WebKit, read in `uk-env.js` and `uk-measure.js`, `vendor/unkernel/web.mjs` and upstream's `kernel/build.sh`:

| | iPhone, iPad | Safari on a Mac | Playwright WebKit, as fuzzed |
|---|---|---|---|
| memory | 32-bit in every browser: only the kernel lowered by wasm-opt is shipped | the same | the same lowering (Binaryen 133, same passes) |
| CPUs | 1; more only if asked for, on an isolated page | the same | one-CPU build, and SMP build on shared memory, one thread |
| tail calls, chaining | off (`KW_JIT_TAIL=0`, item IPAD-JIT) | on | off (`ios`), on (`mac`) |
| regions v2 | off | off | off |
| SIMD, relaxed fused multiply-add, wide multiply | probed when it starts | probed | probed by the same code (`JitHost`): SIMD and wide multiply yes, fused multiply-add no on x86-64 (`iosfma` runs where it is); `iosplain` runs without wide multiply |
| compile threshold | 131,072 instructions | the same | first entry |
| JavaScriptCore | arm64 back end | arm64 (or x86-64) | Linux build, x86-64 and arm64 jobs |

So Playwright shares the kernel's code and JavaScriptCore's wasm front end and optimizer with an iPhone. It does not share
Apple's build, its version or feature switches, memory limits or CPU; only the arm64 job uses the same back end.

| Mode | What it is for | JIT modules compiled by OMG, sample |
|---|---|---|
| `cold` | many short programs, WebKit's own thresholds | 0 of 612 (338 by BBQ, the rest interpreted) |
| `omg` | thresholds at 1, compiles not in the background: optimized from the second or third call | 574 of 612 (94%) |
| `hot` | each program is a loop of 150,000 passes, WebKit's own thresholds, compiles not in the background | 121 of 350 (35%), for 128 programs |

- **How the tier is known**: JavaScriptCore names each function it compiles when its disassembly dumps are on (`Generated
  OMG ...`). The first programs of a run go once more through a browser with the dumps on; the main run has them off.
- In `hot` about one module per program is the loop; the others (exits, first versions of a block) run a few times and cannot
  get hot. A million passes give the same share. With 30,000 passes and background compiles it was 4 of 98.

| Local, x86-64, WebKit 27.2, seed 61, 4 min each | programs, base | programs, jit2 | JIT against interpreter | against V8 |
|---|---|---|---|---|
| cold | 42,496 | 62,976 | 0 | 0 differ |
| omg | 15,872 | 18,176 | 0 | 0 differ |
| hot (3.4 G and 4.3 G instructions) | 5,120 | 6,400 | 0 | 0 differ |

CI has the same on x86-64 and arm64 (jobs `jsc`); `summary` also compares the two machines with each other.

## Does it find bugs?
`mutants/` plants one bug each; `run.sh mutants` fails unless the fuzzer catches it in the right form. The first 8 are caught
(1-7: CI job 157345754506; 1 and 8 again locally with the new generator).

| Planted bug | Class | Programs until caught |
|---|---|---|
| 1 flags dropped before a load/store that faults | flags planner, state after a fault | 7,235 (new generator 1,893) |
| 2 ADCS loses the carry of the carry in | integer flags | 82 |
| 3 page-end check looks at half the access | memory, page crossing | 5 |
| 4 FMIN/FMAX does not flush a denormal Vm (FZ) | scalar FP, FPCR | 24 |
| 5 writeback before the store can fault | state after a fault | 13 |
| 6 STXR accepts a monitor of a larger size | exclusives | 59 |
| 7 UQXTN edge at 2^32 | SIMD saturation | 383 |
| 8 jit2 planner keeps a base after LDR Xn, [Xn] | address planner across instructions (jit2) | 10,739 |

In WebKit (`run.sh jsc-mutants`, a few marked bugs), all 5 are caught:

| Planted bug | Mode | Caught by |
|---|---|---|
| 2, 7 (above) | omg | JIT against interpreter |
| 5 (above) | cold | JIT against interpreter |
| 9 ADC goes wrong after 130,000 passes of a loop | hot (`cold`: 15,616 programs, not seen) | JIT against interpreter |
| 10 FRSQRTS one unit off in one engine, JIT and interpreter alike | cold | JavaScriptCore against V8 only |

9 and 10 stand in for a wasm engine that compiles wrongly; no real JavaScriptCore bug was available to plant.

A bug of kind 1 or 8 needs thousands of programs, so a run of seconds proves little.

## The one difference (jit2, not a bug for valid code)
| | |
|---|---|
| words | `28d5043f` LDP WZR, W1, [X1], #168; `78c5f833` LDTRSH W19, [X1, #95] |
| start | X1 = 0x10004, everything else 0, TLB filled |
| interpreter | X1 = the loaded 0xd4000001, so LDTRSH faults at 0xd4000060 |
| JIT (jit2; base agrees with the interpreter) | the same X1, but LDTRSH reads near the old base: W19 = 0x1d4, no fault |

- **Decided with the Arm pseudocode**, not hardware: LDP with writeback and Rt2 = Rn is CONSTRAINED UNPREDICTABLE
  (`Unpredictable_WBOVERLAPLD`: suppress the writeback, UNKNOWN base, UNDEFINED or NOP), so no valid program has it, and
  llvm-mc warns about it. The interpreter's result is one of the allowed ones. The JIT's is not consistent (two values
  of X1), so if one side is to change it is the JIT.
- **Cause**, read in the source: `stepSym` (mem.zig, patch 0001) tests "is the base loaded?" on the undecoded op. A load
  with an XZR destination is a `generic` op there, so the test looks at the wrong fields; it needs the op `memDesc`
  decoded (`ops.xzrLoad`). The test is only used for writeback forms. Legal neighbours (no writeback, or another
  destination) were run on their own and match.

## Use
```
tests/jit-fuzz/run.sh build base|jit2            # zig 0.16.0, node >= 24; 1-2 min
tests/jit-fuzz/run.sh fuzz jit2 SEED SECONDS     # exit 1 on a mismatch; FUZZ_PROCS=4 for 4 seeds at once
tests/jit-fuzz/run.sh fuzz jit2 1 5 --words 28d5043f,78c5f833    # a given program, random states
tests/jit-fuzz/run.sh fuzz jit2 SEED 1 --config notail --case K  # a reported case (same generator and wasm only)
tests/jit-fuzz/run.sh mutants
tests/jit-fuzz/run.sh page base|jit2             # the page's build; then, with PLAYWRIGHT=.../playwright/index.mjs:
tests/jit-fuzz/run.sh jsc base cold|hot|omg --seed 1 --seconds 60 [--config ios] [--words a,b]
tests/jit-fuzz/run.sh page-mutants; tests/jit-fuzz/run.sh jsc-mutants
```
CI: `jit-fuzz.yml`, by hand (minutes, seed), 8 jobs and 2 in WebKit (`jobs: jsc` runs only these), only 00h-07h Sao Paulo. Run it after a change in `tools/jit2/patches`.

## Limits
- It finds where JIT and interpreter **differ**. A mistake both share, or in a form the JIT hands to the interpreter
  (286 in base, 266 in jit2), is not seen. Nothing was run on real Arm hardware.
- The long jobs run in V8 on x86-64 with memory64, the two WebKit jobs in the page's 32-bit build. No run on an iPhone.
  The SMP build runs on one thread: no races.
- Not generated: code that changes itself, interrupts, page tables that change, large regions (upstream's block fuzz has
  these), SVE and SME.
- Compiled on first entry, so hot-block growth into regions is seen only a little.

`fuzz.zig`, `root.zig`, `build.patch`, `jsc.mjs`, `page.mjs` and `mutants/` build into kwemu and are GPL-2.0-or-later like it; `forms.txt` is
made from LLVM's tables (Apache-2.0 WITH LLVM-exception). Nothing here is served.
