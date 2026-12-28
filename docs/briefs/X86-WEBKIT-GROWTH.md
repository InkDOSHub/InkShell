# X86-WEBKIT-GROWTH: why WebKit's web process grows after each x86run python3 run

1. **Question (owner 28/12)**: after each `x86run python3` run the WebKit web process kept 60-95 MB (1 GB -> 4-5 GB
   after 54 runs, nudge on or off; Chromium 5-20 MB). Which is it: (1) memory held by Workers or the page, (2) memory the
   browser frees late, (3) a real leak, (4) shared memory counted more than once? Do not assume a link to Wine's WebKit failure.
2. **Probe**: `x86jit/tests/x86run-grow.mjs` (test only). Boots the page, runs one command N times (vm.exec, each to its
   end), logs per run the web process's `smaps_rollup` (Rss, Pss, Private, Private_Dirty, Shared) and the page's live
   Workers (window.Worker wrapped before the page loads), then IDLE seconds. `JSC_logGC=1 DEBUG=pw:browser` adds
   JavaScriptCore's GC log: one `GC<0x...>` heap per thread (main thread = the heap with M of several GB, it holds the
   guest RAM; an x86 Worker = a heap of ~529 MB that ends with `shutdown`).
3. **Numbers** [container-WebKit 26.6] / [container-Chromium], `?mem=3072`, web process MB (lower = better):
   | Case                                                                                                               | Runs | Start -> end Rss                                                 | Growth per run while no collection | Lowest after a drop | Workers alive after each run        |
   | ------------------------------------------------------------------------------------------------------------------ | ---- | ---------------------------------------------------------------- | ---------------------------------- | ------------------- | ----------------------------------- |
   | WebKit python3 -c 'print(1)', nudge off                                                                            | 30   | 679 -> 2,394 (no drop while running); idle 30 s: 733             | 56.6                               | 733                 | 2 (inkwasi spares), x86-worker.js 0 |
   | WebKit same, X86_GC_NUDGE=50                                                                                       | 30   | 657 -> 1,430 (run 16) -> 691 (run 17) -> 1,366                   | ~50                                | 691                 | same                                |
   | WebKit same, nudge off                                                                                             | 60   | drops at runs 2, 11, 19, 27, 35, 55; max 1,696 (run 54); end 903 | ~50-57                             | 653-738             | same                                |
   | WebKit x86run hello                                                                                                | 30   | 530 -> 557                                                       | -0.1 (fit)                         | -                   | same                                |
   | WebKit x86run fork-x86 -t 10 (10 forks a run)                                                                      | 20   | 535 -> 604                                                       | 2.6                                | -                   | 2-3 (the fork spare, 30 s)          |
   | Chromium python3 -c 'print(1)'                                                                                     | 30   | 739 -> 679; drops at runs 3, 6, 24                               | 15-17                              | 510-590             | 2                                   |
   | Chromium x86run hello                                                                                              | 30   | +7 in all                                                        | 0.2                                | -                   | 2                                   |
   | Shared stays 151 MB (WebKit) in every run and Pss = Rss - 95 MB all along: the growth is Private_Dirty, anonymous. |
   | python3 outputs right in every run (0 wrong of 30/30/60).                                                          |
4. **What JavaScriptCore's GC log shows** [container-WebKit 26.6]:
   - The x86 Worker's heap counts its 271 MB Wasm memory as live: it may allocate 542 MB (2 x 271 MB) before a
     collection, so a python3 run leaves up to ~500 MB of JS garbage in its Worker (the run's peak). It is freed when the
     Worker ends (`shutdown`): x86-worker.js has 0 Workers alive after each run. Not the growth.
   - The page's main thread heap counts ~2 x the guest RAM as live (M = 6.7 GB at `?mem=3072`, 2.5 GB at `?mem=1024`),
     so its allocation budget is ~8.7 GB (h): allocation never starts a collection there. Its garbage goes only with
     JSC's timed full collection: the drops of the 60-run test fall on main-heap `FullCollection`s at 18:57:11, 18:58:11,
     18:59:11 (one a minute, `ca` = 720 MB allocated since the last), and in the 30-run test none came during 3.5 min of
     runs, one 30 s into the idle time; after the 30 nudge runs none came in 90 s of idle.
   - Main-thread garbage per python3 run: the bridge's reply frames (13.8 MB copied in `inkwasi-link.js` Reader.take),
     the SDK's vsock chunks (13.8 MB, `e.slice()` in vendor/unkernel), the rest SDK work: ~50-57 MB of Rss per run.
   - The test's own copy of a file into the guest (base64 through `page.evaluate`) is main-thread garbage too: 13.5 MB
     tgz -> WebKit Rss +311 MB, Chromium +171 MB. `wine-page.mjs` part 1 copies a 262 MB Wine sysroot that way; its
     956 -> 3,427 MB [container-WebKit] before Wine is most likely that copy, not the x86 probes (not run here; to check with
     this probe's numbers or the GC log).
5. **Verdict** (the owner's 4 causes):
   | Cause                                                                                                                     | Answer                                     | Evidence                                                                                                                                 |
   | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
   | 1. held by Workers or the page                                                                                            | no                                         | x86-worker.js 0 alive after each run; spares constant (2); the Worker heap ends with `shutdown`                                          |
   | 2. freed late by the browser                                                                                              | **yes**                                    | sawtooth: grows 50-57 MB a run, falls to 650-740 MB at main-heap full collections (timed, about 1/min, late or skipped while runs go on) |
   | 3. real leak                                                                                                              | no                                         | 60 runs: lows stay 653-738 MB; end 903 vs start 944                                                                                      |
   | 4. shared memory counted twice                                                                                            | not in Rss/Pss; yes in JSC's GC accounting | Shared constant, Pss = Rss - 95; main heap M = ~2 x guest RAM, which sets the huge budget                                                |
   | Owner's hypothesis (JSC garbage and its collection threshold): confirmed, for the main thread (budget from the guest RAM) |
   | and for the x86 Worker's peak (budget from its Wasm memory). The GC nudge works on the Worker only: it lowers the peak,   |
   | not the main-thread growth (same ~50 MB a run with X86_GC_NUDGE=50).                                                      |
6. **Ruled out by JSC options** (8 runs each, growth stayed, same sawtooth): `JSC_useOMGJIT=0`, `JSC_useBBQJIT=0
   JSC_useOMGJIT=0`, `JSC_useWasmFastMemory=0`; `Malloc=1` (system malloc) grew more (147 MB a run). Not Wasm tiers, not fast memory.
7. **Fix tried, not kept**: frames as views of the SDK's chunk (no copy in Reader.take). Only 65 KB of 429 MB of frames
   fit in one chunk (chunks ~18 KB, frames bigger): no gain, so no served change. No exact fix in InkShell's own code:
   the budget is JavaScriptCore's and the guest RAM accounting is the SDK's. Options left (each needs its own numbers):
   a reused reply buffer per Link (saves ~14 MB of the ~55 a run, must keep the reply alive until served), fewer
   copies in the SDK's vsock path (upstream), the test harness copying big files in pieces.
8. **Bumps**: none (no served file changed).
