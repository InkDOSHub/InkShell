# InkShell against other terminals

The same test, `realbench`, on every platform: 10 everyday tasks on real data (the Lua source code): unpack, look around,
edit, git, build C, logs, Python, SQLite, backup, a shell script. Times in ms, **smaller is better**. A step a platform
cannot run shows `-`. Compare the totals of the steps both sides ran (the script prints each step).

The script: <https://raw.githubusercontent.com/InkDOSHub/InkShell/main/overlay/usr/local/bin/realbench>

## The platforms

| Platform | What it is | Where it runs | Engine |
|---|---|---|---|
| **InkShell** | Alpine Linux on a real Linux kernel compiled to WebAssembly, in a web page | Safari (iPhone, iPad), XeOS, Chrome/Edge | Linux kernel in WebAssembly + WebAssembly builds of common tools (browser JIT) |
| a-Shell | iOS app: a shell with native and WebAssembly command ports, not Linux | iPhone, iPad (App Store) | native iOS code |
| iSH | iOS app: Alpine Linux (32-bit x86) on an x86 emulator | iPhone, iPad (App Store) | x86 interpreter (iOS allows no JIT to apps) |
| JSLinux | Fabrice Bellard's PC emulator in a web page (Alpine and others) | any browser | x86 / RISC-V emulator in WebAssembly |
| WebVM | Debian (32-bit x86) on CheerpX, in a web page | any modern browser | x86 to WebAssembly JIT |
| Termux | Android app: Linux userland, native packages | Android only | native ARM code |

## How to run it on each one

**InkShell** (any browser above): type `realbench`. It installs git, python3, sqlite and clang once if missing.

**a-Shell:**
```sh
curl -o realbench https://raw.githubusercontent.com/InkDOSHub/InkShell/main/overlay/usr/local/bin/realbench
sh realbench
```

**iSH:**
```sh
apk add curl git python3 sqlite clang gzip diffutils
curl -o realbench https://raw.githubusercontent.com/InkDOSHub/InkShell/main/overlay/usr/local/bin/realbench
sh realbench
```

**JSLinux** (bellard.org/jslinux, choose an Alpine Linux VM): same as iSH. If the VM has no network, download `realbench` and
`https://www.lua.org/ftp/lua-5.4.6.tar.gz` on the device, put both in with the VM's upload button, then
`REALBENCH_TGZ=lua-5.4.6.tar.gz sh realbench`.

**WebVM** (webvm.io): `apt` needs its network option. Without it, upload both files as for JSLinux and use `REALBENCH_TGZ`.

**Termux** (Android):
```sh
pkg install curl git python sqlite clang
curl -o realbench https://raw.githubusercontent.com/InkDOSHub/InkShell/main/overlay/usr/local/bin/realbench
sh realbench
```

Paste the last line (`REALBENCH v2 ...`) of each run here or in an issue.

## Results

Same device where possible. Run each twice; keep the second (the first one installs and warms up).

| Platform | Device | Browser / app | Total of 10 | 8 steps (without build and python) | Steps OK | Date |
|---|---|---|---|---|---|---|
| a-Shell | iPhone 17 Pro Max | app | - | 1512 | 8 | 2026-12-11 |
| InkShell 1.0 beta 1 | iPhone 17 Pro Max | Safari, iOS 27.2.1 | 6580 | 4050 (2.7x a-Shell) | 10 | 2026-12-12 |
| InkShell 1.0 beta 1 | iPad | XeOS, iPadOS 27.2.1 | 7200 | 3680 (2.4x a-Shell) | 10 | 2026-12-13 |
| a-Shell | iPad | app | | | | |
| iSH | iPad | app | | | | |
| JSLinux | iPad | XeOS | | | | |
| WebVM | iPad | XeOS | | | | |
| Termux | (Android) | app | | | | |

## Reading the numbers fairly

- a-Shell runs native iOS code and is not a Linux system: it is the speed ceiling, and InkShell is about 2.5x behind it.
- iSH, JSLinux and WebVM run a real Linux like InkShell does, but by emulating an x86 processor; InkShell runs its Linux in
  WebAssembly and its common tools as WebAssembly builds at JIT speed. They are the fair comparison for "a real Linux on an iPad".
- What else counts besides speed: a real kernel (processes, `/proc`, permissions), a package manager, offline use, nothing to
  install, files kept between visits. See the README and [LIMITS](LIMITS.md).

## The browser itself (XeOS against Safari)

`bench/xeos.html` (open <https://hub.inkdos.workers.dev/InkShell/bench/xeos.html>) checks what a browser gives a web
terminal: device memory and memory pressure sharing, the WebAssembly features the engine needs (JSPI, memory64, tail calls,
threads, SIMD), storage quota and persistence, how much memory a page can take, whether the page survives in the background,
Worker start time and private storage speed. Run it in XeOS and in Safari on the same device and compare the two summaries.
