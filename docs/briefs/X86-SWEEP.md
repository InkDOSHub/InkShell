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
- Speed: python3 start-up is ~6 s in JIT mode [Node]; the new ops run in the interpreter (they are rare in hot loops in
  the programs above).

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
