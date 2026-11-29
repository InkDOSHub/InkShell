# Study 92 — WASM shell for scripts (27/11, measurement and text only)

Question: could `sh` scripts run in a WASM shell (loops, variables, builtins at WASM speed) and call external commands through the `/dev/inksoc` bridge (items 78/75/77a)? Item 88 (#131): x86 ash ≈ 60x native (1000-iteration loop = 140 ms, `echo` x1000 = 180 ms, while-read of 100 lines = 45 ms). Item 91 (#136): spawning a WASM program in the page = 40–55 ms (one Worker per program), x86 busybox = 1.2–2 ms.

**Short answer: NO-GO now; conditional GO as an opt-in program (`dash` in the catalog) only after the spawn of WASM and of an x86 child through the bridge get faster (numbers in section 6).** The WASM shell is 25–100x faster in the loop itself, but today it pays 40–55 ms just to start and ~20 ms per external command; a typical script (1 external command per iteration) would be ~10x WORSE.

## 1. Candidates

| Shell | License | Size (est.) | No-fork path | Verdict |
|---|---|---|---|---|
| **dash 0.5.12** | BSD-3 (could even go in the engine, but it ships as a catalog program) | 403 KB (measured, build below) | only `vfork` for a simple command; `( )`, `$( )`, pipes, `&` call `fork()` | best base: small, POSIX, fast, state held in a few structures (variables, `localvars`, `savefd`, `jmploc`) that are easy to save/restore |
| busybox ash (NOMMU) | GPL-2.0 (only as a separate program, source in the release) | ~1 MB with applets | the only one with a real no-fork mode: `BB_MMU=0` serializes the state (`forkshell`) and re-executes its own binary; with `FEATURE_SH_STANDALONE`/NOFORK applets run INSIDE the shell (cat, echo, cut, sed... without spawn) | more compatible with Alpine scripts (`${v//x}`, `echo -e`, `read -t`, `$RANDOM`) and the only route that also cuts the spawn of small commands; a WASI port does not exist ready-made (fork, ioctl, termios, utmp): high risk, not tested here |
| mrsh | MIT | small | uses `fork` directly (not verified in detail) | no advantage over dash |
| yash | GPL-2.0+ | larger | heavy `fork`, built-in job control | no |

Gaps of dash compared with Alpine's ash (Alpine `#!/bin/sh` scripts are busybox ash): no `${v//a/b}`, `$RANDOM`, `echo -e`, `read -n/-t`, `[[`. A script that uses these breaks; it would need a warning or an exception list.

## 2. Measured: dash on WASI (local build, not CI)
Feasibility build (wasi-sdk 25, clang 19, `-O2`, `-mexception-handling` + `-lsetjmp`; dash 0.5.12 compiled with a shortcuts header: `fork`/`pipe`/`dup`/`kill`/`waitpid`/`sigaction`/`sigprocmask`/`getuid`... become stubs, `-DSMALL` without histedit, empty `ulimit`; jobs/tty removed). Result: `dash.wasm` **402,900 bytes**, instantiates in 1.5–2.5 ms, `setjmp` (used in dash's exceptions) works as a WASM exception (same mechanism as the catalog's bc/python3: needs exnref/EH in the engine, same as item 89).

Times under node 22 + `node:wasi` (1 process, no Worker per program, no service worker, no bridge; 3 repetitions; "run" = start of `_start` until exit, includes the ~2 ms shell start). Compare with the x86 numbers of item 88 (Chromium, VM):

| Load (item 88) | x86 ash (88) | dash WASM, total | dash WASM, script part only (total − 2 ms empty) | gain total / loop |
|---|---:|---:|---:|---:|
| loop `while [ $i -lt 1000 ]; i=$((i+1))` | 140 ms | 4.5–5.2 ms | ~2.8 ms | 28x / ~50x |
| loop of 100,000 iterations | (extrapolated 14,000 ms) | 130–149 ms | ~1.3 µs per iteration | ~100x per iteration (0.14 ms → 0.0013 ms) |
| `echo hi` x1000 (stdout to node's /dev/null) | 180 ms | 5.6–9.1 ms | ~5 ms | 20–32x |
| `echo hi` x100,000 | — | 184–198 ms | ~1.9 µs per iteration | — |
| while-read of 100 lines (stdin) | 45 ms | 2.7–3.0 ms | ~0.8 ms | 15x |
| `${s#abc}` `${t%%hij}` `case` x1000 | — | 6.2–6.4 ms | ~4.4 ms | — |

Caveats: (a) the engine is node's V8, not the page; in the page each `fd_write` of `echo` becomes a call into the engine through wasi.js (cost not measured: `echo` x1000 may go up a lot); (b) the "start" times above do NOT include the Worker per program (40–55 ms, item 91); (c) 1 build repetition, 3 runs, similar medians (±20%); (d) dash runs without redirection: `>file`/`<file` failed in the test build (see 3).

What does NOT work in the feasibility build (expected, measured with dash's message): `( echo x )` → `Cannot fork`; `x=$(echo hi)` → `Pipe call failed`; `echo hi | cat` → `Pipe call failed`; `/bin/true` → `Cannot fork`; `>file`/`<file` → `Invalid argument` (dash saves the fd with `fcntl(F_DUPFD)` ≥ 10 and uses `dup2`; WASI preview1 only has `fd_renumber`).

## 3. No-fork design
Goal: `sh script.sh` and `#!/bin/sh` running in a WASM dash; the interactive shell (prompt, `Ctrl-C`, `fg`, `bg`, `jobs`) stays the x86 ash (signals, process groups and tty do not exist in WASI).

| Construct | How to do it in WASM | Cost/risk |
|---|---|---|
| simple external command | `compat_spawn` from 78 (op `spawn`, then `wait`); x86 or WASM child, `stdin/stdout/stderr` = inherited/pipe/fd | today 20 ms (x86 through the bridge, measured in make 77a) and 40–55 ms (WASM); this is the bottleneck |
| `( cmd )` subshell | in process: push variables (`localvars` already exists), cwd, `umask`, `set -`, traps, fds (`savefd`) and run the body under a `jmploc`; `exit` inside = `longjmp` to the end of the subshell, restores everything | medium; ~300 lines in `eval.c`; almost the same semantics (exceptions: `kill $$`, `$BASHPID`, `trap ... EXIT` per subshell) |
| `$( cmd )` | same as the subshell, with the output captured in a memory buffer (fake fd in wasi.js or host pipe) | medium; needs a new op `pipe` (memory) |
| `a \| b` with builtins | run `a` to the end into a buffer and then `b` (no coroutine); breaks `yes \| head`, `cat file \| while read` with partial read still ok | different semantics only with an infinite/interactive producer |
| `a \| b` with externals | 2 `spawn` linked by a host pipe (the bridge already returns pipe fds) | 2 spawns (20+20 ms today) |
| `cmd &` | external: `spawn` without `wait`; compound/function: re-exec `dash -c BODY` passing the state (like ash's NOMMU, `forkshell`) or run synchronously (warning) | weak; `wait`, `$!` only for externals |
| `>`, `<`, `2>&1`, `exec 3<` | wasi.js needs `dup`/`fcntl(F_DUPFD)` (today only `fd_renumber`); new op or import `inksoc.dup` | small, mandatory |
| signals, `trap`, job control, `read` with timeout | `trap EXIT` ok in process; `trap INT` does not arrive; `kill -STOP/fg/bg` out | accept as out |
| `ulimit`, `umask` | `umask` = host; `ulimit` out | — |

Effort for dash: remove `jobs.c` (job control), rewrite `forkshell`/`forkchild` of `jobs.c` for the in-process mode, `vforkexec` → `compat_spawn`, `pipe()` → host op, `dup`/`fcntl` → host op.

## 4. The cost of spawn changes everything
Model (ms): `x86 = 2 + 0.14·B + 2·E` and `WASM = S + 0.0013·B + X·E`, with B = builtin iterations, E = external commands, S = WASM shell start (today 40–55, item 91), X = external command through the bridge (today ~20 for an x86 child, measured in make 77a: 50 recipes = 980 ms; 40–55 for a WASM child).

Break-even point without externals (E = 0): `B* = (S − 2) / 0.139`.

| S (WASM shell start) | B* (builtin iterations to break even) | equals a script of |
|---|---:|---|
| 50 ms (today) | 345 | 48 ms of x86 ash |
| 25 ms (Worker pool, estimate from 91) | 165 | 23 ms |
| 10 ms (pool + cached Module) | 58 | 8 ms |

With externals, each external command costs `X − 2` ms more than on x86 (2 ms for busybox) and each builtin iteration saves 0.139 ms. Each external needs `(X − 2) / 0.139` builtin iterations to compensate:

| X (external through the bridge) | builtin iterations per external command to break even |
|---|---:|
| 55 ms (WASM today) | 380 |
| 20 ms (x86 through the bridge today) | 130 |
| 10 ms | 58 |
| 5 ms | 22 |
| 2 ms | 0 (same as x86) |

Examples: `for f in *; do grep x $f | cut -d: -f1; done` with 100 files: x86 ≈ 100 × (0.14 + 2×2) = 0.4 s; WASM shell today ≈ 50 + 100 × 2 × 20 = 4 s (10x worse); item 88 "50x cut" 112 ms in x86 busybox → ~1 s with busybox `cut` through the bridge (9x worse). On the other hand, a math/strings script with 10,000 iterations and 1 external: x86 ≈ 1.4 s, WASM today ≈ 70 ms (20x better). The gain only shows up in a pure-shell calculation/parsing script; a script that "glues" commands loses.

## 5. Recommendation
**NO-GO now** (do not open the port). **Conditional GO**, as an opt-in catalog program (`apk add dash`, run with `dash script.sh` or `#!/usr/bin/env dash`), never replacing the system `sh`, and ONLY when the 2 conditions of item 91/the next one are measured:

1. WASM program start in the page (S) ≤ ~12 ms: pool of pre-warmed Workers + cached `WebAssembly.Module` passed to the Worker (do not re-copy the .wasm bytes, item 91 target 2) + a Worker that survives between children;
2. x86 external command through the bridge (X) ≤ ~5 ms measured separately from the shell: today it is a `spawn` that forks the x86 stub + a JSON round trip through the bridge; a single `run` op (spawn + wait + status/output captured in one trip) cuts 2–3 round trips, and is what `$( )` needs.

With S ≈ 10 and X ≈ 5 the break-even is B* ≈ 58 iterations and 22 iterations per external: then the WASM shell ties on a common script and wins 20–100x in a loop. Without that, it loses.
Higher-return alternative that does NOT need a new shell: busybox in WASM with applets inside the shell (NOMMU ash route/`FEATURE_SH_STANDALONE`, separate GPL-2.0) cuts the spawn of small commands; large and uncertain port, 5+ pts, not recommended before the pool.

Points (for the queue, est. gain / pts):
- 93 `run` in the bridge + Worker pool (continuation of 91; prerequisite; gain: WASM spawn 55 → ~12 ms, x86 through the bridge 20 → ≤ 5 ms; 3 pts; worth it on its own, several catalog items gain).
- 94 opt-in dash (only if 93 delivers S ≤ 12, X ≤ 5): dash 0.5.12 with in-process subshell/`$( )`/pipe, `dup` and `pipe` in the host, light Linux test + 1 comparison (loop 1000 and 50 `cut`): 3.5 pts, 7 CI rounds; est. gain 20–100x in pure shell scripts, 0 in glue scripts.
- Measure first (1 pt, 2 rounds): pure X (x86 busybox spawn through the bridge, 1000 times) and the cost of wasi.js `fd_write` per `echo`; this is what is missing to close the model.

## 6. How to reproduce the feasibility build (local)
wasi-sdk 25 (`wasi-sdk-25.0-x86_64-linux`), dash 0.5.12: `./configure && make` natively only to generate `builtins.c`, `nodes.c`, `syntax.c`, `signames.c`, `builtins.h`...; then each `.c` with `clang --sysroot=...wasi-sysroot -O2 -DHAVE_CONFIG_H -DSHELL -DSMALL -mexception-handling -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_GETPID` with a shortcuts header included (`-include`), plus `bltin/test.c`, `bltin/printf.c`, `bltin/times.c` and an `ext.c` with `_isalnum`... and `ulimitcmd`; link with `-lsetjmp -lwasi-emulated-*`. Run with a 15-line `node:wasi` measuring `compile`, `instantiate` and `start`. None of this goes into the repository (study-only item).
