# What this terminal is for

InkShell runs real Alpine Linux (the unkernel engine: a Linux kernel compiled to WebAssembly) inside a browser tab.
It is a full Linux shell, but it is a web page: the browser decides how much memory, storage and CPU it gets.
This page lists what fits and what does not, with numbers measured in CI (WebKit, the engine of Safari on iPad and iPhone).
Numbers marked [CI] come from GitHub Actions runners; a real iPad/iPhone can be faster or slower.

## Fits well

| Work | Why it fits | Measured |
|---|---|---|
| Shell, scripts, text tools (grep, sed, awk, sort, jq) | small programs, small files | boot to prompt 0.9-1.0 s; 200 program starts 0.26 s [CI] |
| Editing and small builds (vi, python3, make on small projects) | CPU work is slower than native but short | python3 starts in about a second [CI] |
| Installing packages (`apk add`) | downloads continue by themselves when the connection drops | 240 MB download over a relay cut 9 times: continued 9 times, file intact, 6.5 MB/s [CI] |
| Files up to a few hundred MB in `~` | /data lives in the browser's private file system (OPFS) on Safari | 1 GB in ~: page memory 0.7-1.0 GB, write 18-31 MB/s, sha256 32-145 MB/s [CI] |
| Reading big files from the device (`/mnt`, Files button) | read in slices, never copied whole into memory | 2 GB file: sha256 at 44 MB/s, matches native [CI] |
| Keeping your work | files survive reloads, a killed tab and closing the browser | killed tab: synced file and a file written 3 s before (no sync) both kept [CI] |

## Known issues (1.0 beta 1)

| Issue | When | Workaround | State |
|---|---|---|---|
| A game's menu cannot be steered with the on-screen controls (`Controls`, over a window on a touch screen) | they have W/A/S/D, fire, use, jump, Enter and Esc, but no arrow keys | a keyboard, or choose at the start (`gzdoom -warp 1`) | fixed 27/12: ▲ and ▼ above Enter and Esc (arrow keys) |
| A session about 2.5x slower in XeOS (realbench ~20000 ms instead of ~8000; a BusyBox loop ~5x slower), from the start, and a reload did not help | the page listened to XeOS's memory pressure (`PressureObserver`) while XeOS's "share memory info" option was on (owner's iPad, 13/12: loop 20000 = 4.73 s with it, 0.79 s with `?pressure=0`, 1.06 s with the option off) | fixed in build 339 (PRESSURE-OFF2: observer off by default, `?pressure=1` for tests) | fixed |
| `alias \| cat` printed nothing and `killall NAME` missed a program a `/bin/sh` script had just put in the background | `/bin/sh` (dash WebAssembly) | - | fixed 19/12 (#700, dash 66) |
| A terminal session saved by an older kernel (before app 535) does not continue | a session is the kernel's whole memory, and only the same build can read it; one line says so | nothing to do: Linux starts fresh and every file is kept; the programs that were running are not | JIT1-ARCHIVE |
| WebAssembly program hangs after ~20 s idle | only with `?net=0` | keep the network on (default) | ROADMAP IDLE-NET0 |

## Slow or limited

| Work | Limit | Measured |
|---|---|---|
| CPU-heavy work (compressing, compiling big projects, long loops) | about 20-70 times slower than the same machine natively | shell loop 68x, awk 37x, `gzip -1` of random data ~1 MB/s (37x) [CI]; `apk add dash` runs shell loops 9-12x faster than BusyBox sh, but each `$(...)`/`( )`/`&` costs ~22 ms there (a new dash; no fork in WebAssembly) [CI-Node] |
| The default BusyBox tools | the WebAssembly versions are much faster on big data; gzip, grep, sort and sha*sum switch to them by themselves at first use, awk and diff/cmp/diff3/sdiff are the catalog's from the start (TOOLS-DEFAULT), others with `apk add` (run `bench` to compare) | iPad: grep 480x, sort 50x, gzip 12x, sha256 2.5x faster than BusyBox [iPad-real] |
| `awk` (the catalog's one-true-awk, the one macOS has) | no `strftime()`, `systime()`, `gensub()` or bit functions, `\<` and `\w` do not match, `print 1==1.0` needs parentheses, mawk's `-W` options are ignored; one small call costs more than mawk's. `/usr/bin/mawk` is there when the network was up at set-up; `apk add --native gawk` brings GNU awk, which then answers to `awk` | same answer as GNU awk in 166 of 187 cases, mawk 163, BusyBox 161 [Node]; 200 tiny calls 4150 ms, mawk 3340 ms [iPad-real] |
| `diff`, `cmp` (the catalog's GNU diffutils 3.12) | a tree of many small files is slower than with BusyBox | same answer as GNU in 54 of 54 cases, BusyBox 14 [Node]; `diff -r` of 75 small files 80 ms, BusyBox 20 ms [iPad-real] |
| `sed` | stays Alpine's BusyBox, also after `apk add sed` (uutils sed 0.3.0, `/usr/local/bin/sed`): that one is faster on big files, but wrong without an error for `s/\bfoo\b/X/` or `2,4c text`; `apk add --native sed` brings GNU sed | same answer as GNU sed in 242 cases: BusyBox 200, uutils 221, 15 of BusyBox's right ones wrong [Node] |
| OpenGL apps in windows (es2gears, games through Mesa) | by default they draw on the CPU (llvmpipe). `zink PROGRAM` runs one program with Mesa Zink instead (OpenGL on the guest's Vulkan, drawn through the page's WebGPU; GL-ZINK-PRESENT #986, Safari's WebGPU since GL-ZINK-WEBKIT #997). The 26/12 kopper no-go (MESA-KOPPER #968) was the path before #986 | es2gears_wayland 22-37 fps on llvmpipe [CI]; es2gears 59.4 fps on Zink vs 25.5 on llvmpipe [local Chromium, #986] (higher = better) |
| Disk writes | about 2x native for plain writes, more for small random ones | 100 MB of zeros 1.8 s (1.7x) [CI] |
| Memory | Linux gets 1 GB of RAM on iPhone and 1.75 GB on iPad (RAM-BIG 19/12; 320 MB in other WebKit browsers or without cross-origin isolation; Chrome/Edge: 1024 MB on an 8 GB+ computer, 512 MB on a phone) plus swap (zram + a swap disk in browser storage) | memtest 600 MB on 384 MB RAM passes; Settings > Memory > Test memory checks your device |
| Storage | the browser decides how much the site may keep (Safari: a share of the device's free space; CI: about 1 GB). Linux shows only what the browser allows as free; past it you get `No space left on device` and everything keeps working; `apk add` checks the room first and says how much a program needs (clang: ~155 MB at the peak, so in CI WebKit it fits alone but not after 15 other packages) | CI room for /data: 362 MB [CI] |
| Writing near the storage limit | slower while the disk is almost full | 4-14 MB/s [CI] |
| `ping` | no ICMP in a browser (only TCP over WebSocket through the relay). Since PING-TCP `ping HOST` times an HTTP request on port 80 on one kept-open connection (Linux output, statistics, exit codes; a yellow line says so): the time includes the relay hop. `nc -z` proves nothing here: the relay accepts every connect locally | a host with HTTPS only: `curl -sI https://HOST` |
| Long downloads | the free relay closes a session after some hundred MB; `wget` and `apk` continue where they stopped (`wget -O -` to a pipe cannot continue) | |

## Against native iOS (same iPhone, item BENCH-IOS)

`tools/bench_ios.py` (Python standard library only, best of 2) on one iPhone 17 Pro Max (iPhone18,2), 2026-12-07:
a-Shell = native iOS Python 3.13; InkShell = the catalog python3 3.12 (WebAssembly in Safari, files on the Linux disk).

| Task | a-Shell (native) | InkShell (WASM) | InkShell is |
|---|---|---|---|
| Python loop 3M | 0.100 s | 0.671 s | 6.7x slower |
| sha256 32 MB | 0.010 s (3094 MB/s) | 0.328 s (97.5 MB/s) | 33x slower (native uses the CPU's SHA instructions) |
| zlib -6, 6.7 MB text | 0.118 s (57 MB/s) | 0.191 s (35 MB/s) | 1.6x slower |
| sort 1M floats | 0.113 s | 0.190 s | 1.7x slower |
| write 128 MB + fsync | 0.043 s (2988 MB/s) | 0.227 s (564 MB/s) | 5.3x slower |
| read 128 MB (cached) | 0.004 s | 0.144 s (887 MB/s) | 36x slower (native = a memory copy) |
| 20 program starts | 0.011 s | 0.044 s | 4x slower |

Geometric mean: about 6x slower than native for WebAssembly programs of the catalog. Plain compute (compression, sorting)
is close to native (1.6-1.7x); hashing and cached reads are where native hardware shortcuts win. BusyBox tools that run
inside the emulated kernel are slower still (20-70x in CI, see above): prefer the WebAssembly programs (`apk add`).

### Again on 20/12 (same iPhone, same script; InkShell python3 3.13 WebAssembly, a-Shell python 3.13.1)

Seconds, smaller is better; "% of native" bigger is better.

| Task | a-Shell (native) | InkShell 7/12 | InkShell 20/12 | % of native 20/12 |
|---|---|---|---|---|
| Python loop 3M | 0.098 | 0.671 | 0.169 | 58% |
| sha256 32 MB | 0.010 | 0.328 | 0.143 | 7% |
| zlib -6, 6.7 MB text | 0.118 | 0.191 | 0.136 | 87% |
| sort 1M floats | 0.116 | 0.190 | 0.126 | 92% |
| write 128 MB + fsync | 0.042 | 0.227 | 0.182 | 23% |
| read 128 MB (cached) | 0.005 | 0.144 | 0.149 | 3% |
| 20 program starts | 0.009 | 0.044 | 0.013 | 69% |

Geometric mean: 3.5x slower than native (29%), was about 6x (17%) on 7/12; without the two hardware shortcuts (SHA
instructions, cached read = memory copy) 1.7x (59%). The Python loop gain is the 3.13 build.

## Cores and RAM on the iPhone (owner's matrix, 8/12)

iPhone 17 Pro Max, iOS 27.2.1, Safari, Hub page, `bench` once per config right after boot (fixed order 1 -> 2 -> 4 cores,
so heat and cores are partly mixed; config read from the zram line, disk size not recorded). Totals in ms, BusyBox only ->
with the faster versions:

| Cores | 256 MB | 320 MB | 384 MB | Usable RAM at 256 / 384 MB | Kernel reserve |
|---|---|---|---|---|---|
| 1 | 36080 -> 1960 | 34600 -> 1880 | 35460 -> 1940 | 241 / 367 MiB | ~16 MiB |
| 2 | 35940 -> 2070 | 34900 -> 2010 | 35380 -> 2030 | 231 / 357 MiB | ~26 MiB |
| 4 | 36450 -> 2080 | 37560 -> 2060 | 35930 -> 2050 | 213 / 339 MiB | ~44 MiB |

- RAM size does not change speed (the bench touches 32 MB, never swap).
- 2 and 4 cores are 6-7% slower on this single-threaded bench (kernel in Web Workers instead of the page) and take guest
  RAM; boot ~0.4 s slower. Until a parallel bench (BENCH-PAR) shows a gain, 1 core is the better choice on the iPhone.
- Rows under ~100 ms (awk/grep faster, Files, 20 programs) are 10 ms clock steps: gains like grep 346-795x are noise (BENCH-FIX).
- Parallel bench (BENCH-PAR, `bench --par N`, 2026-12-09, [CI-WebKit], 4-vCPU runner, 1 rep, speedup = N x t1 / tN; noise about +-30%):

| Cores | awk (BusyBox) | gzip (BusyBox) | gzip (faster) | sort (BusyBox) | sort (faster) |
|---|---|---|---|---|---|
| 1 (N=1, noise check) | 1.4x | 1.0x | 0.9x | 1.0x | 0.8x |
| 2 | 1.7x | 1.8x | 1.7x | 1.6x | 1.3x |
| 4 | 1.3x | 1.8x | 2.3x | 1.4x | 1.6x |

  Gate for CORES-AUTO (a 2+ core speedup >= 1.5x on parallel work): PASS (best 2-core 1.8x, 4-core 2.3x). Owner iPhone: run `bench --par 2` with 2 cores set, `bench --par 4` with 4.
- Owner's iPhone, `bench --par N` (2026-12-09, app.js v244, speedup = N x t1 / tN, higher is better):

  | Row | 2 cores, N=2 | 4 cores, N=4 |
  |---|---|---|
  | awk BusyBox / faster | 1.4x / 1.3x | 2.1x / 2.4x |
  | gzip BusyBox / faster | 1.6x / 1.7x | 2.3x / 2.2x |
  | sort BusyBox / faster | 1.6x / 1.3x | 2.2x / 1.5x |

  Gate on the iPhone: PASS (best 2-core 1.7x, 4-core 2.4x; all 4-core rows >= 1.5x, 3 of 6 at 2 cores). CORES-AUTO unblocked.
- CORES-AUTO step 1 (2026-12-09, [CI-WebKit], 1 rep, PR #427): the unkernel kernel cannot take a CPU offline (no CPU hotplug:
  `/sys/devices/system/cpu/cpu1/online` does not exist, `echo 0` fails), so "more cores only on demand" without a restart is not
  possible today. An idle 2nd core costs: single-thread awk 1M +12.5% (7719 vs 6859 ms), guest MemAvailable -16 MB, boot about the same.
  1 core stays the better default for single-threaded work; 2/4 cores only pay for parallel work (`bench --par`).
- One run (1 core / 384 MB) printed "Started the CPU workers": with the swap disk on, WebKit runs the kernel in a worker
  even with 1 core (unkernel.js); to check, not a bug yet.
- CORES-DEFAULT (owner 31/12, PR "CORES-DEFAULT"): with no saved choice Linux gets the device's cores up to 4. Owner's iPhone
  (7zz 26.01 `b 1 -md18`, Tot rating, bigger = better): 1 CPU 1887 (-mmt1) / 1984 (-mmt2); 2 CPUs 1680 / 2172; 4 CPUs 1608 /
  2244 / 3299 (-mmt4): +66% on parallel work, -11..-15% on one task. `tests/cores-default.mjs`, mem 1024 MB, 4-vCPU container
  shared with other agents (noisy: 7zz -mmt1 at 1 CPU read 497 and 386 in two runs):

  | | container-WebKit 1 CPU | container-WebKit 4 CPUs | container-Chromium 1 CPU | container-Chromium 4 CPUs |
  |---|---|---|---|---|
  | boot to prompt, ms (smaller = better) | 5152-7293 | 6842 | 2770 | 3857 |
  | browser PSS peak, MB (smaller = better) | 989-1032 | 1218-1241 | 679 | 793 |
  | guest MemAvailable, MB | 970-978 | 920-942 | 970 | 913 |
  | BusyBox awk 1M, ms (smaller = better) | 8629-9500 | 11210-11530 | 13290 | 12960 |
  | 7zz -mmt1 / -mmt4 Tot (bigger = better) | 386-509 | 365 / 854 | 408 | 389 / 1160 |
  | N x gzip at once vs 1 CPU, throughput | 1x | 1.9x | 1x | 2.1x |
  | idle at the prompt, browser CPU (% of one host core) | 3.9% (10 min) | 3.6% (30 min) | - | 6.9% (5 min) |

  Idle CPU threads do not spin (30 min idle at 4 CPUs used no more host CPU than 1 CPU). The cost is memory: about +210-320 MB
  of browser PSS at 4 CPUs in WebKit (+114 MB in Chromium); unkernel's own note says a CPU thread costs about 100 MiB. No page
  crash in any run. The single-task cost is item SMP-COST.

## Owner's iPhone bench, 2026-12-08 (after BENCH-FIX #414)

Lower ms is better, higher gain is better. "faster" = the WebAssembly catalog build (or dash for the shell row) vs BusyBox.

| Test | BusyBox ms | faster ms | gain |
|---|---|---|---|
| awk loop 300k | 3190 | 32.5 | 98.1x |
| sha256 32 MB | 350 | 115 | 3.0x |
| gzip 32 MB text | 11500 | 780 | 14.7x |
| sort 300k lines | 11010 | 240 | 45.8x |
| wc -l 32 MB | 570 | 67.5 | 8.4x |
| grep 32 MB | 7720 | 6.2 | 1245.1x (suspicious: ~5 GB/s; to verify that the fast grep scans the whole file) |
| shell 20k loop (dash) | 650 | 19.3 | 33.6x |
| files write 32 MB | - | 3.5 | page cache, not disk |
| start 20 programs | - | 13.7 | - |
| **total** | **35007** | **1277** | |

## Linux and macOS commands (COMPAT-SCORE, CI WebKit, 19/12)

92 everyday commands, typed as a tutorial types them, each result checked (`tests/compat/compat.sh`; details in `docs/COMPARE.md`). Bigger is better.

| | Linux (56) | macOS Terminal (36) |
|---|---|---|
| out of the box | 39 (70%) | 9 (25%) |
| after `apk add` of the missing packages | 50 (89%) | 11 (31%) |

- Mac commands that work: `open`, `pbcopy`, `pbpaste`, `say`, `caffeinate`, `ssh` (`apk add openssh-client`), `zsh` (`apk add zsh`), `lsof`, `ifconfig`, `uptime`.
- Added 19/12 (#693): `md5`, `shasum`, `sw_vers`, `ditto`, `brew` (= apk), `softwareupdate` (= apk), `mdfind` (find + grep in ~), and, as typed in the terminal, the BSD forms `sed -i ''`, `stat -f FORMAT`, `date -v+1d`, `top -l 1` (`help mac`).
- OS section (added 19/12, 30 checks: users, permissions, services, signals, time zone, sockets, threads, memory...): CI after `apk add` 27/30 (90%); owner's iPhone out of the box 26/30. Left: `ping` (no raw sockets), and python3 from the catalog (WebAssembly) has no threads and no unix sockets: `apk add --native python3` has both (slower start, full CPython).
- Added 20/12 (PY-AUTO, PREINSTALL): `python3` uses the WebAssembly build and switches to the native one (`apk add --native python3`) when the code needs threads, asyncio, unix sockets, fork or a module the WebAssembly build lacks. git, python3, jq, sqlite, bash, nano, make, file, xz and zip are ready out of the box (small stubs, the program is fetched on first use). CI WebKit after `apk add` 115/122 (94%), OS 30/30.
- Added 23/12 (FIRST-USE): `cc`, `c++`, `clang`, `ssh`, `scp`, `sftp`, `ssh-keygen`, `rsync`, `zsh`, `htop` and `rc-service` install themselves the first time something runs them, scripts included, and run at once (needs the network once; 1 to 3 s each, `cc` 10 to 12 s and about 104 MB on the disk [local Chromium]). `cc` is the catalog's clang: its programs are WebAssembly, without fork and sockets. For those: `apk add gcc musl-dev`, then `gcc`.
- Added 20/12 (MAC-CMDS2): `sips` (ImageMagick, added once), `textutil` (txt html rtf docx odt -> txt/html), `afplay` (the page plays the file), `defaults` and `plutil` (flat plists in ~/Library/Preferences; nested and binary plists with python3), `xattr` (attr package, added once), `networkQuality` (speed through the relay), `pmset` (says the browser gives no power data); `softwareupdate -l` exits 0. COMPAT-SCORE macOS out of the box 20/36 -> 28/36, after `apk add` 31/36 [CI-WebKit]; `xattr` needs its first `apk add attr`, so it counts after apk add.
- No meaning here (they control macOS itself): `osascript`, `diskutil`, `networksetup`, `screencapture`, `qlmanage`.

## Memory ceiling (MEM-CEILING, 19/12)

With the live site's cross-origin isolation the page settles at its fresh size + the Linux RAM; work garbage does not pile up.
Page memory, MB, smaller is better:

| | fresh | 4 laps of work, peaks | 20 s after each lap |
|---|---|---|---|
| [CI-WebKit] RAM 1024, isolated | 539 | 1722-1778 | 1512-1550 (+23 lap 1 -> 4) |
| [CI-WebKit] RAM 1024, not isolated | 473 | 3804-4101 | 3111-3150 |
| owner's iPhone 17 Pro Max, RAM 1024, after 2 and 3 laps (paste check, 13/13 OK) | - | - | ~1216 (768 MB room left of 1984, same after 2 and 3 laps) |
| owner's iPad A16, RAM 1792, after 3 laps (paste check, 13/13 OK) | - | - | ~1984 (1024 MB room left of 3008) |

A lap: write 200 MB in ~, sha256sum it (BusyBox and WebAssembly), `memtest` 90% of the RAM, delete (`tests/mem-ceiling.mjs`).

## Does not fit

- Servers reachable from outside: programs listening on a port are reachable only from inside the terminal (`127.0.0.1`).
- Desktop apps, 3D graphics, GPU work.
- Work that needs many GB of RAM at once (large databases, big compiles with high parallelism, machine learning).
- Files bigger than what the browser lets the site store (check with `cat /run/inksoc-room`).
- A session that keeps running when the tab is closed or the device sleeps: programs stop; files stay.

## Keep in mind

- Safari may erase a site's data after about 7 days without use: Export often, or add InkShell to the Home Screen.
- Added 23/12 (MODULES-ONCE): catalog programs are kept once on the device, no longer also in the browser's own HTTP cache. In CI
  WebKit with 6 programs that copy went from 67 to 21 MiB (run 51322930901). What stays: the kernel, the image and the scripts are
  there twice (about 20 MiB); a page without a service worker (XeOS) can still hold programs twice; copies made before this change
  go when the browser drops them.
- Added 23/12 (COMPILE-ONCE): a program is compiled again after each reload, and WebKit gives no way to avoid it: IndexedDB refuses a
  compiled module (`DataCloneError`), and neither the HTTP cache nor the service worker keeps compiled code. Tried without a useful
  gain: `compileStreaming`. Price in CI WebKit: clang 0.5 to 0.7 s, python3 under 0.1 s (runs 51313551418, 51317786297).
- One tab owns the saved disk. A second tab works in memory: Chromium gives it a copy of the files (up to 256 MB), Safari a fresh
  disk without them. The terminal says that its changes are not saved.
- After the first start the page, the kernel and big programs (python3) are kept in this browser: later starts do not download them again and the terminal opens without the network (programs that need the internet still need it).
- Settings > Data > Erase removes the saved disk (both storages) and starts a clean one.
- In the background (other app, home screen) iOS pauses the tab: running commands stop and continue when you come back, with no reload and no data lost (owner's iPhone, 10/12: a 5 s counter paused ~2 min, 17:47:54 -> 17:50:02, then went on). For long jobs (install, download, convert) keep Safari on screen.
- Start time depends on the network today: airplane mode 1.2 s, Wi-Fi 2.4-4.4 s, 4G 6.5 s to the prompt (owner's iPhone, 10/12); the page checks for updates and relays before booting (BOOT-4G queued). The guest clock shows UTC, not local time (TZ queued).
- Added 23/12 (SH-CWD): in `/bin/sh` (dash), `cd` into a folder that the user may not enter says OK, and the next program then answers `cannot run`; Linux refuses the `cd` itself. Root is not touched by this [CI-Node].
- Added 23/12 (OFFLINE-GREP): with no network, a catalog command not used before and that BusyBox has too (grep, sort, gzip, awk, diff, find...) is answered by BusyBox, first call 0.13 s; the catalog's one is back with the network [local-Chromium].
- Added 23/12 (EMPTY-ARG): WebAssembly programs get empty arguments right (before app 534 everything after an empty one was lost: `grep -c '' file` gave an error) [CI-Node].
- Added 23/12 (LOST-MODES): permissions, owner and dates of files stay right through `zip`, `unzip`, `patch`, `tar`, `gzip`, `bzip2`, `xz`,
  `zstd` and `git` (before: a script lost its 755 and a private file its 600). A repository made by the `git` of before has
  `core.filemode false`: set it to `true` to see changes of permissions there. `python3` too (app 534): `os.stat`, `chmod`, `chown`, `umask`, `getuid`. Not yet: `python3-sci`, `os.access(X_OK)` always says yes, and `sed -i` gives the file to who runs it [CI-Node].
- Added 24/12 (VK-DEFAULT): Vulkan is on by default, but its parts (renderer, shader translator `kwvk-naga.wasm`, 1.5 MB) are
  fetched at the first Vulkan program. In airplane mode, Vulkan needs one Vulkan run made online before; then they are kept.
- Added 26/12, fixed 26/12 (TAR-XZ): `tar xJf` / `tar xf` / `tar tJf` of an `.xz` made with the x86 BCJ filter, such as
  7-Zip's `7z2501-linux-x64.tar.xz` (`--x86 --lzma2`), now work: the terminal's `tar` (BusyBox) gets the data from the full
  `xz` (5.8.1, ready out of the box), as `xz -dc FILE | tar x` (7zzs: same sha256 as on Linux) [local guest, aarch64].
  BusyBox's own `unxz`/`xzcat` (`busybox unxz`), built for aarch64 with only the ARM filters, still say "corrupted data";
  plain `unxz` and `xzcat` are the full `xz`. Before the WebAssembly host is up (early boot) or after `apk del xz`, BusyBox reads it alone.
- Added 26/12, fixed 26/12 (X86-GLIBC-EXE): a glibc-built x86-64 program under `x86run` (through gcompat) reads its own
  absolute path from `/proc/self/exe` (it was empty). gcompat looks for its loader at `/lib/ld-musl-x86_64.so.1`, which on this
  aarch64 Linux is in the x86-64 sysroot (`/usr/x86_64-alpine/lib`, or `$X86_ROOT/lib`): x86run answers a `readlink` of that
  exact path from the sysroot's file. Only `readlink` of that one path, and only for programs that run through gcompat; an
  `ls -l /lib/ld-musl-x86_64.so.1` still finds nothing there [CI-Chromium, x86-m3].
- Added 26/12, not doing (X86-FORK-2): keeping the fork window in the reused Worker made `fork` under `x86run` slower, not
  faster: WebKit 3200 -> 4349 µs per fork (lower = better), because the ~9.5 MB scrub of the window queues ahead of the next
  fork [CI-WebKit, x86-m3 51935041185]. PR #963 closed; fork stays as it is.
- Added 26/12 (ASLR-OFF, owner's choice): the guest Linux runs with address randomization off by default, for speed: `/bin/busybox true`
  0.78 -> 0.35 ms (Chromium) and 1.30 -> 0.75 ms (WebKit) over the shell loop, `apk --version` 43 -> 22 ms (Chromium) and 50 -> 37 ms
  (WebKit) [CI, short-progs 51945578472]. Memory bugs in programs inside Linux are easier to exploit; the page's own sandbox is the
  same. Settings > Your Linux > *ASLR* turns it on (at once and kept); `sysctl -w kernel.randomize_va_space=2` for one session.
- Added 26/12, not doing (WASM-SPARE): keeping the next catalog program instantiated in the idle Worker and starting it through
  shared memory (no start message) saved little: per short WebAssembly program, WebKit 4.85 -> 4.51 ms (-7%), Chromium 3.86 ->
  3.96 ms (noise) (lower = better) [CI A/B, short-progs 51949247672]. Inside the Worker the instance was ready (0.14 ms instead
  of 0.5-1.0), but the wake costs its own thread switch and the other starts got slower. Parked on branch `claude/wasm-spare-1798288627`.
- Added 26/12, not doing (JIT2-JUMPS grouping): after 12 seats and learned jumps, the jumps between compiled modules left are
  worth a few % of time at most; bigger regions and a return stack were both measured no-go. The remaining no-tail-call cost
  (iPhone/iPad, +8-18%) is removed by chaining through a loop, on by default with PR #982 [RAW-SET 51950713868; docs/JIT2-JUMPS.md].
- Added 26/12 (X86-POC a): Valve's arm64 `steamcmd` runs in this Linux with Ubuntu's arm64 glibc (`libc6` 2.39) unpacked
  beside musl: `+login anonymous +app_update 1007` installed 107 MB in 32 s on the owner's iPad, 18 s on a native arm64
  runner [CI steamcmd-arm64 51947874712]. Alpine's own glibc shim (`gcompat`) cannot run it: `pthread_rwlockattr_setkind_np:
  symbol not found`. steamcmd also tries ports 27018-27023, which the relay does not carry; it works without them (443 CMs).
- Added 26/12, fixed 26/12 (TAR-ZST): `tar xf FILE.tar.zst` (also `.tzst`, `--zstd`, or any file that starts as zstd does, such
  as a `.deb`'s `data.tar.zst`) works when the catalog `zstd` is installed (`apk add zstd`): it unpacks for BusyBox tar, as
  `zstd -dc FILE | tar x`. Before, it went to the catalog `bsdtar`, which cannot run the `zstd -d -qq` program it needs ("Can't
  initialize filter", owner's iPad). Without the catalog `zstd`, or for creating (`cf`) and other options, bsdtar still gets it [CI, host-tools].
- Added 26/12 (STEAMSETUP): `steamsetup` sets up Valve's arm64 `steamcmd` in one command (Ubuntu's arm64 glibc 2.39 into
  `/usr/lib/aarch64-linux-gnu` and Valve's bootstrapper into `~/.local/share/steamcmd`, both checked by sha256, ~9 MB
  downloaded); then `steamcmd +login NAME` (the wrapper reruns it after its self-update, exit 42). App 1007 (anonymous,
  107 MB) in 51 s in Chromium through the CI relay [CI-Chromium, steamsetup]. A second `steamsetup` writes nothing;
  `steamsetup --remove` takes it away (not `~/Steam`, steamcmd's own login and games). It stops if Alpine's aarch64
  `gcompat` holds `/lib/ld-linux-aarch64.so.1`. steamcmd's first run updates itself to ~200 MB.
- Added 26/12, parked (GL-ZINK, SuperTuxKart fps): `wland zink supertuxkart` starts and renders on Zink ("OpenGL renderer: zink
  Vulkan 1.2(kwvk (WebGPU))"), but gives no fps number in CI: 761 MiB of data, a 3 min `apk add`, ~700-800 MB RSS in the 1 GB guest;
  in 30 s it is still loading the track, and the llvmpipe run made the guest stop answering. A number needs more guest memory
  and a real device. OpenGL through Zink itself works (#986): es2gears 59.4 fps against llvmpipe's 25.5 in CI (higher = better).
- Added 26/12 (X86-THREADS): x86 programs under `x86run` can start threads (`pthread_create`, musl static and glibc 2.34+
  dynamic; glibc's `clone3` gets ENOSYS and falls back to `clone`). The threads take turns in the program's one Worker (green
  threads, a switch at a futex wait, `sched_yield`, `nanosleep` or every 4 ms), so `7zz -mmt2` gives the same archive as on Linux
  but no more speed than `-mmt1`. A thread blocked in a slow host call (a `read` of the terminal, a network wait) stops all
  threads of that program until it returns. A program whose threads all wait on each other ends with one line,
  `x86run: deadlock: all N threads wait on a futex (tids ...)`, and exit code 1, where Linux would hang. Real parallel threads
  (Workers on shared memory, Plan B): later, with data [Node, x86jit/tests/remote-node.mjs].
- Added 26/12 (X86-X87): x86 programs under `x86run` can use the x87 floating-point unit (`long double`, glibc's `strtold`,
  `printf("%Lf")`, libm's `*l` functions, `fesetround`, `fegetenv`). It computes in 64-bit doubles: `long double` keeps 53
  bits (about 16 significant digits instead of 19), so a result can differ from Linux in its last digits. Loading and storing
  80-bit values without arithmetic (`fldt`/`fstpt` copies, `fxsave`) and the `fldpi`-style constants are exact. Each thread
  keeps its own control word (rounding) [x86-matrix rows x87-ld, x87-copy, x87-threads].
- Added 26/12 (X86-CX16): `cmpxchg8b`/`cmpxchg16b`, `rdrand` and `rdseed` run under `x86run` (steamcmd uses `cmpxchg16b`).
  `cpuid` still does not offer CX16, RDRAND or RDSEED, so only programs that use them without asking get them. A misaligned
  `cmpxchg16b` works instead of crashing (SIGSEGV on Linux) [x86-m3 run-insn].
- Added 26/12 (X86-EPOLL): in Node (`x86jit/run-node.mjs`, no guest Linux) x86jit has its own `pipe`/`pipe2`,
  `eventfd`/`eventfd2` and `epoll_create`/`epoll_create1`/`epoll_ctl`/`epoll_wait`/`epoll_pwait` (level-triggered,
  `EPOLLET`, `EPOLLONESHOT`); a thread that waits on one lets the other threads run. Writing to a pipe with no reader gives
  `EPIPE` without `SIGPIPE`; `epoll_ctl` refuses regular files and stdio (`EPERM`); there is no `dup` of these fds yet. In
  the page (`x86run`) fds belong to the guest Linux: `pipe` works there, while `epoll` and `eventfd` stay `ENOSYS` on purpose
  for now (they need a guest-side helper) [x86-matrix row epoll].
- Added 26/12 (X86-STEAM-SYS1): `x86run` has `time`, `sigaltstack` and `prctl` PR_SET_NAME/PR_GET_NAME (other prctl
  options: EINVAL; a new thread starts with the program's name, not its creator's). Without the page (run-node) it also has
  `chdir`/`fchdir`, `faccessat2` and `flock` (always granted: one process). In the page, `chdir` already went to the guest
  Linux; `fchdir`, `faccessat2` and `flock` still answer ENOSYS there [x86-matrix row sys-misc].
