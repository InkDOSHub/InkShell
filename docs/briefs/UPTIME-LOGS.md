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

## Owner data point (iPad, 26/12, about 10:00 UTC): the aged tab hung
- A tab open for hours (build 547) became **fully unresponsive**: no command was accepted, and only a reload brought it
  back (it then updated). So an aged tab doesn't just slow down, it can hang.
- Just before, a large paste of an old log went into the terminal, and the shell ran each line as a command. That may
  have been the trigger.
- A pasted log can also look like a hang without one, which the repro must tell apart:
  - a line with an unmatched `'` or `"` leaves `sh` waiting for the rest of the quote (the `>` prompt);
  - a bare `cat`, `python3` or `sh` line waits on stdin;
  - `> file` lines write files.

## Repro suggestion: long paste into an aged tab (WebKit first; no CI run yet, needs G's OK)
Built on `tests/uptime-logs.mjs` (branch `claude/uptime-logs-1798246658`), which already ages the page per run and per
time:
1. **Paste the way a person does.** Use `term.paste(text)` in the page, the xterm path that the iPad's paste takes
   (bracketed paste, line splitting), not the test's `send()`. Also try `page.keyboard.insertText` into xterm's textarea
   on WebKit.
2. **Three pastes**, each run fresh, after the per-run ageing (5000 short WebAssembly runs) and after 30 min idle:
   - (a) 10 KB of harmless `echo` lines (pure input volume);
   - (b) about 10 KB of a real realbench/terminal log, made in CI and committed as a fixture (no owner data), with
     prompts, quotes, pipes and `>` as they come;
   - (c) 100 KB of (a).
3. **After each paste, tell a hang from a waiting shell:**
   - page alive: `page.evaluate(() => 1)` answers within 5 s, and the largest `requestAnimationFrame` gap is printed;
   - then send ^C, ^D and ^C, then `echo alive-N`, and wait up to 10 s for `alive-N` in the terminal;
   - also print the input queue and SAB/vsock queue lengths, Worker count and JS heap (Chromium) before and after.
4. **Pass:** `alive-N` comes back at every age, in Chromium and WebKit, and the time from paste to prompt for (a) aged
   is ≤ 1.2× fresh. A run where the page itself stops answering is a FAIL that names the paste and the age.
   `=== SUMMARY ===` with the numbers.
