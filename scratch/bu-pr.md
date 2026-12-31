Do not merge without the owner's explicit approval for this PR.

## X86-BRIDGE-UNIX: Unix sockets for every x86 program under x86run

General x86 compatibility (not Wine: `X86_MEM=wine`, mem2 and run-node's process layer are untouched). The program's sockets are the guest kernel's: the inkwasi stub makes them as calls of its own process, like files and pipes. Nothing of the kernel is rebuilt in JS.

This PR **includes the X86-WINE-PAGE harness from #1055** (`x86jit/tests/procipc-x86.c`, `procipc-page.mjs`, `bin/procipc-x86`, build line), extended with two rows (`unix_thread_wait`, `unix_names_opts`), a `sockcost` mode, `GATE`/`TESTS`/`X86_BB` and a real-program check. It runs as a new step in `x86-m3.yml` (Chromium + WebKit; socket rows gated).

### Changes
- `tools/inkwasi/inkwasi.c` (rebuilt, `overlay.tar`): socketpair, bind, listen, accept4, getsockname/getpeername, shutdown, set/getsockopt, sendmsg/recvmsg. accept4/sendmsg/recvmsg block in the stub by default; with a[5] > 0 they only try and answer AGAIN (as pipes since M19).
- `x86jit/remote.mjs`: the socket calls; sockaddr/msghdr/iovec/cmsghdr/options have the same layout on x86-64 and aarch64, so they are copied through the stub buffer with buffer pointers. SCM_RIGHTS fds are the stub's = the program's. With 2+ green threads a waiting call is parked with the existing `blockOn` (retry every 5 ms); with the park disabled `unix_thread_wait` hangs.
- `x86jit/os/syscalls.mjs`: passes a parked result through. `?v=` cascade (check-versions OK, SERVED.sha256 rewritten).
- Docs: ARCHITECTURE 3.2a (sockets bullet; the old "Not yet: fork, threads" fixed with what is measured), `docs/briefs/X86-BRIDGE-UNIX.md`.

### Results (local container; CI below)
| x86run rows (no qemu in the guest) | before | after |
|---|---|---|
| [container-Chromium 159] | 3/24 | **11/24** |
| [container-WebKit 26.6, Linux build, not iOS] | 3/24 | **11/24** |

The 8 socket rows (socketpair stream/dgram/seqpacket, path bind/connect with a forked client, abstract, SCM_RIGHTS to a forked child, thread wait, names/options) go FAIL -> OK; the other 13 rows are unchanged (the execve trio fails before and after: without qemu-x86_64 an exec'd x86 ELF has no runner, #1055).

Real program: busybox 1.35.0 static x86-64 `syslogd` + `logger` over `/dev/log` log the same lines as the guest's own aarch64 busybox, in all 4 combinations, both browsers (before: ENOSYS).

Cost, µs per round trip (write 1 byte + read; lower = better; 2 runs): socketpair after 204-257 [Chromium], 252-260 [WebKit]; pipe before 313-343 / after 254-353 [Chromium], before 291-407 / after 386-462 [WebKit] (shared host noise; pipe code unchanged). Native 0.25-0.6.

### Left
`read`/`write` on a socket still block in the stub (other green threads wait, as with pipes today); select/pselect, eventfd/epoll, memfd, tgkill/signals, real pid, shared memory, x86run route for execve: later items.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
