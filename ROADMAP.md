# InkShell roadmap

CONTROLE: seguir (gerente: sessão Claude 01Sq8Xj1, 2026-12-16)
BETA: 1.0 beta 1 congelada (dono 13/12): só consertos; nada de recurso novo nem mudança de motor.

Short on purpose (owner 14/12: simplify). Every finished item, all old queues, points and measurements up to 14/12:
`docs/history/ROADMAP-until-2026-12-14.md`. What was merged and why: `git log` of `main` (squash titles).

## Open or watching

| Item | What | State |
|---|---|---|
| DASH-SUBST | a big pipeline inside `$( )` under the WebAssembly dash is sometimes 2x slower on iPad Safari (2210 vs 1210 ms / 200 MB); not reproduced in CI (`dash-subst.yml`) | watch |
| IPAD-BIGFILE | 200 MB file steps on the iPad 2-4x slower than the iPhone (MB/s, bigger is better: iPhone write ~1000 / sha ~250 / pipe ~240; iPad Safari 580 / 167 / 89); bridge itself fine | watch (same cause as DASH-SUBST) |
| ALTGR | user request: AltGr characters on a German iPad keyboard (`docs/FEEDBACK.md`) | owner tests on the iPad |
| XEOS-SW | XeOS (WKWebView) runs service workers only for app-bound domains, so the page never gets one: no offline start (dash `/bin/sh` since XEOS-DASH). Worked around: files come from a disk mirror (DOOR-CACHE #667, second start 0 requests; Hub heavy tools via `inknosw` cookie), session save only in Safari (#665), mounted folders remembered (#666); yellow note in the terminal | owner checks on the iPad |
| R1-RELAY-TEST | `r1-relay.yml` is red: its R2/R4 checks depend on live third-party relays and Turnstile; runs only when `relay/**` changes | fix the test when the relay is next touched |

### Memory room (ROOMTEST / ROOM-LAB, 16/12)
`roomtest` = memory the tab can still take before Safari closes it (bigger is better); the page's own use = tab limit - room.
- The old probe grew ONE WebAssembly memory: it gave half the room some runs (iPhone 768 vs 1792-1920 MB; iPad 1408 vs 2944 MB),
  on a blank page too. Separate 128 MB blocks: iPad 2944 MB 8/8 (blank and InkShell alike). `roomtest` now uses blocks (#653).
- So the "python3 costs ~900 MB" reading was the probe, not InkShell: the InkShell page idle with Linux = blank page within one
  128 MB step (iPad blocks 2944 vs 2944; iPhone grow 1792 vs 1920).
- python3 (WebAssembly) growing its own memory 128 MB at a time reached the full room 3/3 (iPad 2944 MB): programs do not hit the
  half-room copy. No engine change.
- Hub apps at open (18/12, desktop Chromium, live site, after GC): JS heap 0.5-1.1 MB and 70-610 DOM nodes for every app; only the
  code editor (VS Code web) is big, 38 MB heap and ~3.9 MB downloaded (62 requests), which is VS Code itself. Nothing to trim.
- Tools kept: `roomtest`, `roomtest --lab` / `--lab2` / `--lab3` (hands-free, results on roomlab.html), `roomtest --auto`.

## Ideas, not started (after the beta; measure first)

| Item | Idea |
|---|---|
| SHORT-PROGS | many short programs in a row are 2-9x a-Shell (owner: probably not worth it) |
| BOOT-CACHE | after a start that does not reach the prompt, fetch the engine files again (PR #553, closed) |
| SEC6 | terminal on its own origin (storage separate from the other Hub apps); measure data migration first |
| AS3b / AS5 / AS6a | more a-Shell programs (bat, yq, shellcheck, pandoc...) |

## Not doing

SH-CHOICE (18/12, owner's devices): /bin/sh stays dash in every browser. realbench (many short programs), ms, smaller is better: BusyBox 5000 / dash 6100-6260 (iPad XeOS), BusyBox 5120 / dash 6340-6550 (iPhone Safari); 100k pure shell loop on the iPhone: BusyBox 2.58 s / dash 0.07 s (37x). Dash costs ~20% on program-heavy scripts and saves seconds on loops; BusyBox-by-default (PR #674) closed.


SWAP-RESERVE (#646, 16/12): `min_free_kbytes` 32768 / `watermark_scale_factor` 300 measured and kept (16384/100 and 8192/10 leave 27-39 MB more RAM but read swap back ~20% slower); zstd: not doing (owner 16/12: the kernel has only lz4; zstd packs more but compresses 3-5x slower on 1 CPU, the speed loss is not worth it). S3-640-CAP: the 15/12 code also peaks ~1505 MB at 640 MB in today's CI runners (runner drift, not our code); 640 cap 1600 MB.
DATA-WRITES (16/12, branch `claude/data-writes`, [CI-WebKit] x2 each): /data journal commit 1 s (engine default) vs 5 / 15 s: same MB and time for a 100 MB file, a 365-file copy and rm; a 20 s trickle of 100 lines writes 348-364 KB (1 s) vs 208 (5 s) vs 184-192 (15 s), i.e. ~27 MB per hour of non-stop small writes: kept 1 s (loses at most 1 s on a tab kill). FILE-RA: not measurable in CI (100 MB read back in 0.02-0.03 s at 128/512/1024 KB: the CI disk sits in host memory); no device test (owner has no big files in /data; Hub video and /mnt read 1 MB slices without this disk): dropped.

PREWARM (owner 14/12), HASH-FAST and RUBY-FAST (no gain), MNT-FIX (big `/mnt` files: known limit in `docs/LIMITS.md`), CORES-AUTO (no CPU hotplug), x86 path (removed by X86-OUT).
