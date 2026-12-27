# Parts of InkShell: files, links between them, and the tests a change needs

Read this before changing code: find the part, see what else it reaches, run its tests. The file-by-file "what does what"
stays in `CONTRIBUTING.md` "Where things are"; this page adds who loads whom, where each part runs, the files many parts
share, the files that are generated, and the tests. Facts here come from the code on main (8db10682, 27/12): imports,
`new Worker`, `<script>` tags, `?v=` references and each workflow's `pull_request` `paths`. When the code changes, this
page must change in the same PR.

## Where code runs

| Context | Started by | Its code |
|---|---|---|
| Page (main thread) | `index.html` | `hub/*.js`, `vendor/xterm*.js`, `app/*.js` (plain scripts, one shared scope, order set in `index.html`), `app.js` (last) |
| Engine | `app.js` imports `unkernel.js` | `unkernel.js` + `uk-*.js`, kernel `vendor/unkernel/web.mjs` + `.wasm` (Linux aarch64) |
| Engine Workers | `vendor/unkernel/web.mjs` | engine source text; `uk-worker-text.js` puts our code in front of it |
| Disk copy Worker | `uk-disk.js` | `datamove-worker.js` |
| WebAssembly program Workers | `inkwasi.js` / `inkwasi-run.js` | `inkwasi-start.js` -> `inkwasi-worker.js` -> `wasi.js` + `wasi-*.js` (also `wasi-worker.js`) |
| x86 Worker | `inkwasi-run.js`, `inkwasi.js` (`x86run`) | `x86-worker.js` -> `x86jit/core.mjs`, `x86jit/remote.mjs` |
| Service worker | `app.js`, `app/update.js` register `sw.js` | `sw.js`: offline copy, `?v=` URLs cache-first |
| Linux guest | the kernel | Alpine aarch64 + `overlay.tar` (built from `overlay/`), catalog programs from `catalog/` |
| Relay (separate deploy) | Cloudflare | `relay/worker.js` (`wisp` production, `wisp-ci` test); deploy only with the owner's approval |

## Parts

"Reached by" = parts whose behaviour can change when this part changes. "PR tests" = workflows whose `paths` match the
part (they start by themselves on a PR); "also run" = dispatch-only or other workflows the item must run by hand.

| Part | Files | Loads / talks to | Reached by | PR tests | Also run |
|---|---|---|---|---|---|
| Page and UI | `index.html`, `app/*.js`, `app/*.css`, `app.js`, `hub/*`, `lab.js`, `roomlab.js`, `probe-worker.js`, `monitor.js` | all `app/` share one scope; `app.js` imports `unkernel.js` | everything (it starts the engine) | `test`, `page-small`, `app-parts`, `boot4g`, `offline1`, `st1`, `s4-giveback`, `start-parts` (notices, monitor) | `soak`, `mem-reload` (page memory) |
| Engine start | `unkernel.js`, `uk-env.js`, `uk-kernel.js`, `uk-session.js`, `uk-measure.js`, `uk-worker-text.js`, `gcprobe.js` | `vendor/unkernel/web.mjs`; every `uk-*.js` imports `uk-env.js` | all parts below | `uk-*.js`/`unkernel.js` glob: 15-16 workflows (`bf1-upgrade`, `boot4g`, `data-opfs`, `disk-safe`, `net2`...) | `soak`, `start-parts` |
| Kernel (vendor) | `vendor/unkernel/**`, made by `tools/vendor-unkernel.sh` + `tools/patch-unkernel-*.mjs` | — | everything | `disk-cut`, `disk-safe`, `disk-wk` (`web.mjs`, opfs patch), `vk-lost`, `disp-wl`, `vk-on` | never edit `vendor/` by hand |
| Disk and files | `uk-disk.js`, `datamove-worker.js`, `uk-files.js`, `mnt-*.js` | `uk-disk.js` -> `web.mjs`, `datamove-worker.js`; `uk-files.js` -> `mnt-fs.js` -> `mnt-*`; `mnt-common.js` shared | page Files panel, `/data`, swap, `/mnt` | `disk-cut` (by name), `data-opfs`, `disk-safe` (datamove), `offline1` (`mnt-*`) | DISK-CUT, DATA-OPFS, DISK-SAFE, START-PARTS (merge rule) |
| Network | `uk-relay.js`, `relaymux.js`, `gcprobe.js`, `relay/` | `uk-relay.js` -> `relaymux.js` -> `uk-worker-text.js`; Wisp WebSocket to the relay | `apk`, `wget`, `dl`, `ssh` in the guest | `relay-local` (every PR), `relay-fallback` (`relay/worker.js`), `sw-switch` (`relaymux.js`); `uk-relay.js` only through the `uk-*.js` glob | R1-R4 (`r1-relay`), merge rule for relay items |
| WebAssembly programs | `uk-programs.js`, `inkwasi*.js`, `wasi*.js`, `js.js`, `js-modules.js`, `dl.js`, `inkvideo*.js`, `catalog/`, `overlay/etc/inksoc/wasm-catalog`, `tools/inkwasi/`, `tools/wasm-tools/` | `uk-programs.js` -> `inkwasi.js` -> `inkwasi-*`; Workers -> `wasi.js` -> `wasi-*`; guest talks through `/dev/inksoc` frames (`inkwasi-link.js`) | every catalog command; x86 starts here | `inkwasi*.js`: 7 (`catup-page`, `dev-check`, `wasm-many`, `worker-start`...); `wasi*` files: `lost-modes`, `empty-arg`, `wasm-many`, `wasi-freeze` | `guest-programs`, `guest-bridge` (nightly) |
| x86 programs | `x86-worker.js`, `x86jit/**`; qemu path: `overlay` `/etc/kw-qemu` + Alpine `qemu-x86_64` | started by `inkwasi-run.js`/`inkwasi.js`; `x86jit/os/fork.mjs` starts more x86 Workers | `x86run` only (qemu stays default) | `x86-matrix` (`x86jit/**`) | X86-M3 (`x86-m3.yml`, dispatch only), merge rule for x86 items |
| Graphics | `uk-graphics.js`, `wl.js`, `vendor/wland/**`, `vendor/kwvk-icd/**`, `tools/patch-unkernel-vk.mjs` | `uk-graphics.js` -> `wl.js`; `uk-kernel.js` -> `uk-graphics.js` | `?vk=1`, `?wl=1`, `wland` | `disp-wl`, `touch-pad`, `vk-lost`, `vk-icd-ab`, `gfxtest` | front closed 26/12 (`DECISIONS.md`) |
| Offline and update | `sw.js`, `app/update.js`, `SERVED.sha256` | `sw.js` caches `?v=` URLs, `overlay.tar`, `wasi-worker.js` | every served file (a missed `?v=` = stale copy) | `sw-switch`, `offline1`, `worker-start`, `modules-twice`, `ink-update`, `wasi-freeze` | — |
| Guest additions | `overlay/**` -> `overlay.tar` (`sh overlay/build.sh`) | read by the kernel at boot | every shell session | per command (`mac-cmds*`, `term-open`, `help-man`, `steamsetup`, `os-base`, `overlay-guest`...); `overlay.tar`: `data-opfs`, `dev-check`, `s1-swap`, `s3-swap`, `s4-giveback` | — |
| ARM JIT (JIT2) | `tools/jit2/**`, `vendor/unkernel-jit2/unkernel.wasm` | the default engine's code path | all guest speed | `jit-latent` (patches), `s1-swap`/`s3-swap`/`s4-giveback` (wasm) | `js-jit`, `jit-fuzz`, RAW-SET (nightly) |
| InkTools | `inktools/**` | its own Worker, also from another origin | Hub apps | `inktools`, `inktools-big` | — |
| Process and CI | `tests/`, `tools/check-*.mjs`, `tools/style.mjs`, `tools/merge-gate.mjs`, `.github/**` | — | every merge | `test` (every PR: heads, workflows, wasm catalog, ...), `tidy`, `host-tools`, `ci-summary` | `night-tests` (19 workflows on main), `nightly` |

## Files many parts share (most collisions come from these)

| File | Why it is shared | What a change sets off |
|---|---|---|
| `?v=` chain: `x86jit/*` -> `x86-worker.js` -> `inkwasi-run.js` -> `inkwasi-program.js` -> `inkwasi.js` -> `uk-programs.js` -> `unkernel.js` -> `app.js` -> `index.html` | a changed file needs a new `?v=` in the file that loads it, up to `index.html` | every file in the chain changes; two PRs on the chain collide; the second takes main and bumps again (`BASE=origin/main node tools/check-versions.mjs`) |
| `SERVED.sha256` | lists every served file (SEC-INVENTORY) | any served change rewrites it (`--write-served`); two PRs always collide here |
| `overlay.tar` | one archive for all guest additions | two PRs that touch `overlay/` merge one after the other |
| `catalog/mirror.txt` | sha256 of every catalog program | a rebuilt program; `wasm-tools-N` release tags are taken one at a time |
| `uk-env.js` | every `uk-*.js` imports it | all engine-start, disk, graphics and program parts |
| `wasi-linux.js` | every `wasi-*.js` imports it | all WebAssembly programs |
| `mnt-common.js` | every `mnt-*.js` imports it | all `/mnt` folders |
| `vendor/unkernel/web.mjs` | kernel, disk and disk copy Worker load it | engine, disk, graphics |
| `app/*.js` shared scope | plain scripts, names shared across files | a renamed top-level name can break another `app/` file; `app.js?v=` is also the Update version |

## Generated files (never edit by hand)

| File | Made by | Checked by |
|---|---|---|
| `overlay.tar` | `sh overlay/build.sh` | `check-versions` (an `overlay/` change needs a new tar and `?v=`) |
| `SERVED.sha256` | `node tools/check-versions.mjs --write-served` | `check-versions` in `test` |
| `catalog/*`, `catalog/mirror.txt` | `tools/wasm-tools/build.sh` + `wasm-tools.yml` release | `check-versions` (point 4), `tools/check-wasm-catalog.sh` |
| `vendor/unkernel/**` | `tools/vendor-unkernel.sh`, `tools/patch-unkernel-*.mjs` | the disk and graphics workflows above |
| `vendor/unkernel-jit2/unkernel.wasm` | `jit-build.yml` (`tools/jit2/`) | `s1-swap`, `s3-swap`, `s4-giveback` |
| `docs/graph/SUMMARY.md` | `graph.yml` (graphify) | — (last run 24/12) |

## Gaps found while writing this (facts, not fixed here)

- `uk-relay.js`, `uk-kernel.js`, `uk-env.js`, `uk-files.js`, `uk-session.js` and `uk-graphics.js` have no workflow by name; they
  reach CI only through the `uk-*.js` glob. For `uk-relay.js` none of those workflows is a network test; R1-R4 must be run by hand.
- `x86jit/**` is served (imported by `x86-worker.js` with `?v=`), but `check-versions` skips `x86jit/` for `SERVED.sha256`
  (`SERVED_SKIP`), so the inventory does not list it. The `?v=` chain still catches a change; whether the inventory should
  list x86jit is a security question for the owner.
- `X86-M3` and `r1-relay` start only by dispatch: a PR shows green without them unless the item runs them.
- A change that only touches a test or a workflow runs that workflow, not the part's other tests.
- The page tests count Chromium documents; an SVG `<img>` counts as one (PR #1031).

## How to keep this page true
- A PR that adds, moves or splits a served file, a Worker, or a workflow `paths` entry updates the matching row here.
- A later step (not started, needs the owner's approval) may check it in CI: every served file in one part, every part with at least one PR test.
