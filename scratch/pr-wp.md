Do not merge without the owner's explicit approval for this PR. Verification and design only: no product code changes.

**What:** `docs/briefs/X86-WINE-PAGE.md` answers the owner's question (28/12): keep building Wine's process/IPC needs in Node (steps 2b/3) or bring `X86_MEM=wine` to the page path over the unkernel (Step 4, **not implemented**, needs express approval). Adds a reusable test: `x86jit/tests/procipc-x86.c` (+ static binary) and `x86jit/tests/procipc-page.mjs` (ends with `=== SUMMARY ===` / RESULT). No served file changed.

**Measured** (container Chromium 159 and WebKit 26.6, Linux builds; nothing on iPhone/iPad):

| Level | Result |
|---|---|
| 1. Linux (aarch64 build in the guest; x86-64 build under qemu-x86_64 in the guest) | **22/22** both, both browsers: fork, exec, spawn, threads, AF_UNIX (pair, path, abstract), SCM_RIGHTS, signals (handler, SIGCHLD, tgkill, SIGSEGV), MAP_SHARED, memfd, shm_open, eventfd/epoll, fixed maps |
| 2. x86 bridge (`x86run`) | **6/22**: fork, exec/spawn/vfork (exec'd x86 children run on qemu), threads, kill of a child |
| 3. Wine | not tested on x86jit; on qemu in the page it already ran (PROTON-AUDIT) |

- Forwarded call ~87 µs (Chromium) / ~141 µs (WebKit) vs qemu syscall ~5-7 µs.
- 10 Workers x 4 GB wasm32 memory allowed next to the booted guest; untouched ~1-2 MB each. 8 live x86run processes touching 55 MB each: page RSS 787 -> 1303 MB (Chromium). WebKit RSS for live processes was not reliable in this run.
- Recommendation: stop Node at step 2a; if approved, first step on the page path = forward AF_UNIX + SCM_RIGHTS + real pid through the stub and remote.mjs (no 4 GB layout needed yet).

Only the TIDY gate applies (docs + test files).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
