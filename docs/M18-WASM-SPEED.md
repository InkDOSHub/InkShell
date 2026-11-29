# M18: WASM start cost and pipe speed on unkernel (measure)

Item M18 (measure only, 1 pt, 2 of 2 CI rounds used). Harness: `tests/m18-wasm-speed.mjs` + `.github/workflows/m18-wasm-speed.yml`
(one job per browser, unkernel then InkSoC in the same job). Nothing in `vendor/unkernel`, `inkwasi*.js` or `unkernel.js` was touched.
Source of every number: CI run 46298514304 (head 4bbfc4d), Chromium 140.0.7339.16 [CI-Chromium] and WebKit 27.2 [CI-WebKit].
Time = the guest's `/proc/uptime` (10 ms steps, one timer for every case; it agrees with the host clock to ~10% on the pipe runs: CI log
timestamps, 10 MB WASM|WASM 1830 ms in the guest vs ~2050 ms on the host including polling). Guest = Alpine aarch64 busybox 1.37 (unkernel) / x86 busybox 1.35 (InkSoC).
Page was not cross-origin isolated (`crossOriginIsolated` false), so WASM programs go through the service-worker bridge.

## What did NOT work (be honest)
- **Item 1, WASM start: not measured.** The hand-assembled `proc_exit` module written with `printf` to `/root/wtrue` returned exit code 126
  (cannot execute), so the "30 WASM starts" rows of round 1/2 (0.3 / 1.0 ms) are the failing `exec`, not a WASM start. Do not use them.
  Round 1 had no numbers at all (busybox `date` has no `%N`, an end marker matched the typed echo). Round 2 fixed those; the 126 only showed there.
- The Worker phases (`?wasiprof=1`, `[inkwasi]` prof lines) were empty on this page (0 entries): without cross-origin isolation the program
  runs in the service-worker path, whose Worker does not report them to these collectors.
- Fix for a follow-up (M18b, 1 pt, 1 CI round, needs the manager's OK because M18 is out of rounds): run `coreutils true` (a real catalog
  WASM program) instead of the hand-made file, check `echo $?` before the loop, and read the phases from the page with `crossOriginIsolated` forced on (COOP/COEP headers in the test server).
- Start cost of WASM from the earlier measurement (M9, page, Chromium 131, 49 spawns, GERENTE log #136): 42-75 ms per start (coreutils 9 MB `cut` 75, `true` 61, grep 0.7 MB 42) against busybox 1.3-2 ms. Not re-measured here.

## 1. Start of busybox `/bin/true`, ms per start (30 starts, mean) [CI-Chromium] [CI-WebKit]

| engine | [CI-Chromium] first 30 / again | [CI-WebKit] first 30 / again |
|---|---|---|
| unkernel busybox `/bin/true` (aarch64, emulated) | 1.7 / 1.3 | 2.3 / 2.0 |
| InkSoC busybox `/bin/true` (x86) | 1.3 / 1.3 | 2.3 / 1.7 |

## 2. `cat FILE | wc -c`, MB/s (higher is better), all outputs the exact byte count

| cat | wc | 1 MB [CI-Chromium] | 10 MB [CI-Chromium] | 1 MB [CI-WebKit] | 10 MB [CI-WebKit] |
|---|---|---|---|---|---|
| unkernel busybox | busybox | 25.0 | 29.4 | 14.3 | 23.3 |
| unkernel WASM (`coreutils cat`) | WASM (`wc`) | 4.5 | 5.5 | HUNG (120 s cap) | HUNG (240 s cap) |
| unkernel WASM | busybox | 5.0 | 5.7 | 4.5 | 7.3 |
| unkernel busybox | WASM | 10.0 | 12.2 | 9.1 | 15.4 |
| InkSoC busybox | busybox | 33.3 | 38.5 | 16.7 | 26.3 |

Cost per MB at 10 MB (ms/MB, 1000 / MB/s): [CI-Chromium] busybox|busybox 34, WASM writer +141 (175 in total), WASM reader +48 (82 in total), WASM|WASM 183.
Writer + reader (141 + 48 + 34 = 223 vs 183 measured) nearly add up: the two WASM sides do not overlap, they queue on one path. [CI-WebKit]: busybox 43, WASM writer 137, WASM reader 65.

## 3. `gzip -c | gzip -dc | sha256sum` (busybox sha256sum), ms, hash always equal to the file hash when it finished

| gzip -c | gzip -dc | size | [CI-Chromium] | [CI-WebKit] |
|---|---|---|---|---|
| busybox | busybox | 1 MB | 490 | 720 |
| WASM | WASM | 64 KB | 80 | HUNG (60 s cap) |
| WASM | WASM | 1 MB | 340 | HUNG (120 s cap) |
| WASM | busybox | 1 MB | 260 | 280 |
| busybox | WASM | 1 MB | 560 | 840 |
| InkSoC busybox | busybox | 1 MB | 270 | 360 |

**Does it hang? [CI-WebKit]: yes, every WASM|WASM pipe (cat|wc 1 MB and 10 MB, gzip|gzip 64 KB and 1 MB). [CI-Chromium]: no.** One WASM side with a busybox side never hung in either browser.

Which side waits ([CI-WebKit], guest `/proc/PID` while hung; syscall 63 = read, 64 = write on aarch64; `wchan` was empty):
- `gzip -c` stub: state S in syscall 64 (write). `gzip -dc` stub and busybox sha256sum: syscall 63 (read). 64 KB and 1 MB hang the same way.
- `cat | wc`, 10 MB: `coreutils cat` in 64 (write), `wc` in 63 (read). At 1 MB `cat` was in 63.
- `inkwasi` stats at the hang: `running: 1` (one program still counted running, the other already finished its Worker or never got served).
Reading: the producer is stuck writing into a full pipe, and the consumer's stub is idle waiting for its next host call, whose answer the page never sends. The two programs' calls go through one serialized path on the page (their costs add up above), so a blocking `write` that waits for the reader can sit in front of the reader's `read` (head-of-line deadlock). That mechanism is [ESTIMADO] (the states are measured, the cause is not); Chromium escapes it by timing, WebKit does not.

**Update (M19, #178)**: the head-of-line reading above was wrong. With pipes made non-blocking the hang stayed; the cause was
that WebKit often starts the second WASM program's Worker outside the service worker (its first `__wasi` XHR gets HTTP 404), so that
program ended at once without telling its stub, and the stub's pipe peer waited forever. `inkwasi.js` now starts such a program again.
[CI-WebKit] WASM|WASM `cat | wc -c` 10 MB 6.99 MB/s, gzip|gzip ok; [CI-Chromium] 5.46 MB/s (no change).

## Biggest cost

1. **Pipes between two WASM programs are serialized and slow: 5.5 MB/s [CI-Chromium] against 29 MB/s for busybox, and in WebKit they deadlock.** The WASM *writer* is the expensive side (+141 ms/MB), the reader +48 ms/MB [CI-Chromium]. This is the bridge (M16: ~8 JS buffers per byte, one round trip per read/write), not the programs.
2. WASM start: 42-75 ms against 1.3-2 ms busybox (M9, earlier; not re-measured here, see above).

## Fix proposal (points are 1 / 2 / 3.5 as in CLAUDE.md; gains [ESTIMADO])

Target: b.py L1+L2 <= InkSoC x 1.10, about 43 s [CI-Chromium]; unkernel is at 48.6 s (needs -5.6 s). b.py runs pipelines of WASM tools (`sort`, `gzip`, `grep` via the lazy stubs), so both costs above hit it; I did not measure how many of its 5.6 s they take (M15 counted the WASM programs, not their pipe bytes), so the gain below is an upper bound.
1. **P1 (2 pts) non-blocking pipe I/O in the guest stub** (never block a host call on a full pipe: short write / EAGAIN and let the Worker retry with poll). Removes the WebKit deadlock (correctness: a WASM|WASM pipe must not hang on the iPad) and lets the two sides overlap: WASM|WASM from ~183 toward ~141 ms/MB (the writer's cost alone), -20%. Touches `inkwasi*.js` and the guest stub: wait for M17/M11d to land.
2. **P2 (2 pts) bigger and zero-copy chunks on the bridge** (fewer round trips and buffers per byte; follows M16 "zero-copy recv, no slice()"): WASM writer/reader 141/48 ms/MB toward ~60/30, WASM|WASM ~5.5 -> ~11 MB/s. Gain on b.py: -1 to -3 s.
3. **P3 (1 pt) M18b: finish this measurement** (start cost with a working program, phases, isolated page) before P2: "prove first" rule. Without it the WASM start part of the 5.6 s is unknown.
4. **P4 (3.5 pts, only if P1-P3 do not reach 43 s)** keep a pipe between two WASM programs inside the page (the host connects the Workers' stdout/stdin directly, no guest pipe): removes the guest round trip for WASM|WASM entirely.

Order: P3, P1 (after M17/M11d), P2. Expected: P1+P2 take WASM-to-WASM pipes to roughly InkSoC's busybox speed class; I do not claim 43 s without P3's numbers.
