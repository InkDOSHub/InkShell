# X86-WINE: Wine's stops under x86jit (PROTON-P1)

ROADMAP X86-POC compatibility ladder, PROTON-P1: `wine64 cmd /c echo hello` (Alpine x86_64 Wine, unchanged) under
`x86jit/run-node.mjs`. Wine is not in the repo or in CI; each fix has a small C regression test in `x86jit/tests/`.

## Setup (scratch, not in the repo)

```
R=https://dl-cdn.alpinelinux.org/alpine/latest-stable   # 27/12/2026: wine 11.21-r0
apk.static --arch x86_64 -X $R/main -X $R/community -U --allow-untrusted --no-scripts --root ROOT --initdb add wine nodejs busybox
chroot ROOT /bin/busybox --install -s; mount --bind /proc ROOT/proc; mount --bind /dev ROOT/dev; mount --bind x86jit ROOT/opt/x86jit
# native
chroot ROOT env -i PATH=/usr/bin:/bin HOME=/tmp WINEPREFIX=/tmp/p WINEDEBUG=-all wine64 cmd /c echo hello
# x86jit (SYSLOG=1 prints every syscall)
chroot ROOT env -i PATH=/usr/bin:/bin HOME=/tmp GUEST_WINEPREFIX=/tmp/pj GUEST_HOME=/tmp GUEST_PATH=/usr/bin:/bin \
  GUEST_WINEDEBUG=err GUEST_WINELOADERNOEXEC=1 STREAM=1 node /opt/x86jit/run-node.mjs /usr/bin/wine64 cmd /c echo hello
```

[native] in the session container (x86_64): prints `hello`, 25 s for the first run (new prefix).

## Stops

| #   | Stop                                                                                                               | Cause                                                                                                                                                                                                                                                                                       | Fix                                                                                                                                                                                                                    | State                  |
| --- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 1   | `wine: cannot get path to ntdll.so`                                                                                | `readlink` answered the program's path for any path, so musl's `realpath` failed                                                                                                                                                                                                            | readlink as Linux (#1044, `tests/readlink.mjs`)                                                                                                                                                                        | fixed                  |
| 2   | `wine: could not exec the wine loader`                                                                             | run-node has no `execve` (the page's x86run has spawn/exec)                                                                                                                                                                                                                                 | worked around with `WINELOADERNOEXEC=1`                                                                                                                                                                                | open in run-node       |
| 3   | `ERROR fault at 0x0` after 48,871 instructions [Node]                                                              | Wine reserves its low area with `mmap(MAP_FIXED_NOREPLACE)` from 0x10000, halving the range on each failure. x86jit gave every NOREPLACE the address asked and zeroed it, so the 0x10000 + 0xfff0000 try covered the whole 256 MB window and wiped the program, its libraries and the stack | x86jit keeps the mapped ranges: NOREPLACE on a used range gives EEXIST and keeps it, munmap frees the range, an mmap without an address skips fixed maps, brk stops at a map (`tests/mmap.mjs`, 12/12 lines as native) | fixed                  |
| 3b  | `ERROR hlt` (Wine's failed assert)                                                                                 | no `tkill`/`tgkill`: `abort()` got ENOSYS and fell through to musl's crash instruction                                                                                                                                                                                                      | a signal to the calling thread runs its handler, is ignored, or ends the program with 128 + signal (`tests/raise.mjs`)                                                                                                 | fixed: exit 134        |
| 4   | `Assertion failed: view_block_start != MAP_FAILED` (virtual.c, `virtual_init`), 423,249 instructions, 1.4 s [Node] | **address space.** With NOREPLACE right, Wine reserves every free part of the window: 238 MB in 17 pieces (it asks 0x10000 to 0x200000000). Its next anonymous mmap (1 MB, the view block) finds no room: ENOMEM, which is what Linux answers for a full address space                      | step 1 of X86-MEM-DESIGN: `X86_MEM=wine` (run-node only, off by default), two memory areas, reserve is not commit (`tests/mem2.mjs`)                                                                                   | passed with the switch |

The probe for the top of the address space (`mmap(NOREPLACE)` at 2^63 … 2^32, all ENOMEM) gives Wine a 4 GB limit
(0xffff0000). It then tries ~122,000 NOREPLACE halves between the window's end and 4 GB, each ENOMEM; that is 1.4 s of
the run and harmless.

With `X86_MEM=wine` [Node]: past stop 4 and the KUSER_SHARED_DATA map at 0x7ffe0000, then
`wine: '/tmp' is not owned by you` (x86jit's uid 1000 vs root's /tmp; a prefix owned by uid 1000 passes it), then
`wine: could not exec wineserver` (run-node has no `clone(CLONE_VFORK)`/exec). Details: X86-MEM-DESIGN section 9.

## After stop 4 (local probe, not committed)

To see the stop after 4, a local patch made Wine's PROT_NONE reserve fail (so the window stays free). Wine then got
past the view block and stopped at: `err:virtual:map_fixed_area out of memory for 0x7ffe0000-0x7ffe1000` /
`wine: failed to map the shared user data: c0000017`. Windows programs need KUSER_SHARED_DATA at the fixed address
0x7ffe0000 (2 GB), outside the 256 MB window (guest 0x10000 to 0x10010000).

## What is left

- **Address space (stop 4, then 0x7ffe0000):** Wine needs fixed addresses up to 2 GB and more, and its low reserve
  takes everything below 4 GB, so the libraries it loads afterwards need room above 4 GB. A flat window inside a 32-bit
  wasm memory can't give that at any size. A sparse 47-bit guest space (page table / TLB translation, or memory64) is
  an x86jit memory-model change: owner decision (PROTON-AUDIT, risk 1).
- **execve in run-node (stop 2):** only matters for run-node; the page path has exec.
- **Signals between threads:** tkill/tgkill to another thread still give ENOSYS (the audit notes Wine suspends threads with signals).
- **Fork and fixed maps:** fork copies [lo, brk), [mmapTop, stack) and the stack; a fixed map placed between brk and
  mmapTop is not copied (as before this work). Wine's reserve lands there, so a forking Wine would need it.

## Step 4: Wine mode on the page path (owner approved 28/12)

`X86_MEM=wine x86run PROG` (opt-in; without it nothing changes) runs an x86-64 program on x86jit in the page with the
two-area layout of step 1 (`cpu/mem2.mjs`), its calls going to the real Linux of the page (the unkernel) through the
stub, as every x86run program. Contains PR #1052 (step 1) and X86-BRIDGE-UNIX (#1059, AF_UNIX + SCM_RIGHTS), merged.
Labels: [container-Chromium] = Playwright Chromium 159, [container-WebKit] = Playwright WebKit 26.6 (Linux WPE build,
**not iOS**), [Node] = Node 22.24; one run each on a shared 4-core host, so times are ballpark. Nothing was run on an
iPhone or iPad.

**What was built**

| Piece                                                                                                                                                                                                         | Where                                          | Off-mode effect                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------- |
| `X86_MEM=wine` in the program's environment builds the machine on the Wine layout; `X86_WINE_H=MB` (16-2047, default 2047) sizes area H (memory = 2 GB + H)                                                   | `x86-worker.js`, `cpu/mem2.mjs` (`wineLayout`) | none: the flat machine, as before                                   |
| fork with the Wine layout: copies only the accessible parts of both areas (maps + heap + stack, minus never-accessible and uncommitted PROT_NONE ranges); the child gets the same clean/lazy lists and H size | `os/fork.mjs`                                  | flat snapshot unchanged                                             |
| execve / posix_spawn / vfork+execve of an **x86-64 ELF** in Wine mode stays on x86jit in Wine mode: it becomes an execve of the stub on that file (what `x86run` does), with `X86_MEM=wine` kept              | `remote.mjs` (`wineExec`)                      | an x86 ELF still goes to the kernel's binfmt_misc (qemu), as before |
| fchdir (wineserver: `fchdir(config_dir_fd)`), Wine mode only: chdir to the directory the guest names in `/proc/self/fd/N` (the stub has no fchdir)                                                            | `remote.mjs`                                   | ENOSYS, as before                                                   |
| `X86_SYSLOG=1` (Wine mode only): each system call to the browser console                                                                                                                                      | `x86-worker.js`                                | none                                                                |
| one console line per Wine-mode process at its end: the memory it made accessible                                                                                                                              | `x86-worker.js`                                | none                                                                |

Tests: `x86jit/tests/winepage-x86.c` (static musl, `tests/bin/winepage-x86`) in `m3-inkshell.mjs` (CI X86-M3, both
browsers, 6 WINE-PAGE rows) and `x86jit/tests/wine-page.mjs` (local; Wine itself with `WINE_TAR`, a trimmed Alpine
x86_64 Wine 11.21 sysroot: musl, libgcc, `wine`, `wineserver`, `lib/wine/x86_64-unix`, `x86_64-windows`, `share/wine`,
262 MB, put in the guest's /tmp; never in the repository).

**Page rows** (winepage-x86, same in [container-Chromium] and [container-WebKit]):

| Check                                                                                       | Mode off                                      | `X86_MEM=wine`                                 |
| ------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------- |
| layout                                                                                      | flat (mmap(NULL) in the 256 MB window)        | Wine (mmap(NULL) in area H, 8-10 GB)           |
| KUSER at 0x7ffe0000, 1 GB PROT_NONE low reserve, mmap(NULL) view, commit inside the reserve | refused (outside the window), as before       | OK                                             |
| fork: the child sees all of them, the parent keeps its own                                  | —                                             | OK                                             |
| fork+execve / posix_spawn / vfork+execve of an x86 ELF                                      | to the kernel (binfmt), as before             | each child on x86jit in Wine mode              |
| 10 forks + exit + wait, µs per fork (lower = better)                                        | 4,000-8,999 [Chromium], 6,400-12,400 [WebKit] | 7,100-12,000 [Chromium], 7,100-22,899 [WebKit] |

**Wine** (`wine cmd /c echo hello-page`, `WINELOADERNOEXEC=1`, new prefix, run as uid 1000 because x86jit's getuid
answers 1000 and Wine checks that its prefix and server directories are its own):

|                                                                            | Before BRIDGE-UNIX                                                                                                                                                                                                                                            | With BRIDGE-UNIX + fchdir (this PR)                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How far                                                                    | wine on x86jit in Wine mode: virtual_init, KUSER, prefix dirs (`dosdevices`, `drive_c`); fork + exec of `wineserver` **on x86jit** (Wine mode); wineserver stops: `sock_init: ERROR in sock_check_pollhup()` / `wineserver: socket: Function not implemented` | wineserver runs (its socket in `/tmp/.wine-1000/server-*`, daemon fork), wine connects to it and talks the server protocol (sendmsg/recvmsg, SCM_RIGHTS), the prefix gets `system.reg`, `user.reg`, `userdef.reg`; then **stop**: `err:virtual:virtual_init_user_shared_data failed to remap the process USD`                             |
| Exact stop                                                                 | socket (41) / socketpair (53) not forwarded                                                                                                                                                                                                                   | `mmap(NULL, 0x738, PROT_READ\|PROT_WRITE, MAP_SHARED, fd, 0)` = **-19 (ENODEV)** (syslog of the wine process, `X86_SYSLOG=1`), right after a `recvmsg` from wineserver and `fcntl(9, F_SETFD, FD_CLOEXEC)`: the fd is a section wineserver sent over SCM_RIGHTS; x86jit refuses a writable shared file map (it only makes private copies) |
| Time to the stop                                                           | 6 s [Chromium], 4 s [WebKit]                                                                                                                                                                                                                                  | 6 s [Chromium]; [WebKit] same stop and log, time not recorded (that run's later part hung)                                                                                                                                                                                                                                                |
| x86 processes                                                              | wine, wineserver, wineserver's daemon fork (most at once: 2-3)                                                                                                                                                                                                | same                                                                                                                                                                                                                                                                                                                                      |
| Memory made accessible per process                                         | wine 21.7 MB, wineserver 9.6 MB (its fork 9.6-11.2 MB)                                                                                                                                                                                                        | same                                                                                                                                                                                                                                                                                                                                      |
| Browser RSS peak during the run, above the page before it (lower = better) | +36 to +120 MB [Chromium], +63 MB [WebKit]                                                                                                                                                                                                                    | +30 to +155 MB [Chromium] (4 runs)                                                                                                                                                                                                                                                                                                        |

The same Wine sysroot on **qemu-x86_64** in the same page (the page's default x86 path, for comparison): prints
`hello-page` in **219 s** [container-Chromium] and **202 s** [container-WebKit] (PROTON-AUDIT: 347 s in CI Chromium
with the full install), browser RSS peak +194 / +122 MB. x86jit stops at the shared-memory map after 4-6 s, so the two
times are not comparable yet.

**Next stop: shared memory between processes** (the queued item after X86-BRIDGE-UNIX, with signals). Wine 11 maps a
per-process "USD" section writable and shared with wineserver (memfd passed over SCM_RIGHTS). A private copy would get past the map but not keep wineserver's writes visible; real sharing needs memory
shared between Workers (or between a Worker and the kernel's page cache). Not built here, as asked.

Fork cap: Wine reached at most 3 x86 processes before its stop, under the cap of 8; not raised (not needed yet, not
measured past it).

**Memory: how many Wine-mode processes fit** (`wine-page.mjs` part 3: Wine-sized live processes, KUSER mapped + 20 MB
touched each, started one at a time; browser RSS = the browser's whole process tree; lower = better):

|                                               | [container-Chromium]                                                                       | [container-WebKit]                                                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| page with Linux booted (`?mem=3072`), RSS     | 740-810 MB                                                                                 | 970-1,020 MB                                                                                                                             |
| Wine mode, H default (memory 4 GB each)       | 16/16 (and 24/24 in an earlier run) alive; **+32 MB per process** (792 -> 1,308 MB for 16) | **7 alive**, the 8th: `x86run: Out of memory` (the page lives); **+1,107 MB per process** (1,004 -> 8,753 MB)                            |
| Wine mode, `X86_WINE_H=256` (memory 2.25 GB)  | 24/24 alive, +29 MB per process                                                            | +1,100 MB per process as well (5 alive when an earlier, too-strict check stopped counting); a smaller H does **not** lower WebKit's cost |
| mode off (today's flat x86run, 256 MB window) | +34 MB per process                                                                         | 12/12 alive, **+591 MB per process** (987 -> 8,078 MB)                                                                                   |

What this says, and does not:

- In container Chromium a Wine-mode process costs what it touches plus ~10 MB; the 4 GB reservation is free.
- In container WebKit (WPE, Linux) every x86run Worker costs far more than it touches: ~0.6 GB in the flat mode
  **today** and ~1.1 GB in Wine mode, independent of H. The cause was not found here: a bare 4 GB or 2.25 GB
  `WebAssembly.Memory` with 20 MB touched, even with a wasm module instantiated on it, costs ~20-40 MB in the same
  browser (probe, not committed). So it comes from what x86jit does in the Worker under JSC, and is not a property of
  the reservation size. It also affects today's x86run, so it needs its own item; whether iOS Safari behaves like WPE
  is **unknown** (no device run).
- Wine itself, on the way to its stop: wine 21.7 MB, wineserver 9.6 MB accessible; natively ~55 MB per Windows
  process and ~8 processes (PROTON-AUDIT up to 21). A full run will be larger; not measured.
- The coordinator's grow-on-demand idea (small initial memory, 4 GB maximum) cannot go below 2 GB with this layout:
  KUSER_SHARED_DATA at guest 0x7ffe0000 is at linear 0x7ffe0000 in area L (identity), so every Wine process grows to
  2 GB at its first map. `X86_WINE_H` already makes the memory 2 GB + H, which is what growing on demand would reach.

**Memory strategy proposal** (measured inputs above; each is a later item, none assumed to fit):

1. Find why a WebKit x86run Worker costs ~0.6-1.1 GB (first, since it also costs today's x86run): e.g. compare RSS
   with the JIT off (interpreter), with one JIT module, and in Safari on macOS; then the iPad check below.
2. Keep Wine's sysroot on `/data` (disk), not in the guest's RAM: 262 MB of guest memory in this test.
3. Lower the guest RAM (`?mem`) when Wine runs: x86jit processes live outside the guest's memory (guest `free -m`
   "used" at the end: 10-11 MB after the x86jit Wine run, 65 MB after the qemu run).
4. Fewer processes: Wine starts wineserver, services, explorer, winedevice, plugplay... per prefix; a prefix created
   once (on /data) and `WINEDLLOVERRIDES` to skip services a program does not need.
5. A Wine layout whose memory does not reach 2 GB for every process (KUSER and the low reserve remapped out of identity)
   only if the WebKit cost turns out to scale with the memory size; the measurements above say it does not.

Later device check (not run; copy and paste on the iPad in InkShell's terminal, after this PR is on the page):
`for i in 1 2 3 4 5 6 7 8; do X86_MEM=wine x86run /tmp/winepage-x86 hold 120 & sleep 3; done; sleep 5; free -m` with
`winepage-x86` copied to /tmp first; it shows how many start before `Out of memory` or the tab reloads.

## Step 5: X86-WINE-NEXT (signals merged; Wine's stops on the page)

Branch `claude/x86-wine-next-1798461884`, on #1065 (shared memory), with #1063 (signals through the stub) merged in.
Run: `wine cmd /c echo hello-page` in the page, uid 1000, `X86_MEM=wine WINELOADERNOEXEC=1`, harness
`x86jit/tests/wine-page.mjs` (`WINE_TAR=` the Wine 11.21 sysroot, kept out of the repository). Wine does **not** print
`hello-page` yet.

Stops passed, in the order they appeared [container-Chromium]:

| stop                                                      | cause                                                                                              | fix                                                                                                                                                                                |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| wine-preloader: could not open `/lib/ld-musl-x86_64.so.1` | it opens the x86-64 loader by its absolute name; the guest's `/lib` is aarch64                     | Wine mode only: open of exactly `/lib/ld-musl-x86_64.so.1` or `/lib64/ld-linux-x86-64.so.2` opens `$X86_ROOT` + name (`remote.mjs` `openName`); kept across fork                   |
| opcode `8c` (mov r/m, Sreg)                               | Wine reads cs/ss/fs/gs                                                                             | decoder: Linux x86-64 selectors (cs 0x33, ss 0x2b, others 0) as an immediate; run-insn cases                                                                                       |
| preloader fault at 0x17ffeefbd (memset length 0xffffffc5) | x86jit laid argv/envp strings in descending order; the preloader takes `envp[0] - argv[0]` as size | strings ascending in one block (`cpu/elf.mjs`), same size so the stack is unchanged                                                                                                |
| opcode `cf` (iretq)                                       | Wine's signal return path                                                                          | user-mode iretq to cs 0x33 (interpreter); run-insn case                                                                                                                            |
| opcode `0f c5 (66)`, `0f c4` (pextrw, pinsrw)             | Wine's ntdll                                                                                       | interpreter; run-insn cases                                                                                                                                                        |
| `could not load kernel32.dll, status c0000135` (first)    | `symlink`/`symlinkat` answered ENOSYS, so the prefix's `dosdevices/c:` was never made              | both go to the stub (`symlinkat`), every mode                                                                                                                                      |
| hang 300 s, 4 processes                                   | a green thread blocked in `read` of a pipe held the whole process (Wine waits on its server pipe)  | with two or more threads, `read` tries once and the thread is parked like a socket wait (`readInto`, `sys(..., once)`)                                                             |
| opcode `0f 5b`, then `0f 5e`                              | user32 in rundll32 (wineboot)                                                                      | packed conversions (0f 5b, 0f 5a, 0f e6) and packed add/sub/mul/div/min/max/sqrt (ps, pd) with the SSE NaN rules, interpreter; run-insn cases (6,863 cases, native = interp = JIT) |

**Wine's stop now** [container-Chromium, run 28/12]: wineboot and its children run for minutes (up to 49-54 x86
processes at once, 49 ended), with `get_desktop_window failed to create desktop window` (explorer),
`NtUserRegisterClassExWOW Failed to get shared session object`, `Wine cannot find the FreeType font library`
(trimmed sysroot); the first `wine` then ends with `could not load kernel32.dll, status c0000135` (C=53; 381 s with
`timeout 900`). Next to look at: why explorer cannot create the desktop window (the shared session object is a
memfd/shared mapping between wineserver and clients: #1065's shared maps in Wine mode cover the 4 tested cases only).
After Wine ends, the page's main thread does not answer for over 90 s (the harness prints the log as seen at Wine's
end).

| numbers, `wine cmd /c echo hello-page` | container Chromium                  | container WebKit                                                                                         |
| -------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------- |
| time to stop (lower = better)          | 381 s (`timeout 900`), C=53         | page killed: the container's OOM killer ended `WPEWebProcess` at 13.7 GB anon RSS after 7 Wine processes |
| browser RSS peak, MB (lower = better)  | 6,026 (+4,611 over the booted page) | over 13,700 when killed                                                                                  |
| x86 processes at once                  | 49                                  | 7 started                                                                                                |

The WebKit result is step 4's measured cost (~1.1 GB per Wine-mode Worker in WPE), not a new failure; it is the
WebKit Worker memory item's to solve. No iPhone or iPad run.

Image placement (stop 2 of the task): Wine still logs `map_fixed_area out of memory for 0x140000000` and
`try_map_free_area ... Out of memory` and relocates its PE images (start.exe and the .exe files to low addresses,
ntdll into H); relocation works, so it is not what stops Wine. The preloader's reserve of 0x110000-0x200000000 still
fails (part of it is outside both areas) and the preloader only warns. A backed range at 0x140000000 next to area L
(2 GB) and the program's space does not fit in one 4 GB memory with identity L. `X86_WINE_PE=MB` (off by default;
`cpu/mem2.mjs`) starts area H that many MB below 8 GB, so the low reserve holds backed space above 4 GB; the program,
its stack and `mmap(NULL)` stay above 8 GB. Measured: it costs nothing per access (only constants change; the mem2 and
shm tests pass, the static-pie probe prints what it prints natively with `X86_WINE_PE=1024`), but with 1024 it did
**not** change Wine's stop (422 s, same messages): images at 0x140000000 need H to start there, which is 3 GB below
8 GB and more than H's 2047 MB. Left off.

Gates [container]: off mode identical (region hashes vs the merged base: sum_mem ba873f4f, 7zzs i 488ff1d6, python3
`print(1)` acf177d6, run-insn with the merged base's case list 653569de); run-insn 6,863/6,863; procipc both browsers:
native 32/32, x86run 22/32 (as #1063), Wine mode 29/32 (#1065: 18/24), gates 20/20 and 4/4, syslogd/logger OK; Node
tests (remote-node, runaway, region-cap, devfiles, readlink, mmap, raise, mem2, shm) all OK.

## Step 6: X86-WINE-NEXT2 (main and #1067 merged; Wine prints `hello-page` in container Chromium)

Branch `claude/x86-wine-next2-1798468060`, on step 5 (`claude/x86-wine-next-1798461884`), with `origin/main` (the
SSE4.2/JIT chain #1047-#1057) and #1067 (X86-WEBKIT-MEM: JavaScriptCore GC nudge, bulk `rep stos/movs`) merged in;
#1067 merged again at its later head, where the GC nudge is **off by default** (owner 28/12; `X86_GC_NUDGE=50` turns
it on).
Same run as step 5: `wine cmd /c echo hello-page`, uid 1000, `X86_MEM=wine WINELOADERNOEXEC=1`,
`x86jit/tests/wine-page.mjs` with the Wine 11.21 sysroot (`WINE_TAR`, kept out of the repository).

**Result [container-Chromium]: Wine prints `hello-page`** (`HELLO=1` in the guest's `/tmp/w.log`, exit `C=0`), in
320-323 s, with at most 8 x86 processes at once and browser RSS +1,077 to +1,202 MB (three runs: 320 s/+1,202 before
the copy-on-write maps' last form, 322 s/+1,137 and, at the final head with #1067's nudge-off default, 323 s/+1,077;
V8 never had the nudge on). Natively in the Alpine x86-64 chroot
the same command takes 23 s and at most 9 processes (strace). Container WebKit does not get there yet (below).

### Findings

| finding                                                         | evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | change                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the shared session object: a client's view of it was a snapshot | Wine maps every read-only view `MAP_PRIVATE` (ntdll `map_file_into_view`: on Linux a private map shows the file's pages until the process writes one); win32u maps wineserver's `__wine_session` section that way (`map_shared_session_block`, `PAGE_READONLY`). x86jit gave a private map a copy made at map time, so objects the server added later (the desktop) never appeared: `Failed to get shared session object`, `get_desktop_window failed to create desktop window` | Wine mode with the page's pool: a `MAP_PRIVATE` map of a file that has an object in the pool reads the object until the process writes a page; the write copies that page into the process's own memory and takes it out of the map (`os/shm.mjs` `cow` maps, `cowPages`; interpreter, bridge and the JIT's slow path). New procipc row `memfd_private_view`: Wine mode FAIL before (later writes not seen), OK after |
| 49-54 x86 processes at once (natively at most 9)                | win32u `get_desktop_window` starts `explorer.exe /desktop` whenever the thread has no desktop window and waits up to 10 s for it; explorer could not create the desktop (finding above), so every thread that asked started one more explorer: a respawn loop caused by the failure, not a process-creation bug                                                                                                                                                                 | none of its own: with the private maps fixed, at most 8 processes at once [container-Chromium], 7 [container-WebKit]                                                                                                                                                                                                                                                                                                  |
| "the page does not answer for 90 s after Wine ends" (step 5)    | not the page: `wine-page.mjs` left a 90 s timer per terminal read that fired anyway and marked the page crashed while it answered, and the end-of-run command was a quoted `${...}` the shell refused (no end marker, counted as a hang). Fixed, the page answers 0.1 s after Wine's end [container-WebKit]; the harness also read `C=1` out of `WINELOADERNOEXEC=1`                                                                                                            | harness only: timer cleared when the page answers, template string, `^C=` match; new row "page answers after Wine's end"                                                                                                                                                                                                                                                                                              |
| WebKit, does it still OOM (task 1)                              | one Wine-mode x86 process (`memhold-x86 20`, `tests/x86run-mem.mjs`, K=6, nudge on) costs 30 MB RSS (31 MB with `X86_WINE_H=512`; step 4 measured ~1.1 GB per Wine-mode Worker before #1067). The whole Wine run is still too big for container WebKit: see the table                                                                                                                                                                                                           | none here                                                                                                                                                                                                                                                                                                                                                                                                             |

Merges: main's `cpu/ssex.mjs` replaces this branch's pextrw/pinsrw, packed conversions and packed float math (main's
are exact and compiled); `core.mjs` keeps main's wasm-side jump cache and clears it when a shared map moves the JIT's
fast windows; #1067's bulk `rep` falls back to the element loop when its range touches a shared map. Off mode
(region hashes vs `origin/main`, Node): sum_mem 48e2a96a, 7zzs i 57353a01 and run-insn with main's case list 8093005c
are identical; python3 `print(1)` (with `PYTHONHASHSEED=0`, run from the same directory) differs, from two guest-visible
Linux-accuracy changes of step 5, not from the JIT: argv/envp strings in ascending order (`cpu/elf.mjs`) and run-node's
host `readlink` (PROTON-P1). With both put back as on main, its hash is main's (e470c4f2, 204 modules).

### Wine's stop now

GC nudge column: whether #1067's JavaScriptCore GC nudge was on in the x86 Workers (V8 is not affected by it).

| `wine cmd /c echo hello-page`          | container Chromium            | WebKit, nudge on (#1067 1a9e0ad1 default) | WebKit, nudge on (`X86_GC_NUDGE=50`, final head) | WebKit, nudge off (final head default, 2 runs) | WebKit, `X86_WINE_H=512`, nudge on |
| -------------------------------------- | ----------------------------- | ----------------------------------------- | ------------------------------------------------ | ---------------------------------------------- | ---------------------------------- |
| result                                 | **`hello-page` printed**, C=0 | stop: kernel32.dll c0000135 (C=53)        | stop: kernel32.dll c0000135 (C=53)               | page crashed before Wine ended (see below)     | page ended (WebKit closed it)      |
| time (lower = better)                  | 320-323 s (natively 23 s)     | 52 s                                      | 121 s                                            | -                                              | -                                  |
| browser RSS peak, MB (lower = better)  | 2,518-2,640 (+1,077-+1,202)   | 6,934 (+3,976)                            | 7,633 (+4,228)                                   | -                                              | 9,504 (sampled every 2 s)          |
| x86 processes at once (lower = better) | 8 (step 5: 49-54)             | 7                                         | 7                                                | -                                              | -                                  |
| page answers after Wine's end          | 0.1 s                         | 0.1 s                                     | yes                                              | -                                              | -                                  |

Nudge on, both stops follow `x86run: Out of memory` (a new Worker's memory refused) and `try_map_free_area mmap()
error Out of memory`. Nudge off, the WebKit page crashed after 7 and 10 Wine processes had started; in the second run
the container's kernel killed a process for lack of memory (16 GB for everything, while another session's WebKit test
held 3-4 GB), so the nudge-off runs say "worse than nudge on here" but not by how much in a clean container.

In container WebKit, new x86 Workers get `RangeError: Out of memory` once about 7 Wine-mode processes are alive (each
asks a 4 GB memory; the page has a budget for all of them, ~44 GB measured in step 4), and in one run the guest
kernel's own allocation failed too. Wine then misses explorer and rpcss and the prefix is not finished. Not an OOM kill
by the container any more (step 5: killed at 13.7 GB). Still logged in Chromium and not stopping it: the preloader's
low reserve and `map_fixed_area out of memory for 0x140000000` (step 5), `x86run: fault at 0x0` in one process,
32-bit `syswow64\rundll32.exe` not started (c0000135: x86jit runs 64-bit code only), no FreeType (trimmed sysroot), no
display driver (expected without X11).

Gates [container]: run-insn 9,220/9,220 (native = interpreter = JIT, also at 0x10000); procipc both browsers: native
33/33, x86run 22/33, Wine mode 30/33 (before the copy-on-write maps 32 rows: 32, 22, 29), gates 20/20 and 4/4,
syslogd/logger OK; the new row `memfd_private_view` is the added Wine-mode OK (WebKit re-run at the final head with the
nudge off by default: same counts); Node tests (remote-node, runaway, region-cap, devfiles, readlink, mmap, raise,
mem2, shm, sweep-fds, sse42-real, rep-bulk) all OK. No iPhone or iPad run.

Left: WebKit's budget for Wine-mode memories (fewer or smaller memories per Wine process, e.g. area H sized per
program, or why a busy Wine process costs ~560 MB in WebKit against ~150 MB in Chromium); Wine's speed (320 s against
23 s natively); the `fault at 0x0` process; 32-bit Windows code.

## Step 7: X86-WINE-WEBKIT (WebKit first: why Wine stops in container WebKit)

Branch `claude/x86-wine-webkit-1798599630`, on #1072 (`claude/x86-sysroot-copy-1798488399`). Same run as step 6
(`wine cmd /c echo hello-page`, `x86jit/tests/wine-page.mjs`, Wine 11.21 sysroot kept out of the repository), one
browser test at a time in the container. Logs: `X86_MEMLOG=1` (Wine mode) prints each x86 process's wasm memory size at
its start and end, and every mmap that answers ENOMEM; a sampler outside the browser read the WebKit web process's RSS
and `/proc/PID/maps` count every 2 s.

### Two limits of container WebKit (WPE 26.6), neither in Chromium

| limit                                                                                                                                                                                          | evidence                                                                                                                                                                                                                                                                                                                                                                                                                 | effect on Wine                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **wasm memory space per page**: JavaScriptCore puts every wasm memory of the web process in one space; new memories fail with `RangeError: Out of memory` once their sizes add up to ~44-46 GB | probe page [container-WebKit]: 11 memories of 4 GB, 23 of 2 GB, 39 of 1 GB, 129 of 256 MB, then `Out of memory`; a 16 MB memory with a 4 GB maximum: 400 made (the size counts, not the maximum). 9 Workers that each made and dropped a 4 GB memory, then stayed idle: only 2 more 4 GB memories could be made; after `terminate()` of the 9, 4 more were made (an ended process's memory counts until its Worker goes) | each Wine-mode process had a 4 GB memory (area L 2 GB + area H 2047 MB). With ~7 Wine processes alive plus ended ones not yet collected, new fork children got `x86run: Out of memory` (4 in one run), one running process got the same `RangeError` from an allocation of unknown size (right after, 4,352 MB in 256 MB memories could still be made) and, in another run, the kernel host's own `get buffer` (then the page crashed) |
| **`vm.max_map_count` = 65,530** (Linux default; the container's)                                                                                                                               | the web process's mappings reached 65,531 in every long Wine run; then `mprotect failed: Cannot allocate memory` (WebKit's log) and the page crashed, or the page stopped answering with RSS flat. `smaps`: tens of thousands of alternating 16 KB entries, live (`rd wr mr mw me nr`) and released (`... dd`, RSS 0), in JavaScriptCore heap regions; Chromium's renderer peaked at 5,853 mappings in the same run      | hit by both layouts, nudge on or off                                                                                                                                                                                                                                                                                                                                                                                                   |

GC log (`JSC_logGC=1`, Wine x86 Worker, 272 MB memory): after a full collection the heap is ~565 MB with ~1 MB of
objects visited, so the memory is counted about twice as live (step 6 and #1071 saw the same on the main thread); the
heap grows to ~1.1 GB before the next collection.

### kernel32.dll c0000135 (owner 28/12: "not proven caused by mmap OOM")

- **Not caused by Wine's own `mmap() error Out of memory` lines.** The same lines (`map_fixed_area out of memory for
  0x140000000`, `map_free_area couldn't map free area ... size 0x46000`) are in the Chromium runs that print
  `hello-page`: they are addresses the Wine layout does not have (between and above its two areas), and Wine falls back.
- **Caused by x86 processes that could not start** (proven both ways):
  - in container Chromium, failing 4 Wine-mode fork children with the same `RangeError: Out of memory` from the 14th
    Wine-mode machine on (local test hook, not committed; the 4 GB layout) gives WebKit's stop exactly: `wine: could not load
    kernel32.dll, status c0000135`, C=53, 38 s, the same last 3 lines; without the hook the same code prints
    `hello-page`;
  - in container WebKit with the smaller memories below, no process is refused (`K=0`: no kernel32 line in any run) and,
    with the mapping limit raised, `hello-page` prints.
- Likely mechanism (c0000135 = DLL not found): wineboot's helper processes die, so the new prefix never gets its
  `system32\kernel32.dll`. One container Chromium run at this branch's head shows the same stop without any refused
  memory, after `run_wineboot boot event wait timed out` (wineboot slower than Wine's wait: 307 s run): a second way to
  the same missing file, not an OOM.

### Change: Wine-mode memory 4 GB -> 272 MB per process (page only)

Measured first: each Wine process makes 10-67 MB accessible; in area L only KUSER_SHARED_DATA (0x7ffe0000) and, with
the 4 GB layout, Wine's low heap at 0x10000-0x110000; in area H its program, libraries, stack and mmaps.

|                                               | before                                    | after                                                                                                                                       |
| --------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| area L                                        | guest 0x10000-0x80000000 (2 GB, identity) | top 16 MB (0x7f000000-0x80000000), or down to the image of a program that is not PIE (a static x86 ELF at 0x400000 gets the 2 GB of before) |
| area H                                        | 2047 MB at 8 GB                           | 256 MB at 8 GB                                                                                                                              |
| wasm memory per Wine process (lower = better) | 4,096 MB                                  | 272 MB (`X86_WINE_L=2047 X86_WINE_H=2047`: 4,096 MB as before)                                                                              |
| Wine's low reserve (preloader)                | 0x10000-0x110000 reserved                 | not available (`preloader: Warning: failed to reserve range`); 64-bit Wine places that memory in area H                                     |

`cpu/mem2.mjs` `wineLayout(hSize, pe, lSize)`: area L = `0x80000000 - lSize .. 0x80000000` at linear 0x10000, area H
right after it; the JIT's area check uses the area's base as a constant (`jit/region.mjs`); a Wine-mode module's memory
import asks at most the machine's pages. Off mode and the 4 GB Wine layout emit the same modules as before
(region hashes [Node]: sum_mem 48e2a96a and 7zzs i 57353a01 off; sum_mem `X86_MEM=wine` 81a36b60 = base). `X86_WINE_H=64`
is too small for Wine (area H full: `mmap ENOMEM`, then a JIT trap; C=53); 128 works.

### Numbers

[container-Chromium], `wine cmd /c echo hello-page` (time and RSS: lower = better; same session, alternating):

|                                  | base (4 GB)            | this branch (272 MB)                                          |
| -------------------------------- | ---------------------- | ------------------------------------------------------------- |
| result                           | `hello-page` 3/3       | `hello-page` 5/6 (1 STOP: wineboot wait timed out, see above) |
| time                             | 175, 231, 235 s        | 157, 191, 223, 272, 311 s; STOP at 307 s                      |
| browser RSS peak over before, MB | +1,027, +1,079, +1,234 | +980 (STOP), +1,030, +1,047, +1,062, +1,227, +1,273           |
| x86 processes at once            | 7                      | 7                                                             |

Wine's time in container Chromium varies a lot between runs (step 6: 320-323 s); these runs show no difference beyond
that noise and do not exclude a small one. Two of the branch's runs (223, 272 s) had `X86_MEMLOG=1` and `X86_WINE_L=16
X86_WINE_H=256` set by hand, before they became the default.

[container-WebKit], nudge off (default), `vm.max_map_count` 65,530 unless said:

| run                                                              | result                                                                   | time  | browser RSS before -> peak, MB (lower = better) | x86 memories refused                                                            | most mappings              |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------ | ----- | ----------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------- |
| base (4 GB), `X86_GC_NUDGE=50`                                   | STOP `kernel32.dll c0000135`, C=53                                       | 44 s  | 3,388 -> 6,644 (+3,256)                         | 4 fork children (`new WebAssembly.Memory({ initial: 65536 })` in `restoreFork`) | not sampled                |
| base (4 GB), `X86_GC_NUDGE=50`, 2 more runs                      | page crashed (once after the kernel host's `RangeError` in `get buffer`) | -     | container memory used ~8.5-10 GB at the end     | 1 running process, then the host                                                | not sampled                |
| 4 GB layout, nudge off                                           | no end in 782 s, page stopped answering                                  | -     | 3,393 -> 8,990 (+5,597)                         | 0                                                                               | 65,531 from ~135 s on      |
| **this branch**, nudge off                                       | page crashed at ~160 s (mapping limit)                                   | -     | 3,395 -> 8,147                                  | **0** (K=0: kernel32 loaded)                                                    | 65,531                     |
| this branch, `X86_WINE_H=128`, `X86_GC_NUDGE=50`                 | page crashed                                                             | -     | 6,338 at the last sample                        | 0                                                                               | 51,349 (sampled every 2 s) |
| this branch, `vm.max_map_count` raised to 1,048,576 (diagnostic) | **`hello-page`, C=0**                                                    | 225 s | 1,312 -> 9,221 (+7,909)                         | 0                                                                               | 103,895                    |
| `X86_WINE_H=128`, limit raised (diagnostic)                      | **`hello-page`, C=0**                                                    | 246 s | 3,401 -> 7,715 (+4,314)                         | 0                                                                               | ~75,000                    |

At most 7 x86 processes at once in every run. Memory of each x86 Worker (`X86_MEMLOG=1`): Wine mode before, initial
65,536 pages = 4,096 MB, no maximum (current = initial); after, 4,353 pages = 272.06 MB; the shared pool (one per page)
1 -> 1.44 MB current, maximum 256 MB. "RSS before" includes the sysroot unpack's garbage when it was not collected yet
(#1072: 1.3 or 3.4 GB). The one process that stops with `fault at 0x0` in WebKit is the one step 6 saw in Chromium.

The remaining stop in container WebKit is the mapping limit, a host setting (`vm.max_map_count`) that WebKit's heap
reaches when GBs of JavaScript garbage are released; iPhone/iPad Safari have no such Linux setting and were not run.

Left: the mapping count (fewer GBs of garbage per Wine process: the x86 Workers' heaps grow to ~2x their memory before
collecting, the interpreter and syscalls make the garbage; or fewer Workers made and ended per Wine process); the
`fault at 0x0` process; 32-bit Windows code; Wine's speed.
