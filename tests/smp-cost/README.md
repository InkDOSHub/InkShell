# SMP-COST: why one program is slower, and the page bigger, with more guest CPUs (measuring only)

Machines (`tests/smp-cost.mjs`; S1 needs `git apply tests/smp-cost/ukarg.patch`, a test-only `?ukarg=nr_cpus=1`):
P1 = 1 CPU on the page (UP kernel), W1/W1b = 1 CPU in a Worker (UP kernel, A/A pair), S1 = the SMP kernel on 1 CPU,
W2/W4 = 2/4 CPUs. [container-WebKit], 6 rotating rounds, medians, ms (smaller = better):

| | awk | gzip -6 | sh loop |
|---|---|---|---|
| P1 | 4732 | 2328 | 2675 |
| W1 | 4654 | 2452 | 2619 |
| W1b (A/A) | 5270 (+13%) | 2875 (+17%) | 2955 (+13%) |
| S1 (SMP kernel, 1 CPU) | 5917 (+27%) | 4200 (+71%) | 4142 (+58%) |
| W2 | 5792 | 3983 | 3997 |
| W4 | 6197 | 3887 | 4080 |

So the single-task cost is the SMP build itself (S1 = W2 = W4), not the extra CPUs, not Worker vs page (P1 = W1), not idle
threads (host CPU idle 0.06-0.08 core in every machine; 30 min idle at 4 CPUs 3.6% vs 3.9% at 1 CPU, PR #1083), not
placement (the awk ran on CPU 1-3, not the interrupt CPU 0; ticks 8/s per idle CPU).
Lead (measured in a microbenchmark, not yet in the engine): `jsc-atomics-bench.mjs` shows any wasm atomic op costs ~5.6 ns
in JavaScriptCore (atomic.load too; V8: free), while shared memory alone costs nothing. The SMP build's JIT polls the
interrupt word with `i32.atomic.load` at every compiled back edge and member entry (upstream src/emu/jitcore.zig
`irqWord`, `e.shared`), where the UP build uses a plain load; upstream already made the code-epoch poll a plain load for
this reason (src/a64/tier.zig `epochNow`). Not yet measured: the share of this poll in the +27..71%.

Memory (`tests/smp-mem.mjs`, smaps of every browser process): the browser PSS is dominated by JavaScriptCore heap garbage
("anon", 360-614 MB between boots of the same machine), so per-machine differences of 0.3 GB are within that noise;
compiled code ("jit") is 17-36 MB in every machine (+~6 MB per extra CPU after work); the guest RAM mapping grows with
CPUs (55-70 MB touched at 1 CPU, 103-119 MB at 4). Guest MemTotal: 997 (W1), 994 (S1), 985 (W2), 967 (W4) MB:
~10-15 MB per extra CPU, upstream's design (kwemu's 9 MiB state per CPU from memblock, smp.md, plus per-CPU memory).
