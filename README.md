<p align="center"><img src=".github/icon.svg" width="96" alt="InkShell icon"></p>

<h1 align="center">InkShell</h1>

<p align="center">A real Linux computer in your browser: type commands, install programs and keep your files, on iPad, iPhone and PC. Nothing to install.</p>

<p align="center"><b><a href="https://hub.inkdos.workers.dev/InkShell/">Open InkShell</a></b> · part of <a href="https://github.com/InkDOSHub/inkdoshub.github.io">InkDOS Hub</a> · MIT license</p>

**[How it works: full technical document](docs/ARCHITECTURE.md)** (engine, JIT, memory, storage, network, measured numbers) · **[What fits and what does not](docs/LIMITS.md)**.

## What it is

InkShell is a Linux terminal (Alpine Linux) that runs inside the web page. It is built first for Safari on the iPad (and the XeOS host app), then iPhone and PC. After the first load it works offline, except for things that need the internet (installing programs, downloads).

The terminal runs as root (no user or password to set up; home is `/root`; files of earlier versions are in `~/user`). Type `help` for the guide.

## What you can do

- **Install programs:** `apk add python3`, `apk add git`, and so on. Many are also offered as faster WebAssembly builds (the "WASM programs" menu entry).
- **macOS-like commands:** `open FILE|FOLDER|URL`, `get [FOLDER]` (pick files of your device into a folder), `pbcopy` / `pbpaste` (the clipboard), `help [TOPIC|COMMAND]` and `man COMMAND` (the full manual, installed on first use).
- **Download files:** `dl URL` downloads from npm and PyPI through the browser, which is fast (tens of MB/s). Other hosts work with `wget` or `apk`, through a relay (our own first, about 17 MB/s measured on CI).
- **Run JavaScript fast:** `js script.js args` or `js -e 'console.log(1+1)'` runs the script in the browser's own JavaScript engine (JIT), in a separate Worker, much faster than `qjs` (an interpreter). See "The `js` command" below.
- **Keep your files:** `/data` is saved in this browser. The menu (the three-line button) has Files (upload, download, view, edit), Export/Import, Mount, Settings, Monitor and About.
- **Use a file of your device in a command:** tap the `file` key (or drag files from the Files app onto the terminal). They are copied to `~/Inbox` and their path is typed at the cursor.
- **Tools without the terminal:** [InkTools](docs/INKTOOLS.md) runs qpdf, ImageMagick and 7-Zip directly in any web page (merge PDFs, convert images, zip), no Linux needed.
- **Use folders of your device:** Mount puts a folder at `/mnt`. Safari cannot write back to a device folder directly, so changes made there wait until you press **Save changes**, which hands them over through the Share sheet or a download. `/mnt/browser` is always writable.
- **Run big programs on small memory:** memory is stretched with compressed memory (zram) plus a swap disk kept in the browser's private storage (OPFS). Tune it in Settings > Memory; `memtest SIZE` (for example `memtest 3G`) checks it on your device. Slow is fine, a crash is not. Honest numbers: on an iPad `memtest 3G` passes, writing at 221 MB/s and reading back at 95 MB/s [iPad-real]; the swap disk alone (no compression help) is 164 MB/s on a CI runner [CI-WebKit], while the older 241-261 MB/s figure was zram-assisted.
- **Scripts:** `/bin/sh` is BusyBox sh by default (SH-SAFE: reliable). `sudo inksh dash` makes it dash (WebAssembly, shipped with the page, works offline): `#!/bin/sh` scripts run about 10x faster, but about 1 in 5 runs of a script that starts many commands failed in tests, so it is opt-in (`sudo inksh busybox` undoes it). The terminal's own login shell is always BusyBox ash.

## The `js` command

A tiny `node`-like command: `js [-e CODE] [SCRIPT [ARGS...]]`. The script runs in the browser's JavaScript engine (Safari/WebKit JIT, V8 in Chrome), in a dedicated Worker that has no access to the page, its DOM or the relay token. Ctrl-C, `kill` and `timeout` end it, also in the middle of a loop.

- **Works:** `console.log/error/warn`, `process.argv/env/exit/exitCode/cwd/stdout.write`, `require('fs')` (`readFileSync` as text or `Uint8Array`, `fd 0` = stdin, `writeFileSync`, `appendFileSync`, `existsSync`, `readdirSync`, `mkdirSync`, `unlinkSync`, `rmdirSync`), `require('path'|'os'|'util')`, `setTimeout`, promises and top-level `await`. The exit code is passed on.
- **Does not work (for now):** npm modules and `import`, network (`fetch` is not offered), child processes, `Buffer`, `fs` streams and async `fs`. Files are read and written through the same bridge as other WASM programs, so very large files are slow.
- **Not a security boundary:** it is your own script in your own Worker, like any program you run.

## Keep your work safe

- **Safari may erase a site's data after about 7 days without use.** Export often (menu, Export) and open InkShell from the home screen, which helps keep its data. When it is not a Home Screen app, you have files and the last Export is older than 3 days, a small banner reminds you (Export now / Later).
- **Your files survive closing the tab; your running session does not.** If the tab is killed (for example by low memory), programs stop and are lost, but files in `/data` stay.
- Use Export/Import to move everything to another device or keep a backup.

## Check how reliable it is on your device

Type `inkcheck` in the terminal. It runs a fixed 10-step checklist (boot, writing and reading back files, editing, `apk add`, WebAssembly programs, a 200 MB file, offline behaviour, memory, and that your files survive a page reload) and prints `SCORE: N/M OK (P%)` plus a one-line summary you can screenshot. `inkcheck --rounds 3` repeats steps 1-9; after a reload of the page `inkcheck --after` finishes the persistence check. Every step is time-limited, so it never hangs the terminal. Details: [docs/DEVICE-CHECK.md](docs/DEVICE-CHECK.md).

## Limits

What fits, what is slow and what does not fit, with measured numbers: [docs/LIMITS.md](docs/LIMITS.md).

- No incoming connections from outside: servers you start (a web server, `sshd`) are reachable only from inside the terminal (`127.0.0.1`).
- It is a terminal: no desktop or 3D graphics.
- Timer signals (`alarm`, `setitimer`) arrive at the program's next system call.

## How it works (technical)

- **Engine: unkernel.** A real Linux kernel compiled to WebAssembly ([pithings/unkernel](https://github.com/pithings/unkernel), 0.3.0) runs Alpine Linux for aarch64 in the page; `apk add` installs native Alpine packages. It needs WebAssembly JSPI and memory64 (Chrome/Edge 137+, Safari and iPadOS 27). Cores in Settings: 1 = kernel in the page, 2 or more = kernel in Web Workers.
- **Old engine: InkSoC (retired).** Our own x86-64 engine ([InkDOSHub/InkSoC](https://github.com/InkDOSHub/InkSoC)) left InkShell in item X86-OUT (6/12); its Linux test now lives in InkSoC (`linux/`). The page runs only the unkernel and the WASM programs.
- **WASM programs:** python3, git, vim, clang, ffmpeg, coreutils, sqlite, jq and more run beside the kernel through InkShell's own bridge, as separate `.wasm` files fetched on demand.
- **Files:** `/data` lives in the browser (OPFS, the private file system, in Safari; IndexedDB elsewhere; an older IndexedDB disk is moved to OPFS at the first start). The guest sees only the room the browser allows, so a full disk ends with `No space left on device`; `/mnt` reads device files in pieces through `File.slice`, never the whole file in RAM.
- **Network:** Wisp relay, tried in order: our own Cloudflare Worker relay (`relay/`), then `wss://anura.pro/`, then `wss://wisp.mercurywork.shop/v86/`; or none (`?net=0`); `?wisp=` accepts only `wss://` URLs.
- Inside InkOS (`?inkos=1`) it becomes the Terminal app.
- Numbers in the docs come from GitHub Actions ([CI-Chromium], [CI-WebKit]), not a real iPad. Details: `ROADMAP.md`, `docs/GERENTE.md`.

## Inspirations

As ideas only, no code copied:

- **Fabrice Bellard, [JSLinux](https://bellard.org/jslinux/) and [TinyEMU](https://bellard.org/tinyemu/)**: loading files over HTTP on demand, and importing/exporting files of the Linux system in the browser.
- **[v86](https://github.com/copy/v86)** (BSD-2): used only as a speed yardstick (item 58).
- **[unkernel](https://github.com/pithings/unkernel)** (MIT SDK, GPL-2.0 kernel build): the engine itself; InkShell builds on it, see License below.

## Third-party code used

Short list; full inventory, versions and obligations in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md). Code written here: [MIT](LICENSE).

| Name | Use | License | Link |
|---|---|---|---|
| xterm.js 5.3.0 (`vendor/xterm.js`) | terminal in the page | MIT | [xtermjs/xterm.js](https://github.com/xtermjs/xterm.js) |
| unkernel 0.3.0-261130-3ef745b (`vendor/unkernel/`) | Linux kernel in WASM (the main engine) | SDK MIT; `unkernel.wasm` (Linux kernel, emulator) GPL-2.0; source: the repository at the version used | [pithings/unkernel](https://github.com/pithings/unkernel) |
| Alpine Linux 3.24 aarch64 (unkernel) | the system | per package | [alpinelinux.org](https://alpinelinux.org) |
| BusyBox 1.35.0 | starts the system | GPL-2.0 | [busybox.net](https://busybox.net) |
| InkSoC | x86 engine (retired from the page, X86-OUT) | MIT | [InkDOSHub/InkSoC](https://github.com/InkDOSHub/InkSoC) |
| WASM catalog (`apk add` only, separate programs): GNU grep, diffutils, patch, make, nano, git and others (vim uses the Vim license); clang/LLVM, OpenSSL, 7-Zip, FFmpeg, ImageMagick, qpdf, SQLite, jq, Lua, ripgrep, CPython, Ruby and others | catalog tools | GPL, LGPL, Apache, MIT, BSD, etc., each its own | table and sources in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) (section 3) |

GPL programs of the catalog never enter the engine or the page: they are separate `.wasm` files downloaded on demand, with source published in the release [wasm-tools-5](https://github.com/InkDOSHub/InkShell/releases/tag/wasm-tools-5) and the later ones named in the inventory. The unkernel kernel (GPL-2.0) is the one exception in the engine, authorized by the owner.

## Repository layout

| Path | What |
|---|---|
| `index.html`, `app.js`, `probe-worker.js`, `sw.js` | page, storage room probe, service worker |
| `unkernel.js`, `inkwasi*.js`, `mnt-fs.js`, `monitor.js` | unkernel engine: page, WASI bridge, `/mnt`, monitor |
| `wasi.js`, `wasi-worker.js`, `inkvideo.js`, `dl.js`, `js.js` | WASM catalog programs, inkvideo (WebCodecs), `dl URL` (download through the browser: npm/PyPI hosts, streamed into the guest) and `js` (scripts in the browser's JIT) |
| `overlay/` | what InkShell adds on top of Alpine (`overlay/build.sh` packs `overlay.tar`) |
| `vendor/` | xterm.js and unkernel |
| `tools/` | engine sync, catalog build (`tools/wasm-tools/`), code graph |
| `tests/` | regression tests (run on GitHub Actions) |
| `.github/workflows/` | CI: tests, engine and catalog builds |
| `docs/` | `GERENTE.md` (manager handbook), `graph/SUMMARY.md` (code map), `ARCHITECTURE.md`, `LIMITS.md` |
| `ROADMAP.md`, `CLAUDE.md`, `THIRD_PARTY_LICENSES.md` | queue and points, project rules, licenses |

## Tests

Tests run only on GitHub Actions: `test.yml` (light Linux test) and the guard workflows (swap S1/S3/S4, BF1 upgrade, STAB-BIG, STAB-SESSION, DATA-OPFS, NET-RESUME, ST1) on every PR that touches what they cover. One-off measurements were removed once their item closed (their numbers stay in `ROADMAP.md`). Locally, only build (`cargo check`) and syntax checks (`node --check`). Details in `CLAUDE.md`.

## Part of InkDOS Hub

InkShell is one of the apps of [InkDOS Hub](https://hub.inkdos.workers.dev/), a free, open-source home screen of tools for iPad, iPhone and PC. It is published by GitHub Pages at `inkdoshub.github.io/InkShell/`, on the same site as the Hub. The public address `hub.inkdos.workers.dev/InkShell/` is the Hub's Cloudflare Worker, which serves these files with cross-origin isolation.

Other InkDOS Hub repositories: [Hub](https://github.com/InkDOSHub/inkdoshub.github.io) · [InkSoC](https://github.com/InkDOSHub/InkSoC) · [InkShell](https://github.com/InkDOSHub/InkShell) · [InkCam](https://github.com/InkDOSHub/InkCam) · [InkMind](https://github.com/InkDOSHub/InkMind) · [InkArcade](https://github.com/InkDOSHub/InkArcade) · [InkBench](https://github.com/InkDOSHub/InkBench)

## License

- **InkShell's own code** (the page, the bridge, the catalog tooling, scripts) is [MIT](LICENSE).
- **The Linux kernel** used by the engine ([unkernel](https://github.com/pithings/unkernel), GPL-2.0) and **some catalog programs** (GPL, LGPL, Apache, BSD and others) keep their own licenses. Each one is listed in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) with its version and a link to its source.
- GPL code runs only as the kernel or as separate programs (separate `.wasm` files, downloaded on demand); it is not mixed into InkShell's MIT code.
