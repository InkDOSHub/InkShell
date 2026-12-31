Do not merge without the owner's explicit approval for this PR.

Stacked on #1047 (base `claude/x86-sweep-1798411199`). Owner priority 2: x86 speed.

## What was measured first [Node]

`python3.13 -c 'print(1)'` (P) and `-c 'import json,re,hashlib;print(sum(range(10**6)))'` (W). Each interpreted block was counted by why it was not compiled:

| instructions run in the interpreter | P before | W before | P after | W after |
|---|---|---|---|---|
| block starts with `mov ..., %fs:...` (TLS) | 1,560,985 | 16,882,626 | 0 | 0 |
| block starts with `shld` (siphash rotate) | 828,834 | 1,933,913 | 0 | 0 |
| block not hot yet (< 50 runs) | 1,700,769 | 2,380,612 | 1,734,810 | 2,418,881 |
| #1047 ops (pinsrd, pmovzxbd, ... popcnt) | ~8,000 | ~12,000 | same | same |
| total | 4,388,012 | 21,892,007 | 2,001,932 | 3,057,594 |

The SSE4.1/SSSE3 ops from #1047 cost almost nothing here (0.2%), so they stay in the interpreter. The real costs were fs-relative memory operands, `shld`, and two JS overheads that showed up in a CPU profile: picking compile candidates (~1 s of P) and copying module bytes (~0.6 s of P).

## Changes

- `jit/ops.mjs`, `jit/region.mjs`: fs/gs memory operands are compiled. The address adds q[22]/q[23], read from memory at run time. `lea` with a segment stays in the interpreter.
- shld/shrd with an immediate count (32/64-bit) are compiled. Flags match the interpreter.
- `core.mjs`: the hot counter keeps jitable per block and drops compiled blocks. Candidates and their order are unchanged.
- `finishRegion`: the code section goes straight into one Uint8Array. The modules are byte-identical: with this change alone, the run-insn region hash is still dc7db798…a72f.
- `tests/gen-insn.mjs`: sets the fs base in `_start` and adds 132 cases.
- `?v=` cascade (passes against both main and the #1047 base). Brief: `docs/briefs/X86-SWEEP.md` "JIT".

## Speed [Node], 3 runs each (ms, lower = better)

| run | before | after |
|---|---|---|
| P print(1) | 5667 / 5723 / 6208 | 3544 / 3718 / 3569 |
| W | 13937 / 15374 / 14713 | 6203 / 6759 / 6513 |
| W compile time | 2519 / 2785 / 2660 | 1255 / 1358 / 1274 |
| 7zzs `b 1 -mmt1 -md18` Tot rating (higher = better) | 1825 / 1797 | 1863 / 1796 |

## Checks [Node]

- `tests/run-insn.mjs`: 7644/7644 (native = interpreter = JIT = JIT at 0x10000). I also broke the code on purpose to check the tests catch it: a wrong CF bit fails 18 shld cases, and dropping the fs base crashes the run.
- Region hash of run-insn: 35928 modules, 3722c40e…9e73. Before it was 34881 modules, dc7db798…a72f. Two reasons for the change: the new cases, and blocks starting at an fs or shld instruction are now compiled. With the old gen-insn.mjs it is 35169 modules = 34881 + 72 shld/shrd cases × 4 JIT runs.
- 52-program sweep: 52/52 same as native. devfiles, sweep-fds, region-cap, runaway: OK.
- remote-node: everything OK except hello-dyn/hello-lib, which need musl. This container has no musl, and the same failure happens on the base branch.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
