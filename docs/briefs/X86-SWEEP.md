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
- Speed: python3 start-up is ~6 s in JIT mode [Node]; the new ops run in the interpreter (they are rare in hot loops in
  the programs above).
