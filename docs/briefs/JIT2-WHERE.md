# JIT2-WHERE: count where the default engine's time goes now, after JIT2-JUMPS, before the next JIT patch

1. **Goal.** Choose the next JIT2 patch by a count, not a guess (rule of JIT-SPLIT, 22/12). JIT2-JUMPS (app 535) cut
   jumps between modules 65 -> 23 (sh loop), 86 -> 6 (gzip), 35 -> 20 (python3) per 1000 instructions
   (`docs/JIT2-JUMPS.md`). Nobody has split the time that is left. Principle 3 (function gain: unmodified programs and
   emulators run faster) and the owner's speed goal (1.5-2x native).
2. **Measure today** (nightly 25/12, run 51792917486, RAW-SET, times slower than native arm64 on the same runner,
   smaller is better):

   | program | WebKit N2 | Chromium N2 |
   |---|---|---|
   | sh loop | **30.1x** | 37.2x |
   | python3 | **18.0x** | 22.1x |
   | Game Boy Advance | **16.6x** | 20.9x |
   | Game Boy | 12.9x | 15.3x |
   | gunzip / sqlite3 / un7z / gzip / 7z | 7.9 / 7.8 / 7.1 / 6.8 / 4.8x | 9.7 / 8.8 / 8.6 / 8.0 / 6.4x |
   | geometric mean of 10 | 9.1x | 11.0x |

3. **What to count** (stats build of today's engine: `jit-build.yml` `modes=["stats"]`, patches 0001-0009, warm part =
   size 3 - size 1, median of 3, as `tests/jit-split/hops.sh`), for sh loop, python3 and the Game Boy Advance program of
   RAW-SET (add it to `hops-prep.sh` / `hops.sh` as RAW-SET runs it; gzip stays as the control):
   - jumps per 1000 instructions: to another module, inside a module, back to `run`, hand-backs; by the class of the
     module left (`hops.py` rows) **and by the terminator kind** (B / B.cond / CBZ-TBZ / BL / RET / BR-BLR), which the
     stats words carry (`Cx.by_term`) or which a small stats-only addition to `tools/jit2/stats/` adds;
   - share of the warm time (`node --cpu-prof`, Node 24, as JIT-SPLIT): compiled guest code / `kw_run` / compile / rest;
   - inside compiled code, the share of SoftTLB checks: time the same run with a trial switch that is already in the
     engine if one exists, else estimate from the class costs of JIT-COST and say it is an estimate;
   - for each candidate below, its ceiling (% of warm time it could remove at most) from these counts:
     RET prediction (shadow stack in the chained exit), BR/BLR inline cache, self-loop exit and entry, fewer polls on
     forward jumps, page-chunked loop versioning (memcpy/memcmp), anon fast region.
4. **Files.** `tests/jit-split/hops-prep.sh`, `hops.sh`, `hops.py`, maybe `tools/jit2/stats/*.patch` (stats build only,
   never served), and a new section "JIT2-WHERE (date)" at the end of `docs/JIT-COST.md`. Not: `tools/jit2/patches/`
   (the served engine), `vendor/`, `x86jit/` (W10), any served file. No `?v=` bump.
5. **Test (CI run + iPad step; owner 25/12: every reported number from a CI run, local runs only to iterate).**
   `jit-build.yml` (stats) once; the counts and the cpu-prof split run in a CI job (an existing workflow such as
   `jit-cost.yml`, or a small new one that copies `test.yml`'s `concurrency` block), each number with its run id.
   If a new test script is added it ends with `=== SUMMARY ===`. iPad step: none needed for counts (they are the same
   on every host); the chosen patch's own brief will carry the iPad timing.
   Owner rule 2 (25/12): the session thinks and writes; heavy running goes to CI. No long local benchmark loops or big
   local builds (the engine build is CI's job): push, dispatch the one workflow, wait in the background (one sleep-loop on
   the run status), read the log. Local runs only for quick checks (seconds to a few minutes).
6. **Done when.** The new JIT-COST section has, per program, the jump table, the time split and the ceiling of each
   candidate, with CI run ids and the line each number comes from, and names **one** next patch with the largest
   ceiling that adds no hot code (upstream's rule). S then writes that patch's brief. Docs + test scripts only: merge
   without CI after one read by S or G.
