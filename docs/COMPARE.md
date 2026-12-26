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
| InkShell build 343 | iPhone 17 Pro Max (A19 Pro) | Safari, iOS 27.2.1 | 4770 | 7 steps as a-Shell: 2630 | 10 | 2026-12-13 |
| a-Shell | iPhone 17 Pro Max | app | - | 7 steps: 1231 | 7 | 2026-12-13 |
| iSH | iPhone 17 Pro Max | app (x86 emulation), clock py | 146392 | 7 steps: 102575 | 9 (logs: a 32-bit awk overflow in realbench, fixed in #575) | 2026-12-13 |
| InkShell build 343 | iPad (iPad15,7, A16) | XeOS, iPadOS 27.2.1 | 5175 | 7 steps as a-Shell: 2795 | 10 | 2026-12-13 |
| InkShell build 343 | iPad (iPad15,7, A16) | Safari, iPadOS 27.2.1 | 6615 | 7 steps as a-Shell: 3575 | 10 | 2026-12-13 |
| a-Shell | iPad (iPad15,7, A16) | app | - | 7 steps: 1637 | 7 | 2026-12-13 |
| InkShell build 354 | iPhone 17 Pro Max (A19 Pro) | Safari, iOS 27.2.1 | 5160 | 7 steps as a-Shell: 2835 | 10 | 2026-12-14 |
| Ubuntu in WSL (native x86_64) | Windows laptop, Intel Core i5-1235U, 8 GB | - | 2109 | 7 steps: 1427 | 10 | 2026-12-13 |
| InkShell build 343 | same Windows PC | Chrome | 7855 | - | 10 | 2026-12-13 |
| InkShell build 343 | same Windows PC | Brave | 9250 | - | 10 | 2026-12-13 |
| InkShell build 343 | same Windows PC | Firefox | 9465 | - | 10 | 2026-12-13 |
| InkShell build 343 | same Windows PC | Edge | 9805 | - | 10 | 2026-12-13 |
| JSLinux | iPad | XeOS | | | | |
| WebVM | iPad | XeOS | | | | |
| Termux | Android | app | | | | |

Rows dated 2026-12-13 with build 343 are the mean of runs 2 and 3 (run 1 installs and compiles programs). On the same device: InkShell took 2.1x a-Shell's time on the iPhone and 1.7x (XeOS) to 2.2x (Safari) on the iPad, on the steps both ran; iSH took about 30x InkShell's time. On the same Windows PC InkShell took 3.7x (Chrome) to 4.6x (Edge) the time of native Linux (WSL), per step from 3.4x (logs, sqlite) to 12.6x (git); the four browsers are within 6% of each other apart from Chrome. Every browser passed `inkcheck` 10/10.

Earlier: what we saw in our runs: InkShell took about 2.4-2.7x the time a-Shell took on the 8 shared steps. a-Shell runs its commands as native iOS code, InkShell runs a Linux system inside a web page, and the gap reflects that.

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
| [JSLinux](https://bellard.org/jslinux/) | a PC emulator (TinyEMU) in a web page, with several Linux systems | any browser |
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

Same page on the owner's Windows laptop (Intel Core i5-1235U, 8 GB), 2026-12-13 (bigger is better for MB/s and memory, smaller for ms):

| Item | Chrome | Brave | Edge | Firefox |
|---|---|---|---|---|
| Storage quota for the site | 10291 MB | 2048 MB | 11043 MB | 10240 MB |
| Memory one tab could take | 4096 MB (cap of the test) | 4096 MB | 4096 MB | 4096 MB |
| Device memory / pressure shared | 8 GB / cpu only | 8 GB / cpu only | 8 GB / cpu only | no / no |
| JSPI, SIMD, threads, tail calls, memory64 | yes | yes | yes | yes |
| JavaScript loop / WebAssembly loop 100 M | 709 / 192 ms | 732 / 172 ms | 695 / 185 ms | 106 / 182 ms |
| Worker start | 12.8 ms | 7.0 ms | 11.8 ms | 7.1 ms |
| OPFS write / read 64 MB | 659 / 2505 MB/s | 830 / 2796 MB/s | 896 / 3572 MB/s | 710 / 2481 MB/s |
| Background | kept alive | kept alive | kept alive | kept alive |

The WebAssembly loop takes about 180 ms on this PC and 88 ms on the iPad, which matches InkShell running faster on the iPhone and iPad than on this PC. Writing to the browser's storage is fast here (OPFS 659-896 MB/s), yet `inkcheck` wrote a 200 MB file into `/data` at only 7-22 MB/s in these browsers: that loss is in InkShell's own storage path.

### Notes from the Windows laptop run (2026-12-13, kept here, not a work item)

- Speed: InkShell took 3.7x (Chrome) to 4.6x (Edge) the time of native Linux (WSL) on the same laptop; per step from 3.4x (logs, sqlite) to 12.6x (git), the steps with many short programs being the farthest.
- Reach: the page opened and passed `inkcheck` 10/10 in Chrome, Brave, Edge and Firefox; realbench 10/10 OK in all four. Chrome took long to open the page the first time, then ran fine.
- Writing to `/data` was slow in all four (200 MB file at 7-22 MB/s; saving a 256 KB marker 16-23 s; in Chrome one small "edit and save" took 10.7 s) although the browsers' own storage writes at 659-896 MB/s. On the iPhone the same step writes at 833 MB/s.

### What each terminal could run (2026-12-13)

Speed only counts the steps a terminal ran, so the number of steps matters too:

| Terminal | Steps OK of 10 | Missing out of the box |
|---|---|---|
| InkShell (Safari, XeOS, Chrome, Brave, Edge, Firefox) | 10 | none: git, clang and sqlite install with `apk add` (realbench does it on the first run) |
| a-Shell (iPhone, iPad) | 7 without packages; 8 after `pkg install git llvm-22 sqlite3` (iPhone, 13/12) | with the packages the C build runs (fast: 60 ms on run 2); `git` is a wrapper around lg2, which has no `git add -A`, so the git step fails; `sqlite3` was still not found right after `pkg install` |
| iSH | 10 (after `apk add`, including `musl-dev`) | none, at about 30x InkShell's time |
| Ubuntu in WSL (native) | 10 | none |

With a-Shell's packages on the iPhone 17 Pro Max (run 2, ms): extract 47, explore 24, edit 328, build 60, logs 646, python 133, backup 186, script 82 = 1506 on the 8 steps both ran; InkShell on the same iPhone (runs 2-3): 3640 on those 8, so 2.4x. The C build is where a-Shell is far ahead (60 vs 945 ms).

So the a-Shell ratios above (1.7-2.2x) cover only the 7 steps a-Shell could run; the 3 heavier steps (git, build, sqlite: 2.1-3.0 s on InkShell on these devices) are not in its total.

### Speed across platforms, with the hardware taken out (2026-12-13)

Two ways to compare platforms whose devices differ (smaller is better in both):

1. **InkShell / a local reference on the same device** (realbench, runs 2-3): iPad XeOS 1.7x a-Shell, iPhone Safari 2.1x a-Shell, iPad Safari 2.2x a-Shell, Windows laptop Chrome 3.7x native Linux (WSL), Brave 4.4x, Firefox 4.5x, Edge 4.6x. a-Shell is native iOS code but ran only 7 steps; WSL is native Linux and ran all 10, so the two references are not the same kind.
2. **realbench total / the browser's WebAssembly loop** (`bench/xeos.html`, "wasm loop 100M"): the loop measures one core of the device in the browser, so the ratio is roughly "realbench in loop units". iPad XeOS 5175 / 88 = 59, iPad Safari 6615 / 88 = 75, laptop Chrome 7855 / 192 = 41, Brave 9250 / 172 = 54, Firefox 9465 / 182 = 52, Edge 9805 / 185 = 53. iPhone (from the test data, no loop run): STEPPROF run 2 in Safari, same build, compute inside programs 3177 ms on the iPhone vs 4333 ms on the iPad, so one iPhone core is about 1.36x the iPad's; 88 / 1.36 = about 65 ms of loop, and 4770 / 65 = 73, close to the iPad in Safari (75), as expected for the same browser. One loop is a rough measure of a device (no memory, no storage, no system calls), so read this as a hint only.

## Linux and macOS commands: how many work here (COMPAT-SCORE, 2026-12-19)

`tests/compat/compat.sh` runs 92 everyday commands the way a tutorial or a Mac user types them and checks each result
(OK = works as there; FAIL = there but wrong or an error; MISS = not there). 56 are Linux commands, 36 are macOS Terminal
commands. `tests/compat-score.mjs` (workflow COMPAT-SCORE, CI WebKit) runs it in the page, out of the box and after
`--install` (`apk add` of every missing package that Alpine has). On a device: `sh compat.sh` (bigger % is better).

| Where | Linux (56) | macOS (36) | Total (92) |
|---|---|---|---|
| InkShell, out of the box (CI WebKit) | 39 (70%) | 9 (25%) | 48 (52%) |
| InkShell, after `apk add` (CI WebKit) | 50 (89%) | 11 (31%) | 61 (66%) |
| Reference: a plain Ubuntu container (dash, no extra packages) | 46 (82%) | - | - |

What fails here and is ours to fix (measured, 2026-12-19):
- `alias | cat` prints nothing and `jobs` lists no command text in `/bin/sh` scripts (dash wasm): the shell state is not
  carried into a pipeline's subshell.
- `killall NAME` finds no process started in the background by a `/bin/sh` script (`ps aux` shows it).
- `chmod/ln -s/stat` and `tar czf` checks failed only after the 14 packages were installed (to look into).
- `node -e` worked in Chromium, failed in WebKit.
- `ping`: no ICMP in a browser; since PING-TCP it times HTTP round trips on port 80 through the relay (Linux output and exit codes).
- macOS-only commands with a simple Linux meaning are missing: `md5`, `shasum`, `sw_vers`, `ditto`, `brew` (as `apk`),
  `softwareupdate`, `mdfind`; BSD flags `sed -i ''`, `stat -f`, `date -v`, `top -l` are refused by the Linux tools.
- The rest of the macOS list (`osascript`, `defaults`, `plutil`, `pmset`, `diskutil`, `networksetup`, `screencapture`,
  `sips`, `textutil`, `qlmanage`, `xattr`, `afplay`, `networkQuality`) control macOS itself; few have a meaning here.

## Our layer under GZDoom: efficiency vs the theoretical minimum (ICD-HOT / ICD-THIN, 2026-12-21)

GZDoom runs raw, as a native Linux game in the page's Alpine: the guest Vulkan ICD sends the calls over vsock and the page draws them with WebGPU. Our code is the ICD, its wire protocol and the page's decode. The engine (kwemu JIT, kernel) and GZDoom with its libc are upstream.

**Theoretical minimum for our layers, per frame.** Bytes are copied once at the guest's memcpy speed:
- the bytes the game changed in mapped memory;
- the binary command records;

plus one vsock send per submit, and a page decode with no formatting, compare or extra copy. Our efficiency = theoretical ÷ measured, and bigger is better.

**Correction (DEMO-FIX, 2026-12-22): every "DEMO1" number in this section measured GZDoom's console, not the game.** GZDoom answers `-playdemo demo1` with "Cannot play non-GZDoom demos" and stays in its console, which draws each letter on its own. Draws per frame, counted natively (Alpine x86_64, lavapipe, Mesa's overlay layer, 640x400):

| scene | draws per frame, mean (most) |
|---|---|
| "DEMO1" (the console) | 597 (598) |
| the moving scene, `tests/perf-game/scene.cfg` (MAP18, monsters in view) | 122 (284) |
| corridor, MAP01 standing still | 146 (146) |

- **Still true:** the A/B results (ICD-BIN, HOT, THIN, SUBMIT) and the cost per call. Both sides drew the same screen, so they compare our layer under many small draws.
- **Not true for a game:** "~1,390 draws per frame", "ours 31%" and "~3-8% efficiency". They describe a page full of text. The corridor and MAP07 rows are the game.
- **Measured on the moving scene** (CI Chromium, run 51202174463, two rounds): ours 3% and 4% (smaller is better, target 10 or less), E 59% and 60%
  (bigger is better, floor 70), 39 frames in 30 s in both rounds.
- PERF-GAME and RAW-NATIVE now use the moving scene, and fail when the player does not move.

Raw "DEMO1" (the console), CI Chromium, 1 vCPU. A/B pairs come from the same run; runner speed varies about 2x between runs.

| per frame | value |
|---|---|
| draws | ~1,390 (2,790 descriptor-set binds, 1,390 push constants, scissors, indexed draws) |
| changed bytes sent | 695 KiB in 39 writes |
| command records | 296 KiB |
| theoretical: ~1 MB at guest memcpy speed | ~1 ms |
| ICD measured: recording ~3.5 ms + flush 6-15 ms + submit 3-13 ms (wall time, see below) | ~13-30 ms |
| **our efficiency** | **~3-8%** |
| page work (decode + WebGPU calls) | 8-11 ms |
| page WebGPU validation errors | 0 |

Guest CPU split after ICD-HOT (#769), median of 3. "ours" (smaller is better): ICD + kwfast. E (bigger is better): GZDoom's own code. E+: GZDoom plus musl.

| scene | ours | E (E+) | spin |
|---|---|---|---|
| DEMO1 | 31% (was 40%) | 48% (68%) | 0 |
| corridor | 3-7% | 36-41% (47-57%) | 34-46% |
| MAP07 | 3-5% | 44-49% (51-59%) | 35-44% |

**Where the time goes, measured.** One profile sample is about 20 ms of guest CPU here (about 7 samples per frame), so the profile's "ICD share" is only good to about one sample. Wall time inside the ICD comes from `KWVK_STATS`, and the per-call cost from the ICD-CALLCOST microbench (`tests/vk-callcost/cc.c`, run 50934788569). The microbench records 100k of each call through the real loader and our ICD with `?vk=1`, with no submit. Times are ns per call, smaller is better.

| call | ns per call | over the floor |
|---|---|---|
| empty, loader-dispatched (`vkCmdPipelineBarrier`, a no-op in the ICD) | 78 | the loader's share |
| bare 28-byte record append, plain C | 18 | the record write itself |
| `vkCmdSetScissor` | 167 | ~70 |
| `vkCmdPushConstants` (64 B) | 216 | ~120 |
| `vkCmdDrawIndexed`, no sets bound | 220 | ~125 |
| `vkCmdBindDescriptorSets`, same offset | 443 | ~350 |
| `vkCmdBindDescriptorSets`, new dynamic offset | 513 | ~420 |
| bind (new offset) + draw | 1,132 | ~940 |
| GZDoom-like draw: 2 binds, push, scissor, draw | 2,543 | ~2,060 |

Per DEMO1 frame:

| part | time | which is better |
|---|---|---|
| recording ~1,390 draws (from the microbench) | ~3.5 ms, of which ~2.9 ms over the loader + record floor | smaller |
| submit flush: compare 880 KiB, send 695 KiB (`KWVK_STATS` wall time) | 6-15 ms | smaller |
| submit: 296 KiB of records over vsock (wall time; includes waiting for the vsock) | 3-13 ms | smaller |
| theoretical minimum for the same bytes | ~1 ms | |

So the calls are **not** a floor. Each call does 2-5x more than the loader's dispatch plus the record write. Most of that is the per-draw tracking: the set bind's checks and `mark_written` listing the new offset's range. Part of that is gone since ICD-CALLCOST (below). The bigger share is the submit: the flush compare and the vsock send of about 1 MB per frame, at the guest's emulated memory speed (docs/JIT-COST.md: load/store and byte loops 6-8x native). The JIT2 memory work lowers the compare; the vsock write is kernel work, which the JIT does not run (next).

**Cheaper calls (ICD-CALLCOST, 2026-12-22).** Old and new driver in one boot (`tests/vk-icd-ab.mjs`), local Chromium on a noisy machine, median of 8, ns per call, smaller is better. Both send exactly the same bytes.

| call | before | after |
|---|---|---|
| `vkCmdDrawIndexed`, no sets bound | 468 | 221 |
| `vkCmdBindDescriptorSets`, same offset | 729 | 448 |
| `vkCmdBindDescriptorSets`, new dynamic offset | 776 | 398 |
| bind (new offset) + draw | 1,675 | 1,186 |
| GZDoom-like draw: 2 binds, push, scissor, draw | 3,073 | 2,284 |

About 0.8 µs less per draw: 0.5 ms in a frame of 600 draws. No effect on fps was measured.

**What the vsock write time is made of (ICD-SUBMIT, 2026-12-22).** The copy itself is about 2-3 ms per MB. Most of the rest is waiting for the page to read: only 256 KiB may be on its way at once, and a DEMO1 frame is about 1 MB. These numbers are local: Chromium, 1 vCPU, on a 4-core machine that was also compiling (load 4-10), so read the ratios, not the milliseconds. CI and the iPhone were not measured with these counters.

A small guest program sent the same messages (39 of 17.8 KiB, 2 of 148 KiB) to a page that only reads them. Median of 6 rounds of 60 frames, interleaved; wall / thread CPU in ms, and how often the write blocked; smaller is better:

| per frame (991 KiB) | kernel in a Worker (Safari's default) | kernel on the page's thread (`?data=0`, as PERF-GAME) |
|---|---|---|
| 256 KiB window (what ships) | 8.6 / 2.7, blocked 6 times | 7.8 / 5.4, 11 times |
| 4 MiB window on both ends | 2.0 / 2.2, never | 3.2 / 3.3, never |
| 256 KiB, page busy for 20 ms once a frame | 29 / 2.9, 6 times | 25 / 7.2, 10 times |
| 4 MiB on both ends, page busy the same way | 2.0 / 2.2, never | 2.9 / 3.1, never |

Guest `memcpy` of the same bytes: 0.6-0.9 ms.

Raw GZDoom DEMO1, frames of 1.0 MB, kernel in a Worker, 3 interleaved rounds in one session (50 and 72 samples), smaller is better:

| per frame | 256 KiB window (what ships) | 4 MiB on both ends (experiment, not kept) |
|---|---|---|
| vsock write, wall: median (mean) | 126 ms (169 ms) | 45 ms (50 ms) |
| the thread's CPU time in it: median (mean) | 51 ms (55 ms) | 46 ms (54 ms) |
| wall of the messages that blocked: mean | 134 ms = 80% | 0 |
| flush + submit + present: median | 1,903 ms | 1,976 ms: no gain |

- **Waiting is the largest part:** two thirds of the wall time by the thread's CPU clock, at most 80% by the messages that blocked (that includes their own copy). With the kernel on the page's thread, the blocked messages were 79% (78 samples).
- **No gain in the frame here.** SwiftShader needs 1.7-1.8 s per frame on this machine, so the frame waits for the page anyway.
- **Not explained:** without any wait, GZDoom's write still takes a median of 45 ms, against 2 ms in the small program. The best frame took 1.2 ms, so it is not the copy's own cost. Likely the busy host stops the engine's thread, which the guest counts as CPU time; not proven.
- **The 4 MiB window that gave no gain in CI** (run 50941573052: gzdoom CPU 59/66/55 ms per frame against 60/60/56) was set only on the page's end. Linux uses the smaller of the two ends (`virtio_transport_tx_buf_size`), so the guest still stopped at 256 KiB: in the small program it blocked 11 times a frame, as before. That run did not test a larger window.
- **With the kernel on the page's thread, thread CPU time is not a safe meter:** the page's own work runs inside the guest's clock and part of a wait is charged to the writer (a `poll` that only waited 21 ms was charged 10 ms). `KWVK_STATS=1` therefore also counts the messages that blocked.

**`?vkwin=N`, both ends (ICD-VKWIN, 2026-12-22, opt-in, off by default).** Local Chromium, engine in a Worker. A Vulkan load shaped like DEMO1 (`bench/gfxtest/gfxload.c`), in turns of a second; time per frame, smaller is better:

| machine | 256 KiB | 4 MiB | pairs of turns where 4 MiB was faster |
|---|---|---|---|
| quiet or lightly loaded, 4 runs | 54-67 ms | 55-60 ms | 2 of 12, 8 of 11, 3 of 11, 8 of 12: no clear gain |
| busy with another job, 1 run | 268 ms | 178 ms | 13 of 13 |

The blocked time per frame went from 18-81 ms to 0-3 ms in all five. Cost, measured: 8 connections filled while the page read nothing held 32 MiB, and the page grew by 40 MB (the guest by 0); it all came back after `kill -9`. 
**On the owner's iPhone it does gain** (Safari 27.3, build 305, the same load, two runs; smaller is better):

| window | time per frame | blocked per frame | pairs of turns where 4 MiB was faster |
|---|---|---|---|
| 256 KiB | 5.9 / 5.8 ms | 2.1 / 2.3 ms | |
| 4 MiB | 4.6 / 4.4 ms | 0.0 / 0.0 ms | 19 of 19 / 19 of 19 |

**Which window, and does it queue frames? (ICD-WIN-DEFAULT, 2026-12-22.)** Local Chromium with a software GPU, turns of half a second in balanced order, one run on a page with a saved disk. The iPhone has not run this version yet; the default is still 256 KiB (`VKWIN_DEFAULT` in `unkernel.js`).

| load | | 256 KiB | 1 MiB | 2 MiB | 4 MiB |
|---|---|---|---|---|---|
| "game": each frame shown before the next | ms per frame | 66.1 | 64.1 | 67.2 | 59.3 |
| | blocked, ms | 9.4 | 4.0 | 0.0 | 0.0 |
| | submits in flight | 3.0 | 2.5 | 3.0 | 3.5 |
| "free": submits only | ms per frame | 59.1 | 63.8 | 57.1 | 62.0 |
| | blocked, ms | 14.6 | 10.8 | 3.5 | 4.5 |
| | submits in flight | 5.0 | 5.8 | 6.5 | 7.8 |
| GZDoom (2 submits a frame) | ms per frame | 1448 | 1431 | 1373 | 1280 |
| | blocked, ms | 34.9 | 0.2 | 0.0 | 0.0 |
| | submit to GPU done, ms | 1466 | 1356 | 1361 | 1381 |
| | submits in flight | 4.0 | 4.0 | 4.0 | 4.0 |

- **The GZDoom rows were measured with `-playdemo demo1`,** which does not really play ("Cannot play non-GZDoom demos"), so they are not gameplay. `gfxtest` now starts the first map (`-warp 1`); that has not been measured yet.
- **2 MiB is the smallest window with no wait** in the game-like load here; 1 MiB is nearly enough for GZDoom. The time per frame does not separate the windows on this machine.
- **A program that presents does not queue more frames** with a larger window: the present waits for the page's answer. A program that only submits does queue more (5.0 to 7.8 submits), which would be input lag if it showed them.
- **Memory:** at most 4 connections in the guest get the large window, the rest 256 KiB (`vendor/kwvk-icd/README.md`). Twelve programs at once: 4 with 4 MiB, 8 with 256 KiB; after `kill -9` none was left and the next program got 4 MiB again.

**What was tried:**

| change | result (DEMO1 ours, A/B in one run) | kept |
|---|---|---|
| ICD-BIN: binary records instead of JSON | DEMO1 156 → 69 ms per frame | merged (#765) |
| ICD-HOT 1: skip a draw with unchanged state; range fast paths | 41% → 37% | merged (#769) |
| ICD-HOT 2: re-list only changed sets; per-buffer list index | 40% → 29% | merged (#769) |
| ICD-HOT 3: streamed buffers sent without compare | 40% → 31% (steps 1-3) | merged (#769) |
| ICD-THIN 1: draws record only; submit sends write-tracked pages | 40% vs HOT's 34%: 1,530 KiB compared vs 878 | no |
| ICD-THIN 2: hot pages sent whole, one compare per page | 31% vs HOT's 29%: 1,461 KiB sent vs 695, page work 16 vs 8.5 ms | no |
| ICD-SUBMIT: 4 MiB vsock window, page's end only | 59/66/55 vs 60/60/56 ms gzdoom CPU per frame: the guest's own 256 KiB limit still applied | no |

THIN removed the per-draw tracking, as planned. Whole 4 KiB pages then carry about twice the bytes the game changed, and the extra bytes and messages cost more than the tracking did. It stays on its branch, documented in `vendor/kwvk-icd/README.md`.

**What would move it further:**
- the JIT2 memory work (docs/JIT-COST.md, ROSETTA-STUDY): loop versioning and the anon fast region lower the 6x on every guest memory operation, the ICD's included;
- fewer Vulkan calls per draw, by the game: GZDoom binds two sets per draw.

## Unmodified Alpine programs: guest vs native on the same machine (RAW-SET, 2026-12-22)

The same Alpine 3.24 aarch64 packages, unchanged, run in the page's Linux and natively **on the same arm64 runner**, so the ratio is the cost of our engine and not of another CPU. This is not what a user meets first: InkShell installs WebAssembly builds of common tools, which are faster. It shows what a program gets when it runs raw, and it is the scoreboard for engine work (JIT2). In this section "default" is JIT1, the default until app 528; since app 529 JIT2 is, and the `?jit2=1` columns are what the page does by itself.

**How.** `tests/raw-set.mjs` + `tests/raw-set/raw.sh`, workflow RAW-SET. The programs live in a clean Alpine root installed by Alpine's own `apk`, with an empty environment. A row counts only if the programs' sha256, the input and the output's checksum are the native ones. Median of 3 on each machine, then the median over 6 machines (range in brackets). Runs 50946419708 and 50948049847, all 12 CPU jobs OK (29/29 checks each).

**Times slower than native (smaller is better):**

Measured before app 529: `default` is the old engine (JIT1), `?jit2=1` the one the page has now.

| Program | WebKit, default | WebKit, `?jit2=1` | Chromium, default | Chromium, `?jit2=1` |
|---|---|---|---|---|
| BusyBox `sh`, 600,000-step loop | 47x (40-56) | 36x (27-45) | 52x (50-59) | 47x (40-55) |
| BusyBox `sh`, 1,000 short programs | 2.0x (1.9-2.5) | 2.2x (1.8-2.4) | 2.9x (2.8-3.2) | 2.9x (2.7-3.1) |
| GNU `gzip -6`, 11 MB | 19x (16-22) | 14x (12-16) | 20x (20-21) | 18x (18-18) |
| GNU `gzip -dc`, 8 x 11 MB | 9.1x (7.0-11) | 8.1x (5.9-10) | 13x (12-13) | 11x (11-12) |
| Python 3.14 (words, JSON, queens, float loop) | 24x (23-26) | 20x (18-21) | 28x (27-29) | 24x (24-25) |
| `7z a -mx=3`, one thread | 6.1x (4.7-7.5) | 5.6x (4.2-7.1) | 8.0x (6.6-9.2) | 7.4x (6.3-8.8) |
| `7z x`, 6 times | 14x (11-16) | 8.9x (7.2-11) | 18x (17-18) | 13x (13-13) |
| SQLite, 200,000 rows | 10x (9.9-11) | 7.9x (7.5-8.7) | 12x (11-13) | 9.4x (9.2-10) |
| Game Boy emulator (Gambatte), 6,000 frames | 14x (11-17) | 12x (9.7-15) | 22x (22-22) | 19x (18-20) |
| Game Boy Advance emulator (mGBA), 1,200 frames | 31x (27-36) | 19x (15-21) | 36x (35-37) | 24x (23-25) |

**What it says:**
- `?jit2=1` takes less time on everything but short programs, where it changes nothing clear. The largest gain is mGBA (-41% time in WebKit, -33% in Chromium), then `7z x` (-35% / -24%).
- The guest shell loop is the worst case. A local profile puts its cost all over BusyBox (58%) and musl (42%), with no single hot spot.
- In frames per second, default engine, medians: the Game Boy emulator makes about 750 (WebKit) and 480 (Chromium), the Game Boy Advance one about 67 and 51; a console shows about 60. With `?jit2=1`, the Game Boy Advance one makes about 112 and 78. This is emulation only, without a window or sound output.

**Limits of this table.** The machines were of two kinds (Neoverse-N2 and V3). WebKit got 3 of each and Chromium 6 N2, so do not read the WebKit and Chromium columns against each other. The guest had 1 CPU. The emulator cores are Alpine's `libretro-gambatte` and `libretro-mgba`, driven by our small host (`tests/raw-set/lrhost.c`) because RetroArch installs 926 MB; the games are two zlib-licensed homebrews (Libbet and the Magic Floor, gbadev-containers), downloaded by the test. No phone or tablet was measured.

**vkmark** (frames per second, bigger is better; Chromium, 3 machines, run 50948049847):

| Scene | Ubuntu's vkmark, native SwiftShader, in a window | Guest, default | Guest, `?jit2=1` |
|---|---|---|---|
| vertex | 634 | 721 | 720 |
| texture | 707 | 736 | 796 |
| shading | 402 | 672 | 667 |
| cube | 2055 | 929 | 939 |
| desktop | 331 | 465 | 463 |

All of it is drawn by SwiftShader on the CPU. The native column is a reference, not a ratio: it is another vkmark version and it also shows its frames in a window, while the guest's (Alpine's, unmodified) has none, which is why the guest can be ahead. Alpine's vkmark on native arm64 crashed in every scene with Mesa's lavapipe. The cube, the lightest scene, shows the cost per frame of our path: about 1.1 ms against 0.5 ms.

## iPad A16, 26/12 (IPAD-PERF, app 538 and 547)

Measured on the owner's iPad (Apple A16) in Safari, with no taps. The realbench rows ran on app 538, the x86 rows on app 547.

| What | Result | Better |
|---|---|---|
| realbench v2, fresh page (538), mean of R2+R3 | 4700 ms | smaller |
| realbench after 3 h up (538) | 7475 ms; `logs` 3500 ms vs 770 ms fresh (followed up in UPTIME-LOGS) | smaller |
| `7zzs b 1 -mmt1 -md18`, x86run | 1626 MIPS (32 s) | bigger |
| same, `qemu-x86_64` | 393 MIPS (79 s) | bigger |
| x86run vs qemu | 4.14x overall; compress 1.7x, decompress 5.6x | bigger |
| x86run vs the old test page (573 TLB) | 2.7x | bigger |
| fork + `_exit` + wait, x86run vs qemu | 2.9 ms vs 1.5 ms (CI: chromium 5.05 vs 5.60, webkit 3.30 vs 4.72) | smaller |
| 8 live forks | OK: the cap is 8, then EAGAIN; after killing the 8, fork works again. Tab memory cannot be measured from Linux | — |
| roomtest | skipped (needs a tap) | — |

The x86run fork on WebKit/iPad costs 1.9x qemu's; it is queued as X86-FORK-IPAD (low priority).

**The A16, for context** (public figures, approximate): Geekbench 6 about 2600–2750 single-core and 6100–6650 multi-core; 2 performance cores at 3.46 GHz plus 4 efficiency cores at 2.02 GHz; 4 nm; about 16 billion transistors. Apple does not publish its power; sites estimate 5–10 W.
