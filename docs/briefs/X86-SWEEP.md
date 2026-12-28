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
- SSE4.2 string ops (pcmpXstrX), AES-NI, PCLMUL, SHA, AVX: not implemented; CPUID does not offer them.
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
  arch_prctl changes it, and a syscall ends the region; threads swap q in place). `lea` with a segment stays in the
  interpreter.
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
