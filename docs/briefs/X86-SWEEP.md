# X86-SWEEP: real x86-64 programs from an Ubuntu container under x86jit (run-node), byte for byte

Goal (ROADMAP X86-POC, compatibility before speed): run the container's own x86-64 glibc programs natively and under
`x86jit/run-node.mjs`, compare stdout byte for byte, and fix what differs. All numbers here are [Node] (run-node, JIT
mode unless said), on a 4-core x86-64 container with SSE4.2/AVX-512.

## python3 (the stop that started this)

`/usr/local/bin/python3.13 -c 'print(1)'` stopped at `opcode 0f 3a (66) at 0x1786108 not decoded`.

- What is at that rip: not a wrong jump. The binary is BOLT-optimized and has a second text segment (`.text` at
  0x1600000, LOAD 0x1400000..0x1dad3c8, R E); 0x1786108 is in `chacha_block` (Python's random seeding), and the bytes
  are `66 41 0f 3a 22 c0 01` = `pinsrd xmm0, r8d, 1` (SSE4.1).
- Not chosen by CPUID: x86jit's CPUID says SSE2 only (leaf 1 ecx = 0), and the code runs anyway. The whole binary is
  built for x86-64-v2: `math_floor` uses `roundsd`, and the disassembly has pinsrd 681, pblendw 573, pmovzxbd 547,
  pmulld 254, ptest 104, roundsd 100, popcnt 73 (and SSE2 packed float: addpd 158, mulpd 82, pinsrw 1351) outside any
  CPUID dispatch. Advertising less does not help; the ops must exist.
- Fix: `x86jit/cpu/ssex.mjs` (interpreter; each op ends its JIT block and runs there, as the other rare SSE ops do):
  packed float ps/pd (add sub mul div min max sqrt, SSE NaN rules), cvtps2pd/cvtpd2ps/cvtdq2ps/cvtps2dq/cvttps2dq/
  cvtdq2pd/cvtpd2dq/cvttpd2dq (MXCSR rounding), the rest of SSE2 integer (paddsb/w, psubsb/w, pminsw, pmaxsw, pavgw,
  pmulhw, pmaddwd, psraw/psrad by xmm, pinsrw, pextrw), SSE3 (haddpd/ps, hsubpd/ps, addsubpd/ps, lddqu), SSSE3 (pshufb,
  phadd*/phsub*, pmaddubsw, psign*, pmulhrsw, pabs*, palignr), SSE4.1 (blends, pblendvb/blendvps/blendvpd, ptest,
  pmovsx*/pmovzx*, pmuldq, pmulld, pcmpeqq, packusdw, pmin/pmax sb/sd/uw/ud, phminposuw, round*, dpps/dppd, mpsadbw,
  insertps, extractps, pextrb/d/q, pinsrb/d/q, movntdqa), SSE4.2 pcmpgtq and crc32, and popcnt.
- CPUID is unchanged on purpose: it still offers SSE2 only. The SSE4.2 string ops (pcmpestri/pcmpistri and the m forms)
  are not implemented, and glibc picks its string functions by CPUID, so offering SSE4.2 would send strlen/strcmp to
  ops x86jit lacks. A program that uses these ops without asking (x86-64-v2 builds) now runs; one that asks still gets
  the SSE2 path.
- Check: `tests/gen-insn.mjs` gets 819 new single-instruction cases for every op above (raw bit patterns: NaN, -0,
  denormals; integer-made values; quarter values for rounding; MXCSR round down/up/zero). `tests/run-insn.mjs`: 7512/7512
  native = interpreter = JIT = JIT at 0x10000. The JIT is unchanged: with main's gen-insn.mjs the region hash is the
  baseline (32364 modules, sha256 653569de…452c); with the new cases it is 34881 modules, sha256 dc7db798…a72f (new
  cases only add blocks; the test binary's layout moves, so every module's addresses change).
- Result: python3.13 `print(1)` runs (about 6 s, 4.4 M guest instructions [Node]; interp 25 s); json, re, hashlib
  (sha256, md5, blake2b), sqlite3, math, random, datetime/decimal/fractions, zlib/base64/struct, os.listdir and
  sorting all print what native prints. python3.11, python3.12 and Ubuntu's /usr/bin/python3 too.

## run-node fixes found by the sweep (the page sends these calls to the guest Linux; run-node only)

| program                                     | native vs x86jit before                            | cause                                                                          | fix                                                         |
| ------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| gzip -c, xz -c, perl pack                   | binary stdout mangled (4218 -> 7925 bytes)         | each write was decoded as UTF-8 text                                           | run-node keeps stdout bytes (`m.rawOut`)                    |
| any writev to a file                        | went to stdout                                     | writev ignored fds >= 3                                                        | writev runs each entry through write                        |
| ls -la                                      | links shown as their targets, nlink 1, `total` off | lstat / fstatat(AT_SYMLINK_NOFOLLOW) followed links; nlink, st_blocks invented | host lstat for links; host nlink and st_blocks              |
| du -ab, find (fts)                          | `cannot access sub/a.txt`                          | fcntl(F_DUPFD_CLOEXEC) answered 0 (claimed fd 0)                               | dup, dup2, dup3, F_DUPFD(_CLOEXEC) share one open file      |
| bash `while read; done < file`, `exec 4>&1` | read nothing, `Bad file descriptor`                | no dup2; F_GETFD said every fd is open                                         | same, plus a stdio copy ({std: n}) and EBADF for closed fds |

Check: `tests/sweep-fds.mjs` builds `tests/sweep-fds.c` and compares stdout native vs jit vs interp (raw bytes through
write and writev, lstat/fstatat of a link, nlink/st_blocks, dup family with a shared offset, F_GETFD of a closed fd,
dup of stdout, dup2 of a file onto stdout): OK 2/2; on main 0/2. In x86-m3.yml's Node step.
`tests/x86-matrix.mjs` gets a report-only `python3` row (the runner's /usr/bin/python3: json, re, hashlib, sqlite3, zlib).

## Sweep table [Node], after the fixes: stdout and exit code equal to native

SAME (52): python3.13 x13 (print, json, re, hashlib, sqlite3, math, str/collections, random, datetime/decimal, zlib,
os.listdir, sort, utf-8), python3.11, python3.12, Ubuntu python3, perl x3 (hash/printf, -ne regex, binary pack), php -r,
bash script (functions, arrays, assoc arrays, `${x,,}`, regex, arithmetic, `while read < file`), bash redirections
(exec 3< / 4>&1 / 5> file), gzip -c / -dc, xz -c / -dc, bzip2 -c, tar -c (GNU tar), ls -la, du -ab, find -newer, awk,
mawk, sed, grep -E, sort -n / -k, shuf, sha512sum, b2sum, base64, cksum, factor, date -d, numfmt, jq, m4, readelf,
objdump -d, nm -D, iconv, od, fmt. The sweep before this item already had sort, wc, sha256sum, gzip, date, find, grep,
file, diff, git --version and openssl version equal.

## Still open

- readlink: until #1044 merges, run-node answers the program's path for every link, so python prints `Failed to find
  real location of ...` on stderr and `ls -l` shows the wrong link target. Checked with #1044 merged locally: both go.
- No fork/exec in run-node (pipes and `$( )` in bash, `sh -c 'a | b'`): tested in the page/Worker backend, not here.
- No stdin in run-node (tr, bc reading stdin get EBADF).
- AES-NI, PCLMUL, SHA, ADX, MOVBE, AVX: not implemented; CPUID does not offer them (SSE4.2 string ops: see v2 below).
- statx (332) stays ENOSYS (glibc falls back to newfstatat, which is now right).
- Speed: see "JIT" below (python3 start-up ~6 s -> ~3.6 s [Node]).

## JIT (X86-JIT-SEG): what python3 spends its time on, and the fix

Measured first [Node], `python3.13 -c 'print(1)'` (P) and `-c 'import json,re,hashlib;print(sum(range(10**6)))'` (W),
counting the instructions each interpreted block runs by the reason it was not compiled:

| instructions run in the interpreter          | P before  | W before   | P after   | W after   |
| -------------------------------------------- | --------- | ---------- | --------- | --------- |
| block starts with `mov ..., %fs:...` (TLS)   | 1,560,985 | 16,882,626 | 0         | 0         |
| block starts with `shld` (siphash rotate)    | 828,834   | 1,933,913  | 0         | 0         |
| block not hot yet (< 50 runs)                | 1,700,769 | 2,380,612  | 1,734,810 | 2,418,881 |
| the #1047 ops (pinsrd, pmovzxbd, ... popcnt) | ~8,000    | ~12,000    | same      | same      |
| total (`icount`)                             | 4,388,012 | 21,892,007 | 2,001,932 | 3,057,594 |

The SSE4.1/SSSE3 ops of #1047 are not a cost here (0.2% of the interpreted instructions; python's hot paths do not use
them), so they stay in the interpreter. The costs were: memory operands with an fs/gs prefix (python reads its thread
state as `mov %fs:-8,%rax` at the top of `_PyObject_Malloc`, `_PyObject_Free`, `PyDict_SetItem`...), so every such block
ran in the interpreter; `shld r,r,imm` (clang's 64-bit rotate in `pysiphash`); and, from a CPU profile, picking the
compile candidates (each compile looked up and decoded every counted block: ~1 s of P) and copying each module's 50 KB of
code byte by byte through JS arrays four times (~0.6 s of P; P builds 10 MB of wasm in 200 modules).

Changes (x86jit/jit/ops.mjs, jit/region.mjs, core.mjs):

- fs/gs memory operands are compiled: the address adds q[22]/q[23] (fs/gs base), read from memory at run time (only
  arch_prctl changes it, and a syscall ends the region; threads swap q in place). `lea` with a segment stayed in the
  interpreter here; X86-LEA-SEG (below) compiles it.
- shld/shrd with an immediate count 1..31 (32-bit) or 1..63 (64-bit) are compiled; flags as the interpreter (CF last bit
  out, OF sign change, SF ZF PF, AF 0), skipped when no later instruction reads them.
- core.mjs: the hot counter keeps `{ n, j }` per block (j = jitable, worked out once) and drops compiled blocks; the
  candidate list is the same, in the same order.
- region.mjs `finishRegion`: the code section is written straight into the final Uint8Array. Same bytes: the region
  hash of `tests/run-insn.mjs` with only this change is the baseline (34881 modules, dc7db798…a72f).

Speed [Node], 3 runs each, this container (4 cores), lower = better:

| run                                                 | before (ms)           | after (ms)         |
| --------------------------------------------------- | --------------------- | ------------------ |
| P `print(1)`                                        | 5667 / 5723 / 6208    | 3544 / 3718 / 3569 |
| W json, re, hashlib, sum(range(1e6))                | 13937 / 15374 / 14713 | 6203 / 6759 / 6513 |
| W compile time (`jitMs`)                            | 2519 / 2785 / 2660    | 1255 / 1358 / 1274 |
| 7zzs `b 1 -mmt1 -md18` Tot rating (higher = better) | 1825 / 1797           | 1863 / 1796        |

Check: `tests/gen-insn.mjs` sets fs to the scratch area in `_start` and adds 132 cases (fs loads/stores of 1..16 bytes
with and without base/index, add/sub/cmp/test with fs memory, movdqu through fs; shld/shrd 5..64 on 32/64-bit
registers, memory destination, same register): `tests/run-insn.mjs` 7644/7644 native = interpreter = JIT = JIT at
0x10000 (a wrong CF bit fails 18 shld cases; dropping the fs base crashes the run). Region hash of run-insn: 35928 modules,
sha256 3722c40e…9e73 (was 34881, dc7db798…a72f): the new cases, plus blocks that now start at an fs or shld instruction
are compiled instead of interpreted (with the old gen-insn.mjs: 35169 modules = 34881 + 72 shld/shrd cases x 4 JIT runs).
The 52-program sweep: 52/52 same as native. devfiles, sweep-fds, region-cap, runaway: OK.

Left: P still runs 2.0 M instructions in the interpreter while blocks warm up (a lower HOT compiles more and is slower:
HOT=20 4.4 s vs 4.1 s); the rest of P is the run loop and JS-to-wasm calls per region entry (~1.2 s in a CPU profile) and
compiling (~0.5 s). The JIT code itself runs ~0.3 s.

## Run loop (X86-RUNLOOP) and lea with a segment (X86-LEA-SEG)

**lea with fs/gs.** The interpreter added the fs/gs base to `lea %fs:...`; a CPU never does (an effective address has no
segment base; docs/X86-JIT-SPEC.md agrees). Fixed in `cpu/interp.mjs` (`iAddr(m, o, noSeg)`), and the JIT now compiles
such a lea like a plain one. `tests/gen-insn.mjs`: 7 cases with a 0x64/0x65 prefix (fs base non-zero); the old
interpreter fails them, a JIT that adds the base fails 18 runs of them. run-insn 7665/7665.

**Measured first** [Node], this container (4 cores, shared with other jobs: load 2-5, so single runs vary by 20%).
`RUNSTATS=1 node run-node.mjs ...` now prints the loop counters.

| before                          | P `print(1)` | W json, re, hashlib, sum | 7zzs `b 1 -mmt1 -md18` |
| ------------------------------- | ------------ | ------------------------ | ---------------------- |
| region entries from the JS loop | 1,484,905    | 11,856,754               | 22,360,631             |
| of them a change of region      | 1,430,402    | 11,748,690               | 22,349,254             |
| interpreted blocks              | 442,395      | 662,170                  | 52,230                 |

CPU profile of P before (self time, ms of ~5,500): run loop `run` 791, `js-to-wasm` 645, `getIns` 526, GC 438, JIT code
362. What they are:

- `getIns` and most of `run`: Maps keyed by BigInt (the instruction cache, `where`, `counts`, `region.index`). A BigInt key
  costs ~0.25 us per lookup (hashing); P does ~4 M of them.
- `js-to-wasm` is not the call itself: a JS call into a tiny wasm function costs ~23 ns, a wasm-to-wasm `call_indirect`
  ~7 ns (micro-benchmark). It is V8's lazy compile of each region function on its first call (Liftoff), charged to the
  caller: with `--no-wasm-lazy-compilation` it moves to `Module` (679 ms) and all wasm code (regions and dispatcher)
  takes 220 ms of P.
- The rest of `run`: picking compile candidates scanned every block ever counted at each of P's 204 compiles.

**Changes** (`core.mjs`, new `jit/chain.mjs`, `cpu/interp.mjs`):

1. Region chaining in wasm (`jit/chain.mjs`, ~170 lines). One small module per `run()` holds a funcref table (region id ->
   its `run`) and `disp(id, idx)`: it calls the region; when the region leaves with reason 0 (jump out) it looks the new
   rip up in a direct-mapped cache in the CPU page (2048 entries of { rip, region id, block index } at bytes
   4096..36863) and calls that region straight away. Back to JS only on a syscall (1), a budget exit (2, the block
   index is in the last region, which disp returns), a cache miss (0) or one hop in 16 (3, sampled). The JS loop fills
   the cache at each compile and at each entry. Region code is not changed: the same modules, only called from disp.
2. Merges still work: a sampled hop counts 16 on its region edge (merge when the count crosses MERGE instead of hitting
   it). Without sampling the JS loop would never see the edges and no hot region pair would merge.
3. Maps keyed by `Number(rip)` (exact below 2^53; a guest code address is below 2^31 here, and a rip >= 2^53 cannot
   decode). The candidate scan reads `warm` (blocks counted twice or more) sorted by count, then first-seen order: the
   same list in the same order as before.

What stays as it was: threads switch only in the JS loop (after a budget exit or an interpreted block, as before; a
chained hop is a reason-0 exit, which never switched), signals and `m.exited` come from syscalls (always back in JS), fork
starts a new `run()` (new table, cache cleared; fork copies the CPU page, which the child clears). A `watch` (run-node
`MAXRSS`, the runaway guard) needs every block start, so it turns chaining off; `NOCHAIN=1` turns it off too. x86jit
has no self-modifying-code invalidation (none before either): the cache only mirrors `where`, and a merge rewrites the
entries of its starts.

**Proof the emitted code is the same.** Region hash of run-insn with `NOCHAIN=1`: 36054 modules, d04c5776...8061, the
same as before this change (with the new lea cases; without them 35928, 3722c40e...9e73 as in #1048). With chaining on:
36057 modules, 57409138 bytes, d60fdd97...181a: the same regions plus the 3 dispatcher modules (one per JIT `run()`
of run-insn, 236 bytes each: 57408430 + 3 x 236). P with `NOCHAIN=1` from the same directory: 204 modules, a9a1e04e...cda0 both before and after (the candidate
change gives the same regions).

**After** (counters): P 284,538 JS entries + 1,182,689 chained hops; W 1,141,328 + 10,692,542; 7zzs 1,477,258 +
20,854,345 (93% of region changes stay in wasm). One hop in 64 or 256 instead of 16: no measurable change on 7zzs.

Speed [Node], 3 runs each, interleaved before/after, same host load, lower = better except the rating:

| run                               | before             | after              |
| --------------------------------- | ------------------ | ------------------ |
| P `print(1)` wall ms              | 4589 / 4563 / 3726 | 4441 / 3612 / 3387 |
| W wall ms                         | 5989 / 7415 / 7461 | 6046 / 7075 / 5894 |
| 7zzs `b 1 -mmt1 -md18` Tot rating | 1885 / 1900 / 1918 | 2017 / 2085 / 2004 |

Means: P 4293 -> 3814 ms (-11%), W 6955 -> 6338 ms (-9%), 7zzs 1901 -> 2035 (+7%; native on this host 7465-7920, so
24% -> 26% of native). An earlier pair under heavier load: 7zzs 1648 -> 1916.

**Found on the way, not changed:** P uses 14-17 s of CPU for 4 s of wall time: V8 tiers the region functions up to
TurboFan on background threads (with `--liftoff-only` P takes 3.7 s wall and 5.3 s CPU). On a loaded or small machine
that competes with the program. Each module also carries its own copy of the flags and TLB helpers (compiled again per
module).

**Left (plan, not done):**

- A chained hop still stores 21 values (registers, flags) at the region's exit and loads them at the next entry, and the
  next region sets up its 17 page-cache slots: in 7zzs ~21 M hops. Passing the registers as parameters, or keeping hot
  region pairs merged past the 256-block cap, would remove that; both change emitted code and need the region-hash
  proof again.
- Short programs (P): compile is now the larger part (JS-side compile `jitMs` ~1.1 s, V8 lazy compile ~0.6 s, the 2 M
  instructions interpreted while blocks warm up). Sharing the flags/TLB helpers across modules (one imported copy)
  would cut both the bytes and V8's compile work.

## Compile cost (X86-COMPILE-COST)

**Measured first** [Node], this container (4 cores, shared). P = `python3.13 -c 'print(1)'`, W = json, re, hashlib,
sum(range(1e6)). Wrapping `WebAssembly.Module`/`Instance` with timers and a CPU profile of P (before):

| P before                                      | value                                   |
| --------------------------------------------- | --------------------------------------- |
| regions compiled / wasm bytes                 | 206 / 12.4 MB (mean 59 KB, max 274 KB)  |
| JS-side compile (`jitMs`)                     | 1.27-1.41 s                             |
| of it `WebAssembly.Module` + `Instance`       | ~0.2 s (V8 compiles lazily)             |
| the same with `--no-wasm-lazy-compilation`    | `Module` 1.0-1.3 s (Liftoff, eager)     |
| emitting: `emitBlocks` / `goDynamic` / `sleb` | 550 / 295 / 171 ms (CPU profile)        |
| bytes of the indirect-jump search trees       | 8.36 MB of 12.44 MB = **67%**           |
| flags + TLB helper functions per module       | 628 bytes (522 + 106) = ~1% of a module |

The cost was not the helpers: it was `goDynamic`. Every indirect jump (each `ret`, `call *reg`, `jmp *reg`) emitted its
own binary search over all block starts of the region (~128 compares with 64-bit constants, ~3.5 KB), and P's regions
have 2384 of them. That code is emitted in JS (with `sleb` of each constant), compiled by Liftoff, then again by
TurboFan on background threads (P's 14 s of CPU for ~5 s of wall time), and makes the merged regions big.

**Change** (`jit/region.mjs`): a region with an indirect jump gets one more wasm block, D, between the exit block and the
block list. An indirect jump stores its target in NRIP (the exit's rip local) and branches to D; the end of D holds the
one search tree (match: block index into local 0, branch to the dispatch loop as before; miss: leave with reason 0 and
rip = the target, as before; every other exit sets NRIP itself). One extra `br` per indirect jump at run time. A region
without indirect jumps has no D and its code is byte-identical to before.
Sharing the helpers was not done: 1% of the bytes, and the helpers are compiled only when called.

**Proof the code does the same.** `tests/run-insn.mjs` 7665/7665 (native = interpreter = JIT = JIT at 0x10000). Region
hash: chaining on 36057 modules, 57409159 bytes, f3ff3996...38a9 (was 57409138 bytes, d60fdd97...181a); `NOCHAIN=1` 36054
modules, 57408451 bytes, b29526be...75ad (was d04c5776...8061). Module by module (`NOCHAIN=1`): 3 of 36054 differ, +21
bytes: the 3 regions of run-insn's case runner that end in `ret` (one per JIT run); every other module is byte-identical.
P (`GUEST_PYTHONHASHSEED=0 NOCHAIN=1`): 205 -> 203 modules, 12.25 -> 4.61 MB; the regions differ from the first one with
a `ret`, and the merges differ because a merge is capped by bytes (MERGE_BYTES) and the regions are now smaller. The
52-program sweep: 52/52 same output and exit code as native. devfiles, sweep-fds, region-cap, runaway: OK. remote-node:
OK (fork, threads rows pass) except hello-dyn/hello-lib (no musl on this host).

**After** [Node]:

| run (one run each, load 2-3)  | regions before -> after | wasm bytes     | max region   | `jitMs`              |
| ----------------------------- | ----------------------- | -------------- | ------------ | -------------------- |
| P                             | 206 -> 204              | 12.4 -> 4.6 MB | 274 -> 52 KB | 1268 -> 454 ms       |
| W                             | 289 -> 282              | 19.1 -> 6.6 MB | 288 -> 53 KB | 2820 -> 1025 ms      |
| 7zzs `b 1 -mmt1 -md18`        | 108 -> 106              | 4.1 -> 1.8 MB  | 252 -> 77 KB | 482 -> 296 ms        |
| P eager Liftoff (`Module` ms) |                         |                |              | 1008-1274 -> 196-238 |

Final code (NRIP as the search target), load 6-9: P 203 regions 4.58 MB, W 282 regions 6.62 MB, 7zzs 106 regions 1.83
MB, the same largest regions.

Speed [Node], 3 rounds interleaved before/after (min / mean), lower = better except the rating. The host is shared with
other jobs; the second set ran under load 6-9 (the final code), the first under load 2-3 (the same change with the
search target in an extra local instead of NRIP):

| run                               | before, load 2-3 | after, load 2-3 | before, load 6-9 | after, load 6-9 |
| --------------------------------- | ---------------- | --------------- | ---------------- | --------------- |
| P wall ms                         | 4592 / 5617      | 2401 / 2845     | 6437 / 6795      | 3073 / 3260     |
| P CPU s (user + sys), mean        | 14.12            | 5.77            | 14.48            | 6.28            |
| W wall ms                         | 7570 / 9156      | 3465 / 4057     | 10363 / 10724    | 4747 / 4984     |
| W CPU s, mean                     | 21.43            | 8.27            | 22.96            | 9.01            |
| 7zzs Tot rating (higher = better) | 1983 / 2017      | 2027 / 2047     | 1593 / 1766      | 1735 / 1847     |

Peak RSS (one run, MB, lower = better): P 665 -> 385-404, 7zzs 383 -> 182-223 (TurboFan works on smaller functions).

The page runs the same `core.mjs` `run()` in `x86-worker.js`, so it gets the same smaller modules. What carries over to
WebKit: the bytes its wasm tiers (BBQ, then OMG) must compile drop by about 2.7x, and the biggest functions by 4-5x;
the V8 numbers above (lazy Liftoff, TurboFan on background threads) do not.

**Left:** P now spends ~1.0 s of ~2.5 s in the interpreter (the 2.0 M instructions run while blocks warm up) and ~0.4 s
emitting. With compile cheaper, a lower HOT may now pay off (one run each: HOT=50 2.5-2.7 s, HOT=20 1.95-2.2 s,
HOT=10 1.8-2.1 s for P); it changes which regions are built, so it needs its own measurement on W, 7zzs and memory.

## v2: the rest of x86-64-v2 (pcmpXstrX, lahf/sahf), and why CPUID still says SSE2

Inventory (`node tools/decode-inventory.mjs FILE...`: objdump -d, every instruction through cpu/decode.mjs, rejected
mnemonics counted). Before this item, outside VEX/EVEX (AVX, not offered):

| file                           | rejected legacy ops that matter                                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| libc.so.6 (glibc 2.39)         | pcmpistri 202 (imm 0x1a, 0x3a, 0x12, 0x02: SSE4.2 strcmp/strcasecmp/strcspn...), std 1                          |
| python3.13                     | AES-NI, PCLMUL, SHA, ADX, MOVBE (HACL/OpenSSL paths, chosen by CPUID)                                           |
| php8.3, runc, lto-dump, pandoc | pcmpestrm (php imm 0x00, pandoc 0x0a), pcmpestri (runc 0x0c, lto-dump 0x00), lahf/sahf (pandoc ~2.6k each, GHC) |
| libstdc++, libz, libm          | none (libm: only VEX/FMA, chosen by CPUID)                                                                      |

After: libc keeps only TSX/CET/PKU ops (xtest, rstorssp, rdpkru...), movbe (v3) and one std, all behind CPUID or
not reached; python3.13, php8.3, runc keep only AES-NI/PCLMUL/SHA/ADX/MOVBE/AVX. So x86-64-v2 (SSE3, SSSE3, SSE4.1,
SSE4.2, POPCNT, CMPXCHG16B, LAHF/SAHF) is complete in the decoder and interpreter. (objdump also disassembles data in
text: libcrypto's in/out/lret/lahf "ops" are not code.)

Added (cpu/decode.mjs, cpu/ssex.mjs, interpreter only; the JIT ends its block before each, as for the other rare ops):

- pcmpestri, pcmpestrm, pcmpistri, pcmpistrm: every imm8 mode (unsigned/signed bytes/words; equal any, ranges, equal
  each, equal ordered; polarity +, -, masked -; LSB/MSB index; bit or byte/word mask), explicit lengths from
  eax/edx or rax/rdx with REX.W (absolute value, saturated), implicit lengths, the invalid-element override table,
  flags CF ZF SF OF (AF PF 0), index zero-extended into rcx, mask into xmm0.
- lahf, sahf (OF kept), and cmc, clc, stc (base ops, same path). CPUID leaf 0x80000001 already offered LAHF.

Checks:

- `tests/gen-insn.mjs` +1304 cases: each of the 4 ops with all 128 imm8 values (bit 7 ignored, checked too) on 2
  string pairs each, from 11 pairs with a zero in the middle, none, an empty string, a needle cut off at the end,
  signed bytes, words with a zero word; e lengths -3, 0, 2, 5, 8, 15, 16, 17, -20, 1000; signed ranges; a memory
  second operand; REX.W lengths (0x100000005, -0x100000000, 0x7fffffff...); lahf/sahf/cmc/clc/stc alone and next to
  JIT-compiled flag setters. `tests/run-insn.mjs`: 8816/8816 native = interpreter = JIT = JIT at 0x10000.
- The cases catch bugs: 15 single mutations of the new code (ranges <= vs <, masked polarity with the wrong length,
  equal-ordered window, MSB/LSB, REX.W ignored, ZF/SF swapped, signed read as unsigned, byte mask, the equal-each and
  equal-any overrides, lahf bit 1, sahf OF, OF from bit 1, implicit length off by one, saturation) each failed 1 to
  446 of the first 8660 cases; the two weakest (signed as unsigned 1, sahf OF 1) got the signed-range and sahf cases,
  and together then fail 43 cases. They also found one real bug before commit: sahf read AH with `Number(rax >> 8)`, which loses the low bits
  when rax is large (fixed with a mask first).
- Region hash: with the base gen-insn.mjs the JIT builds the base modules (34881, sha256 dc7db798...a72f); with the new
  cases 38865 modules, sha256 9a83488d...7431 (new cases only).
- A real program: `tests/sse42-real.mjs` builds `tests/sse42-real.c` with `cc -O2 -march=x86-64-v2` (a tokenizer, a
  substring search, ranges, masks, word elements, equal each through the SSE4.2 intrinsics; crc32, popcnt; glibc's
  strcspn/strspn/strpbrk/strstr/strcmp/strncmp/strcasecmp on non-constant strings) and compares stdout native vs
  x86jit jit, interp, and jit with `X86_CPUID=v2`; each run must execute all four string ops: OK 3/3. Before this item
  it stops at `opcode 0f 3a 60 (66) ... not decoded`. In x86-m3.yml's Node step.
- pandoc (GHC, the main lahf/sahf user here) does not start under run-node for other reasons: timerfd_create
  (ENOSYS), and with `+RTS -V0` the GHC heap reservation (osReserveHeapMemory, a 1 TB mmap). So lahf/sahf are checked
  by the instruction cases only.

CPUID decision: unchanged (SSE2 only). Measured with an experiment switch `X86_CPUID=v2` (Node only; leaf 1 ecx
0x982201 = SSE3, SSSE3, CX16, SSE4.1, SSE4.2, POPCNT; glibc's `ld.so --list-diagnostics` under run-node shows them
active):

| [Node], run-node jit                                                           | CPUID SSE2 (default) | CPUID v2                |
| ------------------------------------------------------------------------------ | -------------------- | ----------------------- |
| 52-program sweep, stdout + exit = native                                       | 52/52                | 52/52                   |
| guest blocks run (icount), sweep total                                         | 107.5 M              | 109.3 M (+1.7%)         |
| python3 startup programs, icount                                               | base                 | +1.1% to +2.4%          |
| python3.13 json+re, 3 runs each, alternating (ms)                              | 12258, 10956, 11596  | 12639, 9925, 9630       |
| C loop: strcspn+strspn+strcmp+strncmp+strcasecmp, 4000-byte strings x2000 (ms) | 274, 265             | 4635, 4407 (17x slower) |

The sweep wall times are noise (4 parallel jobs on a loaded 4-core host; lower is better, and the alternating python
runs do not show a difference). The string loop does: with v2, glibc runs its SSE4.2 functions, whose pcmpistri runs
in the interpreter and ends the JIT block every 16 bytes, while the SSE2 functions are fully JIT-compiled. So offering
v2 would be correct but slower for string-heavy programs; CPUID stays SSE2 until the JIT compiles pcmpXstrX.
`X86_CPUID=v2` stays as an opt-in for tests (sse42-real runs glibc's SSE4.2 functions with it).

Left: pcmpXstrX in the JIT (then CPUID v2 can be measured again); AES-NI, PCLMUL, SHA, ADX, MOVBE, AVX (v3) not
implemented and not offered; pandoc needs timerfd_create and a large address-space reservation in run-node.

## v2 JIT (X86-V2-JIT): pcmpXstrX, pshufb, palignr and SSE4.1 min/max compiled

Before (the merged #1053 base): with `X86_CPUID=v2`, glibc's SSE4.2 string functions run one interpreted pcmpistri per
16 bytes (the C string loop: 4.3-6.1 s vs 0.2-0.3 s with SSE2), and python3.13 `print(1)` runs 23,507 interpreted
palignr (glibc's SSSE3 memmove/strcmp paths) plus the blocks after them: 2.09 M instructions in the interpreter vs 2.00 M
with SSE2.

Changes (x86jit/jit/ssex.mjs, new; jit/ops.mjs, jit/region.mjs):

- pcmpestri, pcmpestrm, pcmpistri, pcmpistrm: code specialized on imm8 at compile time. Valid elements of a and b as
  bit masks (implicit: below the lowest zero element, from i8x16/i16x8.eq + bitmask; explicit: |eax|/|rax| saturated);
  equal each = one compare; equal any, ranges, equal ordered = a wasm loop over the valid elements of a (a[k] broadcast
  by swizzle, compared with all of b, bitmask); polarity; CF ZF SF OF (AF PF 0) as explicit flag bits, skipped when no
  later instruction reads them, and a jcc/setcc/cmov in the same block reads them straight from those bits; index into
  rcx or the mask (bits or byte/word lanes) into xmm0. Same results as cpu/ssex.mjs.
- pshufb (swizzle of the index & 0x8f), palignr (one shuffle; imm >= 16 shuffles with zero), pminsb, pmaxsb, pminuw,
  pmaxuw, pminsd, pminud, pmaxsd, pmaxud, pmulld (one wasm SIMD op each).
- Off switch: `JITNO=pcmpistri,palignr,...` keeps any of them in the interpreter (as before); `X86_CPUID=sse2|v2` stays.

Checks:

- `tests/gen-insn.mjs` +68 cases, appended last: pcmpXstrX followed by setcc of every flag in the same block (the only
  path where the JIT reads its flag bits directly), pshufb indexes 16..127 next to bit-7 ones, palignr 1/15/17/31/32/255
  and a memory source, the SSE4.1 ops with memory and in pairs. `tests/run-insn.mjs` 9037/9037 native = interpreter =
  JIT = JIT at 0x10000.
- Mutations of the new JIT code (run while it was written, before the move into jit/ssex.mjs), each must fail run-insn: ranges ge as gt (119 cases), ZF/SF swapped (544), no length
  saturation (511), REX.W ignored (4), equal-ordered high fill (7), masked polarity over all (118), equal-each invalid
  pairs (98), word mask lanes (18), signed ranges as unsigned (18), MSB as LSB (185), OF from bit 1 (188), index 32
  instead of n (102), implicit length +1 (424), loop bound - 1 (185), direct flag read of the wrong local (37), pshufb
  without the mask (6), palignr without the zero lanes (16) or with swapped sources (14), pminud/pmaxuw as signed (6/7).
- Region hash of run-insn: base 40041 modules, sha256 693d1b83...74c6. With this change and the same gen-insn.mjs:
  43935 modules, 301a262d...6faf (blocks with these ops now compile instead of ending at them); with the same file and
  `JITNO` listing the new ops: 40041, 693d1b83...74c6 again, so nothing else changed. With the new cases: 44343 modules,
  8093005c...6b15.
- 52-program sweep: 52/52 the same as native with CPUID SSE2 and with v2. sse42-real 3/3 (and its v2 row), devfiles,
  sweep-fds, region-cap, runaway, remote-node: OK.

Instructions run in the interpreter (`icount`, deterministic) [Node]:

| run                    | base SSE2  | base v2    | new SSE2   | new v2     |
| ---------------------- | ---------- | ---------- | ---------- | ---------- |
| 52-program sweep total | 55,602,314 | 57,478,569 | 55,605,809 | 55,630,496 |
| python3.13 `print(1)`  | 1,997,795  | 2,088,247  | 1,997,795  | 2,000,610  |

Speed [Node], this container (4 cores shared with other jobs, load 2-12: single runs vary by 30%). Interleaved,
3 rounds, ms (lower = better) except 7zzs (rating, higher = better). C loop = strcspn+strspn+strcmp+strncmp+strcasecmp
on 4000-byte strings x2000; J = `python3.13 -c 'import json,re; s=json.dumps({...20000 keys...}); json.loads; re.findall;
re.split...'`:

| run          | base SSE2          | base v2              | new SSE2             | new v2              |
| ------------ | ------------------ | -------------------- | -------------------- | ------------------- |
| C loop       | 343 / 202 / 235    | 6143 / 4767 / 4831   | 356 / 284 / 334      | 250 / 240 / 344     |
| P `print(1)` | 4453 / 2870 / 3279 | 3803 / 3539 / 4363   | 4561 / 3395 / 3271   | 3061 / 3241 / 4064  |
| J json + re  | 8667 / 8560 / 8959 | 10342 / 8703 / 11332 | 10837 / 9470 / 10060 | 8990 / 8615 / 11270 |
| 7zzs rating  | 1818 / 1820 / 1866 | 1565 / 1910 / 1660   | 1786 / 1861 / 1892   | 1865 / 1988 / 1984  |

The load swings more than the differences, so CPUID SSE2 vs v2 was also run as pairs started at the same time (same
load), new code, v2 time / SSE2 time (lower = v2 faster):

| run (paired, 3 pairs)                     | v2 / SSE2                                |
| ----------------------------------------- | ---------------------------------------- |
| C loop x2000                              | 1.01 / 1.36 / 1.17                       |
| C loop x200000 (steady state)             | 0.97 / 1.03 / 0.98                       |
| strcmp only, equal 4000-byte strings x1e6 | 1.24 / 1.16 / 1.27                       |
| strncmp only, same                        | 1.14 / 1.15 / 1.05                       |
| P `print(1)`                              | 0.98 / 1.06 / 1.00                       |
| J json + re                               | 0.99 / 0.99 / 0.97                       |
| 7zzs rating, SSE2 vs v2 (higher = better) | 1356 vs 1310, 1627 vs 1673, 1657 vs 1835 |

Outputs are the same everywhere. **CPUID decision: unchanged, SSE2 by default.** v2 is now about as fast as SSE2 on
python, 7zzs and the mixed string loop (was 17x slower), but glibc's `__strcmp_sse42`/`__strncmp_sse42` (one pcmpistri
per 16 bytes, ~100 wasm ops each) stay 5-27% slower than its SSE2 strcmp on long equal strings, and the owner's rule is
no slower case beyond noise. `X86_CPUID=v2` stays as the opt-in.

Left: a cheaper pcmpistri equal-each (lazy flags instead of building CF ZF SF OF each time: dropping SF/OF alone saved
~10% of the strcmp loop in an experiment), then measure v2 again; `leave` is still interpreted (one per call in both
modes).

## v2 flags (X86-V2-FLAGS): lazy pcmpXstrX flags and leave compiled

Before (#1057): each pcmpXstrX whose flags a later instruction could read built CF ZF SF OF as explicit bits (K_EXPL in
`fr`), and the JIT's flag liveness is all-or-CF, so glibc's `pcmpistri; [lea]; jbe` loop built all four every 16 bytes
(the jbe target reads CF again with jae). `leave` ran in the interpreter (one block end per call, both CPUIDs).

Changes (x86jit/jit/ssex.mjs, jit/region.mjs, jit/helpers.mjs, jit/ops.mjs):

- pcmpXstrX sets a lazy flag state like the other flag writers: a JIT-only kind `K_PCMP` (13; cpu/consts.mjs kinds end
  at 12) with `fa` = IntRes2 bits, `fb`/`fr` = valid elements of a/b, width 1 (bytes) or 2 (words). Nothing is worked
  out at the instruction: four `local.set`s. A jcc/setcc/cmov in the same block computes only what its condition needs
  (`pcmpCond`: jbe = `fa != 0 | fr != all`); anything else (adc/sbb/inc carry-in, rol/ror, a count-0 shift keeping the
  old state, a successor block in the region) goes through the region's `flags()` function, which handles `K_PCMP` in
  regions that contain pcmpXstrX (`flagsFuncBody(pcmp)`). K_PCMP never leaves a region: in a region with pcmpXstrX the
  exit turns it into K_EXPL bits before storing the state, so the interpreter, other regions and cpu/flags.mjs never
  see it. Regions without pcmpXstrX emit the same bytes as before.
- `leave` compiled: load [rbp] first (nothing changes before it), rsp = rbp + 8, rbp = the value; clears the
  known-zero-upper-half set like push/pop. `66 c9` (16-bit) stays in the interpreter. Leaf inlining now also takes
  `leave; ret` callees.

Checks [Node]:

- `tests/gen-insn.mjs` +219 cases (appended last): pcmpXstrX then flag readers after non-flag instructions; jbe/ja/jno
  ending the block with flags read again on both edges; adc, sbb, inc, rol, a count-0 shl, cmp overwriting, cmov; a
  pcmpistri/lea/jbe/dec/jnz loop like glibc's strcmp, then jae/setcc; leave on a stack frame, on a scratch frame, after
  a 32-bit write of ebp in the same block (upper-half tracking), next to setcc, and in an inlined `leave; ret` leaf. The
  1304 earlier pcmpXstrX cases end their block right after the op (pushfq), so they check the exit conversion.
  `tests/run-insn.mjs`: 9256/9256 native = interpreter = JIT = JIT at 0x10000.
- Mutations of the new code, each run through run-insn (cases failing out of 9256 [Node]): flags() ZF from fb (602 of
  9250 before the last two leave cases), OF from bit 1 (220), bytes/words `all` swapped (826), CF inverted (1420);
  condition B inverted (40), BE without ZF (13), Z from fb (14), S from fr (21), L as or (18), LE without ZF (4), P = 1
  (16), O from bit 1 (34), `all` swapped in the condition (38); no exit conversion (1371); fb/fr swapped in the state
  (602), width code swapped (826); leave without +8 (the run crashes: ret to a garbage address), leave loading at rsp
  (17), leave not clearing the upper-half set (3, after adding the case `mov ebp, r13d; leave; mov ecx, ebp`: the first
  version of the cases missed it). Control: forgetting the known state after pcmpXstrX (slower, still exact) passes
  9256/9256, as it should.
- Region hash, #1057's gen-insn.mjs, `JITNO=pcmpestri,pcmpestrm,pcmpistri,pcmpistrm,leave` on both: #1057 40563
  modules, sha256 b87a5a7e...c277; this change the same. python3.13 `print(1)` with `X86_CPUID=v2` and the same JITNO:
  204 modules, 39033892...ee43 on both, when both trees run from the same directory (the guest sees the cwd, python's
  string hashes and so its hot blocks depend on it: the same tree in two directories gave 204 vs 203 modules). Full
  run-insn with the new cases: 45921 modules, 3afc8206...b871.
- 52-program sweep: 52/52 the same as native with CPUID SSE2 and with v2; instructions run in the interpreter (icount)
  53,922,289 (SSE2) and 53,973,514 (v2), was 55,605,809 / 55,630,496 (leave compiled). sse42-real 3/3, devfiles 3/3,
  sweep-fds 2/2, region-cap 7 ok, runaway 2/2, remote-node OK.

Speed [Node], this container (4 cores shared with other agents' jobs). Each line = 3 pairs started at the same time
(same load), ratio = second / first (lower = second faster; for 7zzs the rating, higher = better). strcmp/strncmp =
equal 4000-byte strings x1e6, C loop = strcspn+strspn+strcmp+strncmp+strcasecmp, P = python3.13 `print(1)`, J = json+re
(as in the v2 JIT section):

| run                  | noise: SSE2 / SSE2  | v2 / SSE2, new code   | new / #1057, CPUID v2 | new / #1057, CPUID SSE2 |
| -------------------- | ------------------- | --------------------- | --------------------- | ----------------------- |
| strcmp only          | 0.990, 1.029, 0.974 | 1.053, 1.050, 1.059   | 0.876, 0.923, 0.853   | 0.994, 0.992, 1.021     |
| strncmp only         | 0.986, 0.980, 0.987 | 1.019, 1.046, 1.017   | 0.876, 0.903, 0.844   | 0.956, 0.962, 0.970     |
| C loop x2000         |                     | 1.075, 1.100, 1.040   | 0.972, 0.964, 0.847   | 0.829, 1.128, 1.138     |
| C loop x200000       |                     | 0.924, 0.953, 0.931   | 0.754, 0.879, 0.869   | 0.903, 0.965, 0.941     |
| P `print(1)`         |                     | 1.109, 1.084, 0.973   | 0.992, 1.043, 1.027   | 0.956, 0.978, 1.059     |
| J json + re          |                     | 1.017, 1.001, 1.000   | 0.990, 1.042, 0.985   | 0.950, 1.047, 1.002     |
| 7zzs rating (higher) |                     | 2071/2041, 1984/1919, | 2058/2072, 2032/2004, | 1888/2010, 2012/1985,   |
|                      |                     | 1938/1926 (SSE2/v2)   | 1689/1757 (#1057/new) | 1900/1909 (#1057/new)   |

Outputs are the same in every pair (7zzs: no error). The lazy flags take 8-16% off glibc's SSE4.2 strcmp/strncmp
(v2: new / #1057), and leave 3-4% off strncmp with SSE2. v2 / SSE2 on strcmp went from 1.16-1.27 (#1057) to
1.05-1.06, strncmp from 1.05-1.15 to 1.02-1.05; the SSE2/SSE2 pairs stay within 0.97-1.03.

**CPUID decision: unchanged, SSE2 by default.** strcmp with v2 is still 5-6% slower in every pair (above the 0.97-1.03
noise), and the short C loop x2000 4-10%; the owner's rule is no slower case beyond noise. So no CI A/B branch was run
for a switch. `X86_CPUID=v2` stays as the opt-in.

Left: the rest of the strcmp gap is the pcmpistri work itself (two valid-length masks, the equal-each mask, ctz, rcx
per 16 bytes) and glibc's 16-bytes-per-iteration loop vs the SSE2 version; a cheaper implicit-length equal-each path
could be tried, then measure v2 again.

## Warm-up (X86-WARMUP)

**Question.** After X86-COMPILE-COST, P spent ~1 s of ~2.5 s interpreting the 2.0 M instructions run while blocks warm
up: a block is compiled when it has been entered HOT = 50 times. Regions are now cheap to build, so a lower threshold
may pay off; it also changes which regions are built (more, smaller ones; different merges).

**Switch.** `core.mjs` `HOT` is the default of `run({ hot })`. run-node: `HOT=n` in its environment (already there; unset
now means `core.mjs` `HOT`). Page: `X86_HOT=n` in the x86 program's environment (`X86_HOT=50 x86run prog`), read by
`x86-worker.js` like `X86_ROOT`; its forks keep it (sent with the fork snapshot). No page UI.

**Measured** [Node], this container (4 cores, shared with other jobs), interleaved rounds (all thresholds in one round,
then the next round), wall ms min / mean, peak RSS from `process.resourceUsage().maxRSS`, wasm modules and bytes
counted around `WebAssembly.Module`. P and W as above; Z = 7zzs `b 1 -mmt1 -md18` total rating (higher = better).
"interp" = instructions run by the interpreter (`icount`), the same in every run of a threshold.

Batch A, 4 rounds, HOT 50 / 30 / 20 / 10 / 5, load 2-12 (other agents' jobs; means are noisy, mins less so):

| HOT | P wall      | W wall      | Z rating max / mean | P interp | P modules / MB | W modules / MB | Z modules / MB | P / W / Z RSS min MB |
| --- | ----------- | ----------- | ------------------- | -------- | -------------- | -------------- | -------------- | -------------------- |
| 50  | 2295 / 3186 | 3620 / 4674 | 2180 / 2019         | 2.00 M   | 203 / 4.57     | 285 / 6.65     | 109 / 1.85     | 378 / 437 / 183      |
| 30  | 2254 / 2929 | 3489 / 4740 | 2105 / 2035         | 1.34 M   | 273 / 5.63     | 368 / 7.62     | 132 / 2.06     | 381 / 445 / 172      |
| 20  | 2101 / 3036 | 3025 / 4127 | 1990 / 1944         | 1.07 M   | 321 / 5.86     | 435 / 7.63     | 156 / 2.44     | 378 / 440 / 194      |
| 10  | 2102 / 3241 | 2971 / 4587 | 2137 / 2041         | 0.79 M   | 482 / 6.22     | 638 / 8.11     | 247 / 3.04     | 374 / 428 / 176      |
| 5   | 2070 / 2813 | 2946 / 3988 | 2128 / 2007         | 0.66 M   | 814 / 6.46     | 1079 / 8.56    | 367 / 3.70     | 366 / 429 / 182      |

Batch B, 5 rounds, HOT 50 / 20 / 10, load 1.5-3.7:

| HOT | P wall      | W wall      | Z rating max / mean | P / W / Z CPU s (mean, user + sys) | P / W / Z RSS min / mean MB     |
| --- | ----------- | ----------- | ------------------- | ---------------------------------- | ------------------------------- |
| 50  | 2356 / 2563 | 3767 / 4019 | 2134 / 2067         | 6.40 / 9.23 / 18.2                 | 377 / 382, 434 / 437, 183 / 204 |
| 20  | 2258 / 2402 | 3399 / 3666 | 2110 / 2039         | 6.66 / 9.41 / 18.6                 | 382 / 394, 432 / 444, 217 / 224 |
| 10  | 2187 / 2323 | 3139 / 3389 | 2128 / 2079         | 6.55 / 8.76 / 18.5                 | 373 / 377, 429 / 430, 178 / 181 |

A smarter rule, tried (batch C, 4 rounds, load 1.2-2.9): HOT 50, but 10 (or 3) for a block entered right after a region
exit (`prev` set). P 2153 / 2573 at 343 modules, W 3410 / 3788 at 470 modules, Z mean 1992 (HOT 50 in the same
rounds: P 2715 / 3044, W 4244 / 4561, Z 1992; HOT 10: P 2204 / 2565, W 3163 / 3774, Z 1893 with one low run of 1715).
No better than plain 10 for P and W, so it was not kept. Z ratings of every run of every batch: HOT 50 mean 2029 (13
runs), HOT 10 mean 2020 (12 runs), medians 2068 / 2076: the same within noise.

**[Node] alone said 10.** P (-9% mean, batch B) and W (-16%) improve; the 7zzs rating and peak RSS do not move beyond
noise in Node. CPU time stays about the same (V8 compiles more, smaller functions on its background threads). What
grows: wasm modules (P 2.4x, Z 2.3x) and wasm bytes (P +36%, W +22%, Z +64%), because more blocks are compiled once in a
small region and again in the merge that joins them.

**CI, paired on one runner** (scratch branch `claude/x86-warmup-ab-1798419798`, not for merge; one CI runner per run
gave base 3.6-4.0 s vs head 5.0-5.2 s for the X86-MATRIX python3 row, so single runs across runners were not compared).
X86-MATRIX [CI-Node] (Node 24, AMD EPYC, 4 CPUs; run 52203603444), each row 3 times per threshold, alternating:

| HOT | python3 (Ubuntu) s | steamcmd s | steamcmd peak RSS MB | cpp-dyn / epoll / hello-static s |
| --- | ------------------ | ---------- | -------------------- | -------------------------------- |
| 50  | 4.6 / 4.5 / 4.4    | 4.0 x3     | 643 / 580 / 575      | 0.3 / 0.3 / 0.1-0.2              |
| 10  | 3.9 / 3.9 / 3.9    | 3.9 x3     | 646 / 646 / 596      | 0.3 / 0.3 / 0.1                  |

X86-M3 `7zzs b 1 -mmt1 -md18` rating in the page, `X86_HOT=n x86run ...` (higher = better), alternating in one page:

| run                       | HOT 50             | HOT 10             | HOT 20             | HOT 30             |
| ------------------------- | ------------------ | ------------------ | ------------------ | ------------------ |
| [CI-Chromium] 52204375525 | 1922 / 1933 / 1939 | 1871 / 1881 / 1882 |                    |                    |
| [CI-WebKit] 52204375525   | 1436 / 1437 / 1443 | 1384 / 1393 / 1394 |                    |                    |
| [CI-Chromium] 52205856780 | 1725 / 1768 / 1759 |                    | 1818 / 1775 / 1758 | 1714 / 1723 / 1712 |
| [CI-WebKit] 52205856780   | 2336 / 2373 / 2380 |                    | 2289 / 2335 / 2336 | 2360 / 2377 / 2361 |

Chromium page-process peak RSS during each run: 469-483 MB at 50, 474-492 at 10 (about the same).

**Decision: HOT stays 50.** 10 lowers the 7zzs rating ~3% in both browsers (every run of 10 below every run of 50, in
both), which the owner's rule does not accept for the start-up gain. 20 and 30 keep most or some of the gain in Node (P
-6% / W -9% at 20) but move the rating by about 2% one way or the other depending on the browser (20: Chromium +1.9%,
WebKit -1.8%; 30: Chromium -2.0%, WebKit 0%), and Z's peak RSS in Node at 20 averaged 220 MB vs 208 at 50: no lower
threshold is clean. The switch stays for trying it per program: `HOT=10` (run-node), `X86_HOT=10 x86run prog` (page).
Why 10 costs in the long run: 7zzs builds 247 regions instead of 109 (3.0 vs 1.9 MB of wasm) and part of that compiling
happens inside the timed benchmark; in Node it is ~0.1 s of ~16 s, in the browsers apparently more.
Next idea, not done: a lower threshold only for start-up (e.g. the first N compiles), or fewer twice-compiled blocks.

**Proof.** run-insn 7665/7665 (it runs with `hot: 1`, so its region hash is unchanged: 36057 modules, 57409159 bytes,
f3ff3996...38a9). P with `HOT=50 NOCHAIN=1 GUEST_PYTHONHASHSEED=0`, run from the same directory as the base: 203
modules, 4609325 bytes, 7b82bd83...d2b2 on both (the region bytes depend on the directory run-node runs from: the
guest's cwd string); with the default kept at 50 the regions are the base's. With HOT=10, P builds 484 modules, 6.12
MB. The 52-program sweep with HOT=10: 52/52 same stdout and exit code as native. devfiles, sweep-fds, region-cap,
runaway: OK. remote-node: OK except hello-dyn/hello-lib (no musl on this host). `X86_HOT` reaching the Worker is shown
by the paired page runs above (each threshold builds a different rating).

## Warm-up 2 (X86-WARMUP2)

**Question.** Keep HOT=10's start-up gain without its 7zzs cost in the browsers. Where the two come from [Node]: P and W
gain from blocks entered 10-49 times in all (start-up code, interpreted every time at 50); 7zzs loses because its hot
loops, compiled at 10, go into small regions (their side paths are not warm yet: fewer candidates) and then again into
merges (247 modules vs 109). In 7zzs at 10 the steady state is not worse (RUNSTATS: 14.3 M chained hops + 0.98 M JS
entries vs 20.8 M + 1.47 M at 50), so the browser cost is the extra compiling.

**Switch** (same `HOT` / `X86_HOT`, now also a string): `LxN` = threshold L for the first N compiles, then 50 (pushed
by another session as c1cd48cf); `LgG` = threshold L only for a block whose L entries were spread over more than G*L
interpreted blocks (the counter `ib` in `core.mjs`, deterministic), 50 for a block that got to L in a quick run (a
loop, which then waits for its side paths to warm up and is compiled once, in a fuller region). A plain number is
that threshold for every block, so `HOT=50` / `X86_HOT=50` turns the rule off.

**Measured** [Node], this container, interleaved rounds (wall ms min / mean, 4 rounds, load 3-5; "interp" =
instructions run by the interpreter, the same in every run; Z = modules / MB of wasm of 7zzs `b 1 -mmt1 -md18`):

| HOT     | P wall      | P interp | W wall      | W interp | Z modules / MB |
| ------- | ----------- | -------- | ----------- | -------- | -------------- |
| 50      | 2397 / 2721 | 2.00 M   | 3559 / 3960 | 3.05 M   | 109 / 1.85     |
| 10      | 1971 / 2411 | 0.79 M   | 2863 / 3242 | 1.31 M   | 247 / 3.04     |
| 10x64   | 2216 / 2465 | 1.95 M   | 3709 / 4092 | 3.00 M   | 146 / 1.92     |
| 10x200  |             | 1.56 M   |             | 2.62 M   | 220 / 2.52     |
| 10g16   |             | 0.91 M   |             | 1.47 M   | 136 / 2.11     |
| 10g64   |             | 1.09 M   |             | 1.70 M   | 120 / 1.98     |
| 10g256  | 1993 / 2228 | 1.18 M   | 3046 / 3219 | 1.84 M   | 114 / 1.86     |
| 10g1024 | 1976 / 2187 | 1.30 M   | 3343 / 3471 | 1.99 M   | 111 / 1.85     |

A compile-count window (`10x64`) gives P little (P's lukewarm blocks are spread over its whole run, 482 compiles at
10) and W nothing. The gap rule keeps most of the interpreter saving with about the base's 7zzs regions. Final check of
the new default against HOT=50 (3 rounds, load 0.6-2.8): P 2100 / 2238 vs 2510 / 2640 ms, W 3243 / 3671 vs 3906 / 3983
ms, 7zzs rating 2146 / 2138 vs 2220 / 2145 (max / mean), peak RSS P 376 / 388 vs 383 / 384 MB, W 441 vs 439, Z 163 /
170 vs 196 / 215; stdout the same in every run.

**CI, paired on one runner** (scratch branch `claude/x86-warmup2-ab-1798424333`, not for merge; each runner's CPU
differs, so only rows of one run are compared). 7zzs rating in the page, `X86_HOT=h x86run 7zzs b 1 -mmt1 -md18`,
alternating in one page, mean of the runs (higher = better), change vs 50 of the same run:

| run          | engine        | 50   | 10           | 10x64        | 10g16        | 10g64        | 10g256       | 10g1024      |
| ------------ | ------------- | ---- | ------------ | ------------ | ------------ | ------------ | ------------ | ------------ |
| 52212485591* | [CI-Chromium] | 1534 |              | 1536 (+0.1%) |              |              |              |              |
| 52212485591* | [CI-WebKit]   | 2200 |              | 2206 (+0.3%) |              |              |              |              |
| 52214949126* | [CI-Chromium] | 2434 |              | 2476 (+1.7%) |              |              |              |              |
| 52214949126* | [CI-WebKit]   | 2077 |              | 2076 (0%)    |              |              |              |              |
| 52234050263  | [CI-Chromium] | 1530 | 1485 (-2.9%) |              | 1472 (-3.8%) | 1504 (-1.7%) |              |              |
| 52234050263  | [CI-WebKit]   | 1452 | 1401 (-3.5%) |              | 1459 (+0.5%) | 1439 (-0.9%) |              |              |
| 52235827748  | [CI-Chromium] | 2091 |              | 2093 (+0.1%) |              |              | 2101 (+0.5%) | 2104 (+0.6%) |
| 52235827748  | [CI-WebKit]   | 1439 |              | 1441 (+0.1%) |              |              | 1448 (+0.6%) | 1453 (+1.0%) |
| 52237609815  | [CI-Chromium] | 2099 |              |              |              |              | 2103 (+0.2%) | 2102 (+0.1%) |
| 52237609815  | [CI-WebKit]   | 2182 |              |              |              |              | 2160 (-1.0%) | 2168 (-0.7%) |
| 52239029685  | [CI-Chromium] | 1377 |              |              |              |              | 1376 (-0.1%) |              |
| 52239029685  | [CI-WebKit]   | 2665 |              |              |              |              | 2713 (+1.8%) |              |

\* runs of the other session (branch `claude/x86-warmup2-ab-1798426247`). Runs: 3 of each threshold, 4 in 52237609815,
6 in 52239029685. In 52237609815 [CI-WebKit] each 10g256 run was 0.8-1.2% below the 50 of its own round (2198/2180,
2202/2180, 2168/2144, 2161/2135) while the whole run drifted down ~1.5%; in the other two runs 10g256 was above.

X86-MATRIX [CI-Node] (Node 24, 4 CPUs), same alternation, seconds (lower = better):

| run                  | python3 (Ubuntu) 50   | python3 other                     | steamcmd 50           | steamcmd other           |
| -------------------- | --------------------- | --------------------------------- | --------------------- | ------------------------ |
| 52212489806* (10x64) | 4.5 / 4.2 / 4.1       | 4.1 / 4.1 / 3.9                   | 3.4 / 3.4 / 3.3       | 3.4 / 3.3 / 3.3          |
| 52214953675* (10x64) | 4.5 / 4.0 / 4.2       | 3.9 / 4.0 / 3.9                   | 3.5 / 3.4 / 3.3       | 3.4 / 3.4 / 3.5          |
| 52234053747 (10g16)  | 5.4 / 5.5 / 5.4       | 4.8 / 4.8 / 4.8 (10: 4.8 x2, 4.9) | 5.3 / 5.2 / 5.1       | 5.1 / 5.1 / 5.2          |
| 52235830031 (10g256) | 5.8 / 5.5 / 5.4       | 4.8 / 4.9 / 4.8 (g1024: 5.1-4.9)  | 4.9 / 5.0 / 4.9       | 4.7 / 4.6 / 4.7          |
| 52237612334 (10g256) | 5.8 / 5.6 / 5.7 / 5.6 | 5.1 / 5.2 / 5.0 / 5.0             | 5.8 / 5.4 / 5.3 / 5.4 | 5.2 / 5.2 / 5.1 / 5.1    |
| 52239032286 (10g256) | 4.3 mean of 6         | 3.82 mean of 6 (3.8-3.9)          | 3.95 mean of 6        | 3.80 mean of 6 (3.7-3.9) |

Every row printed OK in every run (same checks as the matrix: output compared with the native run). steamcmd peak RSS
moved 506-665 MB between runs of the same threshold (noise).

**Decision: default `10g256`** (`core.mjs` `WARMUP`). Start-up: Ubuntu python3 -11..-13% and steamcmd -4..-6%
[CI-Node] in 3 paired runs, P -15..-18% and W -8..-19% wall mean [Node] (interpreted instructions -41% / -40%). 7zzs rating vs 50
in 3 paired runs: [CI-Chromium] +0.5 / +0.2 / -0.1%, [CI-WebKit] +0.6 / -1.0 / +1.8% (mean +0.2% / +0.5%), so not lower
beyond paired noise in either browser; plain 10 in the same kind of run: -2.9% / -3.5%. Not kept: `10x64` (7zzs
neutral, but P -3..-9% and W unchanged in Node; python3 -6% in CI), `10g16` / `10g64` (Chromium -3.8% / -1.7%: blocks of
the benchmark's outer loops count as "spread" and get small regions of their own). `HOT=50` / `X86_HOT=50` gives the old
behaviour.

**Proof.** run-insn 7665/7665 and its region hash unchanged (it runs with `hot: 1`: 36057 modules, 57409159 bytes,
f3ff3996...38a9). Rule off (`HOT=50 NOCHAIN=1 GUEST_PYTHONHASHSEED=0`, P, same directory): 203 modules, 4609066 bytes,
d6ff7ddc...6eff on both this head and #1054's head 151bd548. With the default: 254 modules, 5541955 bytes. The
52-program sweep: 52/52 same stdout and exit code as native with the new default (and with `HOT=10g16`). devfiles,
sweep-fds, region-cap, runaway, remote-node: OK.
