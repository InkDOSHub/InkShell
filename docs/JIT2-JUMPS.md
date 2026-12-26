# JIT2: fewer jumps between compiled modules (design 22/12, both steps built and measured 23/12)

**Where it stands:** on by default since app 535: patches 0007-0009 in `tools/jit2/patches/`, 12 seats and learned jumps. Off again for a comparison: `?kwemu=edges=0.seats=16`. Gate 2 was passed on 23/12 (below).

Numbers come from `docs/JIT-COST.md` (JIT-HOPS) unless a line says otherwise.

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
Patch 0007 (`kwemu.seats=N`). `tests/jit-split/hops-prep.sh` and `hops.sh`, counting engine from run 51053418133, Node 24, warm part, median of 3 (range), smaller is better:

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

realbench cannot judge this work: JIT2 itself is a tie there. Its time is mostly calls between a program and Linux; Linux alone is 6% (GAP-MAP, #881). RAW-SET judges it; realbench only shows that nothing is lost.

**RAW-SET** (same run, time against `?jit2=1` with 16 seats, smaller is better; two machines per browser, median of 3 each; * = the ranges do not overlap):

| 12 seats | WebKit `jittail=0`, 1 | WebKit `jittail=0`, 2 | Chromium, 1 | Chromium, 2 |
|---|---|---|---|---|
| sh loop | -28%* | -18%* | +1% | -15%* |
| 1,000 short programs | +4%* | +1% | +2% | +5% |
| gzip | -68%* | -65%* | -52%* | -47%* |
| gunzip | -7% | -4% | +4%* | -3% |
| python3 | -9%* | -18%* | -4% | -3%* |
| 7z | -23%* | -24%* | +3% | -3%* |
| 7z x | -9%* | -8%* | -5%* | -14%* |
| sqlite3 | -4% | -6% | +5%* | +1%* |
| Game Boy | -8%* | -8%* | -4%* | -7%* |
| Game Boy Advance | +27% | -25%* | -3% | +5% |
| **geometric mean** | **0.83** | **0.80** | **0.93** | **0.91** |

14 seats: 0.88, 0.82, 0.93, 0.93. Step 1 is a clear gain on average, but gunzip and sqlite3 lose 4-5% on one Chromium machine (limit 3%), and it compiles more code (below).

## Step 2 built (23/12)
Patch 0008 (`kwemu.edges=1`). It differs from the plan above in one point: **a small shared table instead of two counters per block.**

- While blocks are interpreted, `run` samples one jump in 16 into a table of 2,048 edges (from, to, count): 16 KiB, taken from the op arena, so the engine's memory does not grow. Two counters per block would take 256 KiB for 32,768 blocks.
- A full set halves its rarer edge, so old edges fade and a hot one gets in within a few samples.
- When a block compiles, its region takes the block with the most jumps to and from the members, again and again, up to `kwemu.seats`. A block needs 3 samples. If no edge is known, the old rule applies.
- Nothing is added to compiled code. Growth, self-loops and closing are unchanged.
- An edge only orders candidates. Whether a block may join is tested on the block as before, so a stale edge can cost speed, never correctness.

### Counted (trial kernel of run 51325948069, Node 24, warm part, median of 3)

| jumps to another module per 1000 instructions, smaller is better | sh loop | gzip | python3 |
|---|---|---|---|
| today | 65.1 | 85.5 | 34.8 |
| 12 seats (step 1) | 42.0 | 6.9 | 30.2 |
| learned, 16 seats | 48.5 | 74.5 (53-96) | 24.9 |
| **learned, 12 seats (step 2)** | **22.6** | **5.5** | **19.7** |

| KiB compiled in the whole run, smaller is better | sh loop | gzip | python3 |
|---|---|---|---|
| today | 1,659 | 231 | 2,463 |
| 12 seats (step 1) | 2,201 (+33%) | 321 (+39%) | 2,904 (+18%) |
| **learned, 12 seats (step 2)** | **1,467 (-12%)** | **252 (+9%)** | **1,842 (-25%)** |

Gate 1 is passed: far more than 20% fewer jumps, none worse, bytes within 25%. Both parts are needed: learned jumps alone leave gzip's loop outside a full region.

### Timed in Node (x86-64, V8, seconds, median of 5 rounds in turns; two sets ran side by side, so the spread is wide)

| | today | 12 seats | learned, 12 seats |
|---|---|---|---|
| sh loop | 7.44 (6.58-8.68) | 8.09 (6.11-8.28) | 5.79 (5.00-6.92) |
| gzip | 4.59 (3.98-5.45) | 2.69 (2.42-3.13) | **2.35 (2.17-2.75)** |
| python3 | 6.95 (5.57-7.53) | 6.39 (5.68-6.66) | 5.63 (5.39-6.77) |
| 400 x `true` | 0.84 (0.74-0.95) | 0.83 (0.80-1.14) | 0.91 (0.81-0.96) |
| **no tail calls:** sh loop | 11.79 (10.83-12.30) | 10.66 (7.67-10.93) | **6.84 (6.68-8.32)** |
| gzip | 5.67 (5.14-6.75) | 3.05 (2.27-3.08) | **2.46 (2.16-3.05)** |
| python3 | 7.79 (6.99-8.86) | 7.12 (6.06-8.37) | 6.04 (5.08-7.18) |
| 400 x `true` | 0.92 (0.69-1.07) | 0.82 (0.73-1.01) | 0.79 (0.73-0.88) |

Bold: no overlap with today. 

### Gate 2: RAW-SET in the page, both browsers (23/12, trial kernel, time against today, smaller is better)

| learned, 12 seats | WebKit `jittail=0`, 1 | WebKit `jittail=0`, 2 | Chromium, 1 | Chromium, 2 |
|---|---|---|---|---|
| **geometric mean of 10 programs** | **0.72** | **0.70** | **0.81** | **0.81** |

1,000 short programs (`spawn`) were 11% slower on the first WebKit machine, with overlapping ranges, and 0%, +2% and 0% on the others: noise by the rule of the gate. The rows of each machine are on #694 (23/12).

### Correctness
- The engine's unit tests pass in all six setups (base, chaining, v2, v2 without tail calls, no SIMD, no FMA).
- **The first fuzz runs hardly tested this patch:** a fuzzed block compiles within 200 instructions, too early for 3 samples at one in 16. In a test build every jump is now noted, one sample is enough, and the test fails if no region was built from a learned jump. With that: 1,800 programs against the interpreter, 236 regions from learned jumps, 0 differences; then 15,000 more with chaining, as in the page (seeds from 100001, 200001 and 300001), 1,089 such regions, 0 differences. These are test-build switches; the engine's code is the same bytes as in the trial kernel (only symbol names differ).

## Measuring it again
`python3 tests/jit-split/rawset-cmp.py *.log` compares the logs of RAW-SET jobs (`VARIANTS=jit2,jit2@kwemu=edges=0.seats=16`). Without a runner: `hops-prep.sh DIR`, then `hops.sh DIR` (counts, needs `stats.wasm`) or `time.sh DIR 5 kwemu.edges=1,kwemu.seats=12` (seconds, needs `trial.wasm`). The longer fuzz: in the engine's tree with the patches applied, `zig build test -Dcpu=baseline -Dkwemu-a64-fuzz=5000 -Dkwemu-a64-fuzz-seed=N` (its last part, the guests, needs `qemu-aarch64`; `KWEMU_JIT_CHAIN=1` as in the page).

## JIT2-REGIONS step 1: no-go for a bigger cap (25/12)
Brief `docs/briefs/JIT2-REGIONS.md`. Step 1 asks: does python3 leave regions because they hit the 16-block limit? If its
full-region exits already fall at 12 or 14 seats, the limit is not what stops it, and the item ends here.

Counts come from the counting engine (jit-build run 51847898384) with hops.sh at `kwemu.seats=12`, `14` and `16`. All of them
are from run [51854784117](https://github.com/InkDOSHub/InkShell/actions/runs/51854784117), `.github/workflows/jit2-regions.yml`.
Values are per 1000 guest instructions, median of 3 (range in brackets); smaller is better.

| seats | | sh | gz | py | gb |
|---|---|---|---|---|---|
| 12 (default) | jumps to another module | 23.5 (22.4-26.4) | 5.3 (2.4-5.7) | 20.7 (20.0-23.4) | 8.6 (7.9-8.8) |
| | exits from a full region | 3.9 (1.7-4.5) | 0.0 (-0.7-2.8) | 6.9 (6.7-12.1) | 1.2 (0.6-1.3) |
| 14 | jumps to another module | 33.7 (33.4-34.3) | 4.5 (4.4-6.0) | 20.7 (20.2-26.1) | 10.1 (9.5-10.2) |
| | exits from a full region | 10.7 (10.0-11.9) | 1.4 (-1.2-1.4) | 7.7 (2.5-10.0) | 1.2 (0.7-1.8) |
| 16 | jumps to another module | 47.7 (45.7-48.8) | 65.5 (40.1-65.8) | 22.4 (22.3-26.7) | 9.4 (9.2-9.5) |
| | exits from a full region | 23.4 (21.4-24.8) | 32.0 (19.8-32.1) | 13.8 (10.8-17.3) | 3.7 (2.0-3.9) |
| | KiB compiled, 12 / 14 / 16 | 1464 / 1408 / 1197 | 283 / 276 / 222 | 2097 / 2082 / 1884 | 3246 / 3181 / 2716 |

- **python3's full-region exits are lowest at 12 seats** (6.9) and highest at 16 (13.8). Its jumps between modules do
  not move (20.7, 20.7, 22.4; the ranges overlap). Regions close when their seats run out, which happens at 12 today, not
  at the 16-block limit. Each extra seat goes to a block the region then leaves from, not to a hot target that keeps
  python3 inside.
- **sh and gzip get worse as seats rise** (sh 23.5 → 47.7, gzip 5.3 → 65.5). This is the result JIT2-JUMPS already
  recorded, now with the learned-jumps rule (0008/0009) in the engine.
- **Code shrinks with more seats** (python3 2097 → 1884 KiB), so code size is not the loss here: the extra exits are.

**Verdict: no-go.** Raising the 16-block cap only helps if seats beyond 12 lower the full-region exits, and at 14 and 16
they raise them. No engine patch (`kwemu.cap`) was written. The full-region exits that JIT2-WHERE counted are regions
closing at 12 seats. A cut there would come from choosing which blocks get a seat, not from raising the cap. For the jumps
python3 makes, RET (10.2 per 1000) and BR/BLR (6.2) leaving a module stay the next largest rows (JIT-COST, JIT2-WHERE).

## JIT2-RET step 1: no-go for a return-prediction stack (26/12)

Brief: `docs/briefs/JIT2-RET.md`. Question: would a small return stack pay? It would push the return address at each call
(BL, BLR, and BLs folded into their block) and, at a RET that leaves its module, jump straight to the predicted module.
Counted, not built: `tools/jit2/stats/0003-stats-return-stack.patch` simulates 16-, 32- and 64-entry stacks in the counting
engine. `0001` was rebased onto patch 0010, so `build.sh stats` works again. Measured with `tests/jit-split/ret.sh` and
`ret.py` (workflow `jit2-ret.yml`, counting engine from jit-build run 51923491980):
- counts: size 3 − size 1, median of 3 runs;
- price of a jump to another module, and of one store in compiled code (shape bench, `k_fall_st` vs `k_fall_alu`);
- warm time of each program in today's engine, median of 5 runs.

Per 1000 guest instructions, 64 entries (16 and 32 give the same hit rate). Local run, Node 24, 0 runs missing. Bigger net is
better:

| program | calls | RET exits | hit rate | push paid | net, cautious..best | run-to-run range |
|---|---|---|---|---|---|---|
| sh loop | 21.1 | 6.9 | 99% | 8-14 ns | +1.7..+4.0% | 7.6% |
| gzip | 4.5 | 0.4 | 100% | 2-3 ns | 0..+0.2% | 10.9% |
| python3 (w5) | 23.4 | 9.9 | 100% | 8-15 ns | +2.8..+6.2% | 5.8% |
| mGBA | 22.3 | 3.1 | 99% | 8-14 ns | +0.4..+2.2% | 3.8% |
| python3 (realbench's step, 30,000 lines) | 17.0 | 8.8 | 89% | 6-11 ns | +1.4..+3.1% | 9.3% |

The net is computed as follows:
- **Saved** = RET exits × hit rate × the price of a jump to another module (6.6-12.3 ns).
- **Paid** = (calls + RETs) × the price of a store in compiled code (0.18-0.32 ns): a push at each call and a check at each
  RET. This store goes through SoftTLB, so it costs more than a push to a table would. Paid is therefore an upper bound.
- **Cautious end** = the lowest saved minus the highest paid.

- **The stack predicts almost every RET** (89-100%, already at 16 entries). The cost is not in prediction. It is in how
  few RETs leave their module: 0.4-9.9 per 1000, against 17-23 calls that would all pay for a push.
- **RET exits swing from run to run.** RET exits = RET runs − RETs that stayed. Which RETs stay depends on when modules got
  compiled (in the background). For gzip, size 3 − size 1 even went below 0 in one run (−0.14, 0.39, 1.44). So exits are
  medians. A run with no exits gives no hit rate, and the rate is capped at 100%: a few stays miss the counter, which makes
  hits − hit_stay read up to 0.06% above the exits.
- **CI runs.** Two runs of jit2-ret.yml count as failed rounds; a third was red on purpose:
  - 51928449835 was green but **invalid**. realbench's `report.py` writes `report.json`, and the guest root is read-only,
    so the program failed at once. Its row was garbage, and the "GO" it printed came only from that row.
  - 51929452522 was **red**. The guest has no `cp` link (apk runs with `--no-scripts`; now `busybox cp`), and the first
    sanity check also dropped real, noisy runs.
  - 51923421781 was red on purpose: the first push had `STATS_RUN=0`.

  On the four programs that ran, both CI runs agree with the table: python3 +3.2..+6.9% and +1.0..+3.5%, sh +1.8..+4.0%
  and +1.9..+5.1%. No confirming run was made, to save CI.

**Verdict: no-go** by the brief's rule, at the cautious end:
- No program loses more than 3%, so that part of the rule is met.
- But neither sh nor python3 gains more than its own run-to-run range: python3 +2.8% against 5.8%, sh +1.7% against 7.6%.
- At the best end, only python3 (w5) clears its range, and only just (+6.2% against 5.8%).

No engine patch was written. To get past this, a stack would need RETs that leave their module far more often than today,
or a push cheaper than a store. Going by the rows above, the gain is 1-4% at most, smaller than the noise of the
measurements.

## Closing measurement: chaining without tail calls on by default (26/12)

One RAW-SET dispatch on main @4aeee91, run [51950713868](https://github.com/InkDOSHub/InkShell/actions/runs/51950713868)
(4 cpu jobs, 45/45 checks each, 10 programs, median of 3). Geometric mean of time ratios, smaller is better:

| machine | `jittail=0` vs tail calls | `jittail=0&kwemu=chain=1` vs `jittail=0` | `chain=1` vs tail calls |
|---|---|---|---|
| WebKit 1 | 1.18 | **0.88** | 1.04 |
| WebKit 2 | 1.13 | **0.87** | 0.98 |
| Chromium 1 | 1.08 | **0.88** | 0.95 |
| Chromium 2 | 1.14 | **0.91** | 1.04 |

- Without tail calls (the iPhone/iPad setup) jumps between modules still cost 8-18% of the time. Patch 0010 (`kwemu.chain=1`)
  wins it back, ending within ±5% of tail calls on. So `kwemu.chain=1` goes on by default (PR #982, `uk-env.js`); with tail calls
  the kernel ignores it, and `?kwemu=chain=0` turns it off for a comparison.
- The owner's iPhone check of 0010 (3410-3440 against 3480 ms) used realbench, which cannot see JIT changes (above: JIT2
  itself ties there).
- **Grouping is closed (no-go):** after steps 1-2 there are 5.7-22 jumps per 1000 instructions left, worth a few % at most
  (JIT2-WHERE ceilings), and both changes aimed at them were no-go (JIT2-REGIONS, JIT2-RET). No further region change.
