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

## Owner baseline (iPad, 26/12): fresh tab
- Build 551, uptime 11 s: `logs` took **730 / 650 / 670 ms** (smaller is better), MemAvailable 1634680 kB.
- The earlier aged figure was **3500 ms**, against 770 ms fresh: about 4.5x slower after hours.
- The aged run on build 551 is still to come from the owner.

## Paste repro (`tests/paste-hang.mjs`, workflow `paste-hang.yml`)
G's OK, trimmed: two ages (fresh, then after 5000 short WebAssembly runs; the idle age added nothing in the earlier CI),
both browsers, one CI round. If nothing hangs, the item stops there.
- **Pastes:**
  - (a) 10 KB of `echo` lines, three times, via `term.paste` (xterm's paste: what Cmd+V and the page's paste key send);
  - the same 10 KB typed into xterm's textarea, a line at a time with Enter;
  - (b) the last ~10 KB of a real terminal log, made on the same page (prompts, quotes, pipes, `>`);
  - (c) 100 KB of `echo` lines.
- **After each paste:** the page must answer within 5 s, and the paste's own end marker is timed. Then ^C ^C, and a new
  marker command must print within 60 s. A pasted `bash` line leaves a nested bash; the test leaves it, so every paste
  starts in the terminal's own shell.
- **Pass:** the page and the shell answer after every paste in both ages, and (a) aged is ≤ 1.2× fresh.

What making the test showed (local Chromium; not hangs, but how a pasted log can look like one):
- **A pasted line naming a full-screen program opens it.** `apk info` output contains a bare `nano` line, which opened
  nano. It takes every key and ^C does not leave it (^X does), so the terminal seems to take no command. The generated
  log avoids bare program names; this is a candidate for the owner's case.
- **A pasted `bash` line opens bash,** with BusyBox's prompt shown raw (`\[\]/tmp/ph \[\]⇒`).
- **Typed Enters closer than 150 ms are dropped** on purpose (`app/keys.js`: iOS can send two for one tap). So text
  typed line by line faster than that joins into one long line. Xterm's paste is not affected.

## Step 1 result (27/12): not reproduced in CI
`tests/uptime-logs.mjs` (workflow `uptime-logs.yml`, run 52144336133 at 0c36cfd): realbench `logs` 3x fresh, then 1000
pipelines of 4 catalog programs (`echo | awk | sort | grep`, 4000 programs), then 3x again. Smaller is better.

| | fresh median | aged median | aged / fresh | Workers made | Workers live | JS heap |
|---|---|---|---|---|---|---|
| [CI-Chromium] | 1123 ms | 1055 ms | 0.94x | 25 -> 1562 | 2 -> 2 | 99 -> 116 MB |
| [CI-WebKit] | 1733 ms | 1747 ms | 1.01x | 24 -> 1755 | 2 -> 2 | not exposed |

So program count alone does not slow `logs`, and no Worker is left behind. Per this brief, no fix is guessed. Not
covered here: hours of wall-clock time (timers, polls), the owner's device, real use between runs. Next, only with the
owner's go: one aged `logs` on the iPad (build of the day, after ~3 h up) to see if the 3500 ms is still there.

## iPhone rest test (owner, 27/12): started
Owner's iPhone, InkShell in the foreground, no interaction during the window (idle age only). Alpine 3.24 aarch64,
unkernel 0.3.0, kernel 7.3.8+, Linux RAM 1024 MiB, start 2613 ms to the prompt, /data grown to 65536 MiB.
Collection at the end (one paste, read-only except a scratch folder in /tmp it deletes): the same realbench `logs` x3 as
step 1, uptime, MemTotal/MemAvailable/Swap, load, OOM lines in dmesg, process count, kernel. Checked once in the real page
[container-Chromium] (fresh: logs 3700 / 3400 / 1300 ms; the first runs load the programs, the 3rd is the warm one).
Read against: owner's iPad fresh 730 / 650 / 670 ms (build 551) and aged 3500 ms; CI aged/fresh 0.94x / 1.01x.
Limits: no iPhone fresh baseline from the same session (the window must not be disturbed); this ages by idle time only,
while the iPad's slowdown came after hours of use, and the CI test found that idle age alone added nothing.

## iPhone rest test (owner, 27/12): result
Three states, kept apart (owner 27/12): *suspended* (tab in the background: the browser pauses it, the session continues
when shown again), *discarded* (Safari closed the tab to free memory: the session is gone), *restarted* (a new Linux boot
on the next visit). Here the tab was discarded, then restarted; the 25 min are not continuous uptime, and this is the
browser's tab discard, not a proven kernel fault.
The rest session did not survive: Safari closed the tab while it was away (the new page said "The browser closed this tab
last time", then "This tab was in the background for 25 min"). So no aged number came from it. The collection ran on the
new session (Linux 2337 ms to the prompt), uptime 2 min [iPhone]:
| measure | [iPhone] fresh, 27/12 | [iPad] fresh 26/12 (b551) | [iPad] aged (before) | CI aged / fresh |
|---|---|---|---|---|
| `logs` ms (smaller is better) | 650 / 610 / 590 | 730 / 650 / 670 | 3500 | 0.94x Chromium, 1.01x WebKit |
| MemAvailable | 898536 of 1021484 kB | 1634680 kB | | |
| swap free / total | 8900368 / 8900368 kB | | | |
| load, OOM lines, processes | 0.00, 0, 36 | | | |
Read: a fresh iPhone page is as fast as the fresh iPad (no regression there). The aged slowdown is still not reproduced
anywhere: not in CI (both browsers, 4000 programs) and not measured on a device since 26/12, because the only aged
session tried was closed by Safari. Per the owner (27/12: this is the last investigation step), step 1 closes here:
"not reproduced; device aged data not obtained". Reopen only if a user or the owner sees `logs` slow after hours again,
with the same paste (brief above).
Stability note (fact, not a new item): a page with 1 GB Linux RAM left in the background long enough is closed by iPhone
Safari (README "If the tab reloads by itself"); files, history and the folder came back as designed.
