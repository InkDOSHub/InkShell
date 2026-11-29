# Old manager log

Lines taken out of section 10 of `docs/GERENTE.md` so the session does not load the whole history.
The newest is on top. Format: `YYYY-MM-DD | #PR | item | short result | next step`

- 2026-11-27 | #128 | 85 jq with oniguruma | jq 1.7.1 + oniguruma 6.9.10 (BSD-2) static, `wasm-tools-36` with only jq.wasm; test/match/capture/sub/gsub/scan/splits work | next: 77 clang + make
- 2026-11-27 | #129 | 86 Pillow extras in the WASM python | `wasm-tools-37` (python3 30.9 MB): FreeType 2.13.3 (FTL), libwebp 1.5.0, libtiff 4.7.0; setjmp = wasm exception (exnref) → bad JPEG gives OSError and python keeps going; `wasmtime wizer` 44 instead of the wasi-vfs pack; `fix_meth.py` fixes getextrema/split/open WEBP (trap in wasm, bug from 84 too); python start (node, 1 rep, compile + `import PIL.Image`) 394 → 321 ms, resize LANCZOS 30 ms; 1 build + 1 test round | 77 clang + make
- 2026-11-27 | #123 | 71 GNU diffutils + patch in WASM | wasm-tools-30 (diff, cmp, diff3, sdiff 3.12) and -31 (patch 2.8.1, without fchmodat); GPL-3.0 as separate programs, source in the releases; `apk add diffutils` brings cmp/diff3/sdiff; Chromium 10 MB: diff 13398 -> 225 ms (59x), diff -u 102x, cmp 36x, no abort (uutils gave 134) | 77 clang + make
- 2026-11-27 | #126 | 84 Pillow in the WASM python | catalog python3 re-linked (`wasm-tools-34`): VMware libpython 3.12.0 + Pillow 11.3.0 (built-in C modules, WASI has no dlopen) + libjpeg-turbo 3.0.4, wasi-sdk 20, wasi-vfs 0.4.0, wasm-opt -O2; PNG/JPEG open/save, resize, thumbnail, convert in the light Linux test; resize 1024²→512² LANCZOS 36 ms WASM vs 16 ms native (2.3x); whole script ~1.2 s; 1 CI round; python network/processes/pip stay in the test | 71 diff / 77 clang
- 2026-11-27 | — | manager change | session 013qXTaN takes over; #123 (71) stopped with no CI since 00:27 (diffutils configure in cross-compile) resumed; owner: no credit limit today, ≥2 in parallel | 71 + 84 in parallel, then 77
- 2026-11-26 | #120 | 83 pip in the WASM python | catalog py3-pip = pip 26.3 wheel from PyPI (MIT), comes with `apk add python3`; requests adapter over http.client via the 76 bridge; installs into ~/.local; `pip`/`pip3`/`python3 -m pip`; `pip install six` + import in the light Linux test; pure-Python wheels only (no compiler) | 71 diff
- 2026-11-26 | #119 | 75 git in WASM | wasm-tools-29 with only git (28 = 1st build without use) 2.47.1 (4.1 MB, GPL-2.0 as a separate program, source in the release); start_command via the /dev/inksoc bridge (compat_spawn); init/add/commit/status/log/diff/branch/switch/merge ff and 3-way/tag/mv/rm/show/reset in one process; stash by children; no https clone (`apk add --x86 git`); add+commit 500 files 1.05 s; 5 CI rounds | 83 pip
- 2026-11-26 | #118 | 82 curl in WASM | wasm-tools-27 with only curl.wasm (own curl-compatible client, MIT, 374 KB; 26 = 1st build without use) via the 76 network bridge (/dev/tcp + inksoc-net, TLS in ssl_client); -o -O -L -s -I -i -H -X -d -f -w...; curl exit codes; light Linux test (local busybox httpd + https example.com); no FTP/-F/proxy/HTTP2 | 75 git
- 2026-11-26 | #117 | 81 nano in WASM | wasm-tools-25 with only nano 8.3 (1.0 MB, GPL-3.0 as a separate program; nano and ncurses sources in the release); static ncurses 6.5 with built-in xterm-256color, termios/size via the `inksoc` imports; ASCII, no spell checker, no `^T`; light Linux test (type, Ctrl-O Enter, Ctrl-X); 3 CI rounds | 82 curl
- 2026-11-26 | #113 | 74 vim in WASM | wasm-tools-24 with only vim (Vim 9.1.1400, Vim license, 3.7 MB), `apk add vim` = vim/vi/view; first build, light Linux test (open, G the text Esc :wq); :! still without fork (reports failure); tty via the `inksoc` imports from 73 | 73 less (#106), 75 git
- 2026-11-26 | #116 | 80 GNU grep in WASM | wasm-tools-23 with only grep 3.12 + source (GPL-3.0 as a separate program, catalog accepts GPL only for grep); grep/egrep/fgrep before busybox; 10.9 MB: 216–400x vs x86 busybox (Chromium); 2 CI rounds | 81 nano
- 2026-11-26 | #115 | queue by use | owner's order: vim, grep, nano, curl, git, pip, diff, clang, Pillow | 80 grep
- 2026-11-26 | #106 | 73 less in WASM | merge with owner's approval ("autorizo quebrar a regra teto de rodadas no 73" = "I authorize breaking the round-cap rule on 73"), 3rd round green; less 692 complete, keys without Enter, window; no speed gain (4 → 32 ms) | 74 vim
- 2026-11-26 | #114 | do it complete, test once at the end | WIP with [skip ci], tolerant test | —
- 2026-11-26 | #112 | 79 qjs with process bridge | wasm-tools-22 with only qjs; std.popen and os.exec (blocking) via the bridge, WASM child direct; light test procs.sh | week 4
- 2026-11-26 | #109 | 78 WASM process bridge | /dev/inksoc channel (spawn/wait/kill); python subprocess/os.system, awk/lua/find -exec; WASM child direct; py sort 2571 → 694 ms vs x86 python, find -exec 200 195 → 182 ms | 79: only quickjs
- 2026-11-26 | #111 | start prompt | section 0 with ready prompt for a new session | —
- 2026-11-26 | #110 | agent-handover rule | any agent/account continues: push at every step, PR with "Estado p/ continuar" ("State to continue") | —
- 2026-11-26 | #108 | manager manual | this file created | 78 running, then 79
- 2026-11-26 | #107 | 76 network in the WASM python | urllib http/https via x86 helper | 78 in the same worker
- 2026-11-26 | #105 | rule | up to 2 simple items in parallel | —
- 2026-11-26 | #104 | 69 /mnt hash Chromium | OPFS quota checked; 3 GB hash correct | —
- 2026-11-26 | #103 | 72 bc/file | bc 55–213x; file new | —
