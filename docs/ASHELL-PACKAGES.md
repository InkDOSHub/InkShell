# a-Shell packages: reuse or build (item A0, 2026-12-01)

Owner request 1/12: put the a-Shell package list in our WASM catalog with the same behaviour as the native Alpine program. This document is the read-only first step (1 pt, no code, no CI test).

Source studied (data only): https://github.com/holzschu/a-Shell-commands (`packages/` install scripts, `README.md`, `man/`). The repository holds no binaries: each install script downloads a file from the GitHub release `0.1` of the same repository (`.../releases/download/0.1/NAME`, sometimes `NAME.wasm`, `NAME.wasm3`, a `.tar.gz`, or an upstream release). The assets named below were downloaded and their import section parsed with a small script (a WASM import-section reader; wabt is not installed here).

## Findings

1. **Prebuilt WebAssembly exists for almost everything** (57 files checked, all start with `\0asm`). The `.wasm3` suffix is only the name a-Shell gives the file; it is an ordinary module.
2. **Imports: every module imports only from `wasi_snapshot_preview1`** (no `env`, no `a_shell` module). But 7 of 57 declare a-Shell-only functions inside that same module name:
   - `ashell_getcwd`: gnu-pw-mgr, strings, xmlcatalog, xmllint, xsltproc, nnn
   - `ashell_chdir`: nnn
   - `ashell_system`: gawk, nnn
   A loader that rejects unknown imports (our `inkwasi` bridge does for non-WASI imports) needs a shim of these 3 functions: `getcwd` and `chdir` map to the program's cwd slot, `system` to the host process channel (the same one `lua5.4`, `find -exec` and `onetrue-awk` system() already use). One shim for all (about 0.5 pt, counted in group 1).
3. The other 50 files import only standard WASI functions. `betterleaks`, `glow`, `yq` also import `sock_*` (Go runtime networking): they load, but sockets give ENOSYS (no raw sockets in our bridge; outgoing HTTP goes through the host channel only).
4. **Not plain binaries**: `ufetch` (shell script for a-Shell, uses its own `uname`), `imgcat` (iTerm2 inline-image shell script, needs a terminal that understands the escape; xterm.js here does not), `checkbashisms` (Perl script, Debian devscripts, from a third-party release), `figlet`, `scheme-s7`, `markdown-it`, `graphviz`, `texlive*`, `Jupyter`, `llvm*`, editor bundles (`ace-editor`, `codemirror`, `monaco-editor`) = `.tar.gz` trees. `pandoc` and `swift-format` are upstream WASI releases (jgm/pandoc 3.10 `pandoc-3.10.wasm.zip`, kkebo/swift-format).
5. **Behaviour differences are real**: the small tools (banner, cal, col, colrm, column, getopt, hexdump, jot, lam, look, rs, morse, which, ...) are the BSD versions (usage strings are BSD style: `usage: paste [-s] [-d delimiters] file ...`), not util-linux or GNU. Alpine's `hexdump`, `cal`, `getopt`, `column`, `col`, `look` come from busybox or util-linux and differ in options and output. "Same as native" therefore cannot hold for them by reuse alone: each such program needs the parity test and a listed gap, or a build from util-linux instead (not WASI-friendly in general).
6. **Licences are not in the a-Shell repository** (no LICENSE file, no per-package notice). The column below is from the upstream project (expected; verify against the source before publishing). Only gawk, oathtool, gnu-pw-mgr, shellcheck, checkbashisms, pandoc are GPL: allowed as separate catalog programs with source link and entry in THIRD_PARTY_LICENSES (owner 26/11).
7. **Hosting**: do not point the catalog at the a-Shell release (mutable). Copy each binary into our own `wasm-tools-N` release with fixed sha256 (as every catalog entry). Big ones (fq 25 MB, yq 28 MB, glow 33 MB, betterleaks 45 MB, sg 46 MB, pandoc, shellcheck 7.6 MB) must go in `catalog/mirror.txt` (M11d: kept out of the guest memory on unkernel).
8. Our catalog already has: `coreutils` (uutils: sort wc cut tr uniq paste join comm fold nl expand unexpand od seq shuf split csplit fmt pr numfmt factor tsort base64 base32 basenc), `sqlite`, `zip`/`unzip`, `xz`, `file`, `quickjs` (qjs), `clang`, `ripgrep`, `sed`, `findutils`, `onetrue-awk`, `jq`, `lua5.4`, `less`, `grep`, `make`, `git`. Not in the list: gawk, any group 3-5 item. Our busybox (InkSoC x86) has: cal, getopt, hexdump, strings, which, base64, comm, cut, expand, fold, mktemp, nl, paste, printf, seq, split, unexpand, expr, basename, dirname, xz. It lacks banner, ncal, col, colrm, column, jot, lam, look, rs, morse, csplit, fmt, join (the last three come from uutils).

## Table

Points: 1 = easy, 2 = medium, 3.5 = hard (CLAUDE.md scale). "reuse" = copy the a-Shell wasm, check sha256, add catalog line + mirror, run the parity test; "build" = compile here with `tools/wasm-tools`.

| Package | a-Shell wasm? | Licence (upstream, verify) | Imports | Already here | Reuse or build | Est. pts |
|---|---|---|---|---|---|---|
| banner, jot, lam, look, morse, rs, colrm, col, column | yes (`NAME`, 30-75 KB) | BSD-style (FreeBSD/NetBSD/Apple text_cmds) | plain WASI | no (not in busybox) | reuse | group 1 |
| cal, ncal | yes (same file, 78 KB) | BSD | plain WASI | busybox `cal` (differs from BSD cal/ncal) | reuse (as `ncal`; keep busybox `cal`) | group 1 |
| hexdump, getopt, which, strings, mktemp, printf, expr, basename, dirname | yes (`strings` 410 KB, others 30-100 KB) | BSD; `strings` looks like LLVM (Apache-2.0 with LLVM exception) | plain WASI; `strings` needs `ashell_getcwd` | busybox has all (BSD output differs: hexdump -C, getopt) | optional: reuse only where the owner wants BSD behaviour; default = skip | group 1 (0.5) |
| base64, comm, cut, expand, fmt, fold, join, nl, paste, seq, split, csplit, unexpand | yes | BSD / base64.sourceforge | plain WASI | **yes: uutils coreutils (+ busybox)** | skip (parity test vs Alpine only) | 0 |
| ufetch | script, not wasm | MIT? | n/a | no | skip (own `fetch` would be a 0.5 pt UI item) | 0 |
| gawk | yes (541 KB, GNU Awk 5.2.1) | GPL-3.0-or-later (separate program) | plain WASI + `ashell_system` | onetrue-awk, busybox awk | **built here instead (AS2, owner 7/12):** a-Shell publishes no source for its gawk changes, so its binary cannot meet GPL-3; GNU Awk 5.3.2 from ftp.gnu.org, `b_gawk` (wasm-tools-43), system()/pipes through the host channel (compat) | 2 |
| bat | yes (`bat.wasm3`, 5.7 MB) | MIT OR Apache-2.0 | plain WASI | no | **in the catalog (AS3a)** | AS3a (#PRN) |
| sd | yes (1.6 MB) | MIT | plain WASI | no | **in the catalog (AS3a)** | AS3a (#PRN) |
| fq | yes (`fq.wasm`, 25 MB) | MIT | plain WASI + sock_* | no | reuse + mirror | group 3 |
| yq | yes (`yq.wasm`, 28 MB, mikefarah) | MIT | plain WASI + sock_* | no (jq only) | reuse + mirror | group 3 |
| glow | yes (33 MB) | MIT | plain WASI + sock_* | no | reuse + mirror | group 3 |
| numbat | yes (`numbat.wasm`, 2.0 MB, v1.24.0) | MIT OR Apache-2.0 | plain WASI | no | **in the catalog (AS3a)** | AS3a (#PRN) |
| sg (ast-grep 0.51.3) | yes (46 MB) | MIT | plain WASI | no | reuse + mirror | group 3 |
| age | yes (`age.wasm3`, 6.4 MB) | BSD-3-Clause | plain WASI | no | **in the catalog (AS3a)** | AS3a (#PRN) |
| minisign | yes (154 KB, v0.11) | ISC | plain WASI | no | **in the catalog (AS3a)** | AS3a (#PRN) |
| betterleaks | yes (`betterleaks.wasm`, 45 MB) | MIT (verify) | plain WASI + sock_* | no | reuse + mirror | group 3 |
| json2csv | yes (309 KB) | MIT (buger/jsonparser) | plain WASI | no | **in the catalog (AS3a)** | AS3a (#PRN) |
| xmllint, xmlcatalog | yes (2.7 MB, 1.2 MB) | MIT (libxml2) | plain WASI + `ashell_getcwd` | no (apk x86 `libxml2-utils` only) | reuse (shim getcwd) | group 4 |
| xsltproc | yes (2.2 MB) | MIT (libxslt) | plain WASI + `ashell_getcwd` | no | reuse (shim getcwd) | group 4 |
| figlet | tar.gz (150 KB, fonts + binary?) | BSD-3-Clause | not checked (inside tar) | no | reuse after unpack check | group 5 |
| kilo | yes (49 KB) | BSD-2-Clause | plain WASI | no | reuse | group 5 |
| nnn | yes (1.3 MB) | BSD-2-Clause | `ashell_system`, `ashell_chdir`, `ashell_getcwd` | no | reuse + shim; needs terminfo/tty (like vim) | group 5 (1) |
| oathtool | yes (112 KB) | GPL-3.0-or-later | plain WASI | no | reuse (GPL, separate) | group 5 |
| gnu-pw-mgr | yes (162 KB) | GPL-3.0-or-later | `ashell_getcwd` | no | reuse (GPL, separate) | group 5 |
| lzmadec, lzmainfo | yes (62 KB, 69 KB) | 0BSD / public domain (xz) | plain WASI | catalog `xz` has unlzma/lzcat | only lzmainfo is new: reuse | group 5 (0.25) |
| f2c | yes (321 KB) + libf2c.a | netlib permissive | plain WASI | no (clang is here) | reuse + put `libf2c.a` in the clang sysroot | group 5 |
| scheme-s7 | tar.gz (3.2 MB) | 0BSD-like (s7, CCRMA) | not checked | no | reuse after unpack check | group 5 |
| shellcheck | yes (`shellcheck.wasm`, 7.6 MB, 0.11.0, Haskell) | GPL-3.0-or-later | plain WASI | no | **reuse** (a-Shell publishes the source tarball and build recipe: `shellcheck-0.11.0-source.tar.gz`); no build needed | group 5 (1) |
| checkbashisms | Perl script (third-party release v2.24.1) | GPL-2.0-or-later | n/a | Alpine package (x86 path) | skip: use `apk add --x86` | 0 |
| markdown-it | tar.gz (30 MB, JS) | MIT | JS (qjs) | quickjs yes | reuse as qjs script bundle; check size | group 5 (1) |
| imgcat | shell script (iTerm2 protocol) | BSD-2-Clause | n/a | no | skip until the terminal draws inline images (UI item) | 0 |
| pandoc | upstream `pandoc-3.10.wasm.zip` (jgm; 15.5 MB zip, 55.9 MB wasm, sha256 b47c9de5…) | GPL-2.0-or-later | **AS6:** WASI only; [CI-Node] --version and markdown→html OK, ~0.45 s, peak RSS 271-276 MB (Node baseline included); [CI-WebKit] compiles in 489 ms | no | **catalog via mirror.txt** (big file), GPL separate program with the jgm source tag; measure a run's memory in WebKit in that item | AS6a (proposed, 2 pts) |
| swift-format | upstream kkebo/swift-format wasm (604.0.0, 50.8 MB, sha256 73d0f9db…) | Apache-2.0 | **AS6:** WASI only; [CI-Node] --version and format OK, ~0.2-0.3 s, peak RSS 207-264 MB; [CI-WebKit] compiles in 333 ms | no | works, but 51 MB for a Swift-only formatter: **skip** unless the owner asks | — |
| graphviz | a-Shell `graphviz.tar.gz` (4.3 MB: 26 programs, 10.2 MB unpacked; `dot` 4.3 MB, graphviz 12.0.0, sha256 4d80bf81…) | EPL-1.0 / CPL | **AS6:** WASI only; [CI-Node] `dot -V` OK 26 ms, peak RSS 159 MB; `dot -Tsvg` writes the SVG but exits 1, and cannot open a named input file under Node's WASI ("Bad file descriptor": stdin works); argv[0] picks the layout engine; [CI-WebKit] compiles in 25 ms | yes (AS6b) | **in the catalog (AS6b):** `apk add graphviz` = dot (+ neato, twopi, circo, fdp, sfdp, osage, patchwork links) and 22 other tools (diffimg left out: its module does not validate) + graphviz-fonts (Liberation, OFL-1.1); the exit 1 was "Could not find/open font" (dot looks in iOS font folders; wasi.js sets DOTFONTPATH); named files open through the bridge (AT_FDCWD of item AS1); the Node failure was Node's WASI rights | AS6b (#388) |
| llvm, llvm-18, llvm-22 | tar.gz | Apache-2.0 with LLVM exception | not checked | **clang 22 already in catalog** | skip | 0 |
| texlive 2024-26, texlive_fonts | tar.gz 795 MB (2026) | many (LPPL, GPL...) | not checked | no | skip (size) | 0 |
| Jupyter | tar.gz 65 MB | mixed | not checked | no | skip | 0 |
| ace-editor, codemirror, monaco-editor | tar.gz web bundles | BSD-3 / MIT | n/a | no | only if the Hub viewer/editor request needs them | 0 |

## Groups for the queue (week 5, 2026-12-01)

| Group | Content | Pts | Notes |
|---|---|---|---|
| 1 | BSD/util-linux text tools: banner, ncal, col, colrm, column, jot, lam, look, morse, rs (+ optional hexdump/getopt/which BSD builds); shim for the 3 `ashell_*` imports; one release | 2 | reuse; 13 uutils tools + busybox ones are skipped (parity test vs Alpine only); parity gaps listed in the catalog description |
| 2 | gawk | 2 | **built here (AS2):** GNU Awk 5.3.2, upstream source in the release, changes in `b_gawk`; system()/pipes through the host channel; no extensions/MPFR/|& |
| 3 | bat, sd, fq, yq, glow, numbat, sg, age, minisign, betterleaks, json2csv | 3 | reuse; 5 big ones through `catalog/mirror.txt`; split in 2 PRs (small: bat sd numbat age minisign json2csv; big: fq yq glow sg betterleaks) |
| 4 | xmllint, xmlcatalog, xsltproc | 1.5 | reuse + `ashell_getcwd` shim; XML catalog path env |
| 5 | figlet, kilo, nnn, oathtool, gnu-pw-mgr, lzmainfo, f2c (+libf2c.a), scheme-s7, shellcheck, markdown-it | 3 | reuse; split by risk: easy (kilo, figlet, oathtool, gnu-pw-mgr, lzmainfo) 1; nnn + f2c + s7 1; shellcheck + markdown-it 1; checkbashisms/imgcat/ufetch skipped |
| 6 | pandoc, graphviz, swift-format (llvm/texlive/jupyter/editors out) | 1 (measure) | **measured (AS6, tests/as6-measure.mjs):** all three plain WASI and compile in WebKit; proposed AS6a pandoc (mirror, 2 pts), AS6b graphviz (1.5 pts); swift-format skipped |

Total reuse plan: about 11.5 pts if all go ahead. Order by owner use: 1, 2, 3 (small), 5 (easy), 4, 3 (big), 5, 6.

Open points for the manager:
- The owner rule "same behaviour as native Alpine" fails by design for BSD vs util-linux tools (group 1): suggest installing them under the BSD name only where Alpine has no equal program, and leaving `cal`, `hexdump`, `getopt`, `strings`, `which` to busybox/util-linux.
- Every reused binary needs a licence check and a source link (a-Shell repository has none); the table's licence column is expected, not verified.
- An a-Shell wasm built with the holzschu wasi-sdk fork may rely on its libc patches (`ashell_*`): the shim is small but unverified until a CI run executes each file.

## Status

- AS1 done (#219, 1/12): wasm-tools-39 has banner, ncal, col, colrm, column, jot, lam, look, morse, rs. Finding for AS2-AS6: a-Shell programs call path_open with dirfd AT_FDCWD (-2) and no preopen, and get/chdir/system through `ashell_*`: both are handled in `wasi.js` (shared). hexdump, getopt, which, strings stay with busybox (BSD licence not shown for strings: possibly LLVM).
- AS4 done (#222, 1/12): wasm-tools-40 has xmllint, xmlcatalog, xsltproc (libxml2 2.13.2, libxslt 1.1.42 + libexslt 0.8.23, MIT). No Alpine side-by-side test: those packages are not in the guest's Alpine main.
