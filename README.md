<p align="center"><img src=".github/icon.svg" width="96" alt="InkShell icon"></p>

<h1 align="center">InkShell</h1>

<p align="center">A real Linux terminal in the browser: Alpine Linux on a real Linux kernel compiled to WebAssembly (unkernel), with apk, internet and your files, on iPad, iPhone and PC. InkSoC, our own x86-64 engine, stays as the reserve.</p>

<p align="center"><b><a href="https://hub.inkdos.workers.dev/InkShell/">Open InkShell</a></b> · part of <a href="https://github.com/InkDOSHub/inkdoshub.github.io">InkDOS Hub</a> · MIT license</p>

## What it is

InkShell is an Alpine Linux terminal that runs inside the browser, offline once loaded. The main target is Safari/WebKit on the iPad (XeOS), then iPhone and PC. It is part of [InkDOS Hub](https://hub.inkdos.workers.dev/).

- **Main engine: unkernel.** A real Linux kernel compiled to WebAssembly ([pithings/unkernel](https://github.com/pithings/unkernel), GPL-2.0) runs Alpine Linux for aarch64. `apk add` installs native Alpine packages; some programs (python3, gzip, grep, sort) use faster WebAssembly builds from the InkShell catalog. Default in every browser with WebAssembly JSPI and memory64 (Safari and iPadOS, Chrome and Edge).
- **Reserve mode: InkSoC.** Our own engine plays the part of the Linux kernel (like WSL 1) and runs Alpine Linux 3.21 for x86-64. It opens by itself when the browser lacks JSPI or memory64, or when unkernel fails or takes more than 30 s to start; `?engine=x86` forces it. InkSoC is frozen (bug fixes only) and also runs InkOS .exe files.
- First start creates your user and password (`sudo` works); type `help` for the guide.
- Internet goes through a wisp relay (the InkDOS Hub relay first, a public one as reserve), or no network.
- Your files stay in this browser between visits. The menu has Files (upload/download), Export/Import, WASM programs (the WebAssembly catalog), Monitor, mounting a folder of your device at `/mnt`, Settings and About.
- Inside InkOS (`?inkos=1`) it becomes the Terminal app and the page header steps aside.

## How to use it

Open [hub.inkdos.workers.dev/InkShell/](https://hub.inkdos.workers.dev/InkShell/). Nothing to install.

| Address | Engine |
|---|---|
| default (or `?engine=unkernel`) | unkernel: a real Linux kernel in WebAssembly (Alpine aarch64); needs WebAssembly JSPI and memory64 (Chrome/Edge 137+, Safari and iPadOS 27); otherwise InkSoC opens by itself |
| `?engine=x86` (or `?engine=inksoc`) | InkSoC, reserve mode: Alpine 3.21 x86-64 on our own engine |

Engine: unkernel always (owner decision 29/11). InkSoC never opens by itself: if unkernel cannot start, Settings ends with a "Start InkSoC (x86-64) instead" button (`?engine=x86`). Cores: 1 = kernel in the page (fastest for one task), 2 or more = kernel in Web Workers (faster when several programs run at once).

Settings (menu, Settings): distro (Alpine aarch64 on unkernel, or Alpine 3.21 x86-64 on InkSoC), and on unkernel sliders for cores (more than 1 needs a cross-origin isolated page), memory (256 MB to 4 GB, capped by Calibrate memory) and disk size (2 to 64 GB, sparse, only grows), network checkboxes (Internet on/off, InkDOS Hub relay, public relay) and live RAM/CPU/heap bars. A change while Linux runs shows "Restart with these settings"; `?mem=`, `?net=0` and `?wisp=` in the address still win; `?wisp=` takes only `wss://` URLs, and a relay that is not ours shows a warning banner. About opens in its own window.

## Using the terminal

- **Top bar:** Running status plus CPU, memory, disk and network monitors (tap one for its card).
- **Machine menu** (one menu): Files, WASM programs, Mount, Settings, About, Restart. **Files** lists your Linux files: Save, Share, **View** (opens the file in the InkDOS Hub viewers: image, PDF, video, text, office; plain browser tab outside the Hub) and **Edit** (types `nano '<path>'` in the terminal, without Enter).
- **Paste:** Ctrl+V and Cmd+V paste into the terminal (as well as the paste key in the key bar).
- **Mount:** a mounted device folder is writable where the browser allows it; on Safari it is read-only for now, and an overlay that makes it writable is planned (see [docs/MNT-BRIDGE.md](docs/MNT-BRIDGE.md)). `/mnt/browser` is always writable.
- **Claude Code** runs in the terminal on unkernel ([docs/CLAUDE-CODE-TEST.md](docs/CLAUDE-CODE-TEST.md)).
- **Engines and cores:** unkernel 0.3.0 is the only engine that starts by itself; InkSoC starts only from the button at the bottom of Settings (reserve engine). Cores: 1 = kernel in the page, 2 or more = kernel in Web Workers.
- `bench` times the terminal on both engines (clock from `/proc/uptime`).

## Limitations

- **No incoming connections from outside.** Servers you start (`nc -l`, a web server, `sshd`) can only be reached from inside this terminal (`127.0.0.1`), because a browser page can't accept connections from the network. So `sshd` is not set up: only `ssh localhost` would reach it.
- Timer signals (`alarm`, `setitimer`, `timer_create`) arrive at the program's next system call; a loop that never makes one doesn't get them.
- No desktop or 3D graphics: it is a terminal.
- **Swap** (programs bigger than the guest RAM): a swap file on the Linux disk, on by default except on iPad/iPhone/Safari, where it is experimental (swap writes raise the page memory in WebKit). Turn it on in Settings > Memory > *Swap file*, then restart Linux.

## How it works

Numbers are from CI (GitHub Actions runners): [CI-Chromium] and [CI-WebKit] = Playwright's browsers, not a real iPad. Details in `ROADMAP.md` and `docs/GERENTE.md`.

| Part | What it does |
|---|---|
| **unkernel** (main engine) | A real Linux kernel compiled to WebAssembly ([pithings/unkernel](https://github.com/pithings/unkernel), GPL-2.0) runs Alpine Linux for aarch64 in the page. `apk add` installs native Alpine packages. Starts in about 0.6 s [CI-Chromium][CI-WebKit]. |
| **WASM programs** | Programs compiled to WebAssembly (python3, git, vim, clang, ffmpeg, coreutils, sqlite, jq and more) run beside the kernel through InkShell's own bridge, where they are faster or lighter than the native ones: e.g. gzip/grep/sort cut the b.py test from 34.6 to 23.5 s [CI-WebKit]; python3 from the catalog cut peak memory from 949 to 642 MB [CI-WebKit]. |
| **Your files** | `/data` is saved in this browser (IndexedDB); `/mnt` shows folders of your device and reads big files through `File.slice`, in pieces, never the whole file in RAM. |
| **InkSoC** (reserve mode) | Our own engine ([InkDOSHub/InkSoC](https://github.com/InkDOSHub/InkSoC), [ENGINE.md](ENGINE.md)) plays the part of the Linux kernel, like WSL 1, and runs Alpine Linux 3.21 for x86-64 with a JIT. It opens by itself where unkernel cannot run (no WebAssembly JSPI or memory64, or a failed start) and with `?engine=x86`. Frozen: bug fixes only. It also runs InkOS `.exe` files. |

unkernel against InkSoC on the same test (b.py, in one CI job): 23.5 vs 36.1 s [CI-WebKit] and 30.5 vs 27.6 s [CI-Chromium]; unkernel gets all 17 output hashes right, InkSoC 16. Open work: peak memory on WebKit (946 MB, target 700) and WASM program start-up cost.

## Inspirations

As ideas only, no code copied:

- **Fabrice Bellard, [JSLinux](https://bellard.org/jslinux/) and [TinyEMU](https://bellard.org/tinyemu/)**: loading files over HTTP on demand, and importing/exporting files of the Linux system in the browser.
- **[v86](https://github.com/copy/v86)** (BSD-2): used only as a speed yardstick (item 58).

## Third-party code used

Short list; full inventory, versions and obligations in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md). Code written here: [MIT](LICENSE).

| Name | Use | License | Link |
|---|---|---|---|
| xterm.js 5.3.0 (`vendor/xterm.js`) | terminal in the page | MIT | [xtermjs/xterm.js](https://github.com/xtermjs/xterm.js) |
| unkernel 0.3.0-261130-3ef745b (`vendor/unkernel/`) | Linux kernel in WASM (the main engine) | SDK MIT; `unkernel.wasm` (Linux kernel, emulator) GPL-2.0; source: the repository at the version used | [pithings/unkernel](https://github.com/pithings/unkernel) |
| Alpine Linux 3.21 (rootfs) and 3.24 aarch64 (unkernel) | the system | per package | [alpinelinux.org](https://alpinelinux.org) |
| BusyBox 1.35.0 | starts the system | GPL-2.0 | [busybox.net](https://busybox.net) |
| InkSoC | x86 engine (reserve mode) | MIT | [InkDOSHub/InkSoC](https://github.com/InkDOSHub/InkSoC) |
| WASM catalog (`apk add` only, separate programs): GNU grep, diffutils, patch, make, nano, git and others (vim uses the Vim license); clang/LLVM, OpenSSL, 7-Zip, FFmpeg, ImageMagick, qpdf, SQLite, jq, Lua, ripgrep, CPython, Ruby and others | catalog tools | GPL, LGPL, Apache, MIT, BSD, etc., each its own | table and sources in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) (section 3) |

GPL programs of the catalog never enter the engine or the page: they are separate `.wasm` files downloaded on demand, with source published in the release [wasm-tools-5](https://github.com/InkDOSHub/InkShell/releases/tag/wasm-tools-5) and the later ones named in the inventory. The unkernel kernel (GPL-2.0) is the one exception in the engine, authorized by the owner.

## Repository layout

| Path | What |
|---|---|
| `index.html`, `app.js`, `worker.js`, `sw.js` | page, engine worker, service worker |
| `unkernel.js`, `inkwasi*.js`, `mnt-fs.js`, `monitor.js` | unkernel engine: page, WASI bridge, `/mnt`, monitor |
| `wasi.js`, `wasi-worker.js`, `inkvideo.js`, `dl.js` | WASM catalog programs, inkvideo (WebCodecs) and `dl URL` (download through the browser: npm/PyPI hosts, streamed into the guest) |
| `engine.wasm`, `engine-src/`, `linux.patch`, `engine-base.txt` | InkSoC engine and its Linux changes ([ENGINE.md](ENGINE.md)) |
| `alpine-rootfs.tar.gz`, `busybox`, `overlay/` | Alpine root file system and what InkShell adds on top (`overlay/build.sh` packs `overlay.tar`) |
| `vendor/` | xterm.js and unkernel |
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
