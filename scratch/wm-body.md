Do not merge without the owner's explicit approval for this PR.

Stacked on #1044 (readlink, Wine's stop 1). PROTON-P1: `wine64 cmd /c echo hello` (Alpine x86_64 Wine 11.21, unchanged) under `x86jit/run-node.mjs`.

| Stop | Before | After [Node] |
|---|---|---|
| 3: Wine's low reserve | `ERROR fault at 0x0` after 48,871 instructions: `mmap(MAP_FIXED_NOREPLACE)` got the whole window and zeroed the program, libraries and stack | NOREPLACE gives EEXIST on a used range; Wine reserves the free 238 MB in 17 pieces |
| 3b: abort | `ERROR hlt` (no tkill/tgkill) | ends with exit 134 (128 + SIGABRT) |
| 4: address space (next stop) | — | `Assertion failed: view_block_start != MAP_FAILED` at 423,249 instructions: the window is full, ENOMEM as Linux answers. After it (local probe): KUSER_SHARED_DATA needs fixed 0x7ffe0000, outside the 256 MB window. Owner decision (sparse address space) |

Commits:
1. **X86-WINE-MMAP**: x86jit keeps the mapped ranges (`m.maps`): NOREPLACE → EEXIST on used ranges, munmap frees a range, mmap without an address skips fixed maps (no reuse of freed ranges, as before), brk stops at a map, fork carries the list. Test `tests/mmap.mjs` (C program, native vs run-node, 12/12 lines same; old code: `fault at 0x0`).
2. **X86-WINE-ABORT**: tkill/tgkill to the calling thread: handler runs, ignored signals do nothing, otherwise exit 128 + signal. Test `tests/raise.mjs` (JIT + interpreter, same output and end as native; old code fails).
3. `docs/briefs/X86-WINE.md`: each stop, cause, fix, numbers, what is left.

Local [Node]: run-insn 6693/6693; region hash unchanged (32364 modules, sha256 653569de…); readlink, devfiles, region-cap, runaway, remote-node (with musl's loader copied in temporarily) OK. Both tests wired into `x86-m3.yml`. `?v=` of fork.mjs raised; check-versions and TIDY OK.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
