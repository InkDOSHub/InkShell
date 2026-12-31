# X86-BRIDGE-UNIX: sockets for every x86 program under x86run

General x86 compatibility (steamcmd and many tools stop at socket calls), not Wine: `X86_MEM=wine`, mem2 and run-node's
process layer are untouched. Nothing of the kernel is rebuilt in JS: the program's sockets are the guest kernel's,
made by the inkwasi stub as calls of its own process, exactly as its files and pipes are (ARCHITECTURE 3.2a).

Labels: [container-Chromium] = Playwright Chromium 159 (Linux); [container-WebKit] = Playwright WebKit 26.6 (Linux build,
**not iOS**). Shared host, single runs: times are ballpark. Nothing here ran on an iPhone or iPad.

## What changed

- `tools/inkwasi/inkwasi.c` (stub, MIT, rebuilt with `tools/inkwasi/build.sh`, in `overlay.tar`): x86-64 numbers 46-55
  and 288 (sendmsg, recvmsg, shutdown, bind, listen, getsockname, getpeername, socketpair, setsockopt, getsockopt,
  accept4) as aarch64 calls. `socket`, `connect`, `sendto` were already there for WebAssembly programs.
  `sockwait()`: accept4/sendmsg/recvmsg block in the stub when a[5] = 0 (every older host); with a[5] = 1 + ms they
  only try (MSG_DONTWAIT, or a poll before accept) on a descriptor the program did not make non-blocking, and answer
  AGAIN (-1000, as pipes since M19).
- `x86jit/remote.mjs`: the socket calls. sockaddr, msghdr, iovec, cmsghdr, ucred and int options have the same layout
  on x86-64 and aarch64, so they are copied into the stub's buffer as they are, with buffer pointers: [msghdr 56][iovec
16][name][control][data], one iovec for all data. `sendto`/`recvfrom` go as sendmsg/recvmsg with one iovec; `accept`
  as accept4. SCM_RIGHTS needs no fd translation: the program's descriptors are the stub's.
- Waits and green threads: with one thread a waiting call blocks in the stub (the kernel wakes it; Ctrl-C kills the
  stub as before). With two or more threads the call only tries, and `remote.mjs` parks the thread with the existing
  `os/threads.mjs` `blockOn` (X86-EPOLL's mechanism), trying again every 5 ms; `os/syscalls.mjs` passes the parked
  result ('ok'/'exit') through. Shown needed: with the park disabled, `unix_thread_wait` hangs (90 s, [container-Chromium]).
- Harness from #1055 (`x86jit/tests/procipc-x86.c`, `procipc-page.mjs`) copied in, plus: rows `unix_thread_wait`
  (a thread waits in accept, then recv, while main connects and sends) and `unix_names_opts` (getsockname, recvfrom's
  sender address, SO_TYPE, SO_SNDBUF); mode `sockcost N`; env `GATE`, `TESTS`, `X86_BB` (real program). CI: a step in
  `x86-m3.yml`, Chromium and WebKit, socket rows gated.
- `getpid` still answers 1000 (no row needed the real pid; signals are a later item).

## Results

Rows under x86run (`ONLY=x86run`, no qemu-x86_64 in the guest, so the three execve rows fail with exit 126 both
before and after: an exec'd x86 ELF goes to qemu, #1055). Native reference 24/24 in every run.

|                      | before (main 8db1068)            | after                           |
| -------------------- | -------------------------------- | ------------------------------- |
| [container-Chromium] | 3/24 (fork, threads, kill_child) | **11/24** (+ the 8 socket rows) |
| [container-WebKit]   | 3/24                             | **11/24**                       |

The other 13 rows give the same result and detail before and after (signals, shared memory, memfd, eventfd/epoll,
fixed maps, the execve trio).

Real program: busybox 1.35.0 static x86-64 musl (the matrix's pinned file) `syslogd -n -O` (binds `/dev/log`,
SOCK_DGRAM, recv) and `logger` (musl syslog(): socket, connect, send), against the guest's own aarch64 busybox 1.37.0:

| syslogd + logger | before                                                              | after [container-Chromium] | after [container-WebKit] |
| ---------------- | ------------------------------------------------------------------- | -------------------------- | ------------------------ |
| native + native  | `user.notice inktest: hello-unix / local3.err inktest: second-line` | same                       | same                     |
| x86run + x86run  | `syslogd: socket(...): Function not implemented`                    | same lines as native       | same lines as native     |
| native + x86run  | nothing logged                                                      | same lines as native       | same lines as native     |
| x86run + native  | ENOSYS                                                              | same lines as native       | same lines as native     |

Cost (µs per round trip = write 1 byte + read it back, N = 1000; lower = better; two runs each, before/after alternated):

|                      | pipe before | pipe after | socketpair after (send + recv) |
| -------------------- | ----------- | ---------- | ------------------------------ |
| [container-Chromium] | 343, 313    | 353, 254   | 257, 204                       |
| [container-WebKit]   | 291, 407    | 462, 386   | 252, 260                       |
| native (runner)      | 0.25-0.62   |            | 0.43-0.60                      |

A socket round trip is two bridge calls, like a pipe's (~0.1-0.2 ms each); the pipe path did not change (the
spread is the shared host). Before, sockets were ENOSYS, so there is no socket "before".

## Left for later items

- `read`/`write` on a socket still block in the stub: with green threads the program's other threads wait (as on
  a pipe today). `connect` blocks too (AF_UNIX only when the backlog is full).
- `select`/`pselect6`, eventfd, epoll, memfd, tgkill, signal handlers, the real pid, MAP_SHARED across processes,
  an x86run route for execve of x86 ELFs: other items (X86-WINE-PAGE section 4).
- SCM_CREDENTIALS from x86 needs the real pid (getpid answers 1000).
