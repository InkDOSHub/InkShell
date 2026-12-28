# X86-MEM-DESIGN: x86jit memory model options for Wine (design only)

Area: `x86jit/` (MIT). The owner authorized a **design study only** (27/12): no product code changes. It follows
X86-WINE (stop 4, #1046). Labels: [native] = this container (x86_64, Alpine wine 11.21-r0 in a chroot);
[Node] = Node 22.24; [container-Chromium] = Playwright Chromium 159 (Linux); [container-WebKit] = Playwright WebKit 26.6
(Linux build, **not** iOS); [source] = code read; [spec] = vendor docs. Throwaway prototypes lived in the session
scratchpad and are not committed. The host was shared with other jobs (load ~3.5 on 4 cores), so the timings are the
best of 9 interleaved rounds and still vary by about 20%.

## 1. Problem

**What Wine does with memory** [source: Wine `dlls/ntdll/unix/virtual.c`, `loader/preloader.c`]:

- At start, Wine reserves everything below 8 GB that is free: `reserve_area(0x10000, 0x200000000)` with
  `PROT_NONE | MAP_NORESERVE`, halving each failed range. The preloader reserves the same range (DOS area
  0x10000 plus 1 MB, then 0x110000 up to 8 GB). Under x86jit the preloader is skipped (`WINELOADERNOEXEC=1`), so
  `virtual_init` runs the same reservation itself.
- Then it asks for a 1 MB anonymous block with no address (`view_block`). It asserts that this works.
- Wine finds the top of the address space by probing `mmap(MAP_FIXED_NOREPLACE)` at 2^63, 2^62 … 2^32. The limit is
  twice the first address that maps or gives EEXIST. If none does, the limit is 4 GB (0xffff0000). **The emulator
  decides this limit through how it answers mmap.**
- KUSER_SHARED_DATA must be at the fixed address 0x7ffe0000. It is one page, mapped first and then remapped
  `MAP_SHARED` from a wineserver section (`virtual_map_user_shared_data`). 0x7fff0000 and 0xfffe0000 are marked
  "blocked" in Wine's own bookkeeping only. A 64-bit exe can ask for more address space; Wine then reserves
  0x7ff000000000 to 0x7ff600000000 (24 GB, `set_large_address_space`).

**What happens under x86jit** [Node, X86-WINE]: x86jit answers ENOMEM to every probe, so Wine uses a 4 GB limit.
It then reserves all of the free window: 238 MB in 17 pieces. The 1 MB view block finds no room, and Wine stops at
`Assertion failed: view_block_start != MAP_FAILED` (stop 4). A local probe that left the window free got past that
point and stopped at `failed to map the shared user data` for 0x7ffe0000, which is outside the window.

**Today's layout** [source: `cpu/consts.mjs`, `cpu/machine.mjs`, `jit/region.mjs`]:

- There is one non-shared wasm32 memory per program: bytes 0 to 64 KB hold the CPU state, then a 256 MB guest
  window, then a 256 KB software TLB and the profile counters.
- `BASE = WIN = 0x10000`, so linear address = guest address for guest 0x10000 to 0x10010000. An address below 64 KB
  or past the window faults.
- The default JIT path (`tlb: false` in `x86-worker.js`) checks each access with a subtract, a compare, a branch to
  `unreachable` and a wrap. X86-POC measured that removing this check would give about +15% on `7zzs b`.
- The window is 256 MB because it is a per-program `initial` allocation. One window per Worker, times up to 8 fork
  children (`MAX_KIDS`), must fit beside the 1 GB guest Linux on the iPhone.
- **A JIT TLB mode already exists** (`MEM=tlb`): a direct-mapped TLB of {tag, addend} in wasm memory, an inline hit
  check and a JS fill. Its fill still maps to the flat window.
- **mmap zero-fills every mapping, reservations included.** `munmap` never gives a range back to `mmapAlloc`.
  `mprotect` and `madvise` do nothing. An access outside the window ends the program with a JS error, not SIGSEGV.

## 2. Real Wine requirements vs hypotheses

Native measure [native]: `wine64 cmd` with an existing prefix, held open after `echo hello`, then `/proc/PID/maps`
and `smaps` read, and one `strace -f -c` of `wine64 cmd /c echo hello`.

| Process (one run)                                     | Mapped (VSZ)  | of it PROT_NONE reserve | Accessible    | RSS              |
| ----------------------------------------------------- | ------------- | ----------------------- | ------------- | ---------------- |
| cmd.exe                                               | 32,811 MB     | 32,755 MB               | 55 MB         | 11.8 MB          |
| start.exe, services, svchost, plugplay, winedevice x2 | ~32.8 GB each | ~32.7 GB each           | 36–74 MB each | 6.3–14.4 MB each |
| wineserver                                            | 16 MB         | 0                       | 16 MB         | 14.3 MB          |
| **all 8 processes**                                   |               |                         | **~390 MB**   | **~87 MB**       |

cmd.exe's accessible memory sits in about 7 clusters: low 0x10000–0xb10000 (10.5 MB of NLS files, apiset, heaps),
KUSER at 0x7ffe0000, cmd.exe at its preferred base 0x140000000 (1.9 MB), the PE DLLs at 0x6ffffe790000–0x6ffffffff000
(18 MB, placed top-down by Wine under a 47-bit limit), the Unix side (ntdll.so, musl and libraries, 24 MB, where Linux
puts `mmap(NULL)`), and the stack. strace counted 8,624 mmap, 4,432 munmap, 4,296 mprotect, 17 fork, 36 clone,
13 execve, 644 sendmsg, 9 socketpair, 2 memfd_create and 11 tgkill.

| Required (evidence)                                                                                                                              | Hypothesis / future (why not proven)                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Room for the Unix side's `mmap(NULL)` outside Wine's low reserve.** Evidence: stop 4 [Node]                                                    | **A sparse 47-bit space.** Wine adapts to the limit the emulator reports (4 GB under x86jit). The stop-4 run went on with that limit until the view block. The 0x6fff…/0x7ff0… addresses are Wine's choice on a 47-bit host [source] |
| **KUSER_SHARED_DATA at fixed 0x7ffe0000.** Evidence: stop after 4 [Node], `virtual.c`                                                            | **Guest addresses above 4 GB.** Needed only by exes that have a fixed base (0x140000000) and no relocations. Wine relocates the others. Not measured on real games                                                                   |
| **PROT_NONE/NORESERVE reservations must cost no memory.** Evidence: 32.7 GB reserved per process vs 55 MB accessible [native]                    | **Page protections that fault** (guard pages, write watch, SEH on access violation). x86jit enforces none today. No evidence that cmd needs them. .NET runtimes and games probably do. Not measured                                  |
| **Real backing only for touched pages: ~55 MB accessible, ~12 MB RSS per Windows process; ~8 processes.** Evidence: table above [native]         | **Real shared memory between processes** (USD `MAP_SHARED`, 2 memfd). Wine maps it. Whether a private copy is enough has not been tried                                                                                              |
| **munmap'd ranges reusable** (4,432 munmap per run [native]). Today's allocator never reuses them [source]                                       | DXVK/VKD3D-Proton: future, and not viable on WebGPU (PROTON-AUDIT)                                                                                                                                                                   |
| **Fork/exec that follows the maps.** 17 fork, 13 execve [native]. Today fork copies [lo, brk), [mmapTop, stack) and misses fixed maps (X86-WINE) | 32-bit (WoW64) programs: later (owner)                                                                                                                                                                                               |
| Not memory, but it blocks the next step: unix sockets with SCM_RIGHTS (PROTON-AUDIT P2)                                                          |                                                                                                                                                                                                                                      |

The deciding fact: **Wine needs about 4 GB of address room and a separate area for its Unix side, not 47 bits.**
The real memory it touches is about 55 MB per Windows process.

## 3. Alternatives

Per-access costs are from section 5: min ns per access, sequential / random over 16 MB, on
[container-Chromium | container-WebKit].

|                                                                   | How it works                                                                                                                                                                                                                                                                                                                | Satisfies                                                                 | Cost per access vs today (0.43/1.43 \| 0.40/1.48 ns)                                                                                      | Code and effort [estimate]                                                                                              | Risks                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **(a) Bigger flat window** (1–4 GB wasm32)                        | Same check with a bigger limit; identity map                                                                                                                                                                                                                                                                                | KUSER only                                                                | **same** (flat on a 4 GB memory: 0.36/1.46 \| 0.45/1.45)                                                                                  | ~1 day                                                                                                                  | **Fails stop 4 alone.** Wine reserves every free byte below its limit, so `mmap(NULL)` has no room. It must be combined with (d)                                                                                                                                |
| **(b) Software page table** (4 KB pages behind the existing TLB)  | `tlbFill` walks a per-process table instead of `lin()`. The JIT fast path is the existing `MEM=tlb` code                                                                                                                                                                                                                    | Everything, plus protections, lazy file maps and a basis for shared pages | **+1.3–1.9 ns** (tlb 1.68/3.02 \| 2.05/3.35). Real JIT, `7zzs b`, `MEM=tlb` vs flat [Node]: rating 905–1044 vs 1225–1409, **−25 to −36%** | Moderate. The fast path exists; add a table, faults to SIGSEGV, and a page allocator                                    | Slowest. Its TLB fill and miss paths are in JS                                                                                                                                                                                                                  |
| **(c) memory64**                                                  | Guest = linear up to 8–16 GB, one compare; x86jit places the Unix side above Wine's 8 GB                                                                                                                                                                                                                                    | Room above 8 GB, KUSER, exes at 0x140000000                               | Chromium **same** (0.47/1.47); WebKit **+0.2–0.35 ns** (0.75/1.70)                                                                        | Moderate: i64 addresses in every emitted access, and a second module flavour                                            | **Maybe on the owner's devices**: the iPhone ran iOS 27.3 in the README's background test (LIMITS' bench of 7/12 was on 27.2.1); unmeasured there. Safari has it since 27.3, "at a performance cost" [spec]. Not sparse: the linear size is real virtual memory |
| **(d) Two-segment window, "reserve is not commit"** (recommended) | One wasm32 memory: segment L = guest 0x10000 to ~2.25–3 GB, identity (holds KUSER and Wine's reserve). Segment H = the ELF, interpreter, `mmap(NULL)` and stack at a high guest base, e.g. 0x7f0000000000, placed in linear memory after L. PROT_NONE maps are bookkeeping only, with no zero-fill. Freed ranges are reused | All the "required" rows except shared memory                              | L side **+0.1–0.2 ns** (0.61/1.48 \| 0.55/1.57). H side **+0.4–0.9 ns** (1.29/2.00 \| 0.95/1.90)                                          | ~3–5 days: layout per machine instead of constants, 88 `lin()` call sites, the check emitter, mmap/munmap, fork by maps | 4 GB wasm32 memory on iOS is unmeasured. No protections. Shared memory between processes still missing                                                                                                                                                          |
| (e1) Blink's design (ISC)                                         | 4-level page table + 16-entry TLB, or "linear" identity + skew on hosts with a huge address space [source: Blink README]                                                                                                                                                                                                    | = (b) or a native-only (a)                                                | as (b)                                                                                                                                    | —                                                                                                                       | Linear mode needs host virtual memory a page does not have                                                                                                                                                                                                      |
| (e2) v86 (BSD-2)                                                  | `tlb_data[addr >> 12]` with valid/readonly flags on every access [source: `cpu.rs`]                                                                                                                                                                                                                                         | = (b)                                                                     | as (b)                                                                                                                                    | —                                                                                                                       | —                                                                                                                                                                                                                                                               |
| (e3) box64, FEX (MIT)                                             | Guest address = host address (native mmap)                                                                                                                                                                                                                                                                                  | —                                                                         | —                                                                                                                                         | not possible in wasm                                                                                                    | —                                                                                                                                                                                                                                                               |
| (f) qemu-x86_64 in the guest                                      | The kernel gives the full 47-bit space, sockets and shared memory                                                                                                                                                                                                                                                           | Everything; **it already runs Wine in the page**                          | slow (not compared per access)                                                                                                            | none                                                                                                                    | 347 s for `cmd /c echo` [CI-Chromium, PROTON-AUDIT]                                                                                                                                                                                                             |
| (g) x86jit in the kernel (spec M3)                                | The kernel's page tables through the same inline TLB                                                                                                                                                                                                                                                                        | Everything Linux does                                                     | as (b)                                                                                                                                    | Kernel work (GPL side), large                                                                                           | The long-term answer, not a step                                                                                                                                                                                                                                |

## 4. Browser facts

|                                                     | Node 22.24 [Node]                 | Chromium 159 [container-Chromium]          | WebKit 26.6 [container-WebKit] |
| --------------------------------------------------- | --------------------------------- | ------------------------------------------ | ------------------------------ |
| Largest wasm32 memory                               | 4 GB (initial and grow)           | 4 GB                                       | 4 GB                           |
| RSS of a new 4 GB memory, then after touching 55 MB | +2 MB, then +61 MB                | +4 MB, then +66 MB (all browser processes) | +8 MB, then +64 MB             |
| memory64 module 4–8 GB, load/store past 4 GB        | OK (also 16 GB)                   | OK; 16 GB: "Out of memory"                 | OK (also 16 GB)                |
| memory64 JS API                                     | `index: 'i64'`, Number (old form) | `address: 'i64'`, BigInt                   | `address: 'i64'`, BigInt       |

So in all three, untouched pages of a large memory cost almost nothing, and "reserve is not commit" comes free
from the OS **if x86jit does not zero-fill reservations**.

[spec]: Chrome has had memory64 since 133 and Firefox since 134. Safari added it in 27.3 ("more than 4 GB of memory
when the device allows", "at a performance cost relative to 32-bit memories", WebKit blog). caniuse still lists
Safari up to 26.5 as not supporting it. The container's WebKit 26.6 is a Playwright Linux build that already accepts it.

**The real iPhone and iPad cannot be measured here.** For later (not asked now), paste this in Safari's address bar:

```
data:text/html,<pre id=o></pre><script>let r=[navigator.userAgent];for(const g of [1,3,4]){try{new WebAssembly.Memory({initial:g*16384-(g>3)});r.push('wasm32 '+g+' GB ok')}catch(e){r.push('wasm32 '+g+' GB: '+e.message)}}for(const g of [5,8]){try{new WebAssembly.Memory({address:'i64',initial:BigInt(g*16384)});r.push('memory64 '+g+' GB ok')}catch(e){r.push('memory64 '+g+' GB: '+e.message)}}o.textContent=r.join('\n')</script>
```

This line printed all "ok" in container Chromium and WebKit. If Safari refuses `data:` URLs, the same script can go
on a test page later.

## 5. Performance

**Micro benchmark** (prototype, hand-emitted wasm). Each loop step makes one i64 load and one i64 store, each
translated. Addresses are sequential or random (LCG) over 16 MB. ns per access, min of 9 rounds (seq / random); smaller is better.

| Scheme                         | [Node]           | [container-Chromium] | [container-WebKit] |
| ------------------------------ | ---------------- | -------------------- | ------------------ |
| no check (unsafe floor)        | 0.45 / 1.45      | 0.40 / 1.45          | 0.38 / 1.45        |
| **today's flat check**         | 0.51 / 1.56      | 0.43 / 1.43          | 0.40 / 1.48        |
| flat check on a 4 GB memory    | 0.42 / 1.52      | 0.36 / 1.46          | 0.45 / 1.45        |
| (d) two segments, access in L  | 0.77–1.14 / 1.57 | 0.61 / 1.48          | 0.55 / 1.57        |
| (d) two segments, access in H  | 0.86 / 2.06      | 1.29 / 2.00          | 0.95 / 1.90        |
| (b) product TLB, inline hit    | 1.29 / 3.12      | 1.68 / 3.02          | 2.05 / 3.35        |
| (b) 2-level table walk, no TLB | 1.34 / 2.96      | 1.96 / 2.88          | 2.05 / 2.95        |
| (c) memory64, guest at > 4 GB  | 0.40 / 1.46      | 0.47 / 1.47          | 0.75 / 1.70        |

**Real program** [Node]: `7zzs b 1 -mmt1 -md18` under `run-node.mjs`, 3 interleaved pairs, rating (bigger is
better): flat 1398 / 1409 / 1225, `MEM=tlb` 1044 / 890 / 905.

**Whole-program estimate** for 7zzs (X86-POC: 34.6 G instructions, 22% touch memory, so about 7.6 G accesses in
~27 s):

| Scheme                       | Extra time per access            | Estimate                                            | Measured           |
| ---------------------------- | -------------------------------- | --------------------------------------------------- | ------------------ |
| (b) TLB                      | +1.3–1.9 ns                      | +35–50% time                                        | rating −25 to −36% |
| (c) memory64                 | WebKit +0.2–0.35 ns, Chromium ~0 | +6–10% WebKit                                       | —                  |
| (d) for programs that opt in | L +0.05–0.2 ns, H +0.4–0.9 ns    | +2–5% for L-heavy code, up to +25% for H-heavy code | —                  |

**(d) is opt-in, so 7zzs and every program that works today pay 0%.** The H cost could be cut by ordering the check
by the segment the block's code lives in, or with the existing per-register page cache. That is unmeasured.

## 6. Compatibility risks and impact on what already works

- **Opt-in.** Choose the layout per machine at load time: the Wine layout only for `wine`/`wine64`, or with an
  explicit `X86_MEM=wine`; everything else keeps today's constants. The 16-row matrix (steamcmd, busybox, glibc dyn,
  threads, x87, …), python3, 7-Zip and the program sweep then run the same code with the same check. The region hash
  stays as it is for the default layout. Only Wine-mode regions differ.
- **Fork.** Today's copy ([lo, brk), [mmapTop, stack)) is kept for the default layout. In Wine mode fork must copy
  the accessible maps only (~55 MB per Windows process [native]), not the reservations. Wine forks 17 times per
  run, most of them followed by exec. Spawn (X86-M4b) avoids the copy.
- **Threads.** They are not parallel today and share one memory in one Worker, so the model does not change them.
  A real SharedArrayBuffer memory (for parallel threads or shared memory between processes) is a separate decision.
  Only (b)/(g) lead there.
- **Signals.** There is no SIGSEGV on a bad access today; with (d) it stays that way. Wine's guard pages and write
  watch need (b).
- **File mmap.** It stays an eager copy (`mmapFile`). With ~42 MB of DLLs and .so files per Windows process, about
  8 processes cost ~400 MB of copies, against ~87 MB RSS natively, because native file pages are shared and lazy.
- **iPhone memory.** The guest Linux has 1 GB and the Safari tab is killed past its limit (PROTON-AUDIT: iPhone
  1984 MB, iPad 3008 MB). Each Wine process is a Worker with its own memory. The address room is cheap (section 4),
  but the touched pages, eager file copies and V8 per Worker are not. **8 Wine processes probably do not fit on the
  iPhone at all**, whatever the model. The iPad is uncertain. Nothing here was measured on a device.

## 7. Tests needed before any change is accepted

1. `tests/run-insn.mjs` equivalence and `region-hash.mjs` unchanged for the default layout.
2. The x86 matrix (16 rows) and the x86 program sweep: same results, default layout.
3. `tests/mmap.mjs` plus new lines: PROT_NONE reservation without zero-fill, munmap reuse, NOREPLACE in each
   segment, ENOMEM between segments, Wine's probe gives the intended limit.
4. Fork and threads: `fork-x86`, `fork-low`, `threads-x86`, `threads-glibc`, `wait-x86`, plus a fork with a fixed map in Wine mode.
5. Speed gates: `7zzs b` rating, `sum_mem`/`sum_call` MIPS, python3 start: no change in the default layout
   (interleaved pairs, ±noise); Wine-mode MIPS reported.
6. Wine ladder in run-node: stop 4 passes, KUSER maps, the next stop is recorded in X86-WINE.
7. Device: the section 4 line on the iPhone and iPad, then x86run in the page with a 3 GB layout, and its tab memory.

## 8. Recommendation for the owner's decision

**Honest answer first:** Wine on x86jit in the page is **not reachable at acceptable cost now**. The memory model is
the first of at least four blockers: unix sockets with fd passing, shared memory between processes, signals between
threads, and ~8 processes' memory on a 1 GB iPhone. Wine already runs in the page on qemu-x86_64, at ~350 s for
`cmd /c echo`.

**If the owner wants to keep walking the Wine ladder on x86jit: option (d), the two-segment layout, opt-in for
Wine only.**

- _Why:_ it meets every required row except shared memory. It runs on every browser today (wasm32). It costs
  nothing for programs that work now. For Wine it is close to flat speed (+0.1–0.9 ns per access vs +1.3–1.9 ns
  for a page table, which cost 25–36% on 7zzs).
- _Cost:_ about 3–5 days of agent work [estimate]. Speed: 0% by default, and a few % to ~25% for Wine processes [estimate].
- _Uncertain:_ whether iOS Safari gives a 3–4 GB wasm32 memory per Worker; whether Wine works with a private USD
  copy; whether real games need fixed bases above 4 GB or page protections (then (b) is needed, at its measured cost);
  device memory for ~8 processes.

**Staged plan:**

1. _Small and reversible:_ in run-node only, behind `X86_MEM=wine` (default off), add PROT_NONE as bookkeeping
   (no zero-fill), munmap reuse, and the per-machine two-segment layout. Gate: tests 1–6. Result: Wine's next stop
   recorded. Revert = remove the flag path.
2. Unix sockets + SCM_RIGHTS (its own item, PROTON-AUDIT P2).
3. Decide shared memory with data: try Wine with a private USD copy. If it needs real sharing, (d) is not enough,
   and the choice becomes (b) for Wine processes or (g).
4. Only then the page path (x86-worker) and the device test of section 4. (c) can replace (d) later if Safari's
   memory64 proves cheap on the device.

## 9. Step 1 result (owner authorized step 1 only, 28/12)

**What was built** (option (d), opt-in, test runner only): `X86_MEM=wine node x86jit/run-node.mjs PROG`. Without the
switch nothing changes. The page (`x86-worker.js`, `remote.mjs`) never picks the layout; its files only got the `?v=`
raises the version rule asks for.

- `cpu/mem2.mjs` (new): the layout and its helpers. One 4 GB wasm32 memory (65,536 pages). **Area L** = guest
  0x10000 to 0x80000000, identity like the flat window: Wine's low reserve and KUSER_SHARED_DATA. **Area H** = guest
  0x200000000 (8 GB) to +2 GB-64 KB at linear 0x80000000: a PIE program (bias 8 GB + 4 MB), its interpreter,
  `mmap(NULL)` and the stack. Any other address faults / gets ENOMEM. No TLB and no JIT profile area (MEM=tlb is refused).
- "Reserve is not commit": a `clean` list (never made accessible, so still zero) and a `lazy` list (PROT_NONE maps
  whose zeroing waits for `mprotect`). An anonymous PROT_NONE mmap writes nothing; an accessible mmap zeroes only its
  non-clean part; `mprotect` to an accessible protection zeroes the lazy part.
- `mmap(NULL)` = the highest free gap of area H below the stack (munmapped ranges are reused, like Linux top-down).
- The JIT: in `jit/region.mjs` `linear()`, only when `m.mem2` is set, a second check flavour: area L (subtract +
  compare, as today), else area H (subtract + compare + add), else trap. The interpreter and syscalls use `lin`, now
  a binding that `makeMachine` sets once per machine (the flat function unless the layout is given).
- **Why H starts at 8 GB** [Node, measured]: the first try put H at 0x7f0000000000. Wine's top probe then answered
  4 GB, and Wine sized its page-protection table from it. Its first `mmap(NULL)` view above 4 GB stopped at
  `Assertion failed: end <= pages_vprot_size << pages_vprot_shift` (`alloc_pages_vprot`). With H at exactly 2^33 the
  probe at 2^33 maps, so Wine's limit is 16 GB and covers H. H also starts where Wine's low reserve (0x10000 to
  8 GB) ends, so the reserve never takes H.

**Off-mode identity proof** [Node]. Region hash = SHA-256 over every JIT module, base `d3588698` vs this branch:

| Program                                                            | Modules | Base sha256         | This branch |
| ------------------------------------------------------------------ | ------- | ------------------- | ----------- |
| `tests/run-insn.mjs` (6,693 cases OK)                              | 32,364  | `653569de…ddd452c`  | identical   |
| `tests/bin/sum_mem.10000000`                                       | 1       | `ba873f4f…48466f34` | identical   |
| `7zzs i`                                                           | 42      | `488ff1d6…5b654ad6` | identical   |
| `python3.13 -c 'print(1)'` (stops at an undecoded `0f 3a` on both) | 11      | `acf177d6…a158692e` | identical   |

`threads-glibc` and `sys-glibc` are not usable for this: the base alone gave 3 and 2 different hashes in repeated runs
(thread timing). Tests with the switch off, this branch: run-insn OK, devfiles OK, readlink 13/13, mmap 12/12,
raise OK, region-cap 7/7, runaway 2/2, remote-node OK except hello-dyn/hello-lib (no musl locally, as on the base).

**Wine, `wine64 cmd /c echo hello`, `WINELOADERNOEXEC=1`** [Node in the Alpine wine 11.21 chroot, 3 interleaved runs]:

|                                                   | Off (today)                                                 | `X86_MEM=wine`                                                                          |
| ------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Stop                                              | `Assertion failed: view_block_start != MAP_FAILED` (stop 4) | past stop 4 and the KUSER map, then `wine: '/tmp' is not owned by you` (prefix /tmp/pj) |
| With a prefix owned by uid 1000 (`/tmp/u1000/pj`) | same stop 4                                                 | `wine: could not exec wineserver`                                                       |
| Instructions to the stop                          | 423,148                                                     | 260,018                                                                                 |
| run-node ms (smaller is better)                   | 1,141 / 1,180 / 1,229                                       | 961 / 966 / 998                                                                         |
| node peak RSS (smaller is better)                 | 427 / 429 / 433 MB                                          | 235 / 245 / 252 MB                                                                      |
| wasm memory (virtual)                             | 4,109 pages = 257 MB                                        | 65,536 pages = 4 GB                                                                     |

Syscall log (`SYSLOG=1`, on): `mmap(0x7ffe0000, 0x1000, PROT_READ, MAP_FIXED|…) = 0x7ffe0000`, the view block and
the 1 MB views come from area H. **Success criterion met: past stop 4 and past the KUSER_SHARED_DATA map.**

The next stops, recorded only (not fixed; step 2 is not authorized):

1. `'/tmp' is not owned by you`: x86jit's `getuid` answers 1000 and the chroot's /tmp is owned by root. This is the
   test setup, not memory: a prefix directory owned by uid 1000 passes it.
2. `could not exec wineserver`: musl's `posix_spawn` calls `clone(CLONE_VM|CLONE_VFORK|SIGCHLD)` (4 times), which
   run-node answers ENOSYS. `symlink` (88) is ENOSYS too. run-node has no process creation (the page's x86run has
   spawn/exec). After that Wine needs wineserver's unix socket with fd passing (PROTON-AUDIT P2).

**Comparison with today's implementation** [Node, host shared with other jobs (load 3–8 on 4 cores), so ±10%]:

| Measure                                                                      | Base                                                                   | Off (this branch)                                     | `X86_MEM=wine`                                             |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------- |
| `7zzs b 1 -mmt1 -md18` rating, 6 / 6 / 3 interleaved runs (bigger is better) | 1833 1749 1781 1857 1788 1791, mean 1800                               | 1707 1801 1814 1785 1820 1708, mean 1773              | 1582 1522 1450, mean 1518 (−14% vs off in the same rounds) |
| `sum_mem.1000000000` JIT ms, 5 interleaved runs (smaller is better)          | median 1903                                                            | median 1925                                           | median 2160 (+12%)                                         |
| `sum_mem.10000000` interpreter ms, 11 / 11 / 5 runs (smaller is better)      | median 13,762, min 13,167                                              | median 14,160, min 13,296; paired median diff −0.01 s | median 13,298                                              |
| `tests/mem2.mjs` node peak RSS                                               | —                                                                      | 390–458 MB                                            | 210–254 MB (the ~2 GB reserve costs nothing)               |
| steamcmd (matrix row) peak RSS                                               | —                                                                      | 770 MB                                                | 632 MB                                                     |
| x86 matrix, 16 rows                                                          | —                                                                      | 15/15 OK, 1 later (32-bit)                            | 15/15 OK, 1 later (32-bit)                                 |
| 52-program sweep (`sweep2.sh`), stdout + exit vs base                        | 27 SAME as native, 25 DIFF (missing opcodes etc. on this stacked base) | 52/52 identical to base                               | 52/52 identical to base                                    |

The off-mode JIT code is byte-identical, so its 7zzs and sum_mem gaps are noise. The interpreter (not the default)
calls `lin` on each access: medians +3%, minimum +1%, paired median 0, all within the run-to-run spread. The Wine
layout costs 12–14% on memory-heavy code (7zzs keeps most of its data in area H, so it pays the second check).

**Tests** (`x86jit/tests/mem2.mjs`, in the X86-M3 Node step): `tests/mem2-x86.c` built with `-static` (program in area L)
and `-static-pie` (area H). Wine's pattern, 22 lines: brk, top probe, NOREPLACE on a used range, munmap then
`mmap(NULL)` reuse, PROT_NONE over a dirty range then `mprotect` (zero), `mprotect` keeps data, the low reserve,
`mmap(NULL)` after it (stop 4), MAP_FIXED at 0x7ffe0000, a commit inside the reserve, 64 more 1 MB maps. With the
switch: JIT and interpreter print what Linux prints (22/22, both builds). Without it: the 15 lines the base printed
(checked against the base). Peak RSS with the switch < 1 GB: the bar fails (2.2–2.3 GB) when a reserve is zero-filled.
`X86_MEM=other` and `X86_MEM=wine MEM=tlb` are refused. Fork is not tested: run-node has no fork.

**Limitations**

- run-node only; no fork, spawn or exec there, so Wine's processes cannot start yet. `os/fork.mjs` still snapshots the
  flat window: the Wine layout must not be used where fork exists (the page) until fork follows the maps.
- No page protections: PROT_NONE is not enforced and a bad access ends the program, not SIGSEGV.
- Area H holds 2 GB; area L 2 GB. Wine believes in a 16 GB space: 2–8 GB and 10–16 GB answer ENOMEM, which Wine
  treats as taken. A Windows exe with a fixed base at 0x140000000 and no relocations would not load.
- File maps are still eager copies. No shared memory between processes (KUSER is a private copy).
- One 4 GB wasm memory per process. Node, Chromium and WebKit in the container allow it (section 4); the iPhone and
  iPad are unmeasured.

**Proposal for step 2 (proposal only; not started)**

The next stops are process creation, not memory. Suggested, each as its own item with its own approval:

- **2a. Processes in run-node for the Wine layout:** `clone(CLONE_VFORK)`/`fork` + `execve` as a child run-node
  process (the same switch), fork copying only the accessible maps (~55 MB per Windows process natively), and
  `symlink`. Gate: a C test with posix_spawn, fork with a fixed map, exec; matrix and sweep unchanged; Wine's next
  stop recorded.
- **2b. Unix sockets with SCM_RIGHTS between run-node processes** (wineserver's protocol, PROTON-AUDIT P2).
- Then step 3 (a private KUSER copy vs real shared memory) as already planned. The page path stays untouched until step 4.

## Step 2a result: processes in Wine mode (owner authorized step 2a only, 28/12)

**What was built** (run-node only, behind `X86_MEM=wine`, off by default; the page never loads it):
`x86jit/os/proc2.mjs` (the calls) and `x86jit/os/proc2-worker.mjs` (the threads behind them). Without the switch,
`m.procSys` is never set and every call takes the old path.

- **One guest process = one Node Worker thread** with its own 4 GB wasm memory, JIT and code cache. All processes
  live in one node process. Why Workers and not one `node` process per guest process: a bare Worker costs ~10–13 MB,
  a separate node process ~38 MB [Node, measured below]. Synchronous calls (wait4, a blocking pipe read) work through
  `Atomics.wait` on shared memory.
- **Process table** in one SharedArrayBuffer: pid, parent, process group, state (running / zombie), wait status and
  pending signals per slot, and an event counter that every waiter sleeps on. The first process keeps pid 1000 (what
  getpid answered before); children get 1001, 1002, …
- **A "supervisor" Worker** (made at the first fork) starts every other process, so a process outlives the one that
  made it, as on Linux (wineserver daemonizes with a double fork). Node exits when the last process has ended.
- **fork** (`fork`, `clone` without `CLONE_VM`): the child gets the CPU state and only the touched, non-zero pages of
  the two areas (everything that is neither in `clean` nor in `lazy`, cpu/mem2.mjs), plus maps, brk, signal handlers,
  mask, cwd, umask, files the guest wrote and the fd table. `CLONE_PARENT_SETTID` / `CHILD_SETTID` / `CHILD_CLEARTID` /
  `SETTLS` as Linux. A fixed map (MAP_FIXED at 0x30000000) is copied.
- **vfork** (`vfork`, `clone(CLONE_VM|CLONE_VFORK)` as glibc's and musl's posix_spawn and system() use it): the child
  runs in place on the parent's memory, with its own copy of the fd table, signal handlers and pid, while the parent
  waits (vfork semantics). At `execve` a new Worker starts the new program and the parent resumes with the child's pid;
  at `_exit` the child becomes a zombie with its status.
- **execve**: ELF64 x86-64 (with its PT_INTERP) or a `#!` script (interpreter + one argument, argv as Linux builds it);
  ENOENT / EACCES / ENOEXEC as Linux. In a running process the machine is replaced (new 4 GB memory, empty code
  cache); pid, cwd, umask, written files, ignored signals, the mask and the fds without CLOEXEC stay.
- **wait4** (pid, -1, 0, -pgid; WNOHANG; status as Linux: exit code << 8, or the signal), **ECHILD**; orphans go to
  "init" and are reaped. **SIGCHLD** to the parent with its siginfo (pid, CLD_EXITED/KILLED, status).
- **Signals between processes**: `kill` (pid, 0, -1, -pgid; ESRCH), `tkill`/`tgkill` to itself, `rt_sigprocmask` (a
  real mask now), `rt_sigsuspend`, `pause`, `nanosleep` that a signal interrupts. A signal is acted on at the next
  syscall (a handler runs, the call restarts), inside a waiting call (EINTR, or a restart with SA_RESTART), or between
  JIT blocks when it ends the process. Default actions as Linux (SIGTERM ends: WIFSIGNALED; SIGCHLD/SIGCONT/SIGURG/
  SIGWINCH ignored); SIGPIPE on a write without reader.
- **Pipes shared between processes**: each pipe is its own SharedArrayBuffer ring (64 KB, as Linux), blocking or
  O_NONBLOCK, EOF when the last writer closes, writes up to 4096 bytes kept whole (PIPE_BUF). They also look like
  os/fdio.mjs pipes, so epoll works on them; `epoll_wait` waits here so another process can wake it.
- **fds**: `dup`, `dup2`, `dup3`, `fcntl` F_DUPFD / F_DUPFD_CLOEXEC / F_GETFD / F_SETFD, inheritance, close-on-exec.
  stdio is node's fds 0–2 written straight through (so output order between processes is kept and binary output is
  byte-exact); `> /dev/null` or a file dup2'd onto fd 0–2 now works.
- **Symbolic links** in the in-memory file system: `symlink`/`symlinkat`, `readlink` of them, `lstat`/
  `newfstatat(AT_SYMLINK_NOFOLLOW)` of guest and host links, `unlink` of a link, and every path lookup follows guest
  links (also in the middle of a path, 40 hops then ELOOP). `mkdir` makes a directory owned by uid/gid 1000 (getuid).
- Shared code touched (all no-ops without the switch): `os/syscalls.mjs` (the `m.procSys` hook; in Wine mode only
  fd calls reach os/fdio.mjs, which read the first argument of any call as an fd: `exit(3)` with a pipe at fd 3 gave
  EINVAL), `os/files.mjs` (`lookup` follows `m.links` when set), `run-node.mjs` (its host moved to `os/nodehost.mjs`,
  plus `lstat`). **Pre-existing bug found, not changed in the default path**: without the switch, a call whose first
  argument equals the number of an open pipe/eventfd/epoll fd (e.g. `exit(3)`, `rt_sigaction(10)`) still gets EINVAL.

**Off-mode identity proof** [Node]. Region hash = SHA-256 over every JIT module, base `f7759e19` (step 1) vs this branch:

| Program                                       | Modules | Base sha256         | This branch |
| --------------------------------------------- | ------- | ------------------- | ----------- |
| `tests/run-insn.mjs` (6,693 cases OK)         | 32,364  | `653569de…ddd452c`  | identical   |
| `tests/bin/sum_mem.10000000`                  | 1       | `ba873f4f…48466f34` | identical   |
| `7zzs i`                                      | 41      | `4ee4cd02…ab3ae2b`  | identical   |
| `python3.13 -c 'print(1)'` (stops at `0f 3a`) | 11      | `acf177d6…a158692e` | identical   |

(`7zzs i` gives 41 modules here vs 42 in step 1's table: another 7zzs path and cwd; base and branch were run the same
way.) The mem2 test's off lines are unchanged (15/15), and so are `tests/proc2.mjs`'s off lines (19 lines recorded on
the base). Also passing: mmap 12/12, readlink 13/13, raise, devfiles, region-cap 7/7, runaway 2/2; remote-node OK
except hello-dyn/hello-lib (no musl locally, as on the base).

**Demonstration** (`x86jit/tests/proc2.mjs`, in the X86-M3 Node step): `tests/proc2-x86.c` built at test time with
`gcc -static` (glibc), twice (the parent and, with `-DCHILD`, another program). Checks: getpid/getppid; fork + wait4
status 7; the child's own pid, ppid = parent, heap/data/MAP_FIXED copy, parent unchanged; pipes both ways with EOF;
WNOHANG while the child runs; kill SIGTERM → `killed by signal 15`; a SIGUSR1 handler with sigsuspend → EINTR, exit 3;
SIGPIPE → `killed by signal 13`; kill of a missing pid → ESRCH; three children reaped by `waitpid(-1)`; ECHILD;
posix_spawn with `adddup2` into a pipe, argv and envp; posix_spawn of a missing program → 2; vfork + `_exit(9)`;
vfork + execve; execve keeping argv/envp/cwd, closing an O_CLOEXEC fd and keeping a plain one (it reads from it);
execve of a missing path → ENOENT; a `#!` script; symlink/readlink/lstat (link, size 8)/stat/open through the
link/EEXIST/readlink of a file (EINVAL)/unlink; and a final execve of the whole process. No raw pid is printed.

| Program                     | run-node                    | Lines as wanted                 | Processes | node peak RSS MB (smaller is better) | ms (smaller is better)    |
| --------------------------- | --------------------------- | ------------------------------- | --------- | ------------------------------------ | ------------------------- |
| proc2-x86 (glibc)           | `X86_MEM=wine` jit          | 40 of 40, byte for byte = Linux | 15        | 202–235                              | 1,186–1,459               |
| proc2-x86 (glibc)           | `X86_MEM=wine` interp       | 40 of 40                        | 15        | 122–137                              | 1,135–1,342               |
| proc2-x86 (glibc)           | default (off)               | 19 of 19 = the base's answers   | 1         | 123–145                              | 245–257                   |
| `tests/bin/fork-x86` (musl) | `X86_MEM=wine` jit / interp | 8 of 8 = Linux                  | 34        | 228–254 / 198–204                    | 1,999–2,802 / 1,802–1,923 |
| `tests/bin/wait-x86` (musl) | `X86_MEM=wine` jit / interp | 6 of 6 = Linux                  | 8         | 114–116 / 105–107                    | 432–516 / 411–447         |

(ranges = 3 runs on a shared host.) `tests/bin/spawn-x86` (musl `system("echo hi | wc -c")`, which runs the host's
dynamic glibc `/bin/sh` through x86jit) also works; its `spawn dup2 > file` line differs from Linux because a file
written by one process is not seen by another (limitation below).

**x86 matrix and program sweep** [Node]:

| Measure                                           | Base, off      | This branch, off           | Base, `X86_MEM=wine` | This branch, `X86_MEM=wine` |
| ------------------------------------------------- | -------------- | -------------------------- | -------------------- | --------------------------- |
| x86 matrix, 16 rows                               | (step 1) 15/15 | 15/15 OK, 1 later (32-bit) | (step 1) 15/15       | 15/15 OK, 1 later           |
| 52-program sweep, stdout + exit identical to base | —              | **52/52 identical**        | —                    | 43 identical, 9 changed     |
| same as native (bigger is better)                 | 27             | 27                         | 27                   | **36**                      |

The 9 changed Wine-mode programs all became equal to native: `bash_script` and `bash_redir` (fork, dup2 onto stdout),
`shuf` (dup3; fstat of a file at fd 0), `find` (was `exit 134`), `du`, and `gzip -c`, `bzip2 -c`, `xz -c`, `perl
pack` (binary stdout is now written byte-exact). The other 16 differences are the same as on the base (undecoded
SSE4/`0f c4`, …). In the matrix with the switch, steamcmd reaches the same point (update check, exit 254); its
unknown syscalls drop from 41,56,64,230,292 to 41,64 (socket, semget); peak RSS 616 vs 763 MB. The first Wine-mode
matrix run found a hang in the epoll row (shared pipes were invisible to epoll); fixed before the numbers above.

**Time, memory, process count** [Node unless marked]:

| Measure                                                        | Result                                                                                                                                      |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| fork + `_exit` + waitpid, `fork-x86 -t 20` (smaller is better) | 52–78 ms per fork [Node] vs 0.84 ms [native]. The copy itself ~3–7 ms; the rest is starting the Worker (module load, a 4 GB memory)         |
| bytes copied per fork (small static program)                   | 41–45 KB (non-zero touched pages only; 8.4 MB before skipping zero pages)                                                                   |
| N children alive and blocked (fanout test), node peak RSS      | 0: 97 MB, 1: 107, 4: 153, 8: 199, 16: 305, 32: 534 MB → **~14 MB per idle x86jit process** [Node] vs ~0.25 MB [native]                      |
| Wine `cmd /c echo hello` to its stop, 3 runs                   | 2.1–2.5 s, **3 processes** (wine64, wineserver, its daemon child), node peak RSS 267–288 MB; off: 1.4–1.8 s, 1 process, 432–435 MB (stop 4) |
| wineserver's daemon fork                                       | 1.38 MB copied                                                                                                                              |

**The 4 GB-per-process question** (each Wine-mode process has its own 4 GB wasm32 memory; virtual unless touched):

| Measure                                                            | [Node] 22.24                                      | [container-Chromium] 159                             | [container-WebKit] 26.6 (Linux build)                   |
| ------------------------------------------------------------------ | ------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------- |
| untouched 4 GB memories in one thread/page                         | 13,088, then "could not allocate" (address space) | **~125** per renderer process                        | **11**, then "Out of memory"                            |
| same with 2 GB / 1 GB memories                                     | 1 GB: 13,084 (the same)                           | 124 / 125 (the same: a fixed reservation per memory) | **23 / 37**                                             |
| `initial` 1 page, `maximum` 4 GB (grow later)                      | —                                                 | 125                                                  | **400+** (cap of the probe); growing one to 4 GB worked |
| `initial` 256 MB, `maximum` 4 GB                                   | —                                                 | 124                                                  | 122                                                     |
| Workers each with a 4 GB memory touching 55 MB: RSS per Worker     | 65–69 MB (16 Workers: 1,080 MB)                   | 58–74 MB (32 Workers: 2.2 GB, all OK)                | 60–81 MB; **16 Workers: 11 OK, 5 "Out of memory"**      |
| same, untouched memory (Worker cost alone)                         | 10–13 MB                                          | ~2.5 MB per Worker (counted in the browser tree)     | ~1.5–2 MB                                               |
| separate `node` processes instead of Workers (4 GB, 55 MB touched) | 97 MB each (38 MB untouched)                      | —                                                    | —                                                       |

What this means: the touched pages (~55 MB per Wine process natively) and the Worker cost are the real memory; the
4 GB reservation costs no RSS. **But WebKit charges a page's wasm memories by their current size: only 11 memories of
4 GB fit in one web process**, and the page's own wasm (the guest Linux) shares that budget. Native `wine cmd` makes ~8
processes, so 4 GB per process is already at WebKit's limit in the container. Ways to lower it, none built:

- **Smaller areas.** Wine needs area L up to KUSER_SHARED_DATA at 0x7ffe0000, so L cannot shrink below 2 GB with an
  identity map; H needs only ~45 MB per Windows process natively (section 2). L 2 GB + H 256 MB = 2.25 GB → ~20 per
  page in WebKit (23 at 2 GB measured).
- **Grow on demand** (`initial` = what is used, `maximum` 4 GB): WebKit then fits 400+; but H sits at linear 2 GB, so
  the memory is 2 GB+ as soon as H is used. Putting the used parts low (H first, L's few used MB and the KUSER page
  remapped) needs a third check or a page table, i.e. per-access cost (section 5).
- memory64 (option (c)) has the same charge question; unmeasured.

**Not measured: the iPhone and iPad.** Their limits may be lower than the container WebKit's. For later (not asked
now), this line in Safari's address bar prints how many memories of 4, 2 and 1 GB one page can hold:

```
data:text/html,<pre id=o></pre><script>let r=[navigator.userAgent];for(const g of [4,2,1]){let k=[],e='';for(let i=0;i<64;i++){try{k.push(new WebAssembly.Memory({initial:g*16384-(g>3)}))}catch(x){e=x.message;break}}r.push(g+' GB: '+k.length+(e?' ('+e+')':''));k=null}o.textContent=r.join('\n')</script>
```

(Memories of an earlier size may not be freed before the next size is tried, so the 2 GB and 1 GB counts are lower
bounds.)

**Wine, `wine64 cmd /c echo hello`** [Node, Alpine wine 11.21 chroot, prefix owned by uid 1000]:

|                           | Step 1                            | Step 2a                                                                                                                                                                                                                                                                                               |
| ------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WINELOADERNOEXEC=1`      | `wine: could not exec wineserver` | wine64 starts wineserver (vfork + execve); wineserver creates `/tmp/.wine-1000` (needed the mkdir owner fix), forks its daemon child, which stops at **`wineserver: socket: Function not implemented`** (AF_UNIX socket, syscall 41; also `sock_init: ERROR in sock_check_pollhup()`); wine64 exits 1 |
| without it (exec allowed) | (no exec)                         | wine64 execs `wine64-preloader`, which warns `failed to reserve range 0000000000110000-0000000200000000` and stops at `fault at 0x17ffeefd9` (an address between area L and H: the preloader expects its own layout). **`WINELOADERNOEXEC=1` is still needed**                                        |

**Next stop = step 2b**: unix sockets (`socket(AF_UNIX)`, `bind`/`listen`/`connect`/`accept`, `socketpair`, `poll`,
`sendmsg`/`recvmsg` with SCM_RIGHTS) between processes. Not started (not authorized). Behind it, as before: shared
memory (step 3), and files shared between processes (below).

**JavaScript written for what the Linux kernel already provides** (for the Node-vs-page comparison; lines of
`os/proc2.mjs` + `os/proc2-worker.mjs`, rough split):

| Feature                                                                                    | JS lines                                          |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| process table, pids, process groups/setsid, wait4, kill, exit/orphans                      | ~170                                              |
| signals: pending set, mask, delivery points, sigsuspend/pause/sleep, SIGCHLD info, SIGPIPE | ~150                                              |
| pipes between processes (shared ring, blocking, EOF/EPIPE, epoll view)                     | ~140                                              |
| fd table: dup/dup2/dup3/fcntl, close-on-exec, inheritance, stdio                           | ~190                                              |
| fork memory copy; fork/vfork/execve (ELF and `#!` checks)                                  | ~310                                              |
| symlinks in the in-memory file system; mkdir owner                                         | ~130                                              |
| process start (Worker per process, supervisor)                                             | ~100                                              |
| **total**                                                                                  | **~1,200** (plus ~30 in shared files; tests ~430) |

**Limitations**

- Files written by one process are not seen by another (each process has its own copy of the in-memory files, taken at
  fork/exec). File offsets of a dup'd or inherited regular file are not shared. eventfd/epoll objects are copied, not
  shared, at fork.
- Signals with a handler run at the next syscall, not between JIT blocks; a process in a pure compute loop gets them
  late. No stop/continue (SIGSTOP etc. are ignored). No `waitid`, `poll`/`select`, process-directed `/proc/PID`.
- A multi-threaded process that waits on another process (pipe, wait4) busy-waits (os/threads.mjs has no cross-process
  wake-up); signals are not looked at on that path. A vfork child inside a vfork child is refused (EAGAIN).
- Thread ids still start at 1001 in every process (they can equal another process's pid).
- Wine stops at sockets (step 2b); the preloader cannot run with this layout.
- iPhone/iPad: nothing measured.

**What step 2b would need** (proposal only): AF_UNIX stream/dgram sockets as shared rings like the pipes, a name
table for `bind`/`connect` paths (and Linux abstract names), `socketpair`, `poll`/`ppoll` and epoll on them, and
`sendmsg`/`recvmsg` with SCM_RIGHTS, which means moving an fd (pipe/socket ends, files, later shared memory) into
another process's table, plus SCM_CREDENTIALS. Estimated another ~600–900 lines of kernel-like JS [estimate], with
files shared between processes as the next need after it.
