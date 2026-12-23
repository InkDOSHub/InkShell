# Trend scoreboard (NIGHTLY)

`.github/workflows/nightly.yml` runs once a night on main (03:07 São Paulo) and comments one row on issue #694. The rows live
there, not in this file: main only changes by PR, and a PR per night would be noise. Each comment carries its numbers in a
hidden line, and the next night reads them back (only from comments written by the workflow itself). The run's artifact
`nightly` (kept 90 days) has every number.

| column | from | better |
|---|---|---|
| compat | `compat-score.yml`: everyday commands that work, plain and after `apk add` | bigger |
| realbench | `realbench-ci.yml`: total time / native Alpine on the same runner | smaller |
| CTS pass | `vk-cts-full.yml`: passed / supported cases, over the shards that gave a result | bigger |
| RAW-SET | `raw-set.yml`: unmodified Alpine programs / native, geometric mean (until 23/12 two numbers: the old engine → JIT2) | smaller |
| vkmark | `raw-set.yml`: frames per second in the guest, geometric mean, default engine | bigger |
| worse | numbers worse than on every earlier night compared | smaller |

## The second part: NIGHT-TESTS (pass or fail)

When the scheduled NIGHTLY ends, `.github/workflows/night-tests.yml` runs 39 more workflows on main, at most 6 at once: the
ones that no longer start on main (#886) and a few that nobody else runs at night. Its result goes on top of the same comment,
reds first, with the step that failed and whether it was already red in the last round. If NIGHTLY wrote no comment, it writes
its own. It does not run when main is still the commit of the last round. List: `tests/night-tests.mjs`. By hand: Actions,
NIGHT-TESTS, Run workflow (`only` = some names, `post` = write the comment).

## What is flagged

- **Counts (compat, CTS):** any loss. They repeat exactly on the same commit.
- **Times and frames:** 5% or more worse than the median of up to 5 earlier nights **on the same CPU**. Only when it is also
  worse than every one of at least 3 such nights is it marked "new" and counted in the "worse" column.

**realbench, headers on from 2026-12-24.** The real site sends cross-origin isolation headers and the test server did not, so the
earlier rows measured a slower way to run programs that visitors do not get. On one machine (EPYC 7763, 5 rounds in turns, run
51302626760, WebKit): 7.0x native without the headers, 3.4x with them. The two are kept under different names and never compared.

Why per CPU: GitHub's arm64 runners are Neoverse-V3 or N2, and the ratio to native is not the same on both. Two RAW-SET runs
of the same served code (50946419708 and 50948049847) differed by up to 59% per program when their machines were mixed, which
would have flagged 17 RAW-SET numbers. Compared per CPU, two are over 5%, the larger one 5.3%.

The `RAW-SET` medians in `COMPARE.md` mix both CPUs. Per CPU, geometric mean over the programs, default → `?jit2=1`:

| CPU | WebKit | Chromium |
|---|---|---|
| N2 | 14.8x → 11.9x | 16.5x → 13.8x |
| V3 | 11.3x → 8.7x | no machine drawn |

These are runners, not a device. To run it by hand: Actions, NIGHTLY, Run workflow (`post` writes the comment).
To try the report on saved logs: `LOGS=dir node tests/nightly/report.mjs` (`dir` = `jobs.json` + one `<job id>.txt` each).
