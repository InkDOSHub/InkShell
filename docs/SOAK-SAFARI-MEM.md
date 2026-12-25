# Safari memory soak findings (2026-12-24, test branch only)

- 2 h full soak (WebKit): WebKitWebProcess anon grows ~1.8 MiB per round within a page load; reload frees most.
- Heat tests (30 min each): skipping disk, python, git, compile, pipes, swap or bg alone does not stop the rise.
- Probe-only (1 short shell command per round): ~0.4 MiB per command, independent of output size (14 KB output: +25%) and of term.clear().
- Test-driver reads alone (20 text() per round, no command): flat. Not the driver.
- 90 min probe-only: rises ~500 MiB, then one large GC drops it back to the same floor (619 / 633 MiB). After GC: ~40 KB per command residual (garbage or small leak, unresolved).
- Conclusion: mostly garbage collected late by WebKit (~60 KB of garbage per short command). Fix = cut per-command garbage on the page <-> worker <-> kernel path (vendored engine copy). Queued for Friday.
- Side finding: a 3 KB typed command line hangs the terminal (55/55 hangs). Queued for Friday.
- Knobs used: tests/soak.mjs `&soakskip=` (disk, python, git, compile, pipes, swap, bg, probe, noclear, bigout, bigin, inpage, evals, ...).
