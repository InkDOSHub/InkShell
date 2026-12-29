# Spawn in WebKit, JIT2 edges+seats: state at the freeze (29/12)

Scripts: tests/jit-split/spawn/ (spawn-bench.mjs = page harness, run1.sh, agg2.py = ms + per-round spread, cli2.sh + diff.py = Node counts). Scratch copy of the page with the trial kernel: a scratch copy of the page (not kept; rebuild as in run1.sh). Trial kernels: the jit-build run 51325948069 artifacts unkernel-trial and unkernel-trialstats (expire 2027-01-06) (sha256 match jit2-seats.yml). Raw logs: tests/jit-split/spawn/logs/*.log (one 'SB round variant cmd k microseconds' line per measure). Node runs: not kept (rerun cli2.sh)

## Results ([container-WebKit] = Playwright WebKit, jittail=0; E = 1000 x busybox true)

### wk2
```
E   jittail=0                                all n= 48 median    1297 ms  +0.0% | per-round medians: n=12 min    1157 med    1273 max    1426 sd    87
E   jittail=0&kwemu=seats=12                 all n= 48 median    1267 ms  -2.3% | per-round medians: n=12 min    1162 med    1299 max    1388 sd    78
E   jittail=0&kwemu=seats=16                 all n= 48 median    1284 ms  -1.0% | per-round medians: n=12 min    1133 med    1284 max    1505 sd    98
E   jittail=0&kwemu=edges=1.seats=12         all n= 48 median    1288 ms  -0.7% | per-round medians: n=12 min    1114 med    1279 max    1366 sd    81
```

### wk3
```
E   jittail=0                                all n= 30 median    1186 ms  +0.0% | per-round medians: n=10 min    1092 med    1197 max    1431 sd   122
E   jittail=0&kwemu=seats=12                 all n= 30 median    1313 ms +10.7% | per-round medians: n=10 min    1147 med    1328 max    1398 sd    87
E   jittail=0&kwemu=edges=1.seats=12         all n= 30 median    1281 ms  +8.0% | per-round medians: n=10 min    1121 med    1284 max    1442 sd   117
L   jittail=0                                all n= 30 median   12662 ms  +0.0% | per-round medians: n=10 min   11744 med   12591 max   14065 sd   646
L   jittail=0&kwemu=seats=12                 all n= 30 median    8939 ms -29.4% | per-round medians: n=10 min    8264 med    8660 max    9960 sd   551
L   jittail=0&kwemu=edges=1.seats=12         all n= 30 median    6993 ms -44.8% | per-round medians: n=10 min    6572 med    6813 max    8338 sd   521
```

### wk4-noomg
```
E   jittail=0                                all n= 30 median    2061 ms  +0.0% | per-round medians: n=10 min    1960 med    2059 max    2203 sd    72
E   jittail=0&kwemu=seats=12                 all n= 30 median    2089 ms  +1.4% | per-round medians: n=10 min    1999 med    2122 max    2164 sd    63
L   jittail=0                                all n= 30 median   35619 ms  +0.0% | per-round medians: n=10 min   30951 med   34865 max   37477 sd  2145
L   jittail=0&kwemu=seats=12                 all n= 30 median   27243 ms -23.5% | per-round medians: n=10 min   24665 med   26992 max   29860 sd  1607
```

### wk5-pause
```
E   jittail=0                                all n= 17 median    1191 ms  +0.0% | per-round medians: n= 9 min    1127 med    1197 max    1323 sd    79
E   jittail=0&kwemu=seats=12                 all n= 16 median    1295 ms  +8.7% | per-round medians: n= 8 min    1120 med    1311 max    1422 sd   111
E2  jittail=0                                all n= 17 median    1208 ms  +0.0% | per-round medians: n= 9 min    1144 med    1180 max    1304 sd    62
E2  jittail=0&kwemu=seats=12                 all n= 16 median    1269 ms  +5.0% | per-round medians: n= 8 min    1112 med    1314 max    1365 sd   102
L   jittail=0                                all n= 17 median   14256 ms  +0.0% | per-round medians: n= 9 min   12910 med   14205 max   15022 sd   685
L   jittail=0&kwemu=seats=12                 all n= 16 median   10529 ms -26.1% | per-round medians: n= 8 min   10082 med   10651 max   11175 sd   334
```

- wk2: fresh boot, spawn alone, OMG on, 12 rounds: no slowdown.
- wk3: spawn after a 100k busybox sh loop, OMG on, 10 rounds: seats=12 +10.7%, edges+seats +8.0% (round sd 90-120 ms, about 2-2.5 SE).
- wk4-noomg: as wk3 with JSC_useOMGJIT=false, base vs seats=12: +1.4%.
- wk5-pause: loop, then 15 s pause, then E and E2. Variants base and seats=12 (not edges+seats). The run was still going at the freeze; its log may be incomplete.
- [Node] counting kernel (V8 CLI), loop + 200 vs + 1200 spawns, 3 repeats: per spawn the engine work is the same in all variants: 172.6k instructions, ~550 decodes, ~753 revalidations, compiles <0.02, no evictions or frees. Live modules after the loop (whole run): base 138-150, seats12 162-168, edges+seats 139-149. KiB: 1522-1725 / 1869-2001 / 1284-1502.
- Not proven yet: whether this is JSC alone or whether the modules JIT2 builds play a part (owner requirement 3).

## Next steps (owner's 4 requirements, 29/12)
1. ms + spread per variant with OMG on and off, both "fresh boot spawn alone" and "after the loop": still missing are fresh boot with OMG off (base vs edges+seats, 8 rounds, K=4) and the loop with OMG off for edges+seats.
2. Pause test with base vs edges+seats, order alternating (the harness reverses the order every round): VARS='jit2@jittail=0,jit2@jittail=0&kwemu=edges=1.seats=12' CMDS='L=...;;S=sleep 15;;E=...;;E2=...', 10 rounds, K=2.
3. Control on module size and count: [Node] counts after the loop for seats=16/12/8/4 and edges with 16; then [container-WebKit] spawn after the loop for base vs seats=4 (many small modules) vs edges+seats. Does spawn follow module count or bytes, or the variant? Also paired per-round ratios. Then write proven vs likely.
4. If the slowdown stays: one copy-paste command for the iPad on the trial page (base and edges+seats): loop then spawn, and spawn alone, ms per run, ends with === SUMMARY ===, files in /tmp only, removed at the end. Propose it; do not publish.
Then: section "Spawn in WebKit" in docs/JIT2-JUMPS.md, commit and push on claude/seats-jumps-1798026300. Do not change served files and do not merge.
