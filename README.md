<p align="center"><img src=".github/icon.svg" width="96" alt="InkShell icon"></p>

<h1 align="center">InkShell</h1>

<p align="center">A real Linux terminal in the browser: Alpine Linux with apk, internet and your files, on iPad, iPhone and PC.</p>

<p align="center"><b><a href="https://hub.inkdos.workers.dev/InkShell/">Open InkShell</a></b> · part of <a href="https://github.com/InkDOSHub/inkdoshub.github.io">InkDOS Hub</a> · MIT license</p>

<p align="center"><img src=".github/prints/InkShell-alpine-iphone.png" width="28%" alt="Alpine Linux first start in InkShell on iPhone"></p>

## What it is

InkShell is an Alpine Linux terminal that runs inside the browser. The main target is Safari/WebKit on the iPad (XeOS), then iPhone and PC. It works offline once loaded and is part of [InkDOS Hub](https://hub.inkdos.workers.dev/).

- First start creates your user and password (`sudo` works); type `help` for the guide.
- `apk` and internet go through a public WebSocket tunnel (wisp); if it cannot be reached, through the Hub's own relay (`/net/wisp/` on hub.inkdos.workers.dev, which cannot reach sites hosted on Cloudflare). Or no network.
- Your files stay in this browser between visits. The ☰ menu has Files (upload/download), Store (WebAssembly programs) and mounting a folder of your device at `/mnt`.
- Inside InkOS (`?inkos=1`) it becomes the Terminal app and the page header steps aside.

## How to use it

Open [hub.inkdos.workers.dev/InkShell/](https://hub.inkdos.workers.dev/InkShell/). Nothing to install.

| Address | Engine |
|---|---|
| default (or `?engine=x86`, or `?engine=inksoc`) | InkSoC: Alpine 3.21 x86-64 on our own engine |
| `?engine=unkernel` | unkernel: a real Linux kernel in WebAssembly (Alpine aarch64); needs WebAssembly JSPI and memory64 (Chrome/Edge 137+, Safari and iPadOS 27) |

Automatic fallback: with `?engine=unkernel`, if the browser lacks JSPI or memory64, or boot fails or takes more than 30 s, the page switches back to InkSoC by itself (`?uktimeout=` changes the limit). unkernel is not the default yet: the owner's gates (time and memory) failed on 29/11 (`UK_DEFAULT = false` in `app.js`, ROADMAP M6).

## Limitations

- **No incoming connections from outside.** Servers you start (`nc -l`, a web server, `sshd`) can only be reached from inside this terminal (`127.0.0.1`), because a browser page can't accept connections from the network. So `sshd` is not set up: only `ssh localhost` would reach it.
- Timer signals (`alarm`, `setitimer`, `timer_create`) and some advanced syscalls are incomplete on the x86 engine; prefer the WASM catalog programs when available.
- Real iPad Safari and Playwright WebKit can differ; numbers tagged [CI-WebKit] are from CI, not a physical iPad.

## Our path

Numbers come from `ROADMAP.md` and `docs/GERENTE.md`. Tags: [CI-Chromium] and [CI-WebKit] = measured on a GitHub Actions runner (Playwright's WebKit, not the iPad's Safari); [ESTIMADO] = an estimate, not measured. No number here was measured on a real iPad.

1. **Own engine (InkSoC x86).** [InkSoC](https://github.com/InkDOSHub/InkSoC) plays the part of the Linux kernel (system calls in WebAssembly, WSL 1 style) and runs Alpine's x86 programs with a JIT (`engine-src/`, [ENGINE.md](ENGINE.md)). Measured against v86 (item 58 in ROADMAP): 1.7x [CI-Chromium] and 1.3x [CI-WebKit] faster in total. x86 speed work is now frozen; the engine is the reserve.
2. **WASM catalog.** Programs compiled to WebAssembly (`apk add python3`, `git`, `vim`, `clang`, `ffmpeg`, coreutils, sqlite, jq and more) run directly, without emulating x86. Example measured in CI (Actions runner): hashing 1 GB went from 70.9x native on x86 to 8.1x as WASM (item 33). Project focus since 26/11.
3. **Disk and big files.** Files in blocks on OPFS and `/mnt` read through `File.slice`, never loading the whole file into RAM (items 4, 13, 15, 24).
4. **Migration to unkernel (M0–M16).** On 29/11 the owner authorized the unkernel kernel (GPL-2.0) as the new engine. Status in ROADMAP:

| Item | Status |
|---|---|
| M0 decision, M1 iPad test | decided; M1 waived by the owner |
| M2 page on the SDK, M3 WASM catalog on our own bridge, M4 `/mnt` by `File.slice`, M5 monitor (minimal), M7 Hub commands, M6 wiring | done |
| M8, M9, M10, M12, M13 (measurements) | done: e.g. [CI-WebKit] WebKit 27.2 has JSPI and memory64 (M8); `python3 -c pass` 110 ms [CI-Node] (M9); unkernel is 28% slower than InkSoC on b.py [CI-Chromium] (M12) |
| M6 gates to become default | failed (time +28% [CI-Chromium]; memory above 700 MB); default stays InkSoC |
| M14b | done (#165): read-only `/mnt` plus Export/Import on WebKit; resolved M14 for the common path |
| M11 (memory after `apk add`), M14 (Files and `/mnt` writes on unkernel) | blocked: no gain, or CI round cap reached |
| M11b | blocked (#166): CORS on GitHub release assets and the Alpine CDN |
| M11c | blocked (#170): Pages mirror made `apk add` 2x faster (2.3 vs 4.7 s) but +80 MB PSS [CI-WebKit]; every byte entering the guest through the SDK host channels leaves 2–3 bytes of garbage |
| M15 | blocked (#162): gzip+grep+sort in WASM cut b.py L1+L2 64.2→48.6 s vs busybox but still above InkSoC 39.1 s [CI-Chromium]; WebKit hang when two WASM gzip run in a pipe (900 s); WASM start +30–60 ms; root cause in the bridge |
| M16 | running: SDK copies / root-cause plan for the bridge garbage that blocks M11c and M15 |

**Target architecture (owner decision, 29/11):** unkernel (the real Linux kernel in WASM) becomes the Linux engine once the M6 gates pass. InkSoC is kept only as (1) the runner for InkOS `.exe` files (legacy, being phased out; Wine-like) and (2) the automatic fallback for browsers without JSPI/memory64. InkSoC is frozen: bug fixes only.

## Inspirations

As ideas only, no code copied:

- **Fabrice Bellard, QuickJS and JSLinux** — a full system in the browser.
- **a-Shell** — the practical bar for a usable Linux-like terminal on iPad, including clang and importing/exporting files of the Linux system in the browser.
- **[v86](https://github.com/copy/v86)** (BSD-2): used only as a speed yardstick (item 58).

## Third-party code used

Short list; full inventory, versions and obligations in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md). Code written here: [MIT](LICENSE).

| Name | Use | License | Link |
|---|---|---|---|
| xterm.js 5.3.0 (`vendor/xterm.js`) | terminal in the page | MIT | [xtermjs/xterm.js](https://github.com/xtermjs/xterm.js) |
| xterm-addon-web-links 0.9.0 (`vendor/`) | clickable links in the terminal (#167) | MIT | [xtermjs/xterm-addon-web-links](https://github.com/xtermjs/xterm-addon-web-links) |
| unkernel 0.2.0-261127-3b71fa5 (`vendor/unkernel/`) | Linux kernel in WASM (`?engine=unkernel`) | SDK MIT; `unkernel.wasm` (Linux kernel, emulator) GPL-2.0; source: the repository at the version used | [pithings/unkernel](https://github.com/pithings/unkernel) |
| Alpine Linux 3.21 (rootfs) and 3.24 aarch64 (unkernel) | the system | per package | [alpinelinux.org](https://alpinelinux.org) |
| BusyBox 1.35.0 | starts the system | GPL-2.0 | [busybox.net](https://busybox.net) |
| InkSoC | x86 engine | MIT | [InkDOSHub/InkSoC](https://github.com/InkDOSHub/InkSoC) |
| WASM catalog (`apk add` only, separate programs): GNU grep, diffutils, patch, make, nano, git and others (vim uses the Vim license); clang/LLVM, OpenSSL, 7-Zip, FFmpeg, ImageMagick, qpdf, SQLite, jq, Lua, ripgrep, CPython, Ruby and others | catalog tools | GPL, LGPL, Apache, MIT, BSD, etc., each its own | table and sources in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) (section 3) |

GPL programs of the catalog never enter the engine or the page: they are separate `.wasm` files downloaded on demand, with source published in the release [wasm-tools-5](https://github.com/InkDOSHub/InkShell/releases/tag/wasm-tools-5) and the later ones named in the inventory. The unkernel kernel (GPL-2.0) is the one exception in the engine, authorized by the owner.

## Repository layout

| Path | What |
|---|---|
| `index.html`, `app.js`, `worker.js`, `sw.js` | page, engine worker, service worker |
| `unkernel.js`, `inkwasi*.js`, `mnt-fs.js`, `monitor.js` | unkernel engine: page, WASI bridge, `/mnt`, monitor |
| `wasi.js`, `wasi-worker.js`, `inkvideo.js` | WASM catalog programs and inkvideo (WebCodecs) |
| `engine.wasm`, `engine-src/`, `linux.patch`, `engine-base.txt` | InkSoC engine and its Linux changes ([ENGINE.md](ENGINE.md)) |
| `alpine-rootfs.tar.gz`, `busybox`, `overlay/` | Alpine root file system and what InkShell adds on top (`overlay/build.sh` packs `overlay.tar`) |
| `vendor/` | xterm.js, xterm-addon-web-links 0.9.0 and unkernel |
| `tools/` | engine sync, catalog build (`tools/wasm-tools/`), code graph |
| `tests/` | tests and benchmarks (run on GitHub Actions) |
| `.github/workflows/` | CI: tests, benchmarks, engine and catalog builds |
| `docs/` | `GERENTE.md` (manager handbook), `graph/SUMMARY.md` (code map), `ABOUT.md`, studies |
| `ROADMAP.md`, `CLAUDE.md`, `THIRD_PARTY_LICENSES.md` | queue and points, project rules, licenses |

## Tests

Tests run only on GitHub Actions: `test.yml` (light Linux test on every PR), `bench.yml` and one measurement workflow per item. Locally, only build (`cargo check`) and syntax checks (`node --check`). Details in `CLAUDE.md`.

## Part of InkDOS Hub

InkShell is one of the apps of [InkDOS Hub](https://hub.inkdos.workers.dev/), a free, open-source home screen of tools for iPad, iPhone and PC. It is published by GitHub Pages at `inkdoshub.github.io/InkShell/`, on the same site as the Hub. The public address `hub.inkdos.workers.dev/InkShell/` is the Hub's Cloudflare Worker, which serves these files with cross-origin isolation.

Other InkDOS Hub repositories: [Hub](https://github.com/InkDOSHub/inkdoshub.github.io) · [InkSoC](https://github.com/InkDOSHub/InkSoC) · [InkShell](https://github.com/InkDOSHub/InkShell) · [InkCam](https://github.com/InkDOSHub/InkCam) · [InkMind](https://github.com/InkDOSHub/InkMind) · [InkArcade](https://github.com/InkDOSHub/InkArcade) · [InkBench](https://github.com/InkDOSHub/InkBench)

## License

Code made here: [MIT](LICENSE). Third party: see "Third-party code used" and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
