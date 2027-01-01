# Changelog

Each entry lists the user-visible changes. The item names (in capitals) match `ROADMAP.md` and the merge log in `docs/history/GERENTE.md`, which has every PR with its test results.

## 1.0.0-beta.1 fixes (2026-12-13)

Version 1.0 beta 1 is feature-frozen (owner, 13/12): only fixes from here on.

- **HOST-WAIT:** right after the page loads, a WebAssembly program no longer fails with "no WebAssembly host": it waits for the page (up to 60 s), and the system's grep/sort/gzip/sha256sum use BusyBox until the page is ready. Build 354.
- **MIRROR-SMALL:** 79 more catalog programs (every WebAssembly program up to 8 MB: graphviz tools, vim, nano, git, jq, bash...) now come from this site like python3, not through the network relay; `apk add` installs a small stub and the page loads the program from the site when it runs. Only 5 big ones (ffmpeg, ffprobe, ruby, python3-sci, sort), the clang and graphviz-fonts archives and pip still use the relay. Build 353.
- **APK-PACE:** `apk add --all-wasm` no longer hits the network relay's limit. Each catalog program costs 2 relay connections (github.com, then the download host), and small ones download in under a second, so around the 30th program the relay's 60 connections per minute ran out and the rest waited 60 s or failed. apk now keeps at most 20 downloads a minute and says when it pauses. Build 352.
- **WASM-ALL-BUTTON:** WASM programs has an *Install all* button that types `apk add --all-wasm` in the terminal; About mentions the command. Build 351.
- **DANGER-ZONE:** Settings now keeps the risky controls (cores, memory, disk, swap, the *Up to the limit* test, *Erase*) in a red Danger zone, with the warning that on iPhone, iPad, Safari and XeOS the tested defaults are best and these controls are meant for desktop browsers. The memory tests come first, under *Memory and tests*. Build 349. Build 350: cores, memory and disk are lists, like Swap size, not slider bars.
- **ABOUT-CLAUDE / MEMLIMIT-BUTTON:** About has a Claude Code section (install, start, menus, reading back, what to tell it about this system). Settings > Memory has a *Memory limit test* button that types the `bench/memlimit.sh` command in the terminal. Build 348. About now says `apk add bash` (the WebAssembly bash): checked on the owner's iPhone with Claude Code (6 command types OK, bash 5.3.0).
- **KEEP-SCROLLBACK:** the terminal history can be scrolled back in Claude Code on the iPhone. Claude Code erased the history (ESC[3J) each time the terminal got shorter, which on the iPhone is every time the keyboard comes up; that one sequence is now ignored. A redraw may show twice in the history. Build 347.
- **PAD-OR-KEYBOARD:** the ✥ arrows and the iPhone keyboard no longer show at the same time (the keyboard came up over the arrows). Opening the arrows hides the keyboard; tapping the terminal to type closes the arrows; ✕ or ✥ brings the keyboard back. Build 345. Build 346: the arrows also close when the keyboard comes up without a new tap on the terminal (seen on the iPhone).
- **IPAD-JIT (#556):** the iPad crashed about 2 s into every start in Safari and XeOS. The engine kept WebAssembly tail calls on for the iPad, whose browser sends a Mac user agent. The page now turns them off on every iPhone and iPad. Build 336.
- **BOOT-TRACE (#555, #556):** a start that never reaches the prompt is explained on the next one: the last steps, the engine state and the last kernel lines.
- **PRESSURE-ON (#558):** the XeOS memory pressure observer is on again (`?pressure=0` turns it off); the crash blamed on it was IPAD-JIT. Build 337.
- **SEC-FIX1 / SEC-FIX2 (#562), security review fixes:** `pbcopy` (and any text that carries its escape sequence) now always asks with one tap before it sets the clipboard; the start trace with screen text is deleted once a start reaches the prompt. Build 338.
- **MOD-CACHE-FIX:** the page keeps 8 compiled WebAssembly programs, as planned; a catalog program counted twice, so only about 4 were kept and python3, git or clang were compiled again after a few other commands (+0.4 s on the owner's iPad). Build 340.
- **PRESSURE-OFF2:** sessions in XeOS about 2.5x slower (realbench ~20 s instead of ~8 s; the Linux kernel ~5x slower) when XeOS's "share memory info" option was on: the page's memory pressure observer caused it (owner's iPad: 4.73 s vs 0.79 s with `?pressure=0`). The observer is off by default again (`?pressure=1` turns it on). Build 339.
- **REALBENCH-ISH:** `realbench` hung on iSH right after its first line: it read the clock from `/proc/uptime` with `read`, and iSH's file never ends. It now reads 40 bytes with `head -c`; `REALBENCH_CLOCK=py` forces another clock; a relative `REALBENCH_TGZ` works and a folder left by a stopped run is cleared first; the logs step sums bytes with `%.0f` (a 32-bit awk, as on iSH, overflowed with `%d`). Build 344.
- **WASIMODS-16:** the page keeps 16 compiled WebAssembly programs instead of 8. A realbench run uses about 14 programs, so python3 and clang were compiled again on every run, and a freshly compiled program also runs slower at first. Owner's iPhone, runs 2-3: realbench ~6000 ms -> ~4840 ms (build 1700 -> 940, python 630 -> 365). Build 343.
- **STEPPROF (#571, #572):** `?wasiprof=2` prints where each realbench step spends its time (programs, compile, calls by kind, shells); `?wasimods=N` sets how many compiled programs the page keeps.
- **README:** rewritten for a public beta, with screenshots, a quick start, the realbench table and the known issues ([docs/LIMITS.md](docs/LIMITS.md)).

## 1.0.0-beta.1 (2026-12-12)

This is the first versioned release. InkShell is Alpine Linux (aarch64) running on [unkernel](https://github.com/pithings/unkernel), a Linux kernel built as WebAssembly. A page-side catalog of WebAssembly programs replaces the slow emulated binaries where it helps.

### Speed
- **realbench**'s 8 everyday steps take about 3.8 s on an iPhone. a-Shell, which runs natively, takes 1.5 s, so InkShell is about **2.5x** slower. The whole run, including build and logs, takes 6.2 s.
  - Work behind that number: REALBENCH, XBENCH, DEVNULL-FAST, FAST-DISPATCH, SPAWN-LEAN, DASH-SUB, BRIDGE-WARM, PY-FAST2, COI-DEFAULT.
- The default shell (`inksh`) is dash built as WebAssembly (SH-WASM, SH-DEFAULT). `$(…)`, pipes and loops never leave the page Worker.
- Common tools run as WebAssembly by default (WASM-DEFAULT2): coreutils, grep, sed, gawk, sort, gzip, tar, find, sqlite3, python3 and more. `apk add` installs them from the catalog.
- **STALE-REFRESH / REFRESH-QUIET:** programs whose catalog build changed refresh themselves in the background, after 15 s with no terminal activity, so the update never slows a running command. Big ones get a one-line note: `sudo apk upgrade`.

### Coverage
- 90 catalog entries. Highlights:
  - **bash** 5.3 with fork emulation (BASH-WASM);
  - Python 3.13 with the science packages (PY-SCI-313);
  - Ruby (RUBY-FAST2), QuickJS, Lua 5.4;
  - git, curl, vim, nano, clang, GNU make, OpenSSL;
  - ffmpeg, ImageMagick, graphviz, xmllint/xsltproc, jq, ripgrep.
- The complete Alpine package repository still works through `apk add` (emulated aarch64): anything not in the catalog installs the normal way.
- **KWAPK-GREP:** typing a missing command offers to install the package that has it again.
- `open FILE|FOLDER|URL`, `get` / `put` for files from the device (TERM-OPEN, FILE-PICK), and a file manager key (FILES-UI).

### Reliability
- **Network:**
  - own Wisp relay with a 10-minute token (R1–R4);
  - downloads resume after a dropped session (NET-RESUME, APK-RESUME2);
  - relay sessions rotate before the CDN's per-request limit (NET-FIX).
- **Storage:**
  - `/data` persists in OPFS or IndexedDB (DATA-OPFS2);
  - the swap disk is sized from the storage quota (S3);
  - swap space is given back when the page closes or on the next boot (S4, SWAP-SHRINK).
- **Memory:** GC bursts in the kernel Worker keep the page's memory flat during big downloads (H2, GC-RATE, MNT-MEM).
- **Self-test:** `inkcheck` runs 10 health checks after boot and 4 more after a reload with `inkcheck --after`; it scores 14/14 on the owner's iPhone. Settings > Memory > Test runs a memtest.
- **CI:**
  - about 30 workflows on Chromium and WebKit, one per area;
  - this release made three of the flaky ones reliable:
    - CATUP-RETRY: a program Worker that WebKit refuses right after a catalog upgrade is started again;
    - S4-FLAKY: the swap give-back test;
    - NET-A1: net2 was red 23 of 30 because, in about half of the runs, the test file's server reached the free CI relay at exactly 0.5 MB/s. The test now tells a throttled server from a hang. A relay session that drops mid-download now fails wget in seconds instead of minutes, so apk's resume continues.

### Usability
- Works offline after the first load (OFFLINE1). Boot takes about 3 s in CI (WebKit).
- `help` explains the guide; `man` works (MAN-PAGER); the guest clock follows the browser's time zone (TZ).
- **XeOS 2.8.27 memory info (XEOS-MEM2):** with "Share approximate memory info with this app" on, Settings > Memory shows the device RAM and the memory pressure, the guest gets `/run/inksoc-hostmem` (`inkcheck` prints it), high pressure closes the spare program Workers, and critical pressure prints one line asking to save. Other browsers are unchanged.

### Known limits
- See [docs/LIMITS.md](docs/LIMITS.md). In short:
  - emulated (non-catalog) programs are slow;
  - one CPU unless the page is cross-origin isolated;
  - big downloads depend on the relay.
