# PKG-SWEEP: which Alpine packages work in the terminal

326 small real uses of 324 unmodified Alpine 3.24 aarch64 packages, each run natively and in the page's Linux (2026-12-22).
**Every one of them works in the terminal in the end. No missing system call, no crash, no wrong output was found. What breaks is time.**

| | Tests |
|---|---|
| Run (all 326 also pass on native Alpine arm64) | 326 |
| OK on the first try | 321 |
| OK, but over the test's normal time limit | 2 (`go`, `texlive-luatex`) |
| OK after our own test line was fixed (not the terminal's fault) | 3 (`ranger`, `john`, `coreutils`) |
| Failed because of the terminal: missing feature, crash, wrong output | 0 |
| Not judged (also fails natively), not in the repository, download failures | 0 |

Runs: full sweep 50971054498 (8 jobs, commit 288f764, 323 OK and 3 failures as first counted), re-run of the lines that needed one
51057669394 (job 157645625069, 4 of 4 OK). [CI-Chromium arm64], 1 core, 997 MB RAM.

## Failures by cause

| Cause | Packages | Evidence |
|---|---|---|
| Too slow: CPU work of many processes or much code run once | 2: `go`, `texlive-luatex` | `go run` of a 7-line program: stopped at the 300 s limit, busy all the time; with 900 s: 308.5 s, of them 307 s CPU (native 5.4 s). `texlive-luatex`: `apk add` stopped at 900 s twice inside `fmtutil-sys --all` (its install script builds every TeX format; native 54 s for the whole install); with a 70 min limit it ends: 2663 s (49x), then `pdflatex` makes the PDF |
| Our test line | 3 | `coreutils`, `john`: exit code 141, `cmd \| head -1` / `cmd \| grep -q` under pipefail; the closed pipe is a race also natively. `ranger`: the `q` key was sent after 8 s, before ranger read the keyboard; sent again every 3 s it quits (24 s) |

## The real gap: programs that start slowly

Time of the test against native arm64 on the same machine (smaller is better; tests with 0.5 s or more natively and 2 s of CPU in the guest; a selection of the largest).

| Package | Test | Terminal s | Native s | Ratio |
|---|---|---|---|---|
| go | compile and run hello world (no build cache) | 308.5 | 5.4 | 57x |
| dotnet10-sdk | `dotnet run` | 206.3 | 4.7 | 44x |
| typescript | `tsc` of one line | 57 | 1.3 | 44x |
| gradle | one task | 255.8 | 6.7 | 38x |
| ansible-core | ping localhost | 32.5 | 0.9 | 36x |
| zig | compile and run | 249.9 | 7.1 | 35x |
| clojure | one expression | 30.8 | 0.9 | 34x |
| nim | compile and run | 16.9 | 0.5 | 34x |
| py3-matplotlib | one plot to PNG | 26.5 | 0.8 | 33x |
| g++ | compile `<iostream>` | 15.8 | 0.5 | 32x |
| py3-scikit-learn | fit a small tree | 37.8 | 1.3 | 29x |
| crystal | compile and run | 89.9 | 3.2 | 28x |
| mercurial | init, commit, log | 23.5 | 0.9 | 26x |
| openjdk21-jdk | javac + java | 25 | 1.5 | 17x |
| postgresql18 | initdb, start, query | 17.8 | 1.3 | 14x |
| mariadb | install db, start, query | 24.9 | 2.3 | 11x |

These are one run each, so a hint of the order and not exact numbers. What they share is a lot of code executed a few times:
JIT runtimes (Java, .NET, node), compilers, Python with many modules. That points at the cost of cold code; it was not profiled here.

## Install times

Median `apk add`: 4.4 s (native 0.5 s, the packages come from a cache on the same machine, so this is CPU and disk, not the network).
322 of 326 installs took less than 40 s; the longest that ended were ghc 106 s and vala 58 s. `texlive-luatex` is the only one above 160 s.

**A small package installed right after a big one was removed can take 15-20 s more.** `ranger`: 6.8 s in its place in the list, 21.8 s right
after `go` was removed; the same shape in `tcl` (26 s, after ghc) and `kakoune` (26 s). Measured locally [local-Chromium x64] with
`/proc/diskstats`: after `go` is installed and removed, `sync` takes 46.9 s, for 4 writes and 2 flush requests, and the disk's flush time
grows by the same 46.9 s; after a 600 MB file, `sync` takes 53.9 s. Discards took under 3 s in all, and with `discard` off the installs were
no faster. So it waits for the virtual disk's flush: the page writes everything still pending to the browser's storage, and whoever calls
`fsync` next (here the next `apk add`) pays for it.

## How the list was chosen

There is no official popularity list of Alpine packages that we know of, so this is a choice by hand, not a statistic. The names come from
everyday categories: languages 52, system tools 42, network 36, text 35, build 32, media 22, Python libraries 17, archivers 14, shells 12,
editors 12, databases 9, version control 8, security 8, devops 8, math 6, other 6, files 5, backup 2. Well-known command line programs, one
line each in `tests/pkg-sweep/packages.txt`; every name was checked against the 3.24 aarch64 index.

## Method

- Each line runs in a clean Alpine root (`/sw`, a chroot in the terminal; a new `alpine:3.24` container natively), so InkShell's WebAssembly
  commands and wrappers are not involved: this measures the engine with Alpine's own programs.
- OK = exit code 0 and the expected text in the output. Before the sweep the list was tried natively and about 20 lines were found wrong and corrected.
- The packages come from a small mirror inside the test over a local relay. A failure in the terminal is tried again after a page reload.
- On a timeout the test records the CPU time: near the limit = busy, near 0 = stuck.
- Run it: `.github/workflows/pkg-sweep.yml` by hand (`only` = some packages, one job), or `node tests/pkg-sweep.mjs --merge DIR` for the tables.

## Not covered

- One small use per package is not the whole program. A few lines only start it or do something minor (`lazygit`, `maven`, `starship`,
  `docker-cli`, `openjdk25-jre-headless`, `libtool`); `podman` and `runc` did not run a container.
- Chromium only: Safari / WebKit and a real iPhone or iPad were not tried. Desktop and graphics programs are not in the list.
- `apk add` as typed in the terminal goes through InkShell's own `apk` and the public relay; neither is measured here.
