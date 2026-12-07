# InkShell score: coverage, speed, stability and the platform limit

For technical users who want to check what the terminal covers and where the platform stops.
Item SCORE (STABLE-1), 2026-12-07. Numbers come from CI and from one iPhone 17 Pro Max (see [LIMITS.md](LIMITS.md)).

## 1. Which tools run where (the decision)

InkShell has two kinds of programs:

- **BusyBox** (Alpine's default, 305 commands): runs *inside* the Linux kernel, which itself is WebAssembly.
  Every instruction goes through the emulated kernel: 20-70x slower than native on CPU work.
- **WebAssembly catalog** (`apk add NAME`, 145 command names): the program runs directly in the browser's WebAssembly engine
  (Safari compiles it to native code); only its file and process calls go through the Linux kernel. 1.6-7x native on CPU work.

The rule we follow:

| Kind of command | Where it runs | Why |
|---|---|---|
| Reads or computes over data (grep, sed, awk, sort, gzip/xz/zstd, sha*sum, tar, find, diff, jq, wc) | WebAssembly catalog | the time is CPU work: WebAssembly is 10-480x faster than BusyBox here |
| Big programs (python3, git, sqlite3, curl, ffmpeg, ImageMagick, Graphviz, vim, nano, lua, ruby, qjs, 7z) | WebAssembly catalog | there is no fast way to run them inside the kernel |
| File and process management (ls, cp, mv, rm, mkdir, ln, chmod, cat, echo, env, ps, kill, date, sleep, mount, ip, top) | BusyBox | they spend their time in kernel calls, not CPU work: they finish in milliseconds either way, and a WebAssembly copy would only add start-up time |

Since ALLWASM, `apk add --all-wasm` installs every catalog program at once. gzip, grep, sort and sha*sum switch to the WebAssembly version by themselves the first time you use them.

### Coverage in numbers

- BusyBox commands that also have a WebAssembly version: **46 of 305 (15%)**. These are almost all of the data-heavy ones:
  awk base64 bc bunzip2 bzcat bzip2 cmp comm cut dc diff egrep expand factor fgrep find fold grep gunzip gzip less lzcat lzma
  md5sum nl od paste sed seq sha1sum sha256sum sha512sum shuf sort split tar tr unexpand uniq unlzma unxz unzip vi wc xzcat zcat.
  Data-heavy commands with a WebAssembly version: about **90%**.
- The other 259 BusyBox commands are system, file and process tools (see the table above) plus rarely used ones (networking daemons, init, hardware). They stay in BusyBox on purpose.
- The catalog adds commands that BusyBox does not have: python3/pip, git, sqlite3, curl, openssl, jq, rg, ffmpeg/ffprobe, ImageMagick (magick, convert...),
  Graphviz (dot, neato...), qpdf, xmllint/xsltproc, lua, ruby, qjs, 7z, zstd, xz, zip, make, patch, nano, vim, gawk, sdiff/diff3, column, numfmt, b2sum and more.
  The full list is in `/etc/inksoc/wasm-catalog` (`apk search` in the terminal).
- Daily use, a list of 52 common terminal commands: **54%** run in WebAssembly, **44%** are BusyBox tools that are fast enough (file/process tools),
  **2%** are missing (ssh in WebAssembly, man pages).

## 2. Speed

| Compared with | Result | Source |
|---|---|---|
| Native iOS (a-Shell, same iPhone), Python benchmark | about **6x** slower overall (geometric mean); compression and sorting 1.6-1.7x; Python loop 6.7x; sha256 33x; cached read 36x; 20 program starts 4x | LIMITS.md, BENCH-IOS |
| Native Linux (CI), BusyBox inside the kernel | 20-70x slower (shell loop 68x, awk 37x) | LIMITS.md |
| BusyBox sh vs dash in WebAssembly (`apk add dash`, opt-in) | shell's own work (loops, tests, arithmetic) 9-12x faster in dash; but each `$(...)`, `( )` or `&` starts a new dash (~22 ms, BusyBox ~1.4 ms), so scripts full of `$(...)` are slower; same output on 34 POSIX snippets | SH-WASM2, CI |
| BusyBox vs WebAssembly catalog, real iPad | grep 480x, sort 50x, gzip 12x, sha256 2.5x faster with WebAssembly | LIMITS.md |

## 3. Stability

- Boot to prompt 0.9-1.0 s after the first start; works offline after the first start (OFFLINE1).
- Files survive reload, a killed tab and closing the browser (DATA-OPFS, CI kill test).
- Downloads continue after the relay drops (NET-RESUME: 9 cuts, file intact).
- Memory: 320 MB RAM on Safari + swap; `memtest` 600 MB on 384 MB passes. Settings > Memory > Test memory checks your device.
- The CI test suite (boot, files, catalog, swap, memory, network, upgrade) runs on every change; see `docs/GERENTE.md` for the log.

## 4. The platform limit

InkShell is a web page. After the planned speed items (PY-FAST, HASH-FAST) we expect to be close to the ceiling of what a page can do:

| Limit | Why it cannot go away in a web page | Expected best |
|---|---|---|
| Interpreter loops (Python, shell) | WebAssembly cannot create code at run time, so Python cannot have a JIT; Safari only optimizes the interpreter itself | 3-5x native |
| Hashing, cached reads | native code uses the CPU's SHA instructions and plain memory copies; WebAssembly has no SHA instructions and each read crosses page ↔ kernel ↔ program | sha256sum via the browser's WebCrypto (HASH-FAST) for files up to ~64 MB; reads stay several times native |
| BusyBox and anything else inside the kernel | the whole Linux kernel is emulated in WebAssembly | 20-70x: the answer is moving the program to the catalog, not making the kernel faster |
| Memory | Safari ends a page that uses too much memory (the exact limit per device is not measured; CI keeps the page under 1000 MB) | 320 MB RAM + swap |
| Storage | the browser decides the quota and may erase site data after 7 days without use | Export, Home Screen |
| Background | the page stops when the tab is closed or the device sleeps | files stay, programs stop |
| Lockdown Mode, Low Power Mode | Lockdown Mode turns off Safari's JIT compilers (WebAssembly may not run at all); Low Power slows the CPU | not supported for speed |

Compute-heavy library work (compression, sorting, image and media tools) is already within 1.5-2x native. Beyond that, the remaining gap is the price of running in a browser page.

### Native app alternative

A native iOS app (for example a-Shell, or a host app embedding the same approach) runs commands compiled for iOS and reaches native speed.
App Store rule 2.5.2 forbids downloading native code after install: native commands must ship inside the app (a large download),
and only interpreted code or WebAssembly may be downloaded later. a-Shell itself works this way: built-in commands are native,
and the commands added with its `pkg` are WebAssembly that run in Safari's engine, at the same speed class as the InkShell catalog.
InkShell's own position: no install, works in any browser, real Linux (apk, shell, files), at the cost described above.
