# JIT2: fewer jumps between compiled modules (design, 22/12)

A design to review. Nothing here is built. Numbers come from `docs/JIT-COST.md` (JIT-HOPS) unless a line says otherwise.

## The problem
The JIT compiles guest code into WebAssembly modules of up to 16 blocks (a *region*). Inside one, registers stay in locals. A jump to a block outside it stores the registers, looks the target up, tail-calls the other module and loads them again.

| per 1000 guest instructions, warm | sh loop | gzip | python3 |
|---|---|---|---|
| jumps to another module | 65 | 86 | 37 |
| of them leaving a full region | 39 | 45 | 31 |
| of them leaving a self-loop's own module | 16 | 38 | 0.2 |

One costs about 9-17 ns in Chromium and in one of two WebKit runs; the other WebKit run, on another machine, gave 15-44.

**The iPhone pays more per jump.** Chaining needs WebAssembly tail calls. They are off on phones (upstream: one kernel was 13% slower; here they also killed the iPad's tab on 13/12, IPAD-JIT #556). Then every such jump goes back through `run`: **1.7-2.3 times dearer in CI WebKit**, 2.2-2.9 in Chromium (run 51049931550). Fewer jumps helps both paths, and the iPhone most. The iPhone itself was not measured.

## What upstream tried, and why it lost
All measured by upstream on x86-64 with V8 (`.agents/kwemu.md`, Rejected designs), on Perl, node, python, a C build and a shell process loop. gzip was not in the set.

| tried | jumps | time | why it lost |
|---|---|---|---|
| regions of 32 and 64 blocks | -4 to -25% | +2 to +17% | more compiled code, instruction-cache misses |
| regions from recorded edges, with copies | -27 to -32% | +3 to +4% | module bytes +10 to +80% |
| registers as parameters, links per target | - | +4 to +17% | more code per block and per module |
| module format v2 | none | +20 to +34% | a full prologue and epilogue per cluster |
| self-loops at home in a region | - | slower (1150 against 1880 MIPS) | the loop no longer runs as a plain `loop` in a small module |

Their rule from this: **a change pays only if it adds no hot code.**

Regions from recorded edges **without** copies were tried too: "region shapes barely change", +0.7% time, +1.3% instructions for the recording. That was on 4 December, before upstream's #323 changed how regions form and grow. In the model below, filling seats by address first and only then by recorded edges still gives about 70-80% of the gain (sh, python3, sqlite), so that order explains little of it. **The difference is not explained**, which is a reason to count in the real engine before believing the model.

## The simulation
`tests/jit-split/regions.cpp` replays a QEMU trace through kwemu's rules for blocks, first regions and growth (no engine code). Jumps to another module per 1000 instructions; median of 5 start points (range); smaller is better:

| choice of the 16 seats | sh loop | gzip | python3 | sqlite |
|---|---|---|---|---|
| **real engine, counted** | **65** | **86** | **37** | - |
| model, today | 70 (70-72) | 101 (101-102) | 47 (46-53) | 44 (42-45) |
| **first region takes 14** | **49** (49-50) | **14** (13-14) | 48 (44-51) | 42 (41-43) |
| first region takes 12 | 50 (50-51) | 14 (14-14) | 50 (45-51) | 42 (41-44) |
| first region takes 8 | 57 | 14 | 51 | 43 |
| learned jumps, 16 seats | 23 | 30 (30-32) | 32 (28-35) | 22 |
| learned, two counters per block, 16 seats | 27 (27-28) | 34 (9-34) | 35 (30-38) | 28 (27-29) |
| **learned, two counters, 12 seats** | **30** (27-30) | **11** (11-13) | **33** (30-37) | **30** (29-32) |
| swap cold members out (exact heat) | 47 | 14 | 46 | 43 |
| perfect knowledge of the jumps, 16 seats | 23 | 30 | 27 | 24 |

Instructions compiled in total (the code-size side):

| | sh loop | gzip | python3 | sqlite |
|---|---|---|---|---|
| today | 10.7 k | 3.5 k | 38.8 k | 11.3 k |
| 14 seats | +9% | +14% | 0% | +12% |
| learned, two counters, 12 seats | +13% | +22% | +1% | -2% |

**How far to trust it:** the model is 8%, 18% and 28% above the real count for sh, gzip and python3, and it splits the jumps by kind of module as the real engine does. Differences under about 25% mean nothing. The traces are small inputs replayed many times. It counts jumps, not time.

**Checked in the real engine:** gzip from 8 different starting points gives 62-67 jumps each time (a pipeline with `cksum`, so lower than the 86). So it is not luck: today's rule always lands in the bad state there. A first version of the model said "15 or 103 by chance"; that was a mistake in how it counted a block's heat.

## Why today's rule loses
1. **A first region fills all 16 seats**, from the page in address order and then along branches, warm or not. A full region is closed for good, so the hot targets it leaves to can never join.
2. **A small loop may join only by growth.** Next to a full region it stays apart, and each pass through it costs two jumps. That is gzip.
3. **Nothing ranks blocks by the jumps between them.** Ranking by heat alone does not help either: 73 against 72 for sh, 42 against 41 for sqlite (first version of the model).

## Steps
| step | change | cost in emitted code | model says |
|---|---|---|---|
| **1. Free seats** | a first region takes at most 14 blocks; the last 2 are for growth | none per block; more regrowth compiles | gzip -86%, sh -30%, python3 and sqlite no change |
| **2. Learned jumps** | two successor counters per block, kept by the interpreter until the block compiles; seats go to the block with the most jumps to and from the members; then 12 seats | none in compiled code; the interpreter does a little more per block | all four -30% or more |

Step 1 is one number, so it goes first and tests the model. Step 2 only if step 1's real counts agree with the model. Swapping members of full regions is dropped: it gives about the same as step 1 here and needs counts in compiled code.

## Risks
- More, smaller compiles early: short commands could get slower (RAW-SET `spawn` is part of the gate).
- A small loop inside a larger function: a TLB miss there hands back from a bigger module. Upstream found loops slower as **home** members; as guests they keep their own module too. Watch 7-Zip and mGBA.
- Step 2 slows the interpreter (upstream: +1.3% instructions).
- Correctness: member choice does not change what a member computes. The kwemu suite and JIT-FUZZ run anyway.

## Gate
Per step, on against off with a kernel switch in the same build, interleaved, median of 3 or more:

1. **Count first** (stats build): at least 20% fewer jumps to another module on one of the programs, none more than 5% worse, and bytes compiled up by at most 25%. Otherwise stop.
2. **Then time:** RAW-SET in Chromium and WebKit, **with and without tail calls**. Keep it if the geometric mean improves and no program loses more than 3%.
3. PERF-GAME `r-corr` and `r-scene`: no loss.
4. The iPhone, before JIT2 becomes the default.

The bytes limit was 10% in the first draft. It is 25% now because the programs' whole compiled code is small and most of the rise is recompiling; the time gate decides.

**No gain in time is promised.** Jumps between modules take 18-53% of the time in the shell loop and 36% or more in gzip (JIT-HOPS), so that is the ceiling.

## Step 1 counted in the real engine (23/12)
Patch 0007 (`kwemu.seats=N`, `tools/jit2/trial/`, not in the served bundle). `tests/jit-split/hops-prep.sh` and `hops.sh`, counting engine from run 51053418133, Node 24, warm part, median of 3 (range), smaller is better:

| jumps to another module per 1000 guest instructions | sh loop | gzip | python3 |
|---|---|---|---|
| 16 seats (today) | 63.1 (62.6-65.2) | 85.5 (85.5-85.5) | 30.1 (28.1-34.0) |
| 14 seats | 49.6 (49.3-52.0) | 10.0 (7.9-11.7) | 26.5 (26.1-27.2) |
| 12 seats | 39.8 (38.3-42.2) | 6.9 (5.9-9.6) | 27.3 (25.1-29.7) |

- sh and gzip fall as the model said. python3 at 12 seats overlaps with today, so it is not a gain.
- Earlier times (V8 with tail calls, issue #694, comment 7953014892): only gzip got faster for certain, 7z looked slightly slower, and gzip's module bytes rose 51% at 14 seats (limit 25%).
- **realbench: no change** (run 51323607500, median of 3 rounds in turns, all 24 runs OK, total ms, smaller is better):

| engine | WebKit, `jittail=0` | Chromium |
|---|---|---|
| default | 10,970 | 10,000 |
| `?jit2=1`, 16 seats | 10,940 | 9,860 |
| 14 seats | 10,880 | 9,930 |
| 12 seats | 11,090 | 10,100 |

realbench cannot judge this work: JIT2 itself is a tie there. Its Linux part is many short programs, and a block compiles only after 131,072 instructions. RAW-SET judges it; realbench only shows that nothing is lost.

## Step 2 built (23/12)
Patch 0008 (`kwemu.edges=1`, `tools/jit2/trial/`, off by default, not in the served bundle). It differs from the plan above in one point: **a small shared table instead of two counters per block.**

- While blocks are interpreted, `run` samples one jump in 16 into a table of 2,048 edges (from, to, count): 16 KiB, taken from the op arena, so the engine's memory does not grow. Two counters per block would take 256 KiB for 32,768 blocks.
- A full set halves its rarer edge, so old edges fade and a hot one gets in within a few samples.
- When a block compiles, its region takes the block with the most jumps to and from the members, again and again, up to `kwemu.seats`. A block needs 3 samples. If no edge is known, the old rule applies.
- Nothing is added to compiled code. Growth, self-loops and closing are unchanged.
- An edge only orders candidates. Whether a block may join is tested on the block as before, so a stale edge can cost speed, never correctness.
