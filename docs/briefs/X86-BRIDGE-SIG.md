# X86-BRIDGE-SIG: signals for every x86 program under x86run

General x86 compatibility (shells, `timeout`, servers, Wine's wineserver model all need signals), on top of
X86-BRIDGE-UNIX. Nothing of the kernel is rebuilt in JS: the program's process is the inkwasi stub's, so the guest kernel
(unkernel) generates and routes every signal; x86jit keeps only what belongs to the program itself (its handlers, each
green thread's mask, the handler frame). ARCHITECTURE 3.2a has the design in one paragraph.

Labels: [container-Chromium] = Playwright Chromium (Linux); [container-WebKit] = Playwright WebKit 26.x (Linux build,
**not iOS**); [node] = Node 22 on the same shared 4-core container. Single runs on a shared host: times are ballpark.
Nothing here ran on an iPhone or iPad.

## What changed

- `tools/inkwasi/inkwasi.c` (stub, MIT, in `overlay.tar`): nr 1005 SIG-SET (start: a self-pipe, the inherited ignored
  set and mask reported; then catch / ignore / default per signal), nr 1006 SIG-TAKE (the recorded siginfos), nr 1007
  SIG-DIE (end with a signal's default action). A caught signal is recorded by a tiny handler (no SA_RESTART, so the
  stub's waiting call gets EINTR) and the stub sends frame 7 to the page: before the next answer, or at once while it
  waits for a call (`ppoll` on the connection and the self-pipe). Also: `getppid`, `tkill`, `tgkill`, `alarm`,
  `getitimer`/`setitimer` (the kernel's ITIMER_REAL sends SIGALRM), `nanosleep`'s remainder.
- Page: `inkwasi-link.js` turns frame 7 into a flag in a small SharedArrayBuffer of that x86 Worker (main program and
  each fork); older hosts ignore the frame, and the stub sends it only after a host asked for signals.
- x86jit: `os/signals.mjs` (state, routing to a thread, delivery with siginfo + ucontext, `rt_sigreturn` from the
  ucontext), `os/sigsys.mjs` (rt_sigaction, rt_sigprocmask, rt_sigpending, rt_sigsuspend, pause, rt_sigtimedwait,
  tgkill/tkill to own threads, getpid/gettid). Safe points: end of every system call, every JIT region exit (the budget
  exits included; a loop's back-edge budget exit is reason 0, which the driver did not look at before) and every
  interpreted block. The check is `m.sigF[0] | m.sigF[1]` (two loads of an Int32Array) at a region exit.
- `getpid`/`gettid`/`set_tid_address` answer the stub's real pid; the other green threads get tids above the kernel's
  largest pid (4194305 on), so a tid never names another process. Outside the page (Node tests) it stays 1000 / 1001.
- EINTR and SA_RESTART as Linux: a call the stub was making when a caught signal came is made again after the handler
  when the handler has SA_RESTART (not for poll/select/nanosleep/sigsuspend/sigtimedwait), and always when no handler ran.
- Masks the kernel must hold: a signal blocked in every thread is caught by the stub (so a blocked SIGTERM is held, not
  fatal) and kept pending in x86jit; the stub's dispositions follow lazily, before the program's next call to the stub
  (not before fork/spawn: musl blocks everything around them for a moment).
- Fixes found on the way: `writev` stopped at an empty first entry (musl writes an empty FILE buffer first) and returned
  0, so a program looped forever printing; a vfork child (run in place) asked the kernel for `getppid` and got the
  shell instead of the program (busybox `timeout` then signalled the shell).
- Harness: 8 rows added to `x86jit/tests/procipc-x86.c` (`pid_real`, `default_action`, `sigmask_pending`,
  `async_compute` (SIGALRM into a loop without system calls), `eintr_read`, `sa_restart_read`, `sigchld_siginfo`,
  `sigtimedwait`); `callcost` measures `getpid` (answered by x86jit) because `getppid` now asks the kernel. Real program
  rows in `procipc-page.mjs`: busybox `sh` trap on a self-sent USR1, a TERM from a background child while sh sleeps, and
  `timeout`, x86run against the guest's own busybox. CI `x86-m3.yml` gates the 12 signal rows next to the 8 socket rows.

## Results

Rows under x86run (`ONLY=x86run`, 32 rows since this item: 24 of #1059 + 8 new). Native reference 32/32 in every run.
"Before" = #1059 head f560c72 with this item's test binary and harness.

| row | before [container-Chromium] | before [container-WebKit] | after [container-Chromium] | after [container-WebKit] |
| --- | --- | --- | --- | --- |
| kill_handler | FAIL (handler got 0) | FAIL | OK | OK |
| sigchld | FAIL (handler got 0) | FAIL | OK | OK |
| kill_child | OK | OK | OK | OK |
| tgkill_thread | FAIL (pthread_kill = ENOSYS) | FAIL | OK | OK |
| pid_real | FAIL (getpid 1000) | FAIL | OK | OK |
| default_action | FAIL (no signal status) | FAIL | OK | OK |
| sigmask_pending | FAIL | FAIL | OK | OK |
| async_compute | hang | not run | OK (1.09 s for alarm 1 s) | OK |
| eintr_read | hang | not run | OK | OK |
| sa_restart_read | hang | not run | OK | OK |
| sigchld_siginfo | hang | not run | OK | OK |
| sigtimedwait | hang | not run | OK | OK |
| all rows | 11/32 (the 11 of #1059) | (7 signal rows run: 1 OK) | **22/32** | **22/32** |

The 11 rows that passed on #1059 (fork, threads, the 8 socket rows, kill_child) pass after, in both browsers. The other
10 FAIL as before: the execve trio (exit 126: no qemu-x86_64 in the test guest, #1055), sigsegv_handler (see below),
shared memory (4), eventfd/epoll, fixed maps. In the "before" Chromium run the page stopped answering after the first
hanging row (async_compute), so the later "before" rows were not measured; "not run" = left out of the WebKit "before"
run for that reason.

Real programs, busybox 1.35.0 static x86-64 (the matrix's pinned file) against the guest's own busybox:

| command | native | x86run before | x86run after [container-Chromium] | after [container-WebKit] |
| --- | --- | --- | --- | --- |
| `sh -c 'trap "echo GOT-USR1" USR1; kill -USR1 $$; echo after'` | GOT-USR1 / after | `sh: can't kill pid 1000` / after | same as native | same as native |
| `sh -c 'trap "...; exit 3" TERM; (sleep 1; kill -TERM $$) & while :; do sleep 0.2; done'` | GOT-TERM / rc=3 | hang (60 s) | same as native (1.7 s) | same as native (1.6 s) |
| `timeout 1 sleep 5` | Terminated / rc=143 (1.0 s) | hang (60 s) | rc=143 (1.1 s) | rc=143 (1.1 s) |

`timeout`: same exit status and time, but the shell's "Terminated" line does not follow the x86 `timeout` (found, not
explained yet; the row gates rc and time, and prints both outputs). Before the vfork `getppid` fix it took 6.2 s and
signalled the shell instead of the program.

Cost of the safe-point check: HOTPATH

`callcost` (ns per call, lower = better): getpid answered by x86jit 8500 [container-Chromium] / 11500 [container-WebKit];
fcntl through the stub ~102000-118500 (single runs, shared host).


## Left for later

- SIGSEGV/SIGBUS on PROT_NONE and guard pages: x86jit's window has no page protection (`mprotect` changes nothing),
  so a check would cost every memory access; not cheap, left for a later item (the `sigsegv_handler` row stays FAIL).
- `signalfd`, `rt_sigqueueinfo`, job-control stops (SIGSTOP/SIGTSTP stop the stub, not the Worker), a vfork child's
  signals (it runs in place in the parent's machine), an exact restart of `nanosleep` after a blocked signal (made again
  with the full time).
- Shared memory between processes (MAP_SHARED across fork, memfd, `shm_open`) is the next item.
