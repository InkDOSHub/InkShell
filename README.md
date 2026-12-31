<p align="center"><img src=".github/icon.svg" width="96" alt="InkShell icon"></p>

<h1 align="center">InkShell</h1>

<p align="center"><b>A real Linux terminal in your browser, made for the iPhone and iPad.</b><br>
Alpine Linux on a real Linux kernel compiled to WebAssembly. Install programs, keep your files, work offline. Nothing to install.</p>

<p align="center"><a href="https://inkterminal.github.io/InkShell/"><b>▶ Open InkShell</b></a> · <a href="CHANGELOG.md">1.0 beta 1</a> · <a href="docs/EXPECT.md">what to expect</a> · <a href="docs/LIMITS.md">limits</a> · <a href="docs/ARCHITECTURE.md">how it works</a> · MIT license</p>

<p align="center">
<img src="docs/img/iphone.png" width="260" alt="InkShell in Safari on an iPhone: a system card with the Alpine logo, Linux 7.3.8 on unkernel (WebAssembly), aarch64, BusyBox ash and dash, memory, swap and disk bars, and the installed programs python3, git, sqlite3, clang, bash, node, lua and jq">
&nbsp;
</p>
<p align="center"><sub>Left: Safari on an iPhone 17 Pro Max (a small shell script draws the card). 
</sub></p>

<p align="center">
<img src="docs/img/claude-code.png" width="260" alt="Claude Code running inside InkShell in Safari on an iPhone: it wrote a prime sieve in C and in Python, compiled the C with clang -O2, ran both and showed a table: both found 348,513 primes, C took 7.74 ms and Python 849.46 ms, about 110 times faster">
&nbsp;
<img src="docs/img/swap.png" width="260" alt="A swap stress test in InkShell on an iPhone: 3000 MB written and read back with about 300 MB of RAM, using 135 MB of zram and 2807 MB of an 8 GB swap disk, ending in READ BACK OK">
</p>
<p align="center"><sub>Same iPhone. Left: Claude Code running inside InkShell wrote a prime sieve in C and Python, compiled it with clang and timed both. Right: 3 GB written and read back with about 300 MB of RAM, the rest going to zram and the swap disk.</sub></p>

> **Beta.** Version 1.0 beta 1 is feature-frozen: from here on only fixes. Bug reports are welcome in [Issues](https://github.com/Inkterminal/InkShell/issues) (please say device, iOS version and browser, and paste what `inkcheck` prints).

## Try it in one minute

1. Open **[inkterminal.github.io/InkShell](https://inkterminal.github.io/InkShell/)** in Safari on iPhone or iPad (iOS/iPadOS 27), or in Chrome/Edge 137+ on a computer.
2. Optional, recommended on iPhone/iPad: Share ▸ **Add to Home Screen**. It opens full screen and Safari keeps its data longer.

> **If the tab reloads by itself:** on iPhone and iPad, Safari closes a tab that uses too much memory, together with what the other open tabs use. Your files in `~`, the command history and the current folder are kept; programs that were running stop. The terminal says so on the next start. Fewer open tabs help.
>
> What a long job survives, measured on an iPhone 17 Pro Max (iOS 27.3, 303 MB for Linux, `memtest 1500M` = 1.2 GB on the swap disk):
>
> | While it runs you... | Result |
> |---|---|
> | play two 4K videos in other Safari tabs | survives; in the background Safari slows it (swap reads ~150 MB/s in front, 0-12 MB/s behind) |
> | record 4K60 video in Camera, then use Instagram | survives; iOS pauses it and it continues when you come back |
> | close Safari from the app switcher and reopen | the running program is lost; files in `~`, the command history and the folder come back (Linux up again in 2.8 s) |
> | turn on airplane mode | a local job finishes normally; only network commands need the connection |
>
> So: keep the terminal in front during a long job.
>
> Linux RAM: 1 GB on iPhone and 1.75 GB on iPad (RAM-BIG, 19/12). Measured with the site's cross-origin isolation, the page settles at about the Linux RAM plus a fixed part and work garbage does not pile up (owner's iPhone: ~1.2 GB of a 2 GB tab with the whole 1 GB in use). Without isolation the page grows far more, so it keeps 320 MB. Settings > Danger zone changes it.

3. Wait for the prompt (about 2-3 s after the first load), then type:

```sh
help                      # the guide
apk add python3 git       # install programs (Alpine packages, or faster WebAssembly builds)
python3 -c 'print("hello")'
realbench                 # 10 real tasks timed on your device
inkcheck                  # a 10-step reliability check of your device
```

## What it offers

- **A full Linux system.** Linux 7.3 runs in the page ([unkernel](https://github.com/pithings/unkernel)), with Alpine Linux for aarch64: `apk add` installs real Alpine packages; processes, pipes, `/proc`, users and permissions behave like Linux.
- **Fast where it counts.** Common tools (coreutils, grep, sed, awk, sort, gzip, find, sqlite3, python3, git, clang and more) also come as WebAssembly builds that run at browser JIT speed beside the kernel.
- **Mobile first.** Built and tested on iPhone and iPad Safari: key bar (esc, tab, ctrl, arrows), copy of the whole session, files from the Files app, Share sheet export.
- **Your files stay.** `/data` and your home live in the browser's private storage (OPFS) and survive reloads and closed tabs. Export/Import moves everything to another device.
- **Works offline** after the first load, except for downloads and installs.

## How fast

`realbench` runs the same 10 everyday tasks (unpack, search, edit, git, build C, logs, Python, SQLite, backup, a shell script) on real data, the Lua source code. Smaller is better.

Same device, runs 2-3 of build 343 (2026-12-13), smaller is better:

| Device | Terminal | Steps that ran (of 10) | 7 steps both ran | All 10 steps |
|---|---|---|---|---|
| iPhone 17 Pro Max | a-Shell (native iOS) | 7: git, the C build and SQLite need `pkg install` first (not installed in our runs) | 1.2 s | - |
| iPhone 17 Pro Max | **InkShell**, Safari | **10** | 2.6 s (2.1x) | 4.8 s |
| iPhone 17 Pro Max | iSH (x86 emulation) | 10 (after `apk add`) | 103 s | 146 s |
| iPad | a-Shell (native iOS) | 7 | 1.6 s | - |
| iPad | **InkShell**, XeOS | **10** | 2.8 s (1.7x) | 5.2 s |
| iPad | **InkShell**, Safari | **10** | 3.6 s (2.2x) | 6.6 s |

a-Shell is faster on the steps it runs; its commands are native iOS code. InkShell runs all ten, including git, compiling C with clang and SQLite, because it is a full Alpine Linux with `apk`. On a Windows laptop InkShell took 3.7x (Chrome) to 4.6x (Edge) the time of native Linux, and passed every step in Chrome, Brave, Edge and Firefox. Heavy CPU work (big compiles, compression) is slower: see [docs/LIMITS.md](docs/LIMITS.md). How we measure, how to repeat it on a-Shell, iSH, JSLinux, WebVM or Termux, and all results: [docs/COMPARE.md](docs/COMPARE.md).

## Security

No analytics, no tracking, no third-party scripts, no secrets in the code; Linux runs inside the browser tab. Review, method (so you can repeat it) and findings: [docs/SECURITY.md](docs/SECURITY.md). Check your own terminal with `seccheck` ([bench/](bench/README.md)).

## Known issues (1.0 beta 1)

- **A session about 2.5x slower in XeOS** (realbench about 20 s instead of 8 s, from the start, and a reload did not help). Found on 13/12: it happened when XeOS shares memory info with the page and the page listened to it. Fixed in build 339 (the page no longer listens by default). If output lines vanish from the screen after a command ended, reload the page.
- **iPad:** the page turns off one JIT feature (WebAssembly tail calls) on every iPhone and iPad, because the iPad's Mac user agent made the engine crash at start (fixed in build 336).
- **`?net=0`** (no network): a WebAssembly program started after about 20 s idle can hang. With the network on (the default) it does not.
- **Safari may erase a site's data after about 7 days without use.** See "Keep your work safe" below.

## What you can do

- **Install programs:** `apk add python3`, `apk add git`, and so on. Many are also offered as faster WebAssembly builds (the "WASM programs" menu entry).
- **macOS-like commands:** `open FILE|FOLDER|URL`, `get [FOLDER]` (pick files of your device into a folder), `pbcopy` / `pbpaste` (the clipboard), `help [TOPIC|COMMAND]` and `man COMMAND` (the full manual, installed on first use).
- **Download files:** `dl URL` downloads from npm and PyPI through the browser, which is fast (tens of MB/s). Other hosts work with `wget` or `apk`, through a relay (our own first, about 17 MB/s measured on CI).
- **macOS Terminal keys** with a hardware keyboard: Cmd+K clears the screen and scrollback, Cmd+F finds text in it (Enter / Cmd+G next, Shift+Enter / Cmd+Shift+G previous, Esc closes), Cmd+A selects everything, Cmd+C / Cmd+V copy and paste; Cmd+W, T, N, R and L stay with the browser.
- **SSH to your servers:** `apk add openssh-client`, then `ssh`, `scp`, `sftp` and `ssh-keygen` work as on Linux (OpenSSH 10.3; the connection goes out through the relay, which sees only encrypted bytes). Keys in `~/.ssh` are kept. Checked on an iPhone in Safari, 18/12: host key of github.com matched GitHub's published one, `ssh git@github.com` reached the login. Answer the first host-key question quickly: a connection left waiting is closed by the server. Nothing outside can connect in.
- **Run JavaScript fast:** `js script.js args` or `js -e 'console.log(1+1)'` runs the script in the browser's own JavaScript engine (JIT), in a separate Worker, much faster than `qjs` (an interpreter). See "The `js` command" below.
- **Keep your files:** `/data` is saved in this browser. The menu (the three-line button) has Files (upload, download, view, edit), Export/Import, Mount, Settings, Monitor and About.
- **Use a file of your device in a command:** tap the `file` key (or drag files from the Files app onto the terminal). They are copied to `~/Inbox` and their path is typed at the cursor.
- **Tools without the terminal:** [InkTools](docs/INKTOOLS.md) runs qpdf, ImageMagick and 7-Zip directly in any web page (merge PDFs, convert images, zip), no Linux needed.
- **Use folders of your device:** Mount puts a folder at `/mnt`. Safari cannot write back to a device folder directly, so changes made there wait until you press **Save changes**, which hands them over through the Share sheet or a download. `/mnt/browser` is always writable.
- **Faster program start (ASLR off):** the Linux inside the page starts programs with address randomization off (`/proc/sys/kernel/randomize_va_space` = 0): a BusyBox command starts in about half the time. Settings > Your Linux > *ASLR* turns it back on (harder to exploit memory bugs inside Linux), at once and for the next starts; `sysctl -w kernel.randomize_va_space=2` does it for one session.
- **Run big programs on small memory:** memory is stretched with compressed memory (zram) plus a swap disk kept in the browser's private storage (OPFS). Tune it in Settings > Memory; `memtest SIZE` (for example `memtest 3G`) checks it on your device. Slow is fine, a crash is not. Honest numbers: on an iPhone 17 Pro Max, `time memtest 1G` (753 MB on the swap disk) takes ~8 s with swap reads ~170 MB/s, the same on a second run; on an iPad `memtest 3G` passes, writing at 221 MB/s and reading back at 95 MB/s [iPad-real]; the swap disk alone (no compression help) is 164 MB/s on a CI runner [CI-WebKit], while the older 241-261 MB/s figure was zram-assisted.
- **Scripts:** `/bin/sh` is dash by default (WebAssembly, shipped with the page, works offline): `#!/bin/sh` scripts run about 10-30x faster than with BusyBox sh. `sudo inksh busybox` switches to BusyBox sh at every boot (`sudo inksh dash` undoes it). The terminal's own login shell is always BusyBox ash.

## The `js` command

A tiny `node`-like command: `js [-e CODE] [SCRIPT [ARGS...]]`. The script runs in the browser's JavaScript engine (Safari/WebKit JIT, V8 in Chrome), in a dedicated Worker that has no access to the page, its DOM or the relay token. Ctrl-C, `kill` and `timeout` end it, also in the middle of a loop.

- **Works:** `console.log/error/warn`, `process.argv/env/exit/exitCode/cwd/stdout.write`, `require('fs')` (`readFileSync` as text or `Uint8Array`, `fd 0` = stdin, `writeFileSync`, `appendFileSync`, `existsSync`, `readdirSync`, `mkdirSync`, `unlinkSync`, `rmdirSync`), `require('path'|'os'|'util')`, `setTimeout`, promises and top-level `await`. The exit code is passed on.
- **Does not work (for now):** npm modules and `import`, network (`fetch` is not offered), child processes, `Buffer`, `fs` streams and async `fs`. Files are read and written through the same bridge as other WASM programs, so very large files are slow.
- **Not a security boundary:** it is your own script in your own Worker, like any program you run.

## Keep your work safe

- **Safari may erase a site's data after about 7 days without use.** Export often (menu, Export) and open InkShell from the home screen, which helps keep its data. When it is not a Home Screen app, you have files and the last Export is older than 3 days, a small banner reminds you (Export now / Later).
- **Your files survive closing the tab; your running session does not.** If the tab is killed (for example by low memory), programs stop and are lost, but files in `/data` stay.
- Use Export/Import to move everything to another device or keep a backup: Export a folder (it comes as a .tar), and Import of that .tar puts it back in one step (files already there are kept).

## Check how reliable it is on your device

Type `inkcheck` in the terminal. It runs a fixed 10-step checklist (boot, writing and reading back files, editing, `apk add`, WebAssembly programs, a 200 MB file, offline behaviour, memory, and that your files survive a page reload) and prints `SCORE: N/M OK (P%)` plus a one-line summary you can screenshot. `inkcheck --rounds 3` repeats steps 1-9; after a reload of the page `inkcheck --after` finishes the persistence check. Every step is time-limited, so it never hangs the terminal. Details: [docs/DEVICE-CHECK.md](docs/DEVICE-CHECK.md).

## Limits

What fits, what is slow and what does not fit, with measured numbers: [docs/LIMITS.md](docs/LIMITS.md).

- No incoming connections from outside: servers you start (a web server, `sshd`) are reachable only from inside the terminal (`127.0.0.1`).
- It is a terminal: no desktop or 3D graphics.
- Timer signals (`alarm`, `setitimer`) arrive at the program's next system call.

## How it works (technical)

- **Engine: unkernel.** A real Linux kernel compiled to WebAssembly ([pithings/unkernel](https://github.com/pithings/unkernel), 0.3.0) runs Alpine Linux for aarch64 in the page; `apk add` installs native Alpine packages. It needs WebAssembly JSPI (Chrome/Edge 137+, Safari on iOS and iPadOS 27); the kernel uses a 32-bit WebAssembly memory, so memory64 is not needed. Cores in Settings: by default the device's cores up to 4 (kernel in Web Workers: several programs at once run up to ~2x faster, one program alone ~10-15% slower); 1 = kernel in the page (or its Worker in WebKit with swap).
- **Earlier engine:** InkShell first ran on our own x86-64 emulator, [InkSoC](https://github.com/InkDOSHub/InkSoC); it was retired in favour of unkernel.
- **WASM programs:** python3, git, vim, clang, ffmpeg, coreutils, sqlite, jq and more run beside the kernel through InkShell's own bridge, as separate `.wasm` files fetched on demand.
- **Files:** `/data` lives in the browser (OPFS, the private file system, in Safari; IndexedDB elsewhere; an older IndexedDB disk is moved to OPFS at the first start). The guest sees only the room the browser allows, so a full disk ends with `No space left on device`; `/mnt` reads device files in pieces through `File.slice`, never the whole file in RAM.
- **Network:** Wisp relay, tried in order: our own Cloudflare Worker relay (`relay/`), then `wss://anura.pro/`, then `wss://wisp.mercurywork.shop/v86/`; or none (`?net=0`); `?wisp=` accepts only `wss://` URLs.
- Numbers marked [CI-WebKit] / [CI-Chromium] in the docs come from GitHub Actions runners; [iPad-real] and the realbench table above come from real devices.

## Inspirations

As ideas only, no code copied:

- **[JSLinux](https://bellard.org/jslinux/) and [TinyEMU](https://bellard.org/tinyemu/)**: loading files over HTTP on demand, and importing/exporting files of the Linux system in the browser.
- **[v86](https://github.com/copy/v86)** (BSD-2): used only as a speed yardstick (item 58).
- **[unkernel](https://github.com/pithings/unkernel)** (MIT SDK, GPL-2.0 kernel build): the engine itself; InkShell builds on it, see License below.

## Third-party code used

Short list; full inventory, versions and obligations in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md). Code written here: [MIT](LICENSE).

| Name | Use | License | Link |
|---|---|---|---|
| xterm.js 5.3.0 (`vendor/xterm.js`) | terminal in the page | MIT | [xtermjs/xterm.js](https://github.com/xtermjs/xterm.js) |
| unkernel 0.3.0-261211-8c60aa6 (`vendor/unkernel/`, kernel in `vendor/unkernel-jit2/`) | Linux kernel in WASM (the main engine) | SDK MIT; `unkernel.wasm` (Linux kernel, emulator) GPL-2.0; source: the repository at the version used plus `tools/jit2/patches/` | [pithings/unkernel](https://github.com/pithings/unkernel) |
| Alpine Linux 3.24 aarch64 (unkernel) | the system | per package | [alpinelinux.org](https://alpinelinux.org) |
| BusyBox 1.35.0 | starts the system | GPL-2.0 | [busybox.net](https://busybox.net) |
| InkSoC | x86 engine (retired from the page, X86-OUT) | MIT | [InkDOSHub/InkSoC](https://github.com/InkDOSHub/InkSoC) |
| WASM catalog (`apk add` only, separate programs): GNU grep, diffutils, patch, make, nano, git and others (vim uses the Vim license); clang/LLVM, OpenSSL, 7-Zip, FFmpeg, ImageMagick, qpdf, SQLite, jq, Lua, ripgrep, CPython, Ruby and others | catalog tools | GPL, LGPL, Apache, MIT, BSD, etc., each its own | table and sources in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) (section 3) |

GPL programs of the catalog never enter the engine or the page: they are separate `.wasm` files downloaded on demand, with source published in the release [wasm-tools-5](https://github.com/Inkterminal/InkShell/releases/tag/wasm-tools-5) and the later ones named in the inventory. The unkernel kernel (GPL-2.0) is the one exception in the engine, authorized by the owner.

## License

- **InkShell's own code** (the page, the bridge, the catalog tooling, scripts) is [MIT](LICENSE).
- **The Linux kernel** used by the engine ([unkernel](https://github.com/pithings/unkernel), GPL-2.0) and **some catalog programs** (GPL, LGPL, Apache, BSD and others) keep their own licenses. Each one is listed in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) with its version and a link to its source.
- GPL code runs only as the kernel or as separate programs (separate `.wasm` files, downloaded on demand); it is not mixed into InkShell's MIT code.

## For contributors

[CONTRIBUTING](CONTRIBUTING.md) shows how to run InkShell on your computer, run a test, find the right file and send a change.

## Part of InkDOS Hub

InkShell is one of the apps of [InkDOS Hub](https://hub.inkdos.workers.dev/), a free, open-source home screen of tools for iPad, iPhone and PC. Since 26/12/2026 (SEC6) it lives on its own web origin, `inkterminal.github.io/InkShell/` (GitHub Pages, repository [Inkterminal/InkShell](https://github.com/Inkterminal/InkShell)), so its browser storage, service worker and channels are separate from the other Hub apps. The service worker adds cross-origin isolation to every page answer. The old addresses `inkdoshub.github.io/InkShell/` and `hub.inkdos.workers.dev/InkShell/` redirect here; data saved on the old address stays there until exported and imported.

Other InkDOS Hub repositories: [Hub](https://github.com/InkDOSHub/inkdoshub.github.io) · [InkSoC](https://github.com/InkDOSHub/InkSoC) · [InkShell](https://github.com/Inkterminal/InkShell) · [InkCam](https://github.com/InkDOSHub/InkCam) · [InkMind](https://github.com/InkDOSHub/InkMind) · [InkArcade](https://github.com/InkDOSHub/InkArcade) · [InkBench](https://github.com/InkDOSHub/InkBench)
