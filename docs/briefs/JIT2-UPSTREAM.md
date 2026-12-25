# JIT2-UPSTREAM: which upstream kwemu/kernel changes after our base are worth taking as patches

1. **Goal.** Our engine is upstream pithings/unkernel `8c60aa6` plus `tools/jit2/patches` 0001-0009 (0001 = upstream
   b6e533c #323, 0002 = upstream 580e63d #371). Upstream kept working after that. A ready, measured upstream change is
   the cheapest speed we can get (principle 3; owner speed goal 1.5-2x native). Read-only study, no engine change.
2. **Measure today.** Not known: nobody listed upstream's commits after 580e63d. RAW-SET 25/12 (run 51792917486, WebKit,
   times native, smaller is better): sh loop 30.1x, python3 18.0x, GBA 16.6x, GB 12.9x, geometric mean 9.1x.
3. **What to do.**
   - List upstream commits after 8c60aa6 that touch `src/` (kwemu, a64 JIT, SoftTLB, block table, run loop) or the
     kernel's arch code for wasm (scheduler, idle, syscalls, page faults, futex), with upstream's own number when the
     commit or `.agents/kwemu.md` gives one (say "none" otherwise).
   - Per commit: already in our patches (0001/0002 or same idea in 0003-0009)? conflicts with 0003-0009 (`git apply
     --check` on the jit2 tree is a quick local check; no engine build)? needs a newer `web.mjs` / ABI (we pair with the
     vendored `web.mjs`, `include/kw_emu.h` ABI 6)? license (GPL-2.0, as the engine: fine as a patch).
   - Rank the candidates by expected gain on our worst programs (sh loop, python3, GBA) and by risk.
4. **Files.** New `docs/JIT2-UPSTREAM.md` only. Not: `tools/jit2/patches/`, `tests/jit-split/`, `docs/JIT-COST.md`
   (W7's JIT2-WHERE), `vendor/`, `x86jit/` (W10). No served file, no `?v=` bump.
5. **Test. Home: session (reading) + CI not needed.** Upstream history is read with `git`/`gh api` (public repo); only
   quick local `git apply --check`. No builds, no benchmarks. Any later port becomes its own brief with a CI A/B.
6. **Done when.** `docs/JIT2-UPSTREAM.md` has the table (commit, date, what, upstream number, in ours?, applies?, ABI,
   rank) and names at most 3 commits to port first, each with why. Docs only: S reads, PR to main.
