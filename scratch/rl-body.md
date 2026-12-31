Do not merge without the owner's explicit approval for this PR.

**X86-READLINK** (PROTON-P1 stop 1, x86 compatibility, ROADMAP X86-POC ladder).

Problem: x86jit's `readlink`/`readlinkat` answered the program's own path for **any** path. musl's `realpath` reads links one component at a time, so it could not resolve `/usr/bin/wine64` and Wine stopped with `wine: cannot get path to ntdll.so` (docs/PROTON-AUDIT.md in #1027, stop 1). In the page, `realpath("/proc/self/exe")` reads `/proc/self` -> `<pid>`, then `/proc/<pid>/exe`, which the guest answered with the stub's path.

Change:
- `os/syscalls.mjs` (run-node / local backend): the program's path only for its own exe (`/proc/self/exe`, `thread-self`, pid 1000 as `getpid` says); `/proc/self` -> `1000`; other paths ask the host's real `readlink` (EINVAL for a file, ENOENT for a missing path). A host without `readlink` keeps the old answer.
- `remote.mjs` (the page): `/proc/<own pid>/exe` stays x86jit's too (pid asked of the guest once).
- `run-node.mjs`: `host.readlink`.
- Versions raised through the x86jit import chain up to `app.js` (`check-versions` OK).

Tests [Node]:
- new `x86jit/tests/readlink.mjs` (in x86-m3): native vs run-node 8/8 (`tests/readlink-x86.c`: link, file, missing, realpath, own exe by self/pid, realpath of self exe); page path with a fake guest 5/5. Before: realpath of a link and of `/proc/self/exe` differed.
- `run-insn` 6693 cases native = interpreter = JIT; region-hash of run-insn unchanged (32,364 modules, 653569de…); devfiles 3/3. TIDY OK.

Next on the ladder (not in this PR): stop 2 (run-node has no `execve`; the page's x86run has it) — re-run PROTON-P1's page test once #1027 and this are in.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
