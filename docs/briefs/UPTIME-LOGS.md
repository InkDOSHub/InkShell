# UPTIME-LOGS: `logs` gets slower the longer the page is up

## Goal
realbench `logs` (awk | sort | uniq | grep on a small access.log, about 12 short WebAssembly runs:
`overlay/usr/local/bin/realbench`, `logs()`) takes the same time after hours of uptime as right after a reload.

## Measure today (iPad, app 538, D 26/12)
| page state | `logs` ms (smaller is better) |
|---|---|
| right after a reload | 770–780 |
| up ~3 h | 3500 |
All other realbench steps match, and guest memory is normal (Cached 107 MB, MemAvailable 1.5 GB). So the cost is on
the page side, in the path of the catalog WebAssembly programs (inkwasi / wasi-worker / the bridge), not in Linux.

## Step 1: reproduce in CI (no fix yet)
- Chromium and webkit. Run `logs` (fresh), then age the page, then run `logs` again.
- Age it two ways, because the cause may be per run or per time:
  - per run: a few thousand short WebAssembly runs (wasm-many style, `tests/wasm-many.mjs`), or a realbench loop;
  - per time: the page left idle with the shell open for 30–60 min (timers, polls).
- Record, fresh vs aged: `logs` ms, plus what grows: srv.idle / srv.mods, Worker count, SAB / vsock queues, JS heap
  (`performance.memory` on chromium), event listeners, Maps / arrays kept per finished program.
- Suspects to check first: what SHORT-GREP (#907, `6676a1e`) and FRESH-CUT (#900, `0e4c931`) added to that path, and
  any cache or list of finished programs that grows per run.
- If CI can't reproduce, stop and report: then the iPad check goes through D (owner's go), and no fix is guessed.

## Step 2: fix the growth
The smallest change that bounds what grows: drop it when the program ends, or cap it. Don't remove a cache that
speeds up a fresh page (measure `logs` fresh before and after too).

## Test
New test (tests/, ends with `=== SUMMARY ===`): `logs` fresh, age, `logs` aged. OK when aged ≤ 1.2× fresh in
chromium and webkit, and the growing counter stays bounded. Print the numbers.

## Gate
The full 8 at the exact final head if a served file changes (x86-m3, guest-bridge, guest-programs, test, tidy,
catup-page, worker-start, wasm-many), plus the new test. Bump `?v=` of the changed files.

## Done when
CI shows aged `logs` within 1.2× of fresh (it was 4.5× on the iPad), with the growing counter named and bounded.
Then, with the owner's go, one D run on the iPad after ~3 h confirms it.
