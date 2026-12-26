# JIT2-RET: a return-prediction cache for RET that leaves a compiled module

## Goal
Make guest returns (RET) that leave a compiled module cheaper, so call-heavy programs (python3, sh) run faster, without
slowing anything else. A RET today ends the block and goes back through the transfer path; a small shadow stack (push the
return target's compiled entry at BL, pop and compare at RET) could jump straight to it.

## Measure today (main, JIT2 = 8c60aa6 + 0001-0009; 0010 CHAIN-LOOP in #948)
From `docs/JIT-COST.md` (JIT2-WHERE ceilings, ns saved per 1000 guest instructions if the event were free; bigger is better):
| candidate | sh | gz | py | gb | hot cost added |
|---|---|---|---|---|---|
| RET shadow stack | 47–103 | 3–6 | 76–167 | 20–44 | a push at every BL (3–18 per 1000 instructions) |
| BR/BLR inline cache | 9–19 | 0 | 46–101 | 21–46 | a compare at every BR/BLR |
RET exits per 1000 instructions: 0.4–10 (python3 10.2). Bigger regions were a no-go (JIT2-REGIONS, #937), so RET is the
largest jump ceiling left. Upstream reports a 64-entry shadow stack predicts 68–86% of returns. The risk is the push cost
at every BL, which can eat the gain (InkSoC's x86 lesson in JIT-COST: chaining returns helped sort, not fib).

## Step 1: count before building (stats build only, no engine change)
- Add a counter patch in `tools/jit2/stats/` (not `patches/`, so it does not touch #948's files): simulate a 16/32/64-entry
  shadow stack in the stats build and count, per program (sh, gz, py, gb from the JIT-HOPS set, plus realbench's python):
  BLs per 1000, RETs leaving a module per 1000, and the predictor's hit rate.
- Estimate net: (RET exits × hit rate × the measured per-jump cost 7.5–16.4 ns) minus (BLs × push cost). Price the push
  with the shape bench (a block with one extra store to a fixed table), not a guess.
- Go to step 2 only if the net is positive by more than the run-to-run range for python3 or sh, and no program in the
  set is predicted to lose more than 3%.
- If not: a no-go note in `docs/JIT2-JUMPS.md` with the numbers. A clear no-go is a finished item.

## Step 2: build it (only after a go, and only after #948 merges: same patch folder and bundle)
- `tools/jit2/patches/0011-...` behind a kernel word `kwemu.ret=1` (uk-env.js keeps only `[a-z0-9_]+=[0-9]+`), off by
  default. The stack is per CPU, cleared on context switch, TLB flush and code invalidation. A miss falls back to today's path.
- Must work without tail calls (the iPhone/iPad setting, `jittail=0`).

## Test
- Fuzz (tests/jit-fuzz): 0 mismatches with `ret=1`, mutants OK, attempt 2 on jsc-arm, as CHAIN-LOOP did.
- RAW-SET A/B in the same build, interleaved, median of 3, both browsers, `jittail=0` included: ret=1 vs off. Report python,
  sh, un7z, sqlite, gba, vk; smaller time is better.
- New test scripts end with `=== SUMMARY ===`.

## Gate
jit-build commit=1 at the exact final head, then the full 8 at that head (x86-m3, guest-bridge, guest-programs, test,
tidy, catup-page, worker-start, wasm-many), plus fuzz and the raw-set A/B. Bump `?v=` of changed served files.

## Done when
- Go: python3 or sh warm time falls by more than the run-to-run range in both browsers, no program loses more than 3%,
  fuzz 0 differences. The knob ships off by default; the default (and the iPad run through D) is a later step with the
  owner's go.
- No-go: the numbers in `docs/JIT2-JUMPS.md`, no engine change merged.
