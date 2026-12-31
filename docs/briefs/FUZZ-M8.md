# FUZZ-M8: the jit-fuzz workflow is red every night because one planted bug no longer applies

1. **Goal.** `jit-fuzz.yml` (step "Planted bugs") is the only red workflow of the night round (night-tests on main 500ebb6,
   run 51794964347, and every night since JIT2-JUMPS): `mutant 8-jit2-stale-base: does not build, refresh it`
   (`git apply`: `patch failed: src/a64/jit/mem.zig:790`). The other 7 planted bugs are caught. A red night hides a real
   JIT regression. Principle 1 (same behaviour everywhere): the fuzz is the guard of the default engine.
2. **Measure first.** Today: `OK 7 FAIL 1` (log of run 51794964347, last lines). Cause to confirm: the hunk at
   `src/a64/jit/mem.zig:790` was written against patches 0001-0006; 0007-0009 (or 0006) moved or changed the address
   planner's `memDesc(o)` / `loaded_into_base` code.
3. **Files.** Only `tests/jit-fuzz/mutants/8-jit2-stale-base.patch`. Not: `tools/jit2/patches/` (the engine), `x86jit/`.
   No served file, no `?v=` bump.
4. **Test. Home: CI only** (a test-suite fix; owner 25/12: each test runs in one place). Re-make the mutant against today's
   jit2 tree (upstream 8c60aa6 + `tools/jit2/patches` 0001-0009): the same planted bug (a non-writeback load into its
   own base is taken as leaving the base unchanged), same `# engine: jit2` and `# expect:` lines. If the code no longer
   has that shape, plant the nearest equivalent bug in the planner and say so in the patch's first comment line. Run
   `gh workflow run jit-fuzz.yml --ref claude/fuzz-m8-<n>` (only this workflow); its run id is the proof. No iPad run,
   no local engine build (quick local `git apply --check` is fine); wait in the background with one sleep-loop.
5. **Done when.** "Planted bugs" ends `OK 8 FAIL 0` and mutant 8 is caught (the log line `OK mutant 8-jit2-stale-base:
   caught after N programs`); the run id goes in the PR.
6. **Bumps.** None. Test-only: the worker may merge it when green (history/MANAGERS.md, Worker), or G merges.
