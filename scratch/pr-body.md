Do not merge without the owner's explicit approval for this PR.

## X86-BRIDGE-SIG: signals for every x86run program, through the real kernel

Stacked on #1059 (X86-BRIDGE-UNIX); base `claude/x86-bridge-unix-1798422845`.

The program's process is the inkwasi stub's, so the guest kernel (unkernel) generates and routes every signal (kill
from anywhere, a child's exit, alarm/setitimer, Ctrl-C). Nothing of the kernel is rebuilt in JS: x86jit keeps only the
program's own state (handlers, per-green-thread masks, handler frames).

- Stub (`tools/inkwasi/inkwasi.c`, `overlay.tar`): nr 1005 SIG-SET / 1006 SIG-TAKE / 1007 SIG-DIE; caught signals are
  recorded with siginfo and announced with frame 7 (before the next answer, or at once while idle: self-pipe in ppoll).
  Signals without a handler keep the kernel default, so the parent's wait4 sees the real signal status.
- Page: frame 7 raises a flag shared with that x86 Worker (main program and forks).
- x86jit (`os/signals.mjs`, new `os/sigsys.mjs`): delivery at the end of every call, every JIT region exit (incl.
  back-edge budget exits) and interpreted block; ucontext frames; EINTR/SA_RESTART as Linux; sigprocmask, sigpending,
  sigsuspend, pause, sigtimedwait; tgkill/tkill to own green threads; real getpid/gettid; alarm/setitimer via the stub.
- Fixes found on the way: `writev` with an empty first entry returned 0 (printf loop forever); `getppid` in a vfork
  child named the shell (busybox `timeout` signalled the shell).

Brief with all numbers: `docs/briefs/X86-BRIDGE-SIG.md`; ARCHITECTURE 3.2a updated.

### Results (local, labelled; CI below)

| | before (#1059 head) | after |
|---|---|---|
| procipc x86run [container-Chromium] | 11/32 | **22/32** |
| procipc x86run [container-WebKit] | 11 of #1059 + 1/7 new signal rows run | **22/32** |

The 11 rows passing on #1059 still pass. 12 signal rows are now CI gates (x86-m3.yml), next to the 8 socket rows.
Real program: busybox sh `trap` (self-sent USR1; TERM from a background child while sleeping) = native output, and
`timeout 1 sleep 5` with the x86 child run by the stub = native exit status 143 and time (~1.1 s), in both browsers.
Known gap, older than this item, printed but not gated: `timeout 1 x86run sleep 5` through the x86run *script* takes 5 s,
because the WebAssembly sh runs the script's `exec` as spawn + wait, so a signal to the x86run pid ends the script and
leaves the x86 program running (also `x86run prog & kill $!`). Fix later: x86run as a native front-end of the stub.

### CI (head f063370; 88e7a5d after it changes only the brief)

| workflow | run | result |
|---|---|---|
| X86-M3 (Chromium + WebKit) | 52243564681 | success: procipc x86run 22/32, gate 20/20, real programs OK, m3-inkshell OK, 7zzs OK |
| X86-MATRIX | 52243407720 | success |
| Linux test | 52243405146 | success |
| TIDY | 52243405245 | success |

Hot path, paired on the same CI runner (scratch branch `claude/x86-bridge-sig-ab-1798440000`, run 52293710513; #1059
head vs this PR, A B B A A B B A, 2 runs per boot, 7zzs `b 1 -mmt1 -md18` rating, higher = better):

| browser | #1059 mean (8) | this PR mean (8) | ratio | per pair |
|---|---|---|---|---|
| [CI-Chromium] | 2200 | 2194 | 0.997 | 1.010 0.997 1.003 0.980 |
| [CI-WebKit] | 1935 | 1943 | 1.004 | 1.024 1.005 0.981 1.006 |

No cost beyond paired noise (±2 %). The earlier -6 % / -3 % compared different runners. Details in the brief.

Left: SIGSEGV on PROT_NONE / guard pages (x86jit has no page protection; not cheap), signalfd, job-control stops,
shared memory across processes (next item).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
