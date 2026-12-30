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

| row             | before [container-Chromium]  | before [container-WebKit] | after [container-Chromium] | after [container-WebKit] |
| --------------- | ---------------------------- | ------------------------- | -------------------------- | ------------------------ |
| kill_handler    | FAIL (handler got 0)         | FAIL                      | OK                         | OK                       |
| sigchld         | FAIL (handler got 0)         | FAIL                      | OK                         | OK                       |
| kill_child      | OK                           | OK                        | OK                         | OK                       |
| tgkill_thread   | FAIL (pthread_kill = ENOSYS) | FAIL                      | OK                         | OK                       |
| pid_real        | FAIL (getpid 1000)           | FAIL                      | OK                         | OK                       |
| default_action  | FAIL (no signal status)      | FAIL                      | OK                         | OK                       |
| sigmask_pending | FAIL                         | FAIL                      | OK                         | OK                       |
| async_compute   | hang                         | not run                   | OK (1.09 s for alarm 1 s)  | OK                       |
| eintr_read      | hang                         | not run                   | OK                         | OK                       |
| sa_restart_read | hang                         | not run                   | OK                         | OK                       |
| sigchld_siginfo | hang                         | not run                   | OK                         | OK                       |
| sigtimedwait    | hang                         | not run                   | OK                         | OK                       |
| all rows        | 11/32 (the 11 of #1059)      | (7 signal rows run: 1 OK) | **22/32**                  | **22/32**                |

The 11 rows that passed on #1059 (fork, threads, the 8 socket rows, kill_child) pass after, in both browsers. The other
10 FAIL as before: the execve trio (exit 126: no qemu-x86_64 in the test guest, #1055), sigsegv_handler (see below),
shared memory (4), eventfd/epoll, fixed maps. In the "before" Chromium run the page stopped answering after the first
hanging row (async_compute), so the later "before" rows were not measured; "not run" = left out of the WebKit "before"
run for that reason.

Real programs, busybox 1.35.0 static x86-64 (the matrix's pinned file) against the guest's own busybox:

| command                                                                                   | native                      | x86run before                     | x86run after [container-Chromium] | after [container-WebKit]   |
| ----------------------------------------------------------------------------------------- | --------------------------- | --------------------------------- | --------------------------------- | -------------------------- |
| `sh -c 'trap "echo GOT-USR1" USR1; kill -USR1 $$; echo after'`                            | GOT-USR1 / after            | `sh: can't kill pid 1000` / after | same as native                    | same as native             |
| `sh -c 'trap "...; exit 3" TERM; (sleep 1; kill -TERM $$) & while :; do sleep 0.2; done'` | GOT-TERM / rc=3             | hang (60 s)                       | same as native (1.7 s)            | same as native (1.6 s)     |
| `timeout 1 sleep 5` (x86 child run by the stub)                                           | Terminated / rc=143 (1.0 s) | hang (60 s)                       | rc=143 (1.2 s)                    | rc=143 (1.1 s) [CI-WebKit] |
| `timeout 1 x86run sleep 5` (through the script)                                           | Terminated / rc=143 (1.0 s) | hang (60 s)                       | rc=143 but 5.3 s                  | rc=143, 5.2 s [CI-WebKit]  |

`timeout`: same exit status and time, but the shell's "Terminated" line does not follow the x86 `timeout` (found, not
explained yet; the row gates rc and time, and prints both outputs). Before the vfork `getppid` fix it took 6.2 s and
signalled the shell instead of the program.

Known gap (found by this item's CI, older than it; closed by X86RUN-EXEC below): `x86run` is a shell script, and the WebAssembly `sh` runs
its last `exec` as spawn + wait, so the x86 program is a child of the script's process, not that process. A signal sent to
the pid of `x86run` (here by `timeout`, or `kill $!` after `x86run prog &`) ends the script; the x86 program goes on as an
orphan until it ends by itself (5 s above; the pipe stays open until then). Same on #1059 (`ps`: the stub is a child of the
script). Ctrl-C reaches both (same process group). Fix later: x86run as a native front-end of the stub (no script), or a
real execve for a native program in the WebAssembly sh. The gated `timeout` row runs the x86 child through the stub itself,
which is what x86run ends in.

### X86RUN-EXEC: the gap closed (x86run is the stub itself)

`/usr/local/bin/x86run` is now a link to the stub `/usr/lib/inksoc/inkwasi` (made by `inksoc-uk-setup`; the overlay keeps a
relative link). Run under the name `x86run`, the stub does the script's steps itself (usage on stderr with status 2,
`-h`/`--help` on stdout, a name without a slash looked up in `$PATH` as dash's `command -v` does for files, `not found` /
`no such file` with status 127, the real path as the file, argv[0] as typed) and then serves the program as before. The pid
the shell sees is the one that serves the x86 program, as after `exec` on Linux. Environment variables (`X86_ROOT`,
`X86_HOT`, `X86_CPUID`, `X86_MEM`, `X86_BRIDGE`, `X86_SYSLOG`, ...) pass as before: the script never touched them. Not
taken: a script that forwards signals (`trap ... kill`) cannot be exact, since SIGKILL (and SIGSTOP) cannot be trapped,
and a real execve in the WebAssembly sh is outside our code. One difference left: a name that is a dash builtin (`echo`,
`printf`, `test`...) was looked up by the script as the builtin (then "no such file" unless a file of that name was in the
current folder); the stub looks only at `$PATH`. Those names are aarch64 programs, not x86-64 ones.

`x86jit/tests/procipc-page.mjs`, x86run column, the same test file run on #1063's head efd5562 (before) and on this
item (after), busybox 1.35.0 static x86-64 against the guest's busybox; time in ms. All rows are gates now (CI x86-m3.yml):

| row                                                                         | native             | before [container-Chromium]                                     | before [container-WebKit] | after [container-Chromium] | after [container-WebKit] |
| --------------------------------------------------------------------------- | ------------------ | --------------------------------------------------------------- | ------------------------- | -------------------------- | ------------------------ |
| `timeout 1 x86run sleep 5`                                                  | rc=143 (1018-1035) | rc=143, 5265                                                    | rc=143, 5386              | rc=143, 1281               | rc=143, 1145             |
| `timeout -s INT 1 x86run sleep 5`                                           | rc=130 (1018-1047) | rc=130, 5075                                                    | rc=130, 5091              | rc=130, 1029               | rc=130, 1020             |
| `x86run sleep 5 & kill -TERM $!`                                            | rc=143, GONE       | rc=143, LEFT, 5121                                              | rc=143, LEFT, 5218        | rc=143, GONE, 1054         | rc=143, GONE, 1047       |
| `kill -HUP $!`                                                              | rc=129, GONE       | rc=129, LEFT, 5135                                              | rc=129, LEFT, 5170        | rc=129, GONE, 1035         | rc=129, GONE, 1037       |
| `kill -KILL $!`                                                             | rc=137, GONE       | rc=137, LEFT, 5121                                              | rc=137, LEFT, 5184        | rc=137, GONE, 1033         | rc=137, GONE, 1059       |
| `x86run sh -c 'trap ... USR1; while :; do sleep 0.2; done' & kill -USR1 $!` | GOT-USR1, rc=4     | none (60 s: the script died, the x86 sh looped on as an orphan) | none (60 s)               | GOT-USR1, rc=4, 1239       | GOT-USR1, rc=4, 1126     |
| signal rows matching native                                                 |                    | 3/9                                                             | 3/9                       | **9/9**                    | **9/9**                  |
| procipc rows (x86run)                                                       | 32/32              | 22/32, gate 20/20                                               | 22/32, gate 20/20         | 22/32, gate 20/20          | 22/32, gate 20/20        |

LEFT = a process with "sleep 5" in its name was still there after `wait` (the orphan stub). No INT row with `&`: a
background job of a shell without job control starts with SIGINT ignored, natively too (`timeout -s INT` sends it instead).
x86run's answers (usage, `""`, `-h`, `--help`, `$PATH` lookup, a relative path with argv[0] and exit code 5, not found, no
such file, a folder) are the same lines and exit codes before and after [container-WebKit before, container-Chromium and
container-WebKit after].

x86run's start, `x86run /tmp/busybox true` 20 times in a row in the guest, ms per run (lower = better), runs alternated on
the same container: [container-Chromium] before 92 88, 121 100; after 62 65, 83 86 (mean 100 -> 74, -26 %).
[container-WebKit] before 118 114; after 88 76 (116 -> 82, -29 %): no dash process and no `realpath` run any more.
CI, m3-inkshell "static hello" start (best of 3 minus `true`, different runners): [CI-Chromium] 60 -> 32, [CI-WebKit]
43 -> 35 (#1063 run 52243564681, this item run 52297807715).

Cost of the safe-point check, paired on the same CI runner (the main measure). Scratch branch
`claude/x86-bridge-sig-ab-1798440000` (not for merge), run 52293710513: one job per browser (AMD EPYC 9V45, 4 cores)
checks out #1059 head f560c72 (A) next to this PR's head 88e7a5d (B, code as f063370), boots the page from each in turn
(A B B A A B B A) and runs `x86run /tmp/7zzs b 1 -mmt1 -md18` twice per boot. Tot rating, higher = better:

| browser       | A = #1059 (8 runs)                                                      | B = this PR (8 runs)                                                    | B / A mean | B / A per pair (boot means) |
| ------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------- | --------------------------- |
| [CI-Chromium] | mean 2200, median 2181, sd 63 (2173 2196 2135 2188 2140 2173 2282 2309) | mean 2194, median 2178, sd 47 (2238 2176 2131 2179 2150 2177 2231 2267) | 0.997      | 1.010 0.997 1.003 0.980     |
| [CI-WebKit]   | mean 1935, median 1941, sd 26 (1917 1955 1957 1888 1935 1919 1946 1966) | mean 1943, median 1944, sd 57 (1933 2033 1943 1921 1945 1835 1948 1988) | 1.004      | 1.024 1.005 0.981 1.006     |

No cost beyond the paired noise: -0.3 % [CI-Chromium] and +0.4 % [CI-WebKit], with pairs spread ±2 %. The -6 % / -3 %
below came from different runners. Nothing was changed after this measure.

Cost of the safe-point check (7zzs 25.01 `b 1 -mmt1 -md18` Tot rating, higher = better). [node] paired runs on the same
container, before (#1059 head) and after alternating, 5 pairs per set, single shared host:

| set                                     | before mean                     | after mean                      | after / before |
| --------------------------------------- | ------------------------------- | ------------------------------- | -------------- |
| 1 (before first)                        | 1820 (1864 1825 1727 1814 1870) | 1790 (1866 1796 1726 1768 1795) | 0.98           |
| 2 (after first)                         | 1861 (1888 1842 1862 1840 1875) | 1811 (1848 1835 1713 1840 1817) | 0.97           |
| 3 (flags read from a local, final code) | 1817 (1855 1866 1806 1786 1773) | 1820 (1833 1827 1838 1811 1789) | 1.00           |

Set 3 is the code in this PR (the check reads `m.sigF` once per run instead of at every exit): no cost seen beyond the
noise (spread within a set ~5 %).
CI single runs (different runners, so x86run is also given over qemu on the same runner; higher = better):

|                                           | #1059 head f560c72, run 52231122236 | this PR f063370, run 52243564681 |
| ----------------------------------------- | ----------------------------------- | -------------------------------- |
| [CI-Chromium] 7zzs b rating x86run / qemu | 1729 / 278 = 6.2x                   | 1199 / 206 = 5.8x                |
| [CI-WebKit] 7zzs b rating x86run / qemu   | 1154 / 220 = 5.2x                   | 979 / 193 = 5.1x                 |

The runners of this PR's run were slower (qemu -26 % / -12 %); over qemu x86run is -6 % [CI-Chromium] and -3 % [CI-WebKit],
one run each, within what one runner to the next gives.

[container-Chromium] 3 pairs of the CI test itself (`x86jit/m3-7zip.mjs`, same 7zzs, same container, one after the other;
x86run rating, qemu rating):

| pair | order        | before (#1059 head) | after (this PR) | after / before |
| ---- | ------------ | ------------------- | --------------- | -------------- |
| 1    | before first | 1775 (qemu 237)     | 1407 (qemu 256) | 0.79           |
| 2    | before first | 1550 (qemu 265)     | 1529 (qemu 238) | 0.99           |
| 3    | after first  | 1267 (qemu 208)     | 1236 (qemu 185) | 0.98           |

Pairs 2 and 3 agree with [node] (about -1 % to -2 %); pair 1 is -21 % with qemu itself moving 12 % between the two runs of
pair 2 and 3. The shared container is too noisy to prove a cost below a few percent; no cost of the size of pair 1 shows in
[node] (10 pairs) or in pairs 2 and 3. A paired run of both heads on one CI runner was not done.

`callcost` (ns per call, lower = better): getpid answered by x86jit 8500 [container-Chromium] / 11500 [container-WebKit];
fcntl through the stub ~102000-118500 (single runs, shared host).

## Left for later

- SIGSEGV/SIGBUS on PROT_NONE and guard pages: x86jit's window has no page protection (`mprotect` changes nothing),
  so a check would cost every memory access; not cheap, left for a later item (the `sigsegv_handler` row stays FAIL).
- `signalfd`, `rt_sigqueueinfo`, job-control stops (SIGSTOP/SIGTSTP stop the stub, not the Worker), a vfork child's
  signals (it runs in place in the parent's machine), an exact restart of `nanosleep` after a blocked signal (made again
  with the full time).
- Shared memory between processes (MAP_SHARED across fork, memfd, `shm_open`) is the next item.
