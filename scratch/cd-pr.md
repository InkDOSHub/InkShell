## CORES-DEFAULT: Linux gets the device's cores up to 4 by default

Owner decision 31/12: the gain on parallel work is too big to give up for the small single-task cost. The "Auto" cores mode with a Wine restart (CORES-AUTO-B) is dropped: it is not needed any more.

### What changes
- `app/memory-plan.js`: `DEF_CPUS` = the largest of 1/2/4 that is <= `navigator.hardwareConcurrency` (1 on a page without cross-origin isolation, as before).
- No saved choice: Linux starts with `DEF_CPUS`. **A saved choice in Settings is kept** (1, 2, 4...).
- Safety: a start that died (tab killed before the prompt) with the default many cores makes **only the next start** use 1 core; a second such death saves 1 core. The start mark now records the cores it used. A failed start with more cores still retries on 1 core and keeps 1 (unchanged).
- Settings note under Cores says the trade-off and the default.
- `?v=` bumped: app.js 607, memory-plan 3, start-safety 4, settings 6; SERVED.sha256 rewritten.
- New `tests/cores-default.mjs` (real engine; ends with `=== SUMMARY ===`) and `.github/workflows/cores-default.yml`; `tests/app-parts.mjs` gains a `cores` part (default, saved choice kept, one and two dead starts).

### Numbers (4-vCPU container shared with other agents, mem 1024 MB; noisy)
| | container-WebKit 1 CPU | container-WebKit 4 CPUs | container-Chromium 1 CPU | container-Chromium 4 CPUs |
|---|---|---|---|---|
| boot to prompt, ms (smaller = better) | 5152-7293 | 6842 | 2770 | 3857 |
| browser PSS peak, MB (smaller = better) | 989-1032 | 1218-1241 | 679 | 793 |
| guest MemAvailable, MB | 970-978 | 920-942 | 970 | 913 |
| BusyBox awk 1M, ms (smaller = better) | 8629-9500 | 11210-11530 | 13290 | 12960 |
| 7zz `b 1 -md18` Tot -mmt1 / -mmt4 (bigger = better) | 386-509 | 365 / 854 | 408 | 389 / 1160 |
| N x gzip at once, throughput vs 1 CPU | 1x | 1.9x | 1x | 2.1x |
| idle at the prompt, browser CPU (% of one host core) | 3.9% (10 min) | 3.6% (30 min) | - | 6.9% (5 min) |

**CI (gate run 52992287572, both jobs green, 4-vCPU runner, cleaner than the container):**

| | CI-WebKit 1 CPU | CI-WebKit 4 CPUs (default) | CI-Chromium 1 CPU | CI-Chromium 4 CPUs (default) |
|---|---|---|---|---|
| boot to prompt, ms (smaller = better) | 3789 | 3661 | 2449 | 3072 |
| browser PSS peak, MB (smaller = better) | 975 | 1310 | 638 | 769 |
| guest MemAvailable, MB | 969 | 915 | 968 | 917 |
| awk / gzip / sh loop, ms (smaller = better) | 4640 / 2009 / 2259 | 5169 / 2260 / 2490 (+11 / +12 / +10%) | 5669 / 2539 / 2419 | 6089 / 2740 / 2779 (+7 / +8 / +15%) |
| 7zz Tot -mmt1 / -mmtN (bigger = better) | 928 | 853 / 1451 (-mmt4) | 816 | 780 / 1553 (-mmt4) |
| N x gzip at once, throughput vs 1 CPU | 1x | 1.76x | 1x | 1.91x |
| idle at the prompt, browser CPU | 2.3% (2 min) | 2.7% (5 min) | 2.4% | 2.6% |

The CI-WebKit single-task cost (+10-12%) matches the owner's iPhone (-11..-15% rating).

Owner's iPhone (31/12, 7zz Tot): 1 CPU 1887; 4 CPUs 1608 (-mmt1) / 3299 (-mmt4).

Safety on WebKit: no page crash in any run; 30 min idle at 4 CPUs costs no more host CPU than 1 CPU (idle CPU threads do not spin); normal terminal commands answer. **Cost: memory**, about +210-320 MB browser PSS at 4 CPUs in WebKit (+114 MB Chromium), guest MemAvailable -36..-50 MB. On the iPhone the owner already ran 4 CPUs with 1024 MiB without a crash; a real-device check of a long session at the new default is still worth one run (`bench --par 4`, then normal use).

### Local runs before the PR
- `tests/app-parts.mjs`: 84/84 [container-WebKit], 84/84 [container-Chromium]; `tests/page-look.mjs` 7/7 [container-Chromium].
- RAM-BIG (desktop, 320 MB) failed on the first push: at 4 CPUs the guest sees 276 MB total. Every CPU past the first takes ~15 MB of guest RAM (kwemu state, per-CPU memory). `tests/mem-ceiling.mjs` now lowers the wanted total by 15 MB per extra CPU; green after that. This is a real ~45 MB guest RAM cost at 4 CPUs (MemAvailable -50 MB in the table).
- `tests/cores-default.mjs`: RESULT OK [container-WebKit] and [container-Chromium] (first WebKit run caught a test bug: right at the prompt the other CPUs are not up yet; the test now waits for them).

### Owner's call
- Whether 4 stays the cap (data supports 4; WebKit memory +~0.3 GB is the price).

Single-task cost cause: separate item SMP-COST.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
