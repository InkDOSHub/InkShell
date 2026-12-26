# X86-POC: compatibility ladder for x86 programs (target: steamcmd)

Owner: W11. Area: `x86jit/` (MIT). Owner priority (26/12): proof of concept before speed. Plan and matrix follow in
this brief once the reading and the test matrix are done; the speed baseline below is kept so it is not lost.

## Speed baseline (X86-50, 26/12, measurement only, no engine change)

Local Node 24 on an x86_64 host with 4 cores. Runs vary by about 15%; comparisons used interleaved pairs.
Percent of native: bigger is better.

| workload | native | same program built to wasm, in Node | x86jit (flat) |
|---|---|---|---|
| `7zzs b 1 -mmt1 -md18` (rating) | 5857 | 3968 = 68% (catalog `7zz.wasm`, 24.08) | 1283 = 22% (CI x86-m3 51936307780: 19.5%) |
| zstd 1.5.7 `-3` compress, 71 MB tar (static, gcc -O2) | 0.30–0.38 s | 0.41–0.46 s = 75–85% | 18.56 s = 1.6% |
| zstd `-t` decompress, same file | 0.069 s | 0.106–0.112 s = 63% | 5.79 s = 1.2% |

The wasm build is the practical ceiling: about 60–85% of native. "50% of native" is about 70–80% of that ceiling.

Where the time goes:
- `7zzs b` (V8 CPU profile): 88% in JIT code, 7.5% in the JS region dispatcher loop, 1.4% at the JS-to-wasm
  boundary, about 1% compile, 0.6% GC. 34.6 G instructions at about 1290 MIPS, 10.9 instructions per block,
  22.3 M region entries, almost all of them switches between regions. 22% of instructions touch memory;
  flag materialization is 0.6% of instructions; call/ret 0.4%; div and SSE about 0.
- zstd: 87% in the JS interpreter. Its hot blocks start with `bsr`, which the JIT does not compile (`bsf` it does);
  also missing from the JIT: `cqo`/`cdq`, `punpckl*`, `pshufd`, `pshuflw`, `movd`.

Ranked levers (not started: owner priority is compatibility):
1. JIT coverage for `bsr`, `cqo`/`cdq`, `punpckl*`, `pshufd`/`pshuflw`, `movd`: estimated 5–15x on zstd, none on 7-Zip.
2. Cheaper flat bounds check per memory access: removing it (unsafe, upper bound only) gave +5 to +24%,
   about +15% on average, on `7zzs b`. A safe cheaper form is still to be found.
3. Region-to-region calls without the JS loop: about 9% of the profile. Raising MERGE does not help (the 256-block
   cap is hit); MAXM=1024 crashed V8 (out of memory in its compiler zone).
4. Fall straight into the next block instead of the in-region `br_table` (3.19 G hops): estimated +5–15%, unmeasured.
5. Lazy-flag bookkeeping (at most about 5%) and compile time (1–2%).

Realistic outcome of 2–4: 7-Zip from 22% to 30–35% of native. A steady 50% would need a deeper redesign.
