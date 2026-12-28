# X86-WINE-PAGE: what the unkernel and the x86 bridge already give Wine (verification, no product change)

Owner question (28/12): keep building Wine's process and IPC needs in Node (`run-node`, steps 2b and 3), or bring the
Wine memory mode (`X86_MEM=wine`) to the page path, where the program's calls go to the real Linux kernel (the
unkernel)? This brief only measures and compares. **Step 4 (the page path for Wine) is not implemented and needs the
owner's express approval.** No served file changed.

It reuses, and does not repeat: X86-MEM-DESIGN (section 2 = Wine's needs measured natively; section 9 = A/B decision,
closed), X86-WINE (#1046), PROTON-AUDIT (Wine ran `cmd /c echo` in the page on qemu-x86_64 in ~350 s) and
ARCHITECTURE 3.2a.

Labels: [native] = this container (x86_64 Linux); [Node] = `x86jit/run-node.mjs` on main (8db1068) or on the
X86-WINE-MEM2 branch (f7759e1, `X86_MEM=wine`); [container-Chromium] = Playwright Chromium 159 (Linux);
[container-WebKit] = Playwright WebKit 26.6 (Linux build, **not iOS**); [source] = code read on main. Nothing here was
run on an iPhone or iPad. One run each, on a shared host (the container also reported an out-of-memory kill of some
process during the WebKit run), so times are ballpark.

## 0. Three levels, kept apart

| Level | Question | Answered by |
|---|---|---|
| 1. Linux | Does the guest Linux (unkernel) offer the feature? | the test program built for **aarch64** and run natively in the guest, and the x86-64 build under **qemu-x86_64** in the guest |
| 2. x86 bridge | Can an x86-64 program on **x86jit** (`x86run`: x86-worker.js + remote.mjs + the inkwasi stub) use it? | the x86-64 build under `x86run` in the page |
| 3. Wine | Does Wine work with it? | **not tested here.** Only known result: Wine `cmd /c echo` OK on qemu-x86_64 in the page (PROTON-AUDIT, ~350 s). Passing levels 1-2 for ordinary test programs is **not** Wine compatibility |

## 1. The test

- `x86jit/tests/procipc-x86.c` (MIT, own code): 22 tests, one line each (`T name OK|FAIL detail`), ending with
  `=== SUMMARY ===` / `RESULT`. They are the process and IPC features Wine's wineserver model uses: fork, execve,
  posix_spawn, vfork, threads, AF_UNIX socketpair (stream, dgram, seqpacket), bind/listen/connect on a path, abstract
  address, SCM_RIGHTS fd passing to a forked child, signals (kill to self with a handler, SIGCHLD, kill of a child,
  pthread_kill = tgkill with the handler checked to run in the target thread, SIGSEGV handler on a PROT_NONE page),
  shared memory (MAP_SHARED anonymous across fork, memfd with two maps, memfd passed over SCM_RIGHTS and written by the
  child, shm_open in /dev/shm), eventfd + epoll, and fixed maps (0x7ffe0000 = KUSER_SHARED_DATA, a 1 GB PROT_NONE
  reserve at 4 GB). Extra modes: `callcost N`, `hold MB S`. Built static with Alpine's x86-64 gcc/musl
  (`x86jit/tests/bin/procipc-x86`, 59 KB). The aarch64 build is the same source, `clang --target=aarch64-linux-musl`
  with Alpine 3.24 aarch64 `musl-dev` and `libgcc-static` as sysroot (not committed; the harness takes `A64_BIN`).
- `x86jit/tests/procipc-page.mjs`: boots the page, copies the files into `/tmp` of the guest, runs each test alone
  with `timeout 60` in four columns (native on the runner, aarch64 in the guest, qemu-x86_64 in the guest, `x86run`),
  then the call cost and the memory probes. The guest installs qemu-x86_64 from the network on first use
  (`/etc/kw-qemu`); the container's page ran with `net=0`, so the harness put Alpine's static aarch64 `qemu-x86_64`
  11.0.5 (`QEMU_BIN`) in the guest instead. RESULT is OK when the native reference passes everything; the page columns
  are findings.

## 2. Feature table (levels 1 and 2)

Same result in [container-Chromium] and [container-WebKit] for every row.

| Feature | native | aarch64 in the guest (Linux) | qemu-x86_64 in the guest (Linux) | x86run (bridge) | x86run detail | [Node] main | [Node] X86_MEM=wine |
|---|---|---|---|---|---|---|---|
| fork + wait status | OK | OK | OK | **OK** | X86-M5 snapshot to a new Worker | ENOSYS | ENOSYS |
| fork + execve (x86 ELF) | OK | OK | OK | **OK*** | the exec'd x86 child runs under **qemu**, not x86jit (see below) | ENOSYS | ENOSYS |
| posix_spawn | OK | OK | OK | **OK*** | same | ENOSYS | ENOSYS |
| vfork + execve | OK | OK | OK | **OK*** | same | ENOSYS | ENOSYS |
| 8 threads + mutex | OK | OK | OK | **OK** | green threads in one Worker | OK | OK |
| socketpair stream / dgram / seqpacket | OK | OK | OK | FAIL | ENOSYS (53 not forwarded) | ENOSYS | ENOSYS |
| AF_UNIX bind/listen/connect on a path | OK | OK | OK | FAIL | `socket` ENOSYS (41 not in remote.mjs) | ENOSYS | ENOSYS |
| AF_UNIX abstract address | OK | OK | OK | FAIL | same | ENOSYS | ENOSYS |
| SCM_RIGHTS (pipe fd to a forked child) | OK | OK | OK | FAIL | ENOSYS (46/47 not forwarded) | ENOSYS | ENOSYS |
| kill(getpid) + SA_SIGINFO handler | OK | OK | OK | FAIL | handler never runs; `getpid` answers 1000, not the stub's pid | FAIL | FAIL |
| SIGCHLD handler | OK | OK | OK | FAIL | handler not run (only inside `rt_sigsuspend`) | ENOSYS (fork) | ENOSYS |
| kill(child, SIGTERM) | OK | OK | OK | **OK** | the kernel kills the child's stub, its Worker ends | ENOSYS | ENOSYS |
| pthread_kill (tgkill) to a thread | OK | OK | OK | FAIL | tgkill ENOSYS | FAIL | FAIL |
| SIGSEGV handler on PROT_NONE | OK | OK | OK | FAIL | no fault: protections are not enforced | FAIL | FAIL |
| MAP_SHARED anonymous across fork | OK | OK | OK | FAIL | child's write not seen (each Worker has its own copy) | ENOSYS | ENOSYS |
| memfd_create + two MAP_SHARED maps | OK | OK | OK | FAIL | ENOSYS | ENOSYS | ENOSYS |
| memfd over SCM_RIGHTS, child maps and writes | OK | OK | OK | FAIL | socketpair ENOSYS | ENOSYS | ENOSYS |
| shm_open + MAP_SHARED in a child | OK | OK | OK | FAIL | `mmap` ENODEV (shared writable file map refused) | FAIL | FAIL |
| eventfd + epoll | OK | OK | OK | FAIL | ENOSYS on purpose in the page (LIMITS X86-EPOLL) | OK | OK |
| fixed maps 0x7ffe0000 + 1 GB reserve at 4 GB | OK | OK | OK | FAIL | outside the 256 MB window | FAIL | KUSER OK, 4 GB reserve FAIL |
| **total** | **22/22** | **22/22** | **22/22** | **6/22** | | 2/22 | 2/22 (+KUSER) |

\* Found on the way: the first page run had no qemu-x86_64 in the guest, and these three rows then FAILED with exit 126
under `x86run` (`needs qemu-x86_64`). An x86 program that `execve`s another x86 ELF hands it to the kernel, whose
binfmt_misc entry runs `/etc/kw-qemu`. So today **every x86 child that Wine would exec (wineserver, wine, the
services) would run on qemu, not x86jit** [container-Chromium]. A Wine run on x86jit needs an x86run route for execve.

Also found: ARCHITECTURE 3.2a still says "Not yet: fork, signals, threads"; fork and threads pass in the page today
(the paragraph above it already describes them). A docs fix, not done here.

**Level 1 answer: the unkernel already offers all 22 features** (fork, exec, spawn, threads, every AF_UNIX form,
SCM_RIGHTS, signals to processes and threads, SIGSEGV, MAP_SHARED, memfd, shm_open, eventfd/epoll, fixed low maps),
shown natively in aarch64 and again under qemu-x86_64, in both browsers.
**Level 2 answer: the x86 bridge reaches 6 of 22** (fork, exec/spawn/vfork via qemu, threads, kill of a child).

## 3. What the bridge forwards today [source]

- `remote.mjs` handles: read/write/pread/pwrite/readv/writev, open/openat/close/lseek, stat family, access, poll,
  ioctl (TIOCGWINSZ, TCGETS, TCSETS*), nanosleep, dup/dup2/dup3, pipe/pipe2, fcntl, getdents64, chdir/getcwd, mkdir,
  unlink, rename, link, symlink, readlink, chmod/chown, utimensat, umask, kill (62), clone/vfork/fork (56/57/58),
  wait4, execve, rt_sigsuspend (as "wait for a child"). Anything else falls back to x86jit's own table
  (`os/syscalls.mjs`) and, if unknown there, ENOSYS. Threads (`os/threads.mjs`) are answered before the bridge.
- The guest stub `tools/inkwasi/inkwasi.c` has a fixed list too. It already makes `socket` (41), `connect` (42) and
  `sendto` (44) for the WebAssembly programs, but not socketpair, bind, listen, accept, sendmsg, recvmsg, getsockopt,
  memfd_create, eventfd, epoll, tgkill or rt_sigaction.
- `getpid`/`gettid`/`getppid` answer 1000 in x86jit; the kernel knows the stub's real pid. Wine sends its pid to
  wineserver and wineserver signals processes by pid, so this must change on the page path.
- Live forks of one x86 program are capped at 8 (`MAX_KIDS`, EAGAIN past it). PROTON-AUDIT saw up to **21** `wine`
  lines in `ps` at once under qemu.

## 4. What Wine still needs, and where the gap is (level 3)

Wine's needs from X86-MEM-DESIGN section 2 [native strace of `wine64 cmd /c echo`]: ~8 processes, 17 fork, 13 execve,
36 clone, 644 sendmsg, 9 socketpair, 2 memfd_create, 11 tgkill, 8,624 mmap; 41-47 threads (PROTON-AUDIT).

| Wine need | Linux (unkernel) | Bridge (page) | x86jit itself (both paths) | Node path would need |
|---|---|---|---|---|
| wineserver socket in `/tmp/.wine-UID/server-*/socket`, AF_UNIX stream + SCM_RIGHTS | has it (level 1 OK) | add ~12 calls to remote.mjs + the stub; msghdr/iovec/cmsg pointers copied through the stub buffer | a blocking `recvmsg` in the stub stalls every green thread of that process: needs the pipe trick (non-blocking + retry, M19) or a stub thread per x86 thread | a JS AF_UNIX namespace, socket buffers, fd tables shared across processes, SCM_RIGHTS dup between processes = a kernel subsystem in JS |
| execve of wine/wineserver on x86jit | has it | execve of an x86 ELF goes to qemu today | — | its own exec (step 2a) |
| ~8-21 live processes | has it | cap 8 per program | memory per Worker (section 5) | its own process table |
| signals between processes and to threads (thread suspend, SIGUSR1/SIGQUIT), SIGCHLD | has it | real pid, forward kill/tgkill; the stub must catch the signal and tell the Worker | **async delivery into a running x86 machine** at safe points; green-thread tids mapped to kernel targets | all routing in JS plus the same async delivery |
| SIGSEGV on access violation, guard pages, write watch | has it (in the kernel's own processes) | — | page protections (X86-MEM-DESIGN option b, measured −25 to −36% on 7zzs) | same |
| KUSER_SHARED_DATA `MAP_SHARED` from a wineserver memfd; 2 memfd | has it | a kernel memfd page lives in the unkernel's memory; an x86jit machine is a separate wasm memory in another Worker, so it **cannot alias it** | true sharing needs a shared (SharedArrayBuffer) memory region visible to several x86 Workers: multi-memory or a page-table model. Or copies kept in step at syscalls (not proven enough for Wine) | same problem, plus the memfd itself |
| 4 GB room + KUSER at 0x7ffe0000 | has it | Worker must hold a 4 GB memory (section 5: possible in both container browsers) | two-area layout (#1052, run-node only) | done in #1052 |

So the page path reuses the kernel for the **namespace, routing and bookkeeping** (socket paths, fd passing,
process table, pid/signal routing, wait, shared files), but **not** for what happens inside an x86jit machine:
async signal delivery, memory protections and memory shared between Workers stay x86jit work **on either path**.

## 5. Memory: does it fit? [container only]

**4 GB wasm32 memory per Worker, next to the booted guest.** Whole-browser RSS (all its processes, median of 3; lower =
better). 10 Workers each holding a 65,536-page memory were all allowed, and the guest shell still answered.

| State | [container-Chromium] MB | [container-WebKit] MB |
|---|---|---|
| page with Linux booted, no extra Worker | 762 | 1105 |
| 1 / 4 / 8 / 10 Workers x 4 GB, untouched | 762 / 767 / 776 / 780 | 1106 / 1109 / 1114 / 1117 |
| 10 Workers x 4 GB, 55 MB touched in each | 1344 (+564, ~56 MB each) | 1588 (+483) |

**Live x86 processes as the page runs them today**: 8 processes (Wine's count, natively) that each touched 55 MB
(Wine's accessible memory per Windows process, natively; under x86jit file maps are eager copies, so touched ≈
accessible).

| 8 live processes x 55 MB | [container-Chromium] MB | [container-WebKit] MB |
|---|---|---|
| x86run (8 Workers, 256 MB windows) | 787 -> 1303 (**+516, ~65 MB per process**) | 1015 -> 1083 (+68: **not credible**, the baseline moved 1105 -> 1015 -> 592 during the run, and the container OOM-killed something) |
| qemu-x86_64 (inside the guest's RAM) | 799 -> 1275 (+476); guest `free`: 466 of 998 MB used | 592 -> 965 (+373); guest `free`: 267 of **304** MB used |

What this says and does not say:

- Reserving 4 GB costs ~1-2 MB per Worker in both container browsers; touched pages cost what they touch. So the
  two-area layout's reservation is not the problem; touched memory is.
- x86run Wine processes live **outside** the guest's RAM: each is a Worker (~10 MB above what it touches in Chromium).
  qemu processes live **inside** the guest's RAM, so they are capped by the `?mem` setting (WebKit's default guest
  here is 304 MB: 8 x 55 MB nearly filled it).
- A whole Wine run is more than this: the page with Linux (0.76-1.1 GB here) + ~8 processes x (55 MB touched + JIT
  code + Worker) + wineserver + growth (prefix creation, DLL loads) + any graphics. **Measured lower bound
  [container-Chromium]: ~1.3 GB for the 8 processes at their native touched size.** Growth during a real run, JIT code
  per Wine process and the guest's own use while Wine runs were **not** measured.
- Not known at all for the iPhone/iPad: whether Safari gives a 4 GB wasm32 memory per Worker, how many, and the tab's
  limit with Linux plus Workers (PROTON-AUDIT: iPhone tab killed at ~1984 MB, iPad ~3008 MB). Container results are
  **not** proof of device viability. A later device check (not asked now) could paste in Safari:

```
data:text/html,<pre id=o></pre><script>let r=[navigator.userAgent],k=[];for(let i=1;i<=10;i++){try{k.push(new WebAssembly.Memory({initial:65536,maximum:65536}));r.push(i+' x 4 GB ok')}catch(e){r.push(i+' x 4 GB: '+e.message);break}}o.textContent=r.join('\n')</script>
```

(main thread, not Workers; it shows the per-tab address-space limit only, not touched memory).

## 6. Cost: speed

| What | Number | Label |
|---|---|---|
| one system call, ns (lower = better), N = 2000 in the page, 200,000 native | native 74; aarch64 in the guest 182; qemu-x86_64 5,130-7,050; **x86run forwarded (fcntl) 87,499**; x86run answered by x86jit alone (getppid) 4,500 | [container-Chromium] |
| same | native 92; aarch64 200; qemu 4,830-6,230; **x86run forwarded 141,500**; x86run local 9,500 | [container-WebKit] |
| same, Node | x86jit local 659, x86jit's own fd table (fcntl) 920 | [Node] |
| fork + exit + wait, wall time of a run incl. the shell round trip | aarch64 32 ms, qemu 312 ms, x86run 213 ms | [container-Chromium], one run |
| per memory access, two-area check vs today | L +0.1-0.2 ns, H +0.4-0.9 ns; Wine mode only | X86-MEM-DESIGN section 5 |
| Wine `cmd /c echo`, first run | native ~10 s; qemu in the page 347 s; x86jit not reached | PROTON-AUDIT [CI-Chromium] |

So a forwarded call costs ~0.1 ms on the page path, ~15-25x a qemu syscall. Wine's start makes thousands of
forwarded calls. The native `strace -f -c` of the same run (X86-MEM-DESIGN section 2, all processes incl. wineserver)
counts 200,117 syscalls: read 53,180, write 20,625, epoll_pwait 17,488, writev 17,141, mmap 8,624, readlink 4,524,
pread64 2,488, recvmsg 646, sendmsg 644 [native]. Without the memory calls x86jit answers itself (mmap/munmap/mprotect,
~15k), about 185k would cross the bridge: at ~0.1 ms each that is ~18-20 s of bridge time [estimate], before CPU time,
against 347 s on qemu today. x86jit's CPU speed (7-Zip 5-7x faster than qemu,
PROTON-AUDIT) is where the page path could beat qemu; whether it wins overall for Wine is **not measured**.

## 7. Comparison: Node steps 2b + 3 vs page integration (Step 4)

| | Continue in Node (2b sockets + SCM_RIGHTS, 3 shared memory, in JS) | Page integration (Step 4: `X86_MEM=wine` in x86-worker.js, bridge extended) |
|---|---|---|
| What it reuses | nothing of the kernel; x86jit; step 2a's JS process layer | the unkernel's AF_UNIX, SCM_RIGHTS, process table, pids, signals routing, `/tmp`, memfd, fork/exec/wait (22/22 at level 1); the stub and remote.mjs pattern; X86-M5 fork |
| Kernel code duplicated | **yes**: socket namespace, buffers, fd passing between processes, signal routing, shared memory objects in JS: the InkSoC pattern the owner fears | no for routing and bookkeeping; x86jit-internal work (async signal delivery, protections, cross-Worker shared memory) is needed **on both paths** |
| Layers per call | x86jit -> JS (fast: ~0.7-0.9 µs per call [Node]) | x86jit -> remote.mjs -> SAB channel -> stub -> unkernel (~90-140 µs per call today) |
| Effort [estimate] | 2b: days to weeks for a correct-enough socket layer; 3: same shared-memory problem as the page; every later Wine stop adds more JS kernel | bridge: ~12 socket calls, memfd, eventfd/epoll, tgkill, real pid in stub + remote.mjs (days); x86run route for execve of x86 ELFs; port of #1052 into x86-worker.js; non-blocking socket waits for green threads; raise the fork cap. Each piece is small, but CI per change is the slow page test |
| CI test-ability | fast, Node only | page tests in CI Chromium/WebKit (`x86-m3.yml` pattern; this harness ~8 min locally) |
| Risk | grows with Wine's needs; code never used by the product | per-call cost; memory per Worker on devices (unknown); changes in served files (x86-worker.js, remote.mjs, inkwasi stub) touch every x86 program, so each needs the x86 matrix and m3 gates |
| What it proves about the **product** | that Wine runs on x86jit in a test runner; the page would still need all of it again (the page's fds are the kernel's) | every bridge call added helps **all** x86 programs in the page (PROTON-AUDIT: steamcmd already stops at socket calls); a Wine stop on this path is a real product stop |
| Ordinary program tests vs full Wine | both show feature tests only; neither is Wine compatibility until Wine itself runs | same |

## 8. Three answers (owner's questions)

1. **Does it work technically?**
   - Level 1, Linux: **yes**. 22/22 in the guest, natively (aarch64) and under qemu-x86_64, both container browsers.
   - Level 2, x86 bridge: **no, partly**. 6/22: fork, exec/spawn/vfork (children on qemu), threads, kill of a child.
     Sockets, fd passing, signal handlers, tgkill, SIGSEGV, shared memory, memfd, eventfd/epoll, fixed maps fail.
   - Level 3, Wine: **not known on x86jit** (never got that far in the page); **yes on qemu-x86_64** in the page
     (`cmd /c echo`, ~350 s, PROTON-AUDIT). Level 1-2 tests are not Wine compatibility.
2. **Does it fit the device?** **Not known.** Container-Chromium: page with Linux ~0.76 GB + 8 Wine-sized x86run
   processes ≈ **1.3 GB measured lower bound** (growth, JIT code and wineserver not included); 4 GB reservations
   themselves are nearly free. WebKit RSS in this run was not reliable. iPhone/iPad: nothing measured; the iPhone tab
   limit (~1984 MB) is close to that lower bound plus growth.
3. **Does it pay off architecturally?** **Yes for the routing/bookkeeping part, with a speed question.** The kernel
   already has every feature (level 1), so building sockets, fd passing and signal routing again in Node duplicates a
   kernel that the product does not use. But the page path does not remove the x86jit-internal work (async signals,
   protections, shared memory across Workers), and today each forwarded call is ~90-140 µs.

## 9. Recommendation (for the owner's decision; Step 4 needs express approval)

**Prefer the page path for Wine's process/IPC needs, and stop Node at step 2a as decided.** Do not build 2b/3 in
JS: the kernel already passes all 22 rows, and anything built in Node has to be done again for the page.

Smallest first step, if approved (one PR, opt-in, no Wine yet): **forward the AF_UNIX socket calls with SCM_RIGHTS and
the real pid through the stub and remote.mjs** (socketpair, bind, listen, accept4, connect, sendmsg, recvmsg,
shutdown, get/setsockopt, getsockname, getpeername; getpid from the stub), with non-blocking waits so one blocked
`recvmsg` does not stall the process's other green threads. Gate: this harness's socket and SCM_RIGHTS rows OK under
`x86run` in CI Chromium and WebKit, and the existing x86 matrix/m3 rows unchanged. It also helps steamcmd. It does not
need the 4 GB layout, so it needs no device memory answer yet.

Then, in order, each its own decision: x86run route for execve of x86 ELFs (today they go to qemu); `X86_MEM=wine` in
x86-worker.js (Step 4 proper); the device memory check of section 5; async signal delivery; shared memory between
Workers (the hardest: no design proven yet).

Still uncertain: device memory (iPhone/iPad); whether the ~0.1 ms per forwarded call can be cut enough (batching, as
SPAWN-FAST/STAT-MANY did) for Wine's thousands of calls; whether Wine can live with private copies of its shared pages;
whether x86jit + bridge beats qemu (347 s) for Wine overall.

## 10. Not measured

iPhone/iPad (anything); WebKit RSS for live processes (unreliable in this run); a Wine run on x86jit in the page;
growth of Wine processes during a real run; JIT code memory per Wine process; the count of Wine's forwarded
(non-memory) calls; CI runs of this harness (it was run locally in the container only).

Reproduce (repository root, container with Playwright): `A64_BIN=... QEMU_BIN=... node x86jit/tests/procipc-page.mjs`
(`BROWSER=webkit` for WebKit). Logs of the runs above were in the session scratchpad, not committed.
