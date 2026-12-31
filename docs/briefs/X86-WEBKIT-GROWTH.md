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

## Sysroot copy (X86-SYSROOT-COPY, owner 28/12)

9. **Question A**: `wine-page.mjs` took the browser 956 -> 3,427 MB [container-WebKit] (Chromium 717 -> 1,399) before Wine
   started. Which step costs what, without starting Wine, and is it collected late or kept? Probe
   `x86jit/tests/sysroot-copy.mjs` (MODE=steps, test only): each step to its end, then the web process settles; per step
   `smaps_rollup` (Rss, Pss, Private_Dirty, Shared), the whole browser's Rss (what `wine-page.mjs` sums), the guest's
   `free -m`, the main-thread heap's collections from JSC's GC log (`JSC_logGC=1 DEBUG=pw:browser`), and which mappings
   grew; then 150 s idle. `sha256sum` is BusyBox's (the catalog's goes through the bridge and adds its own garbage; in a
   first round it ran between the copy and the unpack, so those unpack rows hold it too).
10. **Numbers** (`?mem=3072`, web process Rss change per step after it settles, MB, lower = better; ranges over the runs):
    | Step (as in wine-page.mjs)                                                                                                          | [container-WebKit 26.6]                                                                                                                    | [container-Chromium 159]            |
    | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- |
    | booted                                                                                                                              | 526-591                                                                                                                                    | 374-379                             |
    | part 1: copy winepage-x86 (53 KB, base64)                                                                                           | +2 to +24                                                                                                                                  | +2 to +3                            |
    | part 1: `x86run winepage-x86 10` (off), then `X86_MEM=wine`                                                                         | +28 to +33, then -9 to -19                                                                                                                 | +34, then +15 to +17                |
    | sysroot: copy the 83 MB tarball (page `fetch` + `put`)                                                                              | +40 to +506 (peak about +470; 87 MB of it is the file in guest RAM)                                                                        | +73 to +160 (peak about +300)       |
    | sysroot: `tar -xzf` (262 MB), no collection during it                                                                               | **+1,862, +1,876** (first round: +1,176 to +2,137, 5 runs); 264 of it the unpacked files in guest RAM                                      | +346 to +436                        |
    | same, collections during it                                                                                                         | -149 (first round: -116), peak about +600                                                                                                  | -                                   |
    | `rm` the tarball                                                                                                                    | 0 (guest RAM never shrinks)                                                                                                                | 0                                   |
    | idle 150 s                                                                                                                          | the main heap's full collection came 3-30 s after the unpack (6 runs) or not in 150 s (2 runs: 2,761 and 2,492 kept); low after it 851-944 | -95 to -209 in 30-40 s; low 703-737 |
    | Shared stays 145-151 MB (WebKit), 68-75 (Chromium); Pss = Rss - 95 (WebKit): the growth is Private_Dirty, anonymous.                |
    | The unpacked tree is byte-identical to the host's (944 files; sha256 of the sorted sha256 list `69dd2518...`), WebKit and Chromium. |

    G's 956 -> 3,427 is the browser sum after part 1 + copy + an uncollected unpack (here 2,987-3,670 browser Rss when no
    collection came). Part 1 costs ~20 MB; the copy ~0.1-0.5 GB; the unpack ~1.6 GB of garbage (0.9-1.9) plus the 264 MB of files.
11. **What the unpack is** (probes in the same page, [container-WebKit 26.6], Rss change MB):
    | Probe                                                            | Rss         | s                                    |
    | ---------------------------------------------------------------- | ----------- | ------------------------------------ |
    | `dd` 262 MB of zeros to a guest file                             | +263        | 0.2                                  |
    | `cat` that file to /dev/null                                     | +1          | 0.1                                  |
    | `cat` that file to a second file                                 | +262        | 0.2                                  |
    | a 200,000-step shell loop (guest compute only)                   | +36         | 7.1                                  |
    | `gzip -dc` tarball > /dev/null, catalog gzip (WebAssembly)       | +281        | 1.6                                  |
    | `/bin/busybox gzip -dc` tarball > /dev/null                      | +20         | 11.1                                 |
    | `tar -xzf` (default) with `?ukjit=0` (no guest JIT; first round) | +2,127      | -                                    |
    | `/bin/busybox tar -xzf` (WebKit / Chromium)                      | +311 / +237 | 11.5 / 14.1 (default: 3.0-3.6 / 3.4) |

    Guest file data costs exactly its size in guest RAM (one 3,072 MB mapping); guest compute and the guest JIT cost
    nothing. The garbage comes from the guest's `tar` stub (`/usr/local/sbin/tar`, TAR-GZ): it pipes a `.tgz` of 100 KB or
    more through the catalog's WebAssembly gzip, a program in a Worker whose 83 MB in and 262 MB out pass through the
    page's bridge (the main-thread copies of #1071: reply frames, SDK vsock chunks). The main heap's full collection that
    ends each drop counted ca = 2.8-4.3 GB allocated since the one before. So it is **collected late, not kept**. This
    matches the pattern found for the python3 growth in #1071 (the main heap's budget is ~2 x guest RAM, so only JSC's
    timed full collection frees it, and while the page is idle that can take minutes); that it is the same cause is
    likely, not proven. Not linked here to Wine's WebKit failure (still open on its own).
12. **Question B** (owner's option 3: copy big files in pieces in the test). How the tests copied: `wine-page.mjs`,
    `x86run-grow.mjs`, `x86run-mem.mjs` (and `x86run-py-nudge.mjs` of #1070, not on this branch) put a file as one base64
    string in one `page.evaluate`, decoded with `Uint8Array.from(atob(..), fn)`; `wine-page.mjs`'s tarball was already
    fetched by the page from the test's server (`fetch`), and the page's own `put` (`uk-files.js` putBigFile, served) sends
    a File into the guest in 1 MiB slices. New `x86jit/tests/guest-put.mjs` (test only): `b64` (old), `fetch`, `chunk`
    (4 MB of base64 per evaluate, a plain decode loop, put as NAME.part and `cat >>` in the guest) and `pieces` (the page
    fetches each 4 MB range `?o=&n=` from the test's server). `sysroot-copy.mjs` MODE=pairs: one fresh browser per copy,
    3 pairs in alternating order, guest BusyBox sha256 = host sha256 in every copy that ended (51 of 51 over two rounds;
    the b64 copy of 83 MB in Chromium never ended, 2 of 2, see below). Medians, web process Rss over the start, MB (lower = better):
    | File, browser                                     | Way               | Copy s | Peak                                                                                | Settled | After 70 s idle |
    | ------------------------------------------------- | ----------------- | ------ | ----------------------------------------------------------------------------------- | ------- | --------------- |
    | python3 sysroot 13.5 MB, [container-WebKit 26.6]  | b64               | 1.8    | +470                                                                                | +317    | +309            |
    |                                                   | chunk             | 2.2    | +192                                                                                | +158    | +183            |
    | python3 sysroot 13.5 MB, [container-Chromium 159] | b64               | 2.8    | +415                                                                                | +318    | +27             |
    |                                                   | chunk             | 2.5    | +91                                                                                 | +90     | +30             |
    | Wine tarball 83 MB, [container-WebKit 26.6]       | fetch             | 6.6    | +346                                                                                | +90     | +74             |
    |                                                   | pieces            | 8.4    | +569                                                                                | +552    | +573            |
    |                                                   | chunk             | 11.3   | +994                                                                                | +965    | +993            |
    |                                                   | b64 (first round) | 9.9    | +2,334                                                                              | +1,938  | -               |
    | Wine tarball 83 MB, [container-Chromium 159]      | fetch             | 4.2    | +302                                                                                | +92     | +63             |
    |                                                   | pieces            | 12.7   | +202                                                                                | +166    | +76             |
    |                                                   | chunk             | 16.3   | +536                                                                                | +295    | +295            |
    |                                                   | b64               | -      | the page closed during the copy ("Target page, context or browser has been closed") |         |                 |

    Per pair: python3 sysroot chunk < b64 in peak and settled in 6 of 6 pairs (both rounds, both browsers); Wine tarball
    fetch < pieces < chunk in WebKit in 3 of 3 pairs. A first round (same ways, same files) agrees: python3 sysroot WebKit
    peak +433 b64 / +176 chunk, Chromium +391 / +119; its idle column is not used (the catalog sha256sum ran in it).
13. **Taken into the tests**: base64 copies are now `chunk` (`wine-page.mjs` put, `x86run-grow.mjs` put and PYROOT,
    `x86run-mem.mjs`; `PUT_WAY=b64` keeps the old way). The Wine tarball stays `fetch` (`WINE_PUT=pieces|chunk` to
    compare): in WebKit pieces and chunk cost more, because what is left is the page's own `put` path (served code:
    `uk-files.js` putBigFile 1 MiB slices -> SDK vsock), per byte, whatever the test hands it; Chromium's pieces peak is
    lower (+202 vs +302) but settles higher, and is 3x slower. Not changed here (served code). The bigger cost is the
    unpack (point 11): `WINE_UNTAR='/bin/busybox tar'` in `wine-page.mjs` unpacks in the guest without the bridge
    (+311 vs +1,176-2,137 MB in WebKit; 11.5 s vs 3.5 s); default unchanged (`tar`), so earlier Wine numbers stay comparable.
14. **Bumps**: none (no served file changed). No iPhone or iPad numbers: container browsers only.
