# X86-BRIDGE-COST: where a forwarded x86run call's time goes, and what was cut

Owner (28/12): one x86 socket or pipe round trip through the bridge costs ~200-260 us against <1 us native; that must
not be taken as the final cost. Measure each step, cut crossings, keep any optimization off by default until it is shown
equal and faster. Base: X86-BRIDGE-UNIX (#1059).

Labels: [container-Chromium] / [container-WebKit] = Playwright Chromium / WebKit (Linux build, **not iOS**) on a shared,
loaded host (load 4-8 on 4 cores during these runs: single numbers are noisy, medians and CI decide);
[CI-Chromium] / [CI-WebKit] = GitHub runner (ubuntu-24.04), `x86-bridge-cost.yml`. Nothing here ran on an iPhone or
iPad. us = microseconds; lower = better everywhere.

## The path of one forwarded call

    x86 Worker (x86-worker.js sys)  -- 'call' message -->  page main thread (inkwasi-run.js serve)
      -> Link.call: frame into the vsock stream (inkwasi-link.js)
      -> unkernel: kernel in the page (Chromium default, ?data=0) or in a Worker ('vsock' postMessage; Safari with its
         OPFS disk, ?ukworker=1)
      -> guest kernel wakes the stub (tools/inkwasi/inkwasi.c): read header, read call, the system call, write reply
      -> reply packets back to the page stream -> Reader -> Link -> serve: answer into the SharedArrayBuffer
      -> Atomics.notify -> x86 Worker wakes in Atomics.wait

Two topologies matter: **kernel in the page** (Chromium and the tests by default) and **kernel in a Worker** (what an
iPhone/iPad uses by default: `uk-disk.js planData`, the OPFS data disk needs the kernel in a Worker). The second adds
two more thread hops (page <-> kernel Worker messages).

## Method

`x86jit/tests/bridge-cost-page.mjs` (new, measuring only): boots the page, stamps from outside every context (a
Playwright init script and `worker.evaluate`: 'call' message arrivals, vsock stream writes/reads, the kernel's
`wasm_driver_vsock_recv`/`send` imports when the kernel runs in the page, 'vsock' messages page <-> kernel Worker), plus
`?wasiprof=1`'s own counters (serve: wake, copy in, guest round trip, copy out; and, new, the x86 Worker's: reply ->
running again). Program: `procipc-x86 callcost 2000` (2000 x `fcntl(0, F_GETFD)`, the stub answers, vs `getppid`,
which x86jit answers alone) and `sockcost` (pipe and socketpair round trip). Same idea as WASI-PROF-WAKE / BRIDGE-IO
(#421, #503): split the wake-ups from the guest round trip.

## Breakdown (normal path)

Per forwarded call, us, mean over 2000 calls (three CI runs each; container sub-steps are medians / trimmed means of the
stamped chain).

| step | [CI-Chromium] kernel in page | [CI-WebKit] kernel in page | [CI-Chromium] kernel in Worker | [CI-WebKit] kernel in Worker |
|---|---|---|---|---|
| x86 Worker -> page ('call' message wake) | 27-40 | 33-38 | 29-33 | 17-24 |
| page: copy in, frame (serialization) | 2-3 | 1-2 | 3 | 1-2 |
| page -> kernel -> stub -> page (guest round trip) | 41-50 | 34-45 | 140-151 | 85-101 |
| page: copy out | 0.2 | 0.1 | 0.3 | 0.1 |
| page reply -> x86 Worker running (Atomics.wait wake) | 15-18 | ~1-5 (*) | 10-16 | 11-16 (*) |
| whole call seen by the x86 Worker | 96-99 | 70-89 | 186-200 | 115-137 |
| `fcntl` per call seen by the program | 106-110 | 82-103 | 202-218 | 129-152 |

(*) WebKit's clocks in different threads are coarse and not exactly aligned (some cross-thread values come out
negative); its per thread totals are right, its wake split is approximate.

The guest round trip split further [container-Chromium], kernel in the page (stamped chain, median / trimmed mean, us):
page stream write -> guest takes the packet 10 / 12; stub reads, runs the call, first reply packet 5 / 7; the stub's
two more reply packets (header, result, data written separately) 5 / 7; last packet -> page stream read 10 / 10; the
reply came in 3 vsock packets and 2 stream reads per call. Kernel in a Worker [container-Chromium]: stream write ->
'vsock' message posted 5 / 8; page -> kernel Worker message 30 / 38; kernel: deliver, stub, call, first reply packet
10 / 9; kernel Worker -> page message 35 / 44; -> stream read 5 / 6.

What the time is:

- **Thread wake-ups dominate.** Kernel in the page: 2 per call (x86 Worker -> page message, page -> x86 Worker
  notify), ~45-55 us of ~100 [CI-Chromium]. Kernel in a Worker: 4 per call (also page -> kernel Worker -> page
  messages), ~110-120 us of ~190 [CI-Chromium].
- The guest kernel and the stub (the real work) are ~25-35 us, of which the system call itself is a few us.
- Serialization and copies: 2-3 us (copy in, frame build) + <0.5 us (copy out). Not worth cutting.
- No timers on this path: the 5 ms park retry is only for a waiting call with two or more green threads; the stub's
  20 ms pipe poll only when a pipe is full/empty (M19). No kernel timer tick in the loop (calls of a single thread are
  answered as soon as the guest runs).
- Outside the bridge: one system call that x86jit answers itself (`getppid`) costs 10-19 us in the page
  [CI] and ~2-3.6 us in Node: the libc wrappers around `syscall` read the stack canary at `%fs:0x28`, which x86jit's JIT
  does not compile (`jitable` refuses FS-segment operands), so these blocks run in the interpreter (`PROFB=1`
  run-node: 2 interpreted blocks per call, `flagsOf`/`interpBlock` ~40% of the profile). A JIT item, not a bridge one.

## What was cut: `X86_BRIDGE=fast` (opt-in, off by default)

Set in the program's environment (`X86_BRIDGE=fast x86run PROG`, or `fast:W:P` for the two times in us). Without it
nothing changes (normal path byte for byte: no spin, no `writev`, the 'call' message every time).

1. **x86 Worker watches for its answer** up to 300 us (`Atomics.load` loop) before `Atomics.wait` (x86-worker.js).
2. **The page watches for the next call** up to 50 us after answering (inkwasi-run.js serve) and sets a flag in the
   channel while it does; the x86 Worker then posts no 'call' message. The flag is cleared before the page looks at
   the channel again, so a call stored while the Worker saw the flag is always found (both sides use Atomics).
3. **The stub sends a reply frame in one `writev`** (1 vsock packet instead of 3; 2 guest system calls fewer) and
   reads the call's header and body in one `read` (inkwasi.c; only when its environment has `X86_BRIDGE=fast`).

Why these: they remove the two x86 <-> page wake-ups (~50% of the call with the kernel in the page) and the extra
packets, with the same calls in the same order and the same answers; nothing is cached or answered without the stub.
Only CPU time is spent watching (bounded per call).

Not done, and why:

- **Answering locally / caching** (e.g. `fcntl F_GETFL`, `fstat` of a known fd): not exact. File status flags belong to
  the open file description, which another process holding the same description (a fork, an `SCM_RIGHTS` peer) can
  change; `fstat` sizes change under writers. `getpid` is already local. No safe candidate with a measurable share.
- **Batching consecutive calls** (writev+read, poll then read): the program needs each result before its next call
  (synchronous system calls), so a batch would have to guess results. The exact form of batching is read-ahead and
  gathered writes on regular files, as BRIDGE-IO-FIX did for WebAssembly programs (#424); for x86 programs it needs
  shared file offsets across fork handled first. Left as the next item (X86-IO-AHEAD).
- **A shared ring instead of a wake per call**: the fast mode is that ring with one slot (both ends poll the slot); the
  page <-> kernel Worker hop is unkernel's own vsock transport (vendor), not reachable from InkShell's code.

## Results, off vs `X86_BRIDGE=fast`, paired and alternated in the same job

Per call / per round trip, us (lower = better), three runs each, [CI], `x86-bridge-cost.yml` runs 52235269598 (first)
52236417363 (second) and 52237226661 (third); runners differ between runs and jobs: compare inside a cell only:

| | Chromium, kernel in page | WebKit, kernel in page | Chromium, kernel in Worker | WebKit, kernel in Worker |
|---|---|---|---|---|
| `fcntl`, run 1 | 106-110 -> **48-56** | 82-103 -> **42-56** | 202-218 -> **163-178** | 129-152 -> **95-103** |
| `fcntl`, run 2 | 140-174 -> **64-75** | 132-140 -> **60-79** | 110-129 -> **80-93** | 291-346 -> **234-250** (slow runner) |
| `fcntl`, run 3 | 145-152 -> **71-80** | 116-127 -> **61-62** | 121-130 -> **79-86** | 138-150 -> **105-112** |
| socketpair round trip, run 1 | 211-217 -> **83-114** | 162-187 -> **89-106** | 420-451 -> **337-359** | 277-282 -> **186-200** |
| socketpair round trip, run 2 | 280-315 -> **131-152** | 264-280 -> **104-159** | 238-280 -> **154-174** | 568-604 -> **453-462** |
| socketpair round trip, run 3 | 300-320 -> **131-149** | 267-272 -> **97-126** | 234-270 -> **154-164** | 282-306 -> **196-213** |
| pipe round trip, run 1 | 212-232 -> **89-105** | 178-218 -> **97-114** | 447-465 -> **350-352** | 270-295 -> **186-225** |

Real programs, ms per run (wall clock of the test around the shell command; lower = better), run 2 (run 1 had no Python), plus the Python script in run 3:

| program | Chromium, page | WebKit, page | Chromium, Worker | WebKit, Worker |
|---|---|---|---|---|
| python3 script: 300 small files written/stat/read, 500 pipe round trips (6.5k bridge calls) | 24032-28078 -> 23781-23880 | 23965-27025 -> 24669-25352 | 15917-19089 -> 15792-16090 | 26241-27844 -> 25463-27488 |
| python3 script, run 3 | 24232-26370 -> 23969-24446 | 20353-23815 -> 19769-20447 | 15360-17474 -> 15549-16523 | 19224-21202 -> 18803-19322 |
| python3 start + `import json, re, os` (606 calls) | 13882-13903 -> 13756-13845 | 12864-13640 -> 13145-13754 | 8576-8896 -> 8733-8824 | 26241-27844 -> 25463-27488S |
| 7zzs `a -mx1` of ~5 MB of files, then `t` (~423 calls) | 6479-6529 -> 6442-6527 | 4594-4626 -> 4622-4688 | 3979-4061 -> 3941-4032 | 5573-5799 -> 5715-5892 |
| 7zzs `b 1 -mmt1 -md18` | 26237-26352 -> 26133-26550 | 27251-27848 -> 27730-28426 | 17715-18406 -> 17724-17753 | 37365-38533 -> 37724-38442 |
| busybox `find /usr /etc \| wc -l` (~980 calls) | 1758-1851 -> 1595-1713 | 1770-1846 -> 1775-1837 | 1244-1285 -> 1187-1222 | 2639-2708 -> 2560-2675 |
| busybox syslogd + 20 x logger (20 program starts, 3 s of sleeps) | 9609-9658 -> 9694-9746 | 6402-6443 -> 6404-6454 | 7622-7678 -> 7640-7701 | 7082-7164 -> 7059-7234 |

Every program gave the same exit code and output (md5) in every run, off and on.

Reading: the forwarded call costs about half with the kernel in the page and ~25-35% less with the kernel in a Worker.
The programs measured here barely move (0-10%): they make few calls for their run time. The python3 script's 6.5k
calls are ~1.4 s of 16-24 s; python3's start (606 calls) is 9-14 s of x86jit compute; 7-Zip is compute. Programs whose
time **is** their calls gain the per call number: Wine.

**Wine (estimate, not run).** `wine cmd /c echo` makes ~200k system calls natively, ~185k of which would cross the
bridge (X86-WINE-PAGE). At the per call numbers above: kernel in the page ~18-20 s off -> ~9-10 s fast [CI-Chromium];
kernel in a Worker ~24-28 s off -> ~18 s fast [CI-WebKit]. Wine itself was not run in the page here: the Step 4 branch
(claude/x86-wine-page-1798422996) is WIP and its harness needs a 265 MB sysroot that is not in CI.

## Equivalence

- `x86jit/tests/procipc-page.mjs` (the X86-WINE-PAGE harness, 24 rows, x86run column) with `X86_BRIDGE=fast`:
  every row the same OK/FAIL and the same detail text as the normal path, [container-Chromium] and [container-WebKit]
  (kernel in the page), 11/24 OK both ways, gate 8/8, busybox syslogd + logger the same log lines as the guest's own
  busybox. CI: `x86-bridge-cost.yml` runs it with `X86_BRIDGE=fast` in all four jobs (socket rows gated): run 52237226661, all four jobs 24 rows identical to the normal path's (same OK/FAIL and detail), gate 8/8, busybox syslogd + logger lines the same, kernel in the page and in a Worker, Chromium and WebKit.
- Normal path unchanged: `x86-m3.yml` (m3-inkshell, procipc, 7-Zip, x86setup) green (run 52236651773, Chromium + WebKit); `x86jit/tests/remote-node.mjs`
  OK (Node); X86-MATRIX, TIDY, Linux test on the PR.

## What is left, and the floor

- Kernel in the page, fast: ~45-55 us per call [CI-Chromium/WebKit]: ~25-35 us guest kernel + stub + vsock streams,
  ~10-15 us x86jit's own system call entry (interpreted canary blocks), a few us of page work. **Estimate** of the
  reachable floor without changing unkernel: ~30-35 us (JIT the `%fs:` canary blocks: -5 to -10 us; one stream read
  per reply and fewer promise hops in Link/Reader: -5 us). That is ~30-100x native, not 200x.
- Kernel in a Worker (iPhone/iPad default), fast: ~85-100 us [CI-WebKit]; the page <-> kernel Worker messages are ~65-80
  us of it ([container-Chromium] 30 + 35 us medians). Going lower needs unkernel to let the x86 Worker reach the kernel
  Worker directly (a vsock endpoint over a SharedArrayBuffer ring, or a MessagePort), which is an upstream (vendor)
  change. **Estimate** with that: ~40 us.
- Fewer calls: read-ahead and gathered writes for regular files (BRIDGE-IO-FIX for x86, X86-IO-AHEAD).
- Default: `X86_BRIDGE=fast` stays opt-in. Before making it the default: a measurement on a real iPhone/iPad (watching
  costs CPU time; under CPU contention [container, load 6-8 on 4 cores] it sometimes made calls slower), and a battery
  check. Suggested device check: `X86_BRIDGE=fast x86run /tmp/procipc-x86 callcost 2000` against the same without it.
