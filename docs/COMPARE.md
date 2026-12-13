# Comparing terminals: method and results

This page explains how we time InkShell next to other terminals, so anyone can repeat it and check our numbers.

Some limits apply to everything here:

- These are **our own limited tests**: one person, a few devices, a few runs.
- They measure one workload. They do not rank the tools.
- Every project listed here is good work with its own goals, and many inspired this one. A terminal that is slower on this script can be the better choice for you for other reasons.

## Method

**The workload.** `realbench` is one POSIX `sh` script, and it runs the same way everywhere ([source](https://raw.githubusercontent.com/InkDOSHub/InkShell/main/overlay/usr/local/bin/realbench)). Its 10 steps are everyday terminal work on real data, the Lua 5.4.6 source code (about 360 KB):

1. unpack (`tar`)
2. look around (`find`, `grep`, `wc`, `sort`, `awk`)
3. edit every C file (`sed`, `diff`)
4. version control (`git init`, commit, diff, commit)
5. compile two C files (`clang`)
6. a 100,000-line web log (`awk`, `sort`, `uniq`, `grep`)
7. the same log in Python
8. the log in SQLite
9. a backup and restore (`tar`, `sha256sum`, `diff`)
10. a shell script with functions, loops and pipes

**What it measures.** For each step, the time from start to end, read from the system clock in ms. Smaller is better. The download of the data is shown apart and is not in the total, because it depends on the network.

**What counts as OK.** A step is OK only if its output has the expected result and no crash line (trap, signal, `Killed`). A fast step that failed does not count as fast. A step whose program is missing shows `-`.

**How to compare.**
- Compare totals only over the steps both sides ran.
- The "8 steps" figure leaves out build and python, the two steps our a-Shell baseline did not include.
- Run twice and keep the second run. The first one installs packages and loads programs for the first time.
- Use the same device for both sides, with nothing heavy running.

**What it does not measure.** It does not measure start-up time, network speed, very large files, long-running servers, graphics, battery use or how well each tool fits your work.

**Known noise.** On a phone, runs of the same build differ by about 5-15% (heat, background work, battery saving). A difference smaller than that is not a result.

## How to run it

**InkShell** (Safari on iPhone/iPad, XeOS, Chrome/Edge): type `realbench`. The first time, it installs git, python3, sqlite and clang.

**a-Shell** (one command per line: a-Shell passed `; sh realbench` to curl as more addresses):
```sh
curl -L -o realbench https://raw.githubusercontent.com/InkDOSHub/InkShell/main/overlay/usr/local/bin/realbench
sh realbench
```

**iSH** (one command per line; keep iSH on screen, iOS freezes it in the background; `musl-dev` gives clang the C headers; iSH's `/proc/uptime` is not a usable clock, so force the Python one):
```sh
apk add curl git python3 sqlite clang musl-dev gzip diffutils
curl -L -o lua.tgz https://www.lua.org/ftp/lua-5.4.6.tar.gz
curl -L -o realbench https://raw.githubusercontent.com/InkDOSHub/InkShell/main/overlay/usr/local/bin/realbench
REALBENCH_CLOCK=py REALBENCH_TGZ=lua.tgz sh realbench
```

**JSLinux** (bellard.org/jslinux, an Alpine Linux VM): same commands as iSH. If the VM has no network:
1. On the device, download `realbench` and <https://www.lua.org/ftp/lua-5.4.6.tar.gz>.
2. Put both into the VM with its upload button.
3. Run `REALBENCH_TGZ=lua-5.4.6.tar.gz sh realbench`.

**WebVM** (webvm.io): installing packages needs its network option. Without it, upload both files as for JSLinux and use `REALBENCH_TGZ`.

**Termux** (Android):
```sh
pkg install curl git python sqlite clang
curl -o realbench https://raw.githubusercontent.com/InkDOSHub/InkShell/main/overlay/usr/local/bin/realbench
sh realbench
```

Send the last line it prints (`REALBENCH v2 ...`), with device, OS version and app or browser, as an issue. We add every result here, including the ones where InkShell is slower.

## Results so far

All times in ms (smaller is better). Empty rows are not measured yet.

| Platform | Device | App / browser | Total of 10 | 8 steps (without build and python) | Steps OK | Date |
|---|---|---|---|---|---|---|
| a-Shell | iPhone 17 Pro Max | app | - | 1512 | 8 | 2026-12-11 |
| InkShell 1.0 beta 1 | iPhone 17 Pro Max | Safari, iOS 27.2.1 | 6580 | 4050 | 10 | 2026-12-12 |
| InkShell 1.0 beta 1 | iPad | XeOS, iPadOS 27.2.1 | 7200 | 3680 | 10 | 2026-12-13 |
| InkShell 1.0 beta 1 (build 338) | iPad | Safari, iPadOS 27.2.1 | 8330 | 5120 | 10 | 2026-12-13 |
| a-Shell | iPad | app | - | 7 steps: 1679 (git, build, sqlite not available) | 7 | 2026-12-13 |
| InkShell 1.0 beta 1 (build 339) | iPad | XeOS, iPadOS 27.2.1 | 8700 | 7 steps as a-Shell: 5030 | 10 | 2026-12-13 |
| iSH | iPad | app | | | | |
| JSLinux | iPad | XeOS | | | | |
| WebVM | iPad | XeOS | | | | |
| Termux | Android | app | | | | |

What we saw in our runs: InkShell took about 2.4-2.7x the time a-Shell took on the 8 shared steps. a-Shell runs its commands as native iOS code, InkShell runs a Linux system inside a web page, and the gap reflects that.

**a-Shell and InkShell on the same iPad (2026-12-13), the 7 steps both ran, ms (smaller is better):**

| Step | a-Shell | InkShell (XeOS, build 339) | InkShell / a-Shell |
|---|---|---|---|
| extract | 35 | 100 | 2.9x |
| explore | 30 | 150 | 5x |
| edit | 229 | 460 | 2x |
| logs | 902 | 930 | 1.0x |
| python | 209 | 2140 | 10x |
| backup | 171 | 470 | 2.7x |
| script | 103 | 780 | 7.6x |
| total of 7 | 1679 | 5030 | 3.0x |

In this run a-Shell was about 3x faster on the steps both ran; its commands are built for iOS, and its python is native. The git, build (clang) and sqlite steps did not run on our a-Shell setup (not installed); on InkShell they ran (git 670, build 2260, sqlite 740). One run each, same device, same day.

## The platforms, as we understand them

Short descriptions for context, from the projects' own pages. Corrections are welcome.

| Platform | What it is | Runs on |
|---|---|---|
| InkShell | Alpine Linux on a Linux kernel compiled to WebAssembly, in a web page; common tools also as WebAssembly builds | Safari (iPhone, iPad), XeOS, Chrome/Edge |
| [a-Shell](https://github.com/holzschu/a-shell) | an iOS terminal app with many Unix commands built for iOS (native and WebAssembly) | iPhone, iPad |
| [iSH](https://github.com/ish-app/ish) | an iOS app that runs Alpine Linux (x86) through an x86 emulation layer | iPhone, iPad |
| [JSLinux](https://bellard.org/jslinux/) | Fabrice Bellard's PC emulator (TinyEMU) in a web page, with several Linux systems | any browser |
| [WebVM](https://webvm.io) | Debian (x86) running on CheerpX, an x86 virtualization engine for the browser | modern browsers |
| [Termux](https://termux.dev) | a Linux environment and package collection for Android | Android |

Things besides speed that may matter to you:
- whether it is a full Linux system (kernel, processes, `/proc`, packages);
- whether it works offline;
- whether you need to install an app;
- where your files are kept;
- how it fits your device's Files and Share features.

Each tool makes different choices here.

## The browser itself (XeOS and Safari)

[`bench/xeos.html`](../bench/xeos.html) (online: <https://hub.inkdos.workers.dev/InkShell/bench/xeos.html>) shows what a browser gives a web terminal:

- device memory and memory pressure sharing;
- the WebAssembly features a Linux engine may use (JSPI, which InkShell needs; memory64, tail calls, threads, SIMD);
- storage quota and persistence;
- how much memory a page can take;
- whether the page survives in the background;
- Worker start time and private storage speed.

It sends nothing anywhere. Run it in two browsers on the same device and compare the summaries it prints.

First results, owner's iPad, iPadOS 27.2.1, 2026-12-13 (XeOS with "Share approximate memory info" not confirmed on):

| Item | XeOS 2.8.27 | Safari |
|---|---|---|
| Storage quota for the site (bigger is better) | 9830 MB | 39322 MB |
| Memory one tab could take before it was closed | 3008 MB | 2944 MB |
| Device memory / memory pressure shared | not shared | not offered |
| JSPI, SIMD, threads, tail calls, exceptions | yes | yes |
| memory64 (not needed by InkShell) | no | no |
| JavaScript loop 100 M / WebAssembly loop 100 M (smaller is better) | 59 / 88 ms | 75 / 88 ms |
| Worker start | 1.2 ms | 1.2 ms |
| OPFS write / read 64 MB (bigger is better) | 1781 / 13278 MB/s | 1726 / 15023 MB/s |
| Persistent storage granted | no | no |

Same engine (WebKit), so speed is the same; the clear difference in this run is the storage quota.
