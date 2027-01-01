# SMP-COST2: where the rest of the SMP single-task cost is (static evidence, no patch)

Question: after patch 0012 (plain interrupt poll), which of (a) JIT atomics, (b) the kernel's CONFIG_SMP atomics,
(c) shared memory / other holds most of S1 - W1? Decision: a patch 0013, or "cost accepted". Limit: 1 build + 1 CI run (none used).

Start point ([CI-WebKit] smp-irq run 53063124930, 6 rounds, A/A 2.5%, ms, smaller = better):

| | awk | gzip -6 | sh loop |
|---|---|---|---|
| W1 (UP kernel, 1 CPU) | 3002 | 1442 | 1522 |
| S1o (SMP kernel, 1 CPU, main) | 3595 (+19.7%) | 1708 (+18.4%) | 1819 (+19.5%) |
| S1 (+ 0012) | 3557 (+18.5%) | 1682 (+16.7%) | 1744 (+14.6%) |
| 0012 saved | 38 | 26 | 75 |
| left (S1 - W1) | 555 | 240 | 222 |

`count-atomics.mjs` on the bundle baac28d2 (UP kernel and the SMP kernel rebuilt from its kwpatch):

- UP: 0 wasm atomic instructions. SMP: 14,794 in 4,268 functions (ticket spinlocks `i32.atomic.rmw16.add_u` 3,103,
  `i32.atomic.load` 3,111, refcount/bitops RMWs). kwemu + the user-mode loop: 83 in 6 functions, all in exclusives, LSE,
  barriers (decode.exec 39, lse.compareSwap 12, excl.* 21) and user_mode_loop 11 (kw_run is inlined there in SMP).
- The slice path per kernel entry (user_mode_loop 11, exit_to_user_mode_loop 2, update_process_times 25 per tick,
  run_timer_softirq 12) is tens of atomics = well under 1 us per entry. KW_SLICE is 200,000 instructions and the
  timer 100/s, so (b) is a few ms/s at most: <= ~1% of awk's 555 ms left (it would need ~100 M atomics in 3.5 s).
- JIT, source (upstream 8c60aa6 + 0001-0012): atomics are emitted only in a64/jit/atomic.zig for guest LDAR/STLR/LDXR/
  STXR/LD<op>/CAS/DMB (c.smp) and, before 0012, the interrupt poll. The code-epoch poll (emit.zig `poll`, multi_cpu
  only) is 3 plain loads. The three workloads are single-threaded BusyBox (awk BEGIN loop, ash builtin loop, gzip):
  musl takes no lock and runs no barrier in them. From 0012's own saving (~5.3 ns per poll), polls are ~14 M (sh),
  7 M (awk), 5 M (gzip); 3 plain loads each is <= ~14 ms, <= 6% of what is left. So (a) is not it either.
- [CI-Chromium] (V8: atomic loads free) still shows 4 CPUs vs 1 at +7.4% awk, +7.9% gzip, +14.9% sh loop
  (cores-default run 52992287572, 1 round): most of the cost is not atomics.

Verdict: no single atomic site dominates and no safe plain-load patch is left; the rest is non-atomic (c/other), not
visible in static counts. Not tried: logging the host JIT stats (compiled, compileMs, bytes; web.mjs `compile`, whose
speed also sets the KW_JIT_COST mode) per machine S1 vs W1, the cheapest next look if this is ever reopened.
