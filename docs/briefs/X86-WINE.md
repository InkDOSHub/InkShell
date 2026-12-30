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
`wine: could not exec wineserver` (run-node has no `clone(CLONE_VFORK)`/exec). Details: X86-MEM-DESIGN section 10.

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
