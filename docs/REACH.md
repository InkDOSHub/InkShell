# What the terminal can run (REACH, 2026-12-19)

Investigation asked by the owner (19/12): how much of a standard Linux the Hub terminal runs, whether Wine can run
graphical programs and games, and which visual features every terminal has are missing here. Measure only: nothing of
the terminal was changed. All numbers: InkShell `main` at fc8a7de, local checkout, Playwright Chromium on a Linux dev
machine (1 GB of guest RAM, the Chromium default) **[dev machine]**, network through the live relay. **Not measured on
WebKit, iPhone or iPad** (no WebKit in that machine): the next step for any item below is its CI run on WebKit.

Scripts: `tools/reach/` (`run-in-guest.mjs` boots the page and runs a shell script in the guest; `features.sh`,
`packages.sh.in` + `classify.py`, `visual.mjs`). Raw results: `tools/reach/packages-2026-12-19.txt`.

## FAILURES FOUND (for the manager session)

| # | Where | Failure | Evidence | Severity |
|---|---|---|---|---|
| F1 | InkShell `/bin/sh` (WebAssembly dash, `shx`) | `trap` not run for signals from `kill` (TERM, USR1 from a child) | section 3 table; busybox sh and native dash run it | high (scripts) |
| F2 | same | `exec 3>f` -> `Bad file descriptor`; `exec 5>f` -> `I/O error` + `host channel read failed`; fd 9 not passed to children | section 3 table | high (scripts) |
| F3 | `/etc/kw-qemu` (`#!/bin/sh`) | `flock: : Bad file descriptor` on every first x86 run (lock not taken; works otherwise) | feat3/wine runs | low (from F2) |
| F4 | OpenRC under `/bin/sh` | `gendepends.sh: Bad file descriptor` x3, `rc-status` fails | feat2 run | medium (from F2) |
| F5 | guest env | `COLORTERM` empty: apps use 256 colours though xterm.js does 24-bit | `echo $COLORTERM` | low |
| F6 | guest | no `/etc/machine-id`: GTK apps stop at "Cannot spawn a message bus without a machine-id" (`dbus-uuidgen --ensure` fixes) | xfce4-taskmanager on Xvfb | low |
| F7 | page (xterm.js 5.3) | emoji take 1 cell (😀 ✅): prompts and TUIs shift | section 5 | medium (visual) |
| F8 | network | `ping` sends, never gets a reply (no ICMP through the relay); not said in LIMITS | feature probe | low (doc) |
| H1 | Hub PR #166 `testes/tudo/tudo.js` | WebKit CI 40/55: Photos, Music, 6 editors ("page did not load in 40 s"), Terminal fail; Chromium 57/57 | job 155544698290 | high (that PR) |
| H2 | same, `limparFoto` | if the test photo is not found by name it deletes `grade.lastElementChild`: a real user photo | line 233-234 | high (user data) |
| H3 | same, `terminal()` | opens `/InkShell/` without `ukrestore=0`: with a saved session the Continue question blocks the prompt (fails at 240 s); leaving the screen during the step saves the test session over the user's | `unkernel.js` 924-931, 1181 | medium |
| H4 | same, `passo()` | with `?only=photos` (or music) the "Clean up" group is skipped: test photo/track stay in the library | line 23 | medium |
| H5 | same, `vigiar()` | only `navigator.share`/`showSaveFilePicker` are recorded; apps also check `canShare` and fall back to `<a download>`: on WebKit-Linux/Firefox saves go to real Downloads and the save checks fail | `inkdos/apps/*/io/file-delivery.js` | medium |

## 1. Short answer

| Question | Answer (bigger is better) |
|---|---|
| Alpine programs that start as on a normal Linux (random sample) | **85%** (55 of 65 packages with programs) |
| ... plus desktop programs that run but have no screen to show | **12%** more (8 of 65): they run on a virtual X screen today (Kalzium shown below); the page has no viewer |
| Packages that install | **100%** (137 of 137) |
| System features of a standard Linux | **34 of 49 (69%)** work, 5 partly, 10 missing (table 3) |
| Visual features of a modern terminal | **16 of 33 today**; **24 of 33** with xterm.js 6 and 3 add-ons (prototype, section 5) |
| Wine | Wine 11 (ARM64) installs and runs: `cmd` in 1 s, its Minesweeper draws. Windows **x86/x64 .exe do not run** (no x86 layer in Alpine's ARM64 Wine) |
| Speed (earlier records, `docs/LIMITS.md`) | aarch64 programs 20-70x slower than native; x86-64 programs through qemu another ~10x slower (section 4) |

## 2. Programs: random sample of Alpine 3.24 aarch64

- Index: main 5986 + community 22590 packages. Left out sub-packages that hold no programs by name (`-dev`, `-doc`,
  `-libs`, `-lang`, `-openrc`, completions, `py3-*`, `perl-*`, fonts...): 9457 candidates. Sample: 220 with a fixed seed
  (20261219), then without the 0 KB meta packages and the 4 over 60 MB: 150 queued, **137 run** (the second batch stopped
  at its time limit).
- Each: `apk add` (main + community), up to 3 programs from `/bin`, `/sbin`, `/usr/bin`, `/usr/sbin` with `--version`,
  then `--help` (25 s limit), `apk del`. "Starts" = no signal, no crash text; a refused option still counts as started.
  This checks that the program **starts**, not that every function works.

| Result | Packages |
|---|---|
| Installed | 137 / 137 |
| Only libraries or data (nothing to start) | 72 |
| Program starts | 55 / 65 (85%) |
| Desktop program: "could not connect to display" | 8 / 65 (12%) |
| Failed for another reason | 2: `marknote` (symbol missing in Alpine's own package), `mtkclient` (Python traceback, not studied) |

No program in the sample failed on a missing system call, an illegal instruction or a crash of the engine.

## 3. System features

`tools/reach/features.sh` and follow-ups. OK = works as on Alpine on a PC.

| Area | Works | Partly | Missing |
|---|---|---|---|
| Processes | fork/exec, pipes, background jobs, threads, terminals (pty), users and `su`, cron daemon present | signals and file descriptors under the default `/bin/sh` (below) | |
| Files | /proc, /sys, tmpfs, loop mount (ext2), overlayfs, FUSE device, inotify, shared memory, message queues, swap | | kernel modules (`/lib/modules` absent) |
| Isolation and debug | namespaces (`unshare`), `chroot`, cgroup2, seccomp field, `strace` | | |
| Network | TCP on 127.0.0.1, Unix sockets, DNS, HTTPS out, UDP out (DNS to 1.1.1.1) | `ping` sends, never gets a reply | IPv6, connections from outside |
| Services | | OpenRC installs but its scripts fail ("Bad file descriptor", same cause as below) | |
| Other CPUs | `binfmt_misc`; x86 32-bit and x86-64 Linux programs (`/etc/kw-qemu` installs qemu-user on first use) | | x86 Windows programs (section 4) |
| Graphics | X11 on a virtual screen (`Xvfb`): `xeyes`, Kalzium (Qt6/KDE), GTK apps, Wine | | framebuffer `/dev/fb0`, GPU `/dev/dri` |
| Devices | | clock (UTC only, TZ queued) | sound (`/dev/snd` has only `timer`), input `/dev/input`, camera, USB devices |
| Text | UTF-8, 256 colours; terminfo after `apk add ncurses-terminfo-base` | | |

Count: 34 work, 5 partly (signals, descriptors, OpenRC, clock, ping), 10 missing (kernel modules, IPv6, inbound,
framebuffer, GPU, sound, input, camera, USB devices, x86 Windows programs).

### Found: the default `/bin/sh` (WebAssembly dash, `shx`) and signals / descriptors

| Test | `/bin/sh` (shx) | `busybox sh`, native `dash` |
|---|---|---|
| `trap ... TERM` then `kill -TERM $$` | trap not run | runs |
| `trap ... USR1`, signal sent by a child | trap not run | runs |
| `exec 3>file; echo >&3` | `Bad file descriptor` | works |
| `exec 5>file; echo >&5` | `I/O error`, then `host channel read failed` | works |
| `exec 9>lock && flock 9` (descriptor given to a child) | `flock: Bad file descriptor` | works |

Cause (`tools/wasm-tools/dash/ink_dash.c`): the WebAssembly dash emulates signals only inside itself (`signal()`/`raise()`)
and starts programs through the host channel without passing descriptors above 2. Effects seen: OpenRC scripts fail,
`/etc/kw-qemu` cannot take its lock, and any `#!/bin/sh` script that cleans up in a `trap` or keeps a lock on a
descriptor behaves differently from Linux. Not in `docs/LIMITS.md`. SH-CHOICE (owner 18/12) kept dash for speed; this
is new data on compatibility, not on speed.

## 4. Wine, x86 and games

| Step | Result [dev machine] |
|---|---|
| `apk add wine` (community, 73 MB download, 594 MB installed) | 29 s |
| `wine --version` | wine-11.0; only `aarch64-unix` and `aarch64-windows` are installed |
| `wineboot -i` (new prefix) | 35 s |
| `wine cmd /c echo` / `wine cmd /c ver` | 1 s each, "Microsoft Windows 10.0.19045" |
| `wine winemine` on `Xvfb` | draws (picture below) |
| `wine 7zr.exe` (7-Zip, x86) | `failed to load ...\syswow64\ntdll.dll`: no x86 layer |
| x86-64 Linux busybox, 20000-step shell loop (qemu-x86_64) | 11.3 s vs 1.16 s for aarch64 busybox: **~10x slower** |
| x86 32-bit, same loop (qemu-i386) | 22.4 s: ~19x slower |

![Wine Minesweeper on the virtual X screen](img/reach-winemine.png)

Reading:
- Almost every Windows program and game is x86 or x86-64. Wine on ARM64 needs an x86 emulator DLL for them (FEX or
  box64 builds for Wine); Alpine has neither package. Even built, the measure above says x86 code runs ~10x slower than
  aarch64 here, which is itself 20-70x native: **~200-700x a PC**. Only very light 2D programs would be usable.
- 3D games: no GPU device; software OpenGL (llvmpipe) would run inside the same emulation. Not usable.
- What does run: Wine's own ARM64 programs (cmd, notepad, Minesweeper), X11 desktop programs, and text games
  (`nethack`, `frotz` are in Alpine). DOS games (`dosbox-staging`, 2.5 MB) not measured.

![Kalzium (KDE) on the virtual X screen, 100 s after start](img/reach-kalzium.png)

### What a screen in the page would need

Every guest part is an Alpine package and was checked: `Xvfb` (virtual screen), `x11vnc` (answers `RFB 003.008` on
127.0.0.1:5900), `socat` (connects to vsock: `VSOCK-CONNECT:2:5999` reaches the page, refused only because nothing
listens). The page already listens on vsock for the WebAssembly programs (`inkwasi.js`: `vsock.listen(port, ...)`).
Missing: a page listener that carries the VNC stream to a viewer (noVNC is MPL-2.0, allowed in page code), touch to
mouse, and a "Screen" panel. Not measured: frames per second, page memory with Xvfb + an app on 320 MB (Safari).
Sound: none (no audio device in the engine).

## 5. Visual features of the terminal

`tools/reach/visual.mjs` writes escape sequences into the page's xterm.js and reads back the buffer, modes and replies
(no guest needed). Today: xterm.js 5.3.0 (npm `xterm`, last release 2023; the package moved to `@xterm/xterm`, now
6.0.0), DOM renderer, add-ons search and web-links.

| Feature | Today | Prototype |
|---|---|---|
| 24-bit and 256 colours, bold/italic/underline/strike/dim/inverse/overline, curly underline, CJK width, combining marks | yes | yes |
| Alternate screen, mouse reporting, bracketed paste, focus reports, OSC 11 colour query, OSC 8 links | yes | yes |
| Emoji width (😀 ✅ take 2 cells; today 1, so TUIs and prompts shift) | no | **yes** |
| Sixel images (`chafa`, `img2sixel`, gnuplot, matplotlib) and iTerm2 inline images | no | **yes** (sixel shown below) |
| Pixel size reports (CSI 14 t / 16 t, used by image tools) | no | **yes** |
| Synchronized output (mode 2026: no flicker in TUIs) | no | **yes** |
| Fast renderer (WebGL) | no (DOM) | **yes**, DOM kept as fallback on context loss |
| Window title (OSC 0/2) in the tab | no | **yes** |
| Bell | ignored | flash + short vibration (test still counts it as no) |
| ZWJ emoji sequences (👨‍👩‍👧 as one), kitty keyboard, kitty graphics, XTVERSION, OSC 9;4 progress | no | no |
| **Total** | **16 / 33** | **24 / 33** |

Prototype = xterm.js 6.0.0 + `@xterm/addon-unicode-graphemes` 0.4.0 + `@xterm/addon-image` 0.9.0 +
`@xterm/addon-webgl` 0.19.0 (all MIT), `allowProposedApi`, title and bell handlers: about 9 lines in `app.js`; JavaScript
283 KB -> about 920 KB (xterm 480, webgl 244, image 80, graphemes 60, search 80, web-links 4). Not checked: WebKit/iPhone
(WebGL memory, context loss in the background), cursor shape under v6 (the test read `block`), the 5.3 -> 6 API
changes used elsewhere in `app.js` (`_core` cell size).

Guest side: `COLORTERM` is empty (set `COLORTERM=truecolor` so `bat`, `btop`, `neovim` use 24-bit colours); no terminfo
in the base image (`tput` missing until `apk add ncurses`).

Same script in the guest, today (left: no image, emoji in one cell) and prototype (right):

![today](img/reach-visual-now.png)
![prototype](img/reach-visual-proto.png)

## 6. Possible items (owner decides; principle of the ROADMAP in brackets)

| Item | What | Size | Gain |
|---|---|---|---|
| VIS-1 | xterm.js 6 + graphemes + image + WebGL (DOM fallback), title, bell, `COLORTERM=truecolor` | small, page only; WebKit CI | 16 -> 24 of 33 visual features [1, 2] |
| SH-SIG | signals and descriptors > 2 under the WebAssembly dash (fix the bridge, or scripts that need them under BusyBox) | medium, engine bridge; CI | OpenRC, locks, `trap` cleanup as on Linux [1, 2] |
| SCREEN | "Screen" panel: Xvfb + x11vnc + socat vsock in the guest, vsock listener + noVNC in the page, touch as mouse | large; measure fps and memory on the iPhone first | the 12% desktop programs, Wine ARM64 programs, 2D games [3, 4] |
| WINE-X86 | x86 emulator DLL for Wine on ARM64 (build FEX or box64 for Alpine) | very large | only light x86 programs, ~200-700x a PC; after SCREEN |

The ROADMAP history lists "Wine WASM; Steam/games; graphical apps" as out until the owner asks
(`docs/history/ROADMAP-until-2026-12-14.md`); this page is the measure for that decision.
