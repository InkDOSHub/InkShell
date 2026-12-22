# Review: sw.js and wasi-worker.js (CLEANUP-PAGE, worker W5, 22/12)

Read at main `d1d72ae`, 147 and 47 lines. Status: **confirmed** = a test fails before the fix; **suspect** = read only, no failing test; **note** = no bug, worth knowing.

## What each part does

| File, lines | Part | What it does |
|---|---|---|
| sw.js 14-35 | Channels, `fetch` | Routes: `__wasi` calls, versioned files (`fixed`), other small same-site files (`fresh`). |
| sw.js 38-54 | `message` | Keeps the files the page names, drops unused `?sha=` modules, forgets blobs after Erase. |
| sw.js 56-67 | `wasiCall` | One call of a WebAssembly program to the page and back (30 s limit). |
| sw.js 75-117 | `fixed`, `store`, `slice` | Cache first; stores one version per file; cuts byte ranges from the cached copy. |
| sw.js 124-147 | `fresh`, headers | Installed copy first (BOOT-INSTALLED); isolation headers (COI-DEFAULT). |
| wasi-worker.js | all | One program when the page is not isolated: synchronous requests, repeats after a network error (M19). |

## Findings

| # | Where | Finding | Status | Fix |
|---|---|---|---|---|
| F1 | sw.js 62 | The 30 s timer of each answered call is not cancelled and keeps its answer (up to 2 MB) in memory. | confirmed, `tests/reply-mem.mjs`: 200 of 200 MB held | REPLY-MEM |
| F2 | sw.js 99-102 | `store` drops every other version, also a newer one, when an old tab asks for its old `?v=`. The newer tab then downloads again. | suspect: extra download, no wrong content seen | - |
| F3 | sw.js 14-23 | One BroadcastChannel per page session is never closed. The browser ends an idle service worker, which frees them. | note | - |

`wasi-worker.js`: no finding. Its busy wait of 10-320 ms (line 29) is deliberate: `Atomics.wait` needs a SharedArrayBuffer.
