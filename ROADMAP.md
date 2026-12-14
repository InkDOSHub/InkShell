# InkShell roadmap

CONTROLE: seguir (gerente: sessão Claude 013qXTaN, 2026-12-11)
BETA: 1.0 beta 1 congelada (dono 13/12): só consertos; nada de recurso novo nem mudança de motor.

Short on purpose (owner 14/12: simplify). Every finished item, all old queues, points and measurements up to 14/12:
`docs/history/ROADMAP-until-2026-12-14.md`. What was merged and why: `git log` of `main` (squash titles).

## Open or watching

| Item | What | State |
|---|---|---|
| DASH-SUBST | a big pipeline inside `$( )` under the WebAssembly dash is sometimes 2x slower on iPad Safari (2210 vs 1210 ms / 200 MB); not reproduced in CI (`dash-subst.yml`) | watch |
| IPAD-BIGFILE | 200 MB file steps on the iPad 2-4x slower than the iPhone (MB/s, bigger is better: iPhone write ~1000 / sha ~250 / pipe ~240; iPad Safari 580 / 167 / 89); bridge itself fine | watch (same cause as DASH-SUBST) |
| ALTGR | user request: AltGr characters on a German iPad keyboard (`docs/FEEDBACK.md`) | owner tests on the iPad |
| XEOS-SW | XeOS never lets the service worker control the page: no offline cache, BusyBox `/bin/sh` instead of dash | reported, waiting on XeOS |
| R1-RELAY-TEST | `r1-relay.yml` is red: its R2/R4 checks depend on live third-party relays and Turnstile; runs only when `relay/**` changes | fix the test when the relay is next touched |
| GZIP-RC | `gzip -c /dev/null` returns rc=2 | minor |

## Ideas, not started (after the beta; measure first)

| Item | Idea |
|---|---|
| SH-CHOICE | which `/bin/sh` runs scripts: on the iPad, XeOS (BusyBox sh) ran realbench 5399 ms vs Safari (dash WebAssembly) 7173 ms |
| SHORT-PROGS | many short programs in a row are 2-9x a-Shell (owner: probably not worth it) |
| BOOT-CACHE | after a start that does not reach the prompt, fetch the engine files again (PR #553, closed) |
| SEC6 | terminal on its own origin (storage separate from the other Hub apps); measure data migration first |
| AS3b / AS5 / AS6a | more a-Shell programs (bat, yq, shellcheck, pandoc...) |

## Not doing

PREWARM (owner 14/12), HASH-FAST and RUBY-FAST (no gain), MNT-FIX (big `/mnt` files: known limit in `docs/LIMITS.md`), CORES-AUTO (no CPU hotplug), x86 path (removed by X86-OUT).
