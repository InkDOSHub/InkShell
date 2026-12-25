# JIT2-REGIONS: let a region hold more than 16 blocks (opt-in)

Owner: W7. Area: `tools/jit2/patches/` (new patch, numbered after JIT2-CHAIN-LOOP's 0010), `tests/jit-split/`, `docs/JIT2-JUMPS.md`.
Base: main after #934 (JIT2-WHERE) merges. Do not open the PR before JIT2-CHAIN-LOOP (W11) merges: both rebuild the same jit2 wasm.

## Goal
Fewer exits from full regions in the programs where that row is high (python3, the shell), so warm time falls. The switch is a new
`kwemu.cap=N` knob (default 16, today's bytes). It becomes the default only in a later item, with the owner's go.

## Today's measure (JIT2-WHERE, #934, counting run 51852236832, per 1000 guest instructions, smaller is better)

| | sh | gz | py | gb |
|---|---|---|---|---|
| jumps to another module | 21.4 | 5.7 | 22.2 | 9.0 |
| exits from a full region | 3.26 | 1.71 | 8.31 | 1.23 |

A jump between modules costs 7.5-16.4 ns. Ceiling if every full-region exit went away: py 62-136, sh 24-53 ns per 1000 instructions
(an upper bound).

## History to respect (read first, do not redo)
- `docs/JIT2-JUMPS.md`: going **down** from 16 to 12 seats cut jumps (sh 63 -> 40, gzip 85 -> 7), because a full region is closed for good
  and its hot targets cannot join. python3 did not move. realbench did not move (10,970 vs 11,090 ms WebKit). gzip's module bytes rose 51%
  at 14 seats.
- Upstream (`.agents/kwemu.md`, Rejected designs; JIT-COST "What this means for a design") tried bigger regions and lost cycles to code size.
- So a bigger cap is a hypothesis, not a known gain. The new data point is the learned-jumps rule (0008/0009): with it, extra seats go to hot
  targets, not to cold blocks in address order, which upstream's attempt did not have.

## Approach
1. No code first: run hops with `kwemu.seats=12,14,16` on today's build to confirm python3's full-region exits stay at the 16 limit
   (if exits fall at 12 or 14, the limit is not the cap and this item stops with a note).
2. Patch: raise the hard member limit (find the constant and any field that stores a member index in 4 bits, such as
   `compiled | member << 16`), behind `kwemu.cap=N`, N in {16, 24, 32}. Seats stay 12 by default; the cap only lets the learned-edges
   step keep adding hot targets after the first 12.
3. Count again (stats build) and time (trial build) for cap 16/24/32.

## Tests
- jit-build at the final head, really built (sha and size in the PR).
- jit-fuzz: the kwemu suite plus the long fuzz with `KWEMU_JIT_CHAIN=1`, 3 seeds, 0 differences, with cap=32 forced on in the test build.
- hops (counts) and time for sh, gz, py, gb, median of 3 with ranges.
- RAW-SET A/B in the same slot: `jit2@jittail=0,jit2@jittail=0&kwemu=cap=24,jit2@jittail=0&kwemu=cap=32`, both browsers.
- realbench, both browsers.
- Module bytes per program, cap 16 vs 24 vs 32.
- Kept set: test, tidy, plus the full 8 if any served file changes (the jit2 wasm does).

## Speed target per row (warm time vs cap 16, same slot, `jittail=0`, smaller is better)

| row | target | why |
|---|---|---|
| python3 | at least -3%, outside the run-to-run range | largest full-region row (8.31/1000) |
| sh loop | at least -2%, outside the range | second row (3.26/1000) |
| gzip, gb | no worse than the range | few full-region exits; guards against code-size loss |
| realbench total | no worse than the range | the whole-system check that 12 seats did not pass |
| module bytes | under +25% | upstream's loss |

## Done when
- Go: python3 or sh warm time falls by more than the run-to-run range in both browsers, realbench is not worse, module bytes rise less
  than 25%, fuzz 0 differences. Then the knob ships off by default, and a later item asks the owner about the default.
- No-go: the same numbers in a short note in `docs/JIT2-JUMPS.md` and no engine change merged. A clear no-go is a finished item.
- After a go in CI: iPad numbers through D (realbench and python3, cap 16 vs the best cap), only with the owner's go in D's tab.
- Every number carries its CI run id. Ends with `=== SUMMARY ===` in each new test script.

## Risks
- Code size (upstream's loss). Bigger modules also recompile more on a TLB miss inside a loop (watch 7-Zip and mGBA).
- iPhone/iPad run without tail calls (`jittail=0`); the A/B must use it.
- Same build output as JIT2-CHAIN-LOOP: rebase on it, never run both A/Bs in the same slot.
