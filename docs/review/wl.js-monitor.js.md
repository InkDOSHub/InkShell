# Review: wl.js and monitor.js (CLEANUP-PAGE, worker W, 22/12)

Read at main `8b07449`. Status: **confirmed** = a test fails before a fix; **suspect** = read only; **note** = no bug.
Nothing here changes behaviour by itself.

## wl.js (173 lines, only with `?wl=1`)

| Lines | Part | What it does |
|---|---|---|
| 1-10 | Header | Wayland windows of the guest over the terminal; the relay dials vsock port 1023; wland's compositor (vendor/wland, MPL-2.0 AND MIT) loads on the first app. `WL_V` = vendor/wland/VERSION. |
| 12-36 | `handleSource` | The compositor's access to guest buffers through `vm.shm` (`kwshm` handles): in place when the memory is visible, else one read per damaged span; EAGAIN falls back to async reads. |
| 38-43 | `toTerminal` | Moves the focus back to xterm (Safari kept it on wland's hidden key sink). |
| 45-78 | `makeLayer` | The black layer, Terminal / Windows (n) / Close buttons, and the VK meter line. |
| 80-156 | `attachWayland` | Listens on the port; the first connection loads the compositor (`load`); later connections go to the same compositor through `link`; a failed load closes that connection and the next app tries again (owner's iPhone 20/12); a second connection while loading is refused. VK-METER: renderer counters once per second. WL-OFFLINE: the compositor files are fetched after 8 s so the service worker keeps them. |
| 157-172 | `stop` | Closes the listener, the compositor, the meter timer and the layer. |

Findings:

| # | Where | What | Status |
|---|---|---|---|
| W1 | 117, 124 | `started` (a WeakSet of external images) is filled and never read. | note: dead variable, harmless |
| W2 | 99-115 | The VK meter runs every second for the rest of the page once the first window opened, also when the layer is hidden or no window is left (it only reads counters). | note |
| W3 | 147-160 | The accept loop has no catch: if `listener.accept()` rejects instead of giving `null` after `stop()`, that is an unhandled rejection. | suspect (depends on the SDK's listener) |
| W4 | 152 | A failed load disposes the layer and resets the connection; `pending` and `loading` are cleared, so the retry path is clean (tests/disp-wl.mjs covers it with `__inkWlFailOnce`). | note: checked |

## monitor.js (159 lines)

| Lines | Part | What it does |
|---|---|---|
| 5-11 | Setup | Moves the page's header buttons into a hidden holder (UI3: their handlers stay). |
| 12-45 | The bar | CPU, memory, disk and network icons with level bars, and the machine menu; a tap opens a card. |
| 47-95 | `sample` | Every 2 s while the page is visible: one `vm.exec` of `sh -c 'cat /proc/stat; ...; df -k / /data; du -k /data/.inksoc-reserve; ...'`, parsed into CPU %, memory, disk (DISK-REAL: the reserve file is left out), network and block I/O rates. |
| 96-156 | `paint`, `draw` | Bar levels and the card (2-minute SVG graph + key/value rows, values escaped: SEC1). The menu's Restart calls app.js `stop(true)` then `start()`. |

Findings:

| # | Where | What | Status |
|---|---|---|---|
| M1 | 57 | The sampler runs about 8 guest processes (`sh`, 6 `cat`, `df`, `du`) every 2 s whenever the page is visible, card open or not. | measured, see below |
| M2 | 102-108 | `graph()` computes `n` and has `void n` after its `return` (unreachable). | note: dead code |
| M3 | 157 | `t0 = performance.now(); void t0;`: `t0` is never used. | note: dead code |
| M4 | 146 | `window.__inkUpd` goes into a `title="..."` attribute without escaping (the other guest values are escaped). The value comes from this site's own index.html (release name), not from the guest. | note: low risk |

### M1 measured (local Chromium, not CI, not the device)

A guest shell loop (`while [ $i -lt 300000 ]`, BusyBox ash, timed in the guest with /proc/uptime), sampler on vs off, same page,
interleaved, 3 rounds. Off = `__uk.vm` read as `null` by the sampler (no page code changed). Smaller is better.

| | round 0 | round 1 | round 2 | median |
|---|---|---|---|---|
| sampler on (9 runs during the loop) | 16349 ms | 15349 ms | 13459 ms | 15349 ms |
| sampler off | 15769 ms | 13579 ms | 13119 ms | 13579 ms |
| on vs off, per round | +3.7% | +13.0% | +2.6% | |

So each sampler run costs the guest roughly 40-200 ms of CPU here: about 2-10% of one CPU while the page is on screen.
Noisy (a shared container); the iPhone, where one process start is slower, is not measured. Options, for M to choose
(each keeps the numbers the bar shows): fewer processes per sample (one `head` for all /proc files), a longer period while no
card is open, or no sample while a command runs. No change made.
