# X86-BRIDGE-SHM: memory shared between x86 processes (Wine mode)

Wine on the page (x86run, `X86_MEM=wine`, PR #1062) stopped at `err:virtual:virtual_init_user_shared_data failed to
remap the process USD`: `mmap(NULL, 0x738, PROT_READ|PROT_WRITE, MAP_SHARED, fd, 0)` = ENODEV, `fd` being the USD
section wineserver passed over SCM_RIGHTS. #1055 had also found, under x86run: MAP_SHARED|MAP_ANONYMOUS not shared
across fork, `memfd_create` ENOSYS, `shm_open` + mmap ENODEV. This item makes all four work, **in Wine mode only**.

Labels: [container-Chromium] = Playwright Chromium 159 (Linux); [container-WebKit] = Playwright WebKit 26.6 (Linux WPE
build, **not iOS**); [Node] = Node 22.24. Shared 4-core host, so times are ballpark. Nothing here ran on an iPhone or
iPad.

## 1. What Wine needs (Wine source, `dlls/ntdll/unix/virtual.c`, `server/mapping.c`)

- wineserver makes the USD section (a memfd or temp file), maps it `PROT_WRITE, MAP_SHARED` and keeps writing the
  time fields into it (`set_user_shared_data_time`, on its requests and timers).
- The first Wine process (`virtual_init_user_shared_data`) maps it `RW, MAP_SHARED` at any address, fills processor
  and system fields, and unmaps it. Every Wine process then maps it again **read-only at 0x7ffe0000**
  (`virtual_map_user_shared_data`, `MAP_SHARED|MAP_FIXED`) and reads the time from it (GetTickCount and friends).
- So: wineserver's writes must reach every client while they run (exact, both running at once), a client's writes must
  reach the object for later clients, and the same object can be mapped twice in one process. Wine 10+ also has a
  session mapping (window/desktop objects) that wineserver writes and clients map read-only, the same shape.

## 2. Design

Each x86 process is its own Worker with its own wasm memory. Options for MAP_SHARED between them:

| Option                                                                                                       | Verdict                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) one shared buffer per shared object; the guest range is read/written through it (a check on the address) | **chosen**: exact between Workers, same object twice in one process works, cost only where the address is outside the fast windows                                                                                   |
| (b) copy-on-sync (copy the range at syscalls, futex, known points)                                           | rejected: not exact. wineserver writes the USD time while clients run without a syscall between their reads; two maps of one object in one process would differ until the next sync                                  |
| (c) each process's wasm memory a SharedArrayBuffer and share pages                                           | impossible: wasm has no way to alias a page of one memory into another (no mmap of memory into memory); two Workers can share a whole memory, but each x86 process needs its own 2-4 GB layout and fork needs a copy |
| (d) kernel-backed: read/write the memfd through the stub at sync points                                      | rejected: a bridge round trip is 130-560 µs ([container-*], #1059 sockcost), and it is (b) with a slower copy                                                                                                        |

How (a) is built (`x86jit/os/shm.mjs`, MIT, own code):

- **Pool**: one shared `WebAssembly.Memory` per page (1 MB, grows to 256 MB). `inkwasi-run.js` makes it at the first
  x86 program whose environment has `X86_MEM=wine`, and passes it in the start message of every x86 Worker and of every
  fork. Other programs never get one. A table in the pool holds each object: refs (processes), block, size, dirty,
  kind, and the kernel file's (dev, ino) or an anonymous id; a lock word guards it.
- **mmap**: in Wine mode, `MAP_SHARED|MAP_ANONYMOUS` makes an anonymous object; `MAP_SHARED` of a regular file finds
  or makes the object for its (dev, ino) (fstat through the stub), filled from the file (pread) the first time. A
  read-only shared map of a file no process maps shared yet keeps the private copy of before (fonts, caches). munmap,
  a new map over the range and the process's end let go of the object; fork passes the maps on, and the parent takes
  the child's reference at fork time.
- **memfd_create** is the stub's (x86-64 319 -> aarch64 279): a real kernel memfd, so passing it over SCM_RIGHTS and
  mapping it in another process gives the same (dev, ino) and the same object. `shm_open` is an open of `/dev/shm/...`
  and needed nothing new. `ftruncate` was already the stub's; a map after the file grew reads its new part.
- **JIT** (`jit/region.mjs`, Wine layout only): the existing two-area check keeps its form; with a shared map its
  constants change so that area L's fast window ends below the lowest shared map in L and area H's starts above the
  highest one in H. An address outside the windows is checked inline against each shared map (their bounds are
  constants: any change of the maps drops the compiled regions); a non-shared address is translated inline, and only
  an access to a shared byte calls `shAcc` (import 0, which the Wine layout never used: it has no TLB). A load copies
  from the pool to a scratch page after area H, a store from the scratch to the pool; aligned 4- and 8-byte accesses
  use one `Atomics` access, so a reader never sees half of a value. **With no shared map the code is byte for byte
  that of before**, in Wine mode as in the flat mode.
- **Interpreter and bridge**: `mget/mset/xget/xset` (interpreter) and `remote.mjs`'s buffer copies (`bytesAt`, `putAt`)
  read and write shared bytes in the pool.
- **The kernel file** (decided): between x86 processes the maps are exact. The file gets the object's bytes back when a
  process reads or preads it through the kernel (only when the object changed) and when a process lets go of its last
  map of the object (munmap, execve, exit; through a descriptor kept at the map, close-on-exec, 512 or above). A map
  reads the file when the object is made. Not exact: a `write()` to the file through the kernel while it is mapped is
  not seen by the maps (Wine does not write its sections that way).

Off by default: every piece above runs only on a machine with the Wine layout and a pool. Without `X86_MEM=wine`, no
pool is made, the JIT never reaches the Wine branch, and `mmap(MAP_SHARED, PROT_WRITE)` of a file still answers ENODEV.

X86-WINE-NEXT2 (`docs/briefs/X86-WINE.md` step 6): a `MAP_PRIVATE` map of a file that has an object in the pool is
routed to the object too (`cow` maps): reads see what other processes write, as Linux shows a private map the file's
page cache, and a write (interpreter, bridge or the JIT's slow path) first copies the page into the process's own
memory and takes it out of the map. Wine needs it: its read-only views are `MAP_PRIVATE` (ntdll `map_file_into_view`),
so every client's view of wineserver's session memory was a snapshot. A private map made before any process maps the
file shared stays a private copy. procipc row `memfd_private_view`.

Not covered (Wine has not needed them so far): futex on shared memory, `lock`-prefixed read-modify-write on a shared
byte from two Workers at once (the load and the store are two accesses), instruction fetch from a shared map, x87/
fxsave and a few bridge paths (epoll, futex structs) that read guest memory directly, PROT_READ enforcement, `mremap`.
A Worker that dies without exiting leaves its references (the pool block is not freed).

## 3. Cost [Node] (`x86jit/tests/shm.mjs`, `tests/bin/shm-x86`; ns per loop step of 2 loads + 1 store, lower = better; 3 runs, N = 2,000,000)

| Where                                                                         | No shared map | With shared maps in L and H |
| ----------------------------------------------------------------------------- | ------------- | --------------------------- |
| heap (area L, fast window)                                                    | 6.0-8.0       | 6.4-12.0 (noise)            |
| private map in area H below the shared one (outside the window: inline check) | 2.4-3.0       | 8.4-9.0                     |
| MAP_SHARED anonymous map (pool, `shAcc`)                                      | -             | 255-280 (~85 ns per access) |

When no shared map exists the cost is zero by construction: the region hashes are identical (below), and the timings of
7zzs `i` and python3 `print(1)` [Node], 8 interleaved runs each: base 931 / 555 ms, this branch 907 / 528 ms (noise).
A shared access costs a JS call; that is fine for the USD (a few reads per GetTickCount) and would not be for a hot
shared buffer. If that is ever needed: wasm multi-memory (the pool imported as a second memory) instead of the call.

## 4. Results

**#1055 harness** (`x86jit/tests/procipc-page.mjs`, `ONLY=x86run`, new `WINE=1` column = `X86_MEM=wine x86run`; native
reference 24/24 in every run):

|                                   | x86run (unchanged)         | x86run, X86_MEM=wine |
| --------------------------------- | -------------------------- | -------------------- |
| mapshared_anon_fork               | FAIL (parent sees 1)       | **OK** both browsers |
| memfd_two_maps (two maps + pread) | FAIL (memfd_create ENOSYS) | **OK** both browsers |
| memfd_scm_shared (Wine's shape)   | FAIL (memfd_create ENOSYS) | **OK** both browsers |
| shm_open (fork + reopen)          | FAIL (mmap ENODEV)         | **OK** both browsers |
| all rows [container-Chromium]     | 11/24 (as #1059)           | 18/24                |
| all rows [container-WebKit]       | 11/24 (as #1059)           | 18/24                |

The 8 socket gates of #1059 and the busybox syslogd/logger check still pass in both browsers. The flat x86run column
is the same 11 rows as on #1059. The Wine-mode column also passes execve, posix_spawn and vfork (an x86 ELF stays on
x86jit there, #1062); its remaining fails are signals (kill_handler, sigchld, tgkill_thread, sigsegv_handler, the
X86-BRIDGE-SIG item), eventfd and fixed_maps (the 1 GB reserve at 4 GB is outside both areas). Two fixes came with
this: `writev` stopped at an empty first vector, so musl's flush lost its data and looped (seen as a hang at exit of
every Wine-mode row); and the `shm_open` row now removes a stale name first (x86jit's getpid is always 1000, so a failed
run's name blocked the next run).

**Wine** (`x86jit/tests/wine-page.mjs`, `wine cmd /c echo hello-page`, Wine 11.21 Alpine sysroot, new prefix):

|                                 | [container-Chromium]                                                  | [container-WebKit]    |
| ------------------------------- | --------------------------------------------------------------------- | --------------------- |
| USD maps                        | RW map at any address + read-only map at 0x7ffe0000: both OK (syslog) | same (same log)       |
| Time to the next stop           | 18 s                                                                  | 8 s                   |
| Browser RSS peak above the page | +57 MB (H default), +206 MB (H 256 MB)                                | +1,057 MB / +1,332 MB |
| x86 processes at once           | 2-3                                                                   | 3                     |
| Accessible memory               | wine 21.7 MB, wineserver 9.6 MB (fork 11.2 MB), wine-preloader 8.0 MB | same                  |

**Wine's next stop** (same in both browsers): past `virtual_init_user_shared_data`, Wine sets up the prefix and starts
wineboot, then:

1. `run_wineboot failed to start wineboot 1`: wineboot is started through `wine-preloader`, a static x86 program
   (on x86jit, Wine mode), which cannot reserve 0x110000-0x200000000 (outside the two areas) and then opens its
   interpreter by its absolute name, `/lib/ld-musl-x86_64.so.1: could not open` (the guest's /lib is aarch64; the
   sysroot's loader is not found from inside the preloader).
2. The `wine` process goes on: `map_fixed_area out of memory for 0x140000000-0x140046000` (an EXE's preferred base,
   between areas L and H), `try_map_free_area mmap() error Out of memory` in 0x100000000-0x3ffff0000, and then
   `x86run: opcode 8c at 0x27f6cb795 not decoded` (mov from a segment register, not in x86jit's decoder).

## 5. Gates and identity

- Off-mode identity [Node], region hashes, #1062 head (2136c7c6) vs this branch, all identical:
  `sum_mem.10000000` 1 module ba873f4f..., `7zzs i` 42 modules 488ff1d6..., python3 `print(1)` 11 modules acf177d6...,
  `run-insn` 32,364 modules 653569de... (6,693 cases native = interpreter = JIT). Wine mode with a pool and no shared
  map: `7zzs i` 42 modules 1a3186... and python3 `print(1)` d4345a8c..., identical to the base in Wine mode.
- CI: `x86-m3.yml` runs `tests/shm.mjs` (Node) and the four Wine-mode rows as gates (`WINE_GATE`).
