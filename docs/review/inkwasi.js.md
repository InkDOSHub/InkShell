# Review: inkwasi.js (CLEANUP-PAGE, worker W5, 22/12)

Read at main `d1d72ae`, 444 lines. Status: **confirmed** = a test fails before the fix; **suspect** = read only, no failing test; **note** = no bug, worth knowing.

## What each part does

| Lines | Part | What it does |
|---|---|---|
| 22-39 | `Reader` | Frames (length, type, payload) from the guest stub's vsock connection. |
| 42-76 | `Link` | One guest process: sends one Linux call at a time, waits for its REPLY. |
| 79-116 | `Program` | The main process and its forks; `request`, `end`, Worker reuse (WORKER-REUSE). |
| 119-135 | `profEnd` | `?wasiprof` averages. Measurement code. |
| 138-212 | Modules | Compile, mirror stubs (M11d), catalog upgrades (CAT-UPGRADE, CATUP-LOOP). |
| 217-277 | Workers | `newWorker`, `runShared` (SharedArrayBuffer), `runViaServiceWorker`. |
| 280-306 | `listenServiceWorker` | Calls that come through sw.js, repeats answered once by `seq` (M19). |
| 317-442 | `serveInkWasi` | Listener, module cache (16), program start, retries, `trim`, `close`. |

## Findings

| # | Where | Finding | Status | Fix |
|---|---|---|---|---|
| F1 | `onConn` | No memory for a big module: it throws with `sending` still set, so every later start of that file waits forever. | confirmed, `tests/inkwasi-fail.mjs` | INKWASI-FAIL |
| F2 | `launch` | `runShared` refused (no memory for its buffer): the program ends here but the guest stub is never told, the terminal waits. | confirmed, same test | INKWASI-FAIL |
| F3 | `listenServiceWorker` | The 12 s timer of each answered call is not cancelled and keeps its answer (up to 2 MB). | confirmed, `tests/reply-mem.mjs`: 200 of 200 MB held | REPLY-MEM |
| F4 | `trim` | The first XEOS-MEM2 comment says the compiled modules are dropped, the second says they stay (true without `all`), and "8 at most" is 16 since WASIMODS-16. | note: comment only | - |
| F5 | `serveInkWasi` doc | "modules (compiled modules kept, 8)": the default is 16. | note: comment only | - |
