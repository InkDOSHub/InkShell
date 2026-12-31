Do not merge without the owner's explicit approval for this PR.

## X86-WEBKIT-GROWTH: why WebKit grows after each x86run python3 run

Test and docs only: `x86jit/tests/x86run-grow.mjs` (probe, ends with `=== SUMMARY ===`) and `docs/briefs/X86-WEBKIT-GROWTH.md`. No served file changed, no `?v=` bump.

### Answer (owner's 4 causes) [container-WebKit 26.6], `?mem=3072`, web process MB, lower = better
| Cause | Answer | Evidence |
|---|---|---|
| 1. held by Workers / page | no | x86-worker.js: 0 alive after every run; inkwasi spares constant (2); the x86 Worker heap ends with `shutdown` in the JSC log |
| 2. freed late | **yes** | sawtooth: +50-57 MB a run, falls back to 650-740 MB at the main thread's timed full collections (about 1/min, late or skipped while runs go on) |
| 3. real leak | no | 60 runs: lows 653-738 MB all along; end 903 vs start 944 |
| 4. shared counted twice | not in Rss/Pss | Shared constant 151 MB, Pss = Rss - 95 all along. But JSC's main heap counts ~2x the guest RAM as live (M 6.7 GB at mem=3072, 2.5 GB at mem=1024): its allocation budget (~8.7 GB) never triggers a collection |

| Case | Runs | Rss | Per run while not collected |
|---|---|---|---|
| WebKit python3, nudge off | 30 | 679 -> 2,394, idle 30 s: 733 | 56.6 |
| WebKit python3, X86_GC_NUDGE=50 | 30 | 657 -> 1,430 -> 691 (run 17) -> 1,366 | ~50 |
| WebKit python3, nudge off | 60 | drops at runs 2, 11, 19, 27, 35, 55; max 1,696 | 50-57 |
| WebKit x86run hello / fork-x86 -t 10 | 30 / 20 | +27 / +69 | -0.1 / 2.6 |
| Chromium python3 [container-Chromium] | 30 | 739 -> 679, drops at runs 3, 6, 24 | 15-17 |

Outputs right in every run. The nudge acts on the Worker heap only (its 542 MB budget = 2 x its 271 MB Wasm memory: the run's peak), not on the main-thread growth.

Not the cause (same growth): `JSC_useOMGJIT=0`, `JSC_useBBQJIT=0 JSC_useOMGJIT=0`, `JSC_useWasmFastMemory=0`; `Malloc=1` grew more.

Fix tried and dropped: reply frames as views of the SDK's chunks: only 65 KB of 429 MB of frames fit in one chunk, no gain. No exact fix in InkShell's own code (JSC's budget, SDK's accounting); options with their costs in the brief.

wine-page part 1 (956 -> 3,427 MB before Wine): most likely the test's own base64 copy of the 262 MB Wine sysroot (here a 13.5 MB copy alone: WebKit +311 MB, Chromium +171 MB); not run here.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
