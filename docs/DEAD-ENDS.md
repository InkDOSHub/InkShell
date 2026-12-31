# Dead ends

Tried or ruled out. Read before a new hypothesis; reopen only when the last column is met.

| hypothesis | test (PR/run) | number and place | date | reopen only if |
|---|---|---|---|---|
| A GC nudge of 50 in the x86 Worker is a free memory gain for python3 (X86-NUDGE-PY) | #1070, 16 pairs per workload | [container-WebKit] peak RSS added ~700->370 MB start, ~835->570 cpu, ~858->615 gc-heavy, but cpu loop +4.7% slower; [container-Chromium] no change | 28/12 | a setting with no cpu-loop cost (owner: stays off) |
| Waiting on the fd for parked stub calls + one SDK idle timer makes Wine hello-page reliable in WebKit (X86-WINE-GARBAGE2) | #1079; X86-M3 52811382697 | [container-WebKit] printed 6/8, page answering 5/8, vs 5/5 on #1078's head; page timers ~55k->6.6k per 10 s; 7zzs b -mmt2 1335->1617 (bigger = better) | 30/12 | per-Worker garbage is measured and cut (the next lead); the timer and poll cuts may be reused |
| The extra RAM and the single-task cost of multi-core have one shared cause (SMP-COST) | `claude/smp-cost-1798739708`, `tests/smp-cost/README.md` | not one cause. Single task is the SMP build: SMP kernel on 1 CPU +27% awk, +71% gzip, +58% sh loop vs UP kernel [container-WebKit, A/A gap up to 17%], same as 2 and 4 CPUs. RAM: browser PSS is mostly JSC garbage (noise above the CPU effect); guest -10..15 MB per extra CPU by design | 31/12 | the share of the JIT's `i32.atomic.load` back-edge poll (~5.6 ns per wasm atomic in JavaScriptCore, microbenchmark) is measured in the engine |
| Extra CPUs, Worker vs page, idle threads or CPU placement cause the single-task cost | same | 1 CPU in a Worker = 1 CPU on the page; idle host CPU 0.06-0.08 core in every setup [container-WebKit] | 31/12 | new data |
| Auto cores mode with a Wine restart (CORES-AUTO-B) | #1083 | dropped: up to 4 cores by default instead; [CI-WebKit] parallel 1.76x, single task +10-12% time | 31/12 | the owner drops the multi-core default |
| Current DXVK can run on kwvk (PROTON-AUDIT) | #1026, `docs/PROTON-AUDIT.md` section 3 (code read) | wants Vulkan 1.3 + 51 features; kwvk reports 1.2, 20 of 51 found on: not viable as is | 27/12 | the missing features exist on WebGPU in Safari (older DXVK versions not yet compared) |
| VKD3D-Proton (DX12) can run on kwvk | #1026, same section | needs more than DXVK (bindless, descriptor heaps, bufferDeviceAddress): not viable | 27/12 | WebGPU bindless in Safari |
| The page's i386 crash (hello32) comes from Alpine/musl or the Wine / FEX versions | #1081, run 52944262225, `docs/history/x86-wine-fex-ci.md` | same Alpine edge packages print hello32 on real arm64 and under qemu-aarch64 [CI arm64] | 31/12 | new data |
| Reuse a fork child's Worker after scrubbing its window (X86-FORK-2) | #963 (closed) | us/fork, smaller = better: Chromium 3449->3300, WebKit 3200->4349 [CI] | 26/12 | new data |
| Wine's kernel pieces re-implemented in Node (X86-WINE-PROC) | #1056 (parked) | ~1,200 JS lines; idle process 14 MB, fork 52-78 ms vs 0.84 native [Node] | 28/12 | not for the product; reference only |
| BusyBox as `/bin/sh` instead of dash (SH-CHOICE) | #674 (closed) | realbench ms, smaller = better: BusyBox 5000-5120, dash 6100-6550; 100k shell loop 2.58 s vs 0.07 s [iPad, iPhone] | 18/12 | new data from the owner's devices |
| zstd swap, or a lower `min_free_kbytes` | #646 (SWAP-RESERVE) | lower reserve: 27-39 MB more RAM, swap read ~20% slower; zstd compresses 3-5x slower on 1 CPU | 16/12 | new data |
| A longer /data journal commit (5 or 15 s) | branch `claude/data-writes` | same MB and time for 100 MB; ~27 MB/h of small writes: kept 1 s [CI-WebKit] | 16/12 | new data |
| Port each game to WebAssembly (GAME-WASM) | owner decision | large work per game; make the engine faster instead | 21/12 | the owner asks |
| PREWARM, HASH-FAST, RUBY-FAST | `docs/history/` | no gain | 14/12 | new data |
