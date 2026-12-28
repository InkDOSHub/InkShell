# X86-WEBKIT-MEM: why one x86run process cost ~0.6 GB in WebKit, and the fix

Finding that opened the item (X86-WINE-PAGE step 4, PR #1062): in [container-WebKit 26.6] each live x86run process
(flat mode, a small program holding 20 MB) added ~591 MB to the browser's RSS, ~1,100 MB in `X86_MEM=wine` mode, while
[container-Chromium] added ~34 MB. A bare 4 GB wasm memory with 20 MB touched cost only ~20-40 MB in the same WebKit.
Safari's tab limit on iPhone/iPad is about 2 GB, so this matters for every x86 program there.

## Cause (measured)

**JavaScriptCore counts a Worker's wasm memory as live heap and lets JS garbage grow to about that size before it
collects; that garbage stays resident.** x86jit makes garbage (BigInts) in its interpreter, compiler and dispatcher,
and each x86run Worker owns a 256 MB machine (4 GB in Wine mode), so each Worker kept ~256-530 MB of garbage.

Tools: `x86jit/tests/worker-mem.mjs` (K Workers in one cross-origin isolated page, each building one scenario of
`worker-mem-w.mjs`, browser RSS/PSS per process kind from /proc) and `x86jit/tests/x86run-mem.mjs` (the real page:
K live `x86run memhold-x86 20 600`, program `x86jit/tests/memhold-x86.c`). All RSS below = whole browser tree, MB
added per Worker or process, lower = better; network/GPU processes moved by 0-1 MB in every row (all in the web process).

Worker probe, [container-WebKit 26.6] (Chromium for contrast where measured; taken on main b103b0ce, before #1048-#1051
were merged; the before/after numbers further down are on main 5316f835):

| scenario (one Worker holds...)                                                 | WebKit                   | Chromium 159 |
| ------------------------------------------------------------------------------ | ------------------------ | ------------ |
| nothing                                                                        | 2.4                      | 3.4          |
| x86jit imported                                                                | 6.1                      | 4.7          |
| + its machine (256 MB memory, untouched)                                       | 7.1                      | -            |
| + 20 MB of the window touched                                                  | 27                       | 27           |
| bare 256 MB wasm memory, 20 MB touched (non-shared or shared)                  | 22.5 / 22.4              | 23.6         |
| 200 tiny modules + instances on an imported memory / each with its own memory  | 26.8 / 26.7              | 26.8         |
| 1,000 copies of one region: Modules only / Instances of one Module only        | +8 / +5 over the machine | -            |
| 1,000 regions through `compileRegion` (JS compiler + Module + Instance)        | +209 over the machine    | +11          |
| 10 M 64-bit BigInt ops, no buffer in the Worker                                | 10                       | 9            |
| the same with a 256 MB wasm memory alive (or a 256 MB ArrayBuffer, or shared)  | **273**                  | -            |
| the same with a 64 MB wasm memory                                              | 74                       | -            |
| the same, 40 M ops (256 MB memory)                                             | 272 (capped)             | -            |
| the same, memory made by the page and posted (shared)                          | 536                      | -            |
| `memhold-x86 20` run (main before the fix: musl memset/memcpy = rep stos/movs) | **433**                  | -            |

So: modules, instances, tables and memory reservations are cheap in both engines; what costs is JS garbage, and in
JSC the garbage allowed scales with the wasm memory alive in the same Worker (none without it, ~1x the memory with
it). That also explains the Wine-mode number (4 GB memory: ~1.1 GB per process). Not from the GPU or network
process. JSC options (BBQ/OMG tiers) are not settable from a page and were not needed to explain the numbers.

## Fix (two parts, the program's results unchanged)

1. **Bulk rep stos / rep movs** (`cpu/interp.mjs` `repBulk`): musl's memset/memcpy are `rep stosq`/`rep movsq`,
   which the interpreter ran as one BigInt step per element (~5 BigInts each: a 20 MB memset made ~400 MB of
   garbage). Now one `fill`/`copyWithin` per instruction. Same results as the loop: forward only (std is not
   decoded), rcx/rsi/rdi/icount as after the last element; falls back to the loop when a range leaves the window (the
   loop faults at the same element) or when movs overlaps forward (dst inside (src, src+n): the loop repeats a
   pattern). Proof: `tests/rep-bulk.mjs` (5,000 random cases, every width, rep/repne, counts 0..5000 and huge,
   overlap both ways, window end: registers, rip, icount, error and bytes equal to the loop; two deliberate bugs were
   caught) and 13 new native-checked cases in `tests/gen-insn.mjs` (overlapping movs, longer stos):
   `run-insn` native = interpreter = JIT. No compiled code changes: the region compiler is untouched, and `tests/region-hash.mjs run-node.mjs 7zzs i`
   gives the same 42 modules, 422,071 bytes, sha256 57353a01... before and after. NOREPBULK=1 in Node turns it off.
2. **GC nudge under JavaScriptCore** (`core.mjs` `gcNudge`): every 50 ms of the driver loop (checked each 1,024
   iterations) an untouched 32 MB ArrayBuffer is allocated and dropped. It counts toward JSC's allocation budget, so
   JSC collects long before the garbage reaches the memory's size; untouched, it costs no resident memory. **Off by
   default** (owner 28/12: an optimization not yet measured on every program stays off; python3 in WebKit is not
   measured yet, so the default is reconsidered after that measure). V8 does not need it and paid for it (below).
   `X86_GC_NUDGE=50` in an x86run program's environment turns it on, `NUDGE=50` for run-node.

Not done (not needed by the numbers, or no gain measured): fewer/larger modules, a shared table, reusing instances,
shared or differently declared memory (shared memory gave the same 273 MB; a page-made memory doubled it).

## After (measured)

Real page, `x86run memhold-x86 20 600` x6 live, `?mem=3072` (MB per process, lower = better):

| browser                  | before (main 5316f835) | after                 |
| ------------------------ | ---------------------- | --------------------- |
| [container-WebKit 26.6]  | 565 (946 -> 4,338)     | **34** (963 -> 1,167) |
| [container-Chromium 159] | 31                     | 30                    |

7-Zip `7zzs b 1 -mmt1 -md18` in one probe Worker (`worker-mem.mjs jit`, PROG=7zzs): RSS the Worker adds after the run
(lower = better) and 7-Zip's total rating (MIPS, higher = better), 5 paired rounds, before/after alternating, final code.
The container is shared with other jobs, so single ratings swing by +-10%; compare the means.

| browser                  | RSS before -> after, MB    | rating before (mean) | rating after (mean)                      |
| ------------------------ | -------------------------- | -------------------- | ---------------------------------------- |
| [container-WebKit 26.6]  | 346-353 -> **107-191**     | 1,797                | 1,792 (-0.3%)                            |
| [container-Chromium 159] | 52-95 -> 52-96 (nudge off) | 1,553                | 1,483 (pairs -134, -119, -141, +22, +22) |

Chromium has the nudge off, so only `repBulk` differs there. The pairs always ran "before" first; 4 more pairs ran
"before" first again (-190, -208, -59, -48) and then 4 with "after" first (+115, +224, +354, -114): the first run of a
pair is favoured, so the per-pair sign is mostly order. Over the 17 Chromium pairs there is no regression beyond that.
Node (V8, `run-node 7zzs b 1 -mmt1 -md18`, 4 rounds, main bfac26d1 / this branch with NOREPBULK=1 / this branch):
mean rating 1,552 / 1,622 / 1,650 (higher = better). CI, X86-M3 at this PR's first head f024e683 against main bfac26d1
(one run each, different runners): x86run rating [CI-WebKit] 2,193 -> 2,974, [CI-Chromium] 2,079 -> 1,894; main's own
runs swing more than that (1,362-2,079 on Chromium at 5316f835 and bfac26d1).
Choosing the period (WebKit, same code, 6 paired rounds: nudge off / 20 ms / 50 ms): RSS 348 / 96-165 / 104-113 MB,
rating mean 1,781 / 1,730 / 1,789. 50 ms keeps the memory gain with no measured cost; 20 ms looked ~3% slower.
Before the JSC-only default, the nudge was on everywhere: Chromium rating -6% and RSS +38 MB, which is why V8 has it off.

python3 start (`run-node /usr/bin/python3 -c 'print(1)'`, [Node 22] = V8, nudge off, 10 paired rounds, lower = better):
median 3,960 ms before, 3,906 ms after (pair median -32 ms): no change beyond noise. WebKit python3 was not measured
(it needs the x86 sysroot's files; the probe Worker has none).

## Device check (owner, later; not run)

In InkShell's terminal on the iPad/iPhone (Safari), after this is on the page:

```
wget -qO /tmp/mh https://inkterminal.github.io/InkShell/x86jit/tests/bin/memhold-x86 && chmod +x /tmp/mh && for i in 1 2 3 4 5 6 7 8 9 10 11 12; do X86_GC_NUDGE=50 x86run /tmp/mh 20 600 > /tmp/mh$i.txt 2>&1 & sleep 4; done; sleep 5; echo READY=$(cat /tmp/mh*.txt | grep -c ready)
```

`READY=12` with the tab alive = 12 x86 processes fit (before the fix that was ~7 GB in container WebKit). Repeat without
`X86_GC_NUDGE=50` (the default, off) to see the nudge's share. Safari gives a page no memory number, so the count is the
measure. `pkill -f /tmp/mh` ends them.

## Left

- The JS garbage itself: the interpreter and the region compiler still make BigInts (1,000 compiles ~ 200 MB of
  garbage); the nudge bounds what stays, a garbage-free hot path would remove the cause (bigger change).
- Wine mode (`X86_MEM=wine`, PR #1062, not on main) gets both parts through `core.mjs`/`interp.mjs` once merged; its
  per-process number was not re-measured here.
- iOS Safari is not measured (no device run); WPE's JSC is the same engine, not the same memory limits.

## python3 in WebKit (nudge off vs 50)

Item X86-NUDGE-PY (owner 28/12: measure python3 in WebKit before the default is reconsidered; the default stays off).
Tool: `x86jit/tests/x86run-py-nudge.mjs` in the real page (one page session per browser, `?mem=3072`), with the
sysroot of `x86jit/tests/py-sysroot.mjs`: Alpine v3.24 x86_64 musl, libgcc, libstdc++, gcompat (x86setup's packages)
plus python3 3.14.11 and its libraries, fetched at test time, unpacked in the guest at `/tmp/x86root`, run as
`X86_ROOT=/tmp/x86root x86run /tmp/x86root/usr/bin/python3 ...`. Workloads: a) `-c 'print(1)'`, b) `nudge-cpu.py
300000` (pure-Python loop, little garbage), c) `nudge-gc.py 6` (builds and drops 20,000-entry dicts, lists, strings).
Each round runs every workload nudge off and `X86_GC_NUDGE=50`, back to back, the order alternating (off first in even
rounds, on first in odd ones); one warm-up per workload and mode is not counted. Two sessions of 8 rounds per browser
(at #1067 heads c53fa907 and 1b37bb4a, same nudge code; the first shared the container with another WebKit job, the
second ran on a quiet container): 16 pairs per workload. Outputs equal off vs on in all 192 runs.
Memory = web process RSS from /proc, sampled every 200 ms: peak while python runs minus the RSS just before it.
Time = page wall time (typing the line to its end marker).

| workload | browser                  | peak RSS added, MB, off -> on (medians of the 2 sessions; lower = better) | wall time median off -> on, ms (lower = better) | on - off per pair, median (pairs with on slower)                     |
| -------- | ------------------------ | ------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------- |
| start    | [container-WebKit 26.6]  | 706 -> 380 / 694 -> 366 (**-46%**)                                        | 4,290 -> 4,223                                  | -0.9% (6 of 16)                                                      |
| cpu      | [container-WebKit 26.6]  | 841 -> 570 / 826 -> 568 (**-31%**)                                        | 20,539 -> 20,862                                | **+4.7%** (12 of 16; off-first +4.7%, on-first +4.5%)                |
| gc       | [container-WebKit 26.6]  | 863 -> 612 / 852 -> 618 (**-28%**)                                        | 22,403 -> 23,037                                | +1.9% (11 of 16; off-first +8.7%, on-first -0.5%; one on run 44.7 s) |
| start    | [container-Chromium 159] | 68 -> 60 / 64 -> 66                                                       | 3,361 -> 3,348                                  | -1.4% (7 of 16)                                                      |
| cpu      | [container-Chromium 159] | 69 -> 68 / 70 -> 68                                                       | 15,378 -> 14,858                                | -2.4% (7 of 16)                                                      |
| gc       | [container-Chromium 159] | 81 -> 87 / 86 -> 87                                                       | 15,032 -> 16,096                                | +2.3% (11 of 16; off-first -6.9%, on-first +6.2%)                    |

Read: in WebKit the nudge cuts the peak memory of one python3 by 240-330 MB in every one of the 48 pairs. It costs
time on the pure-Python loop: about +5%, in both orders (so not an order effect). On the garbage-heavy script the
median is +2% but the spread is wide and the sign follows the order. Start-up: no change. In Chromium (V8, the nudge
is not needed there) nothing moves beyond the order effect. The RSS left after each run once it holds still is the
same off and on (WebKit ~60-95 MB, Chromium ~5-20 MB, medians).

Odd: in WebKit the page's RSS grows by that ~60-95 MB after every python3 run, nudge or not (web process 0.9-1.3 GB
before the first counted run, 4.0-4.9 GB before the last of 54 in one session); the drops of ~100-250 MB seen now and
then do not undo it.
Not from the nudge; not studied here.

So, for the owner's decision: memory clearly better in WebKit; a CPU-bound python3 pays ~5% time with the nudge at
50 ms. Not measured: other periods (100 ms might cost less), iPhone/iPad.
