# Review: unkernel.js (CLEANUP-PAGE, worker W, 22/12)

Read at main `255e24d` (after CLEANUP-UA #774), 1379 lines. Status of each finding: **confirmed** = a test fails before a fix;
**suspect** = read only, no failing test yet; **note** = no bug, worth knowing. Nothing here changes behaviour by itself.

## What each part does

| Lines | Part | What it does |
|---|---|---|
| 1-70 | Constants | Relays (own, anura, mercurywork; Hub relay known but not default), Turnstile key, image SHA, kernel URL (`?jit2=1` picks the jit2 build), boot command line, time zone (`tzArgs`), console user, IOS_DEV / WEBKIT_UA (#774). |
| 71-98 | `mirrorFetch`, `mirrorList` | Without a controlling service worker (XeOS), keeps `?v=`/`?sha=` files in Cache Storage itself and drops older versions; reads `catalog/mirror.txt`. |
| 100-151 | Swap disk | `swapTemplate` (128 extents pre-touched), `swapPlan` (quota - usage - reserve; S4 lag fix for estimate()), `swapFailNotice` (private-tab text). |
| 156-211 | `makeStepProf` | `?wasiprof=2` only: per-step timing of realbench from the program log. Measurement code. |
| 213-265 | `/data` to OPFS | `dataToOpfs` (move worker, 60 s / 180 s watchdog), `keepFiles` (asks sw.js to keep big files), `clearMovedIdb`. |
| 266-345 | Room, swap clean, snapshot files | `dataRoom`, `swapClean` (only `kwdisk/inkswap*`), TERM-SNAP files (`snap.bin` first, `snap.json` last), `swapDisks` (4 slots). |
| 347-372 | `dataLock` | Web Lock for the persistent disk; a second tab gets `snapshot` mode (copy in memory). |
| 374-505 | Relays | `relayFromQuery` (SEC3: wss only), `pickRelay` (probe, CONTINUE packet), Turnstile + `/token` (R4) with cache, fail memo and in-flight dedupe, labels and banners. |
| 507-541 | `stripClipDistances` | VK-CLIP: removes `@builtin(clip_distances)` from WGSL for WebKit. |
| 543-625 | `boot()` start | Remembered graphics flags, status line, gcprobe (H1/H2), KW_JIT_TAIL=0 on iOS through a `Blob` wrapper (IPAD-JIT); `tails` from `app.js` may turn them on (JITTAIL-IOS). |
| 627-753 | `swReady`, `setupWasi` | overlay.tar into the guest + `inksoc-uk-setup` (one retry), mirror list, inkwasi host (`serveInkWasi`), preinstall/refresh after quiet time, dash as `/bin/sh`, home folder. |
| 755-810 | Store | Catalog list, queue of `apk add/del` jobs, progress by polling `/run/inksoc/store.log` each second. |
| 812-903 | Files | `ls` (stat), `get` (streamed to Blob pieces; a folder as .tar), `put` (1 MiB slices; DISK-RESTORE unpack), `rm` (only under home, /root, /tmp, /mnt). |
| 905-944 | Mounts, host memory | `mount` (mnt-fs.js), XEOS-MEM2 pressure messages queued one at a time. |
| 946-973 | Disk failure | `restartInMemory` (BF1, once), `diskError` (quota message, swap errors kept apart). |
| 975-1358 | `begin()` | Support check, settings, restore question, swap/data plans, relay race (BOOT-4G), lock, kernel creation (timeout), Vulkan/Wayland extras, welcome line, fresh prompt, snapshot on hide, swap clean on pagehide. |
| 1360-1378 | `post()` / `stop()` | Message switch from app.js; messages that need the kernel wait in `later`. |

## Duplicated logic

| # | Where | What | Risk |
|---|---|---|---|
| D1 | 258 and 715 | `wasi-worker.js?v=129` written twice (keepFiles list and the inkwasi host). | A bump of one only: sw.js keeps one version and the page loads another. Guarded now by `tools/check-versions.mjs` (CLEANUP-VER, two `?v=` = FAIL). |
| D2 | 17 and 265 | `vendor/unkernel/web.mjs?v=9` imported twice. | Same as D1; guarded by the check. |
| D3 | 258 and 1236 | `inkdos-setup.sh?v=1` twice. | Same as D1; guarded by the check. |
| D4 | 26, 1253 | UK_VERSION `0.3.0-261211-8c60aa6` and the chunk version `261211-8c60aa6.b2` name the same engine build in two forms. | An engine update must change both by hand; the check does not see it (not a `?v=` of a served file). |
| D5 | 759 and 773 | `storeList` and `keptModules` run the same guest command (`cat catalogs; echo @@; ls /var/lib/inksoc-wasm`) and parse it twice. | Low: same text, two parsers. |
| D6 | 692 and 703 | `catalogSha` and `catalogNow` read the same two catalog files with two awk programs. | Low. |
| D7 | 751 and 861 | The home-folder lookup (`for d in /home/*/ ...`) is written twice. | Low. |
| D8 | 170 | `new URLSearchParams(location.search)` again inside `makeStepProf`, while `boot()` has `q` (which GFX-KEEP may change). | Measurement only. |

## Dead or legacy flags (checked in tests/, .github/, docs/)

- `?engine=unkernel` (line 1213): only decides whether the "no support" banner shows when `createKernel` fails at stage
  `support`. Since X86-OUT there is one engine; tests still pass `?engine=unkernel` (vk-cts, term-snap, cc, mac-cmds3, ...).
  **Note**: without the flag a user gets the error line but no banner. Not dead; legacy naming.
- `?ukgc`, `?ukgcmb`, `?ukrot`, `?jittail`, `?ukprof`, `?ukjit`, `?wasimods`, `?wasiprof`: diagnosis flags, used by
  workflows (net2, perf-game) or documented (JIT-COST, ARCHITECTURE). Not dead.

## Risky patterns

| # | Where | Pattern | Status |
|---|---|---|---|
| R1 | 1097 | `setInterval(fresh, 120000)` (relay token refresh) is never cleared: it keeps running after `stop()`, and a BF1 restart (`restartInMemory` -> `begin()` again) adds a second interval and a second BroadcastChannel listener. | suspect (harmless today: `fresh` only posts a token URL) |
| R2 | 1355-1357 | `visibilitychange` (x2) and `pagehide` listeners are added in every `begin()`; after a BF1 restart there are two sets. `snapSave` guards with `vm !== me`; the `vm.sync()` and `pagehide` ones act on the current `vm` twice. | suspect (double sync / double stop) |
| R3 | 1362 | `begin(m)` is called without `.catch`: an exception that escapes it (none known today: the risky calls are wrapped) would leave the screen at "Starting Linux" with no `done` message. | note |
| R4 | 1008 | `sessionStorage.getItem('uk-norestore')` is read without try/catch, while the other storage reads in the file are wrapped. Where storage access throws (Safari "Block all cookies"), `begin` would throw (R3). app.js also reads storage at load, so the page may fail earlier anyway. | suspect, to measure |
| R5 | 824-834 | `ls` parses `stat` lines by `/`; a file name with a newline gives a broken entry. | note (rare) |
| R6 | 897 | A `put` with `data` (not `file`) gives no `put-done` reply (callers app.js:820, 1600 do not wait for one). | note |

## Suspected bugs

None confirmed yet. R1, R2 and R4 are the candidates for a failing test. R2 is the most likely to matter: a BF1 restart
followed by a page close would call `stop()` twice and `swapClean` twice.

## Next

Write a test for R2 (force a BF1 restart with `?ukfail`-style hook or a disk error, then count listeners or `sync` calls).
Only if it fails: one PR with the fix (listeners added once, outside `begin`, or removed on restart).
