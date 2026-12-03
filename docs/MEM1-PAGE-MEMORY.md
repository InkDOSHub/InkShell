# MEM1: where the WebKit page memory goes (measure only)

Item MEM1, 1 pt, 1 of 2 CI rounds used. Test: `tests/mem1-page-memory.mjs` (job `mem1-page-memory.yml`). All numbers [CI-WebKit 27.2], 1 rep, PSS in MB
(`smaps_rollup` of every browser process; the web-content process split by mapping kind from `/proc/PID/smaps`, sampled every 2 s).
No product code was changed. Same launch as S3: `?engine=unkernel&mem=384`, kernel in a Worker, zram 183 MB + OPFS swap disk.

## Sequence and result

Boot, 10 s idle, `apk add python3` (WASM catalog, 31 MB through Wisp), `wget` of a 60 MB public file to /dev/null, `apk add --native nodejs` (70 MB installed),
rest 20 s, `memtest 512M` (touched in 1.6 s, 183 MB in zram + 200 MB in the swap disk), rest 15 s.

| Stage | Peak PSS | wasm Memory (guest RAM + zram) | JIT/code | other anon (JS heap, malloc) | files | other procs (net+ui) | guest rx so far |
|---|---|---|---|---|---|---|---|
| 1 boot + idle | 590 | 66 | 5 | 276 | 142 | 100 | 0 |
| 2 apk add python3 | 809 | 100 | 5 | 460 | 143 | 101 | 33 MB |
| 3 wget 60 MB | 1027 | 101 | 5 | 679 | 143 | 99 | 101 MB |
| 4 apk add nodejs | 1143 | 111 | 30 | 760 | 143 | 99 | 125 MB |
| 5 rest 20 s | 959 | 158 | 32 | 527 | 143 | 99 | 125 MB |
| 6 memtest 512M | 1368 | 360 | 30 | 735 | 143 | 100 | 125 MB |
| 7 rest 15 s | **1370 (peak)** | 360 | 30 | 736 | 143 | 100 | 125 MB |

At the peak (1370 MB): wasm Memory 360 (26%), other anonymous 736 (54%), files 143 (10%, WebKit libraries, fixed), net + ui 100 (7%), JIT/code 30 (2%), gpu 0.
This sequence peaks higher than S3 alone (1137) because the install garbage is still there when `memtest` adds the swap buffers.

## Buckets

| Bucket | MB at peak | How it was told apart |
|---|---|---|
| Guest RAM (wasm Memory, 384 MB configured) | 360 | the big anonymous mapping; grows from 66 at boot as the guest touches pages |
| zram | inside the wasm Memory (<= 183 MB when full) | the pool lives in guest RAM, not a separate allocation; the guest `mm_stat` read after `memtest` ended is empty, so not split further |
| Swap/OPFS buffers | ~210 (see below) | anon grew 525 -> 735 in the 4 s of `memtest` with zero network (rx unchanged), while 200 MB went to the swap disk: ~1 B per byte swapped |
| JIT/compiled code | 30 | anonymous executable; 5 until the first native/node run |
| JS heap garbage from Wisp | up to ~400 generated, 100-300 alive | anon grew +184 for 33 MB (python, includes the Module) and +219 for the 68 MB wget = **3.2 B per byte** (matches M11/M16 ~3); +81 for the last 24 MB. A full GC at ~228 s dropped anon 743 -> 391 (-350 MB, stage 4): it reclaims everything, but WebKit only runs it at ~750 MB of anon |
| Anything else | 143 files + 100 other processes + ~255 baseline JS heap (idle anon 254-276: page JS, xterm, SDK, wasm module data) | fixed cost; baseline retained after the GC is ~390 (+135 over idle: compiled python/node modules, 9p/disk garbage of the unpack) |

## Top buckets and proposals

1. **Other anonymous (JS heap), 736 MB = 54% of the peak.** Two parts, both garbage that WebKit keeps until a rare full GC:
   - Wisp traffic, 3.2 B/B, 125 MB downloaded -> ~400 MB generated. The page tab sat at 1143 MB just before the one natural GC.
   - Swap write path, ~1 B/B retained (210 MB in 4 s, one rep; earlier S3 data showed +65 MB per GB swapped, so this one is confounded with the read-back and needs the split below).
   Proposals:
   - **F1, 2 pts**: zero-copy / reused buffers for the Wisp receive path in `vendor/unkernel` (the M16 plan, items 1+2). Gain [ESTIMADO]: 3.2 -> ~1 B/B = about -220 MB at the end of a 100 MB download (1143 -> ~920).
   - **F2, 1 pt**: GC nudge by volume (rx MB since the last nudge > 64 MB, or after each `apk`/`wget`): allocate and drop one large ArrayBuffer so WebKit runs its full GC early. Gain [ESTIMADO]: caps garbage at ~150-200 MB instead of 500+, so about -300 MB at the download peak; risk: WebKit may ignore it (the one natural GC here dropped -350 MB, so the memory is reclaimable). Cheapest per MB; try it first, as a measured item (peak PSS in this same test).
   - **F3, 1 pt (measure) + 1-2 pts (fix)**: split the ~210 MB seen during `memtest` (worker JS copies vs WebKit's OPFS sync-write IPC) and write from a `subarray` view or one reused scratch buffer. Gain [ESTIMADO]: up to -200 MB per 200 MB swapped; it matters most for `memtest 3G`-like use, where it would otherwise grow with the swap size.
2. **Guest RAM, 360 MB = 26%.** `?mem=384` with zram inside it.
   - **F4, 1 pt**: default 256 MB guest RAM in WebKit (a setting default; Settings > Memory already has the slider). Gain [ESTIMADO]: -100 MB when the guest fills its RAM, but more swap traffic (so more F3 garbage) and slower; only worth it after F1/F2/F3. The owner discarded "lower the swap peak" in Q1 unless the iPad `memtest 3G` crashes the page, so this is a proposal only.

Fixed floor: files 143 + net/ui 100 + code 30 + baseline JS ~255 = about 530 MB (the boot peak was 590); the owner goal < 1000 MB leaves ~470 MB for guest RAM + garbage, so F2 (and F1) are what move the number; the guest RAM bucket cannot be cut much without F3 first.

## How to reproduce

`mem1-page-memory.yml` (pull_request on the test files or workflow_dispatch). The log has a timeline (every 3rd sample) and the `=== SUMMARY ===` block; `mem1-timeline.json` (all 2 s samples) is an artifact.
Limits: 1 rep, 1 public file, the guest-side `AnonPages`/zram `mm_stat` were read after each command ended, so they show 0 (not used); WebKit 27.2 on Linux (Playwright), not the iPad.
