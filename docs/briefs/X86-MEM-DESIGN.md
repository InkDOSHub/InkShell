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

## 9. Alternative: Wine itself in WebAssembly (owner 28/12)

**Decision record (28/12/2026).** Owner question: is it worth running Wine's own code as WebAssembly and leaving x86jit
only for the game's x86-64 code, instead of running all of an unchanged Alpine x86-64 Wine on x86jit? Conclusion:
**keep A** (today's plan). B is not proven superior: its full form is blocked with the tools and architecture evaluated (no existing compiler
makes Windows-ABI WebAssembly; an own compiler, ABI extensions or explicit conversions could in principle get around
parts of it, but none is demonstrated and none would clearly pay for itself), and its feasible form (only Wine's Unix side in wasm) keeps most of A's problems and saves little game
time. Step 1 (two-segment layout, run-node, off by default) is unaffected. **Closed (owner 28/12): do not reopen A vs
B without new evidence.** The later checks at the end are NOT to be opened now (owner 28/12). No experiment was rerun: the numbers below come from sections 1–8,
X86-WINE (#1046), PROTON-AUDIT and ARCHITECTURE, plus the public sources listed at the end.

Labels as above, plus [web] = a public source, cited; [clang] = one command in this container (clang 18.1.3);
[estimate] = reasoning, not measured.

**The two options**

- **A (today):** Alpine's x86-64 Wine, unchanged, runs on x86jit like any program: wine, wineserver, ntdll.so, the PE
  DLLs and the game are all x86-64 code translated to wasm. Graphics end at the guest's Vulkan (kwvk -> WebGPU).
- **B:** Wine's own code is built for wasm; x86jit runs only the game's PE code, with thunks where the game calls Wine.
  Two depths: **B1** = only Wine's Unix side in wasm (loader, ntdll.so, win32u.so, winevulkan.so, drivers,
  wineserver); Wine's PE DLLs stay x86-64 and run on x86jit. **B2** = the PE DLLs (kernel32, user32, d3d*, …) too.

**Real-world analogues** [web]

| Project | What runs as host code | What is emulated | Boundary | State |
|---|---|---|---|---|
| Hangover (Wine + FEX/Box64, ARM64 Linux) | all of Wine's Unix side ("everything Unix related is never emulated"); for x86-64 apps also Wine's PE DLLs, built as ARM64EC | the app; for 32-bit apps also Wine's i386 PE DLLs | Win32 syscall / Wine unix call (WoW64 CPU backend DLLs: `wow64cpu`, `libwow64fex`, `wowbox64`); ARM64EC for 64-bit | 11.0 (01/2026), ~10 patches on upstream Wine |
| Upstream Wine 9.0+ | same split, built in | via an external CPU DLL (FEX built as PE) | x86 emulation interface (`HKLM\Software\Microsoft\Wow64\x86`) | upstream |
| Boxedwine (GPL-2.0) | its own Linux-kernel emulation (C++, Emscripten in the browser) | **all** of a normal 32-bit Wine + the app (like A) | Linux syscalls | 26R2: wasm JIT, D3D up to 9.0c; README: web build "still slow", 16/32-bit apps only |
| gex (Puter, AGPL-3.0) | Wine's Unix side "built as wasm32", its own Rust kernel with NT and Linux APIs; README: builtin DLLs as "native wasm modules", WoW64 i386 DLLs "still translated" | the app (x86 block -> wasm function) | not documented | labs demo; "slower than native, not every program works"; Chrome/Edge best; no Mono, Gecko, GStreamer; no published speed numbers |

ARM64EC is what makes Hangover's 64-bit B2 possible: Microsoft defined an ARM64 ABI with the x64 data layout and
calling conventions, so native DLLs and emulated x64 code call each other directly, and LLVM/MinGW build Wine's PE
side for it. **WebAssembly has no such ABI.** [clang] clang 18 rejects `wasm32-*-windows` and `wasm64-*-windows`
("unknown target triple"); `wasm32` is ILP32 (long 4, pointer 4) and `wasm64` is LP64 (long 8, pointer 8), while
x86-64 Windows is LLP64 (long 4, pointer 8). gex reports wasm builds of Wine's DLLs with its own compilers; how it
matches the x64 layout is not documented [web], so it is a claim, not evidence.

**Comparison** (A's facts from sections 1–8; B's from the sources and [estimate])

| Point | A: all of Wine on x86jit | B1: Unix side in wasm | B2: + PE DLLs in wasm |
|---|---|---|---|
| Effort | x86jit work already on the ladder (memory step 1, sockets + SCM_RIGHTS, signals, fork by maps). Wine unchanged from Alpine | port Wine's Unix side to a wasm libc (mmap, signals, threads, sockets, dlopen of `.so` unixlibs) and keep it in step with each Wine release; build wineserver for wasm; a new x86jit <-> wasm call bridge [estimate: months] | B1 + a new Windows-ABI wasm compiler target (LLP64, x64 struct layout, SEH unwind, x64 calling convention at every export and callback) [estimate: a compiler project] |
| Who maintains | Alpine builds Wine; we maintain x86jit only | we maintain a Wine fork (gex does this in its own tree) | we maintain a Wine fork and a compiler |
| License (repo rule) | Wine (LGPL) stays an Alpine package in the guest: fits | a wasm Wine is LGPL code we ship: only as separate catalog files with source + THIRD_PARTY_LICENSES; never in the page, worker or bridge. Fits only as a catalog program | same as B1 |
| Game calls into Wine | plain x86-64 calls inside one translated program: nothing new | unchanged: the game calls x86 PE DLLs; only Wine's syscalls/unix calls cross (Hangover's WoW64 boundary) | every export, COM vtable and callback crosses x86jit <-> wasm; needs per-function thunks (ARM64EC gets these from the compiler; wasm would need them generated) |
| SEH, x87/SSE state, TEB/gs | x86jit already models them for the whole process | exceptions start in the Unix side (signals) and must be delivered into x86jit's state; CPU state saved/restored at each crossing | B1 + unwinding through wasm frames that have no x64 unwind data: **hard** |
| Pointer width | 64-bit guest everywhere | wasm32 Unix side: 32-bit pointers vs the game's 64-bit ones; Wine has thunks only for 32-bit PE -> 64-bit Unix (WoW64), not the reverse, so every ntdll/win32u syscall and unixlib entry (hundreds) needs a new 64->32 thunk. wasm64 (memory64) avoids that: LP64 like Linux x86-64 | wasm32: **blocker** (the game reads Wine-made structures directly: PEB/TEB, loader lists, heaps, COM objects with 8-byte pointers). wasm64: needs LLP64, which no wasm compiler offers [clang] |
| Memory | one x86jit guest space per process (sections 1–6: needs ~4 GB room + KUSER; step 1 tests that) | Wine's wasm code must read and write the game's memory in place (buffers, views, mapped PE images), so x86jit's guest space and Wine's wasm heap must be **one** wasm memory with guest = linear (or a copy per call). wasm32: all guest addresses < 4 GB, as (d); exes at 0x140000000 need relocation. wasm64: memory64, unmeasured on the owner's iPhone/iPad (iPad reported "no" on 13/12, ARCHITECTURE) | same as B1, plus Wine's PE heaps in the shared space |
| Processes | ~8 Windows processes + wineserver as x86jit Workers (fork snapshot, cap 8; spawn/exec exist; SCM_RIGHTS missing) | each Windows process = one wasm Wine + x86jit in the same Worker/memory; catalog wasm programs cannot fork (ARCHITECTURE 3.2), so Wine's 17 forks + 13 execs need a new spawn path; wineserver as a catalog program needs unix sockets + fd passing through the bridge | same as B1 |
| Threads | green threads in one Worker (X86-THREADS); real parallel threads = later (shared memory) | same limit: Wine's 41–47 threads [PROTON-AUDIT] in one Worker, or shared wasm memory across Workers for both Wine and x86jit; thread suspend by signals needs the same work as A | same as B1 |
| Graphics | Wine/DXVK (x86 PE) -> guest Vulkan -> kwvk -> WebGPU; DXVK/VKD3D on WebGPU not viable now (PROTON-AUDIT), wined3d -> GL/Vulkan is the path | same chain; DXVK/wined3d are PE DLLs, so still x86jit. winevulkan's Unix half in wasm would call kwvk directly (saves one hop) [estimate] | wined3d/DXVK as wasm only with the B2 compiler; DXVK is MinGW C++ |
| Speed: Wine start | `cmd /c echo` native 10.8 s (new prefix); qemu in the page 347 s; x86jit at ~10% of native -> ~30–100 s [PROTON-AUDIT estimate] | start is mostly Wine code, but much of it is PE (kernel32, user32, services, wineboot): B1 saves only the Unix part [estimate: well under half] | **the real win**: most start code runs as compiled wasm [estimate: several times faster start] |
| Speed: game frames | game + d3d/DXVK on x86jit | same: the game and the D3D translation (the heavy Wine-side work) stay x86 [estimate: a few % saved] | saves D3D translation time if DXVK/wined3d build for wasm; game code unchanged [estimate] |
| Device | memory step (d) (wasm32, all browsers) or memory64; ~8 Workers within the tab limit (iPhone 1984 MB) | wasm Wine code (tens of MB per process) on top of x86jit's code cache; memory64 if wasm64 | B1 + the DLLs as wasm modules: more compile time and code memory per process (WebKit compile is ~4x V8, ARCHITECTURE 3.3) |

**What is evidence and what is estimate**

- Evidence: Wine's real host/emulated split is the syscall/unix-call boundary (Hangover, upstream WoW64 CPU backends)
  [web]; 64-bit native PE DLLs beside emulated x64 code need the ARM64EC ABI [web]; no Windows-ABI wasm target in
  clang 18, and wasm32/wasm64 data models differ from x86-64 Windows [clang]; catalog wasm programs do not fork
  (ARCHITECTURE 3.2); Wine needs ~8 processes, sockets with fd passing and 41–47 threads [native, PROTON-AUDIT];
  the only public "Wine Unix side as wasm" (gex) is a labs demo with its own kernel and compilers, AGPL, no
  speed numbers [web]; Boxedwine, the browser Wine that works today, is architecture A (emulate all of Wine) [web].
- Estimate: all effort sizes; the share of a game's CPU time in Wine's own code (small for D3D games, except
  DXVK/wined3d, which are PE code); B2's start-up gain.

**Conclusion.** Keep **A**. B2 is blocked with the tools and architecture evaluated: x86-64 games share 64-bit, LLP64
structures and call Wine's PE DLLs directly, and no existing compiler targets Windows-ABI WebAssembly (clang has no
such triple; wasm32 pointers are 4 bytes; wasm64 `long` is 8 bytes). This is not a proof that no implementation could
ever do it: an own compiler, ABI extensions or explicit conversions might, at a cost nobody has shown to be worth it.
B1 is buildable in principle (it is Hangover's split), but it keeps every hard part of A (fork/exec, wineserver
sockets with fd passing, signals, threads, one shared address space with x86jit, memory on the iPhone). It adds a
Wine fork we would maintain, and it saves little game time, because the game and the D3D translation stay x86 code.
B's real gain is Wine's start-up and UI-heavy programs. That gain needs B2, which needs the missing compiler. Neither B
is proven superior.

**Later checks (owner 28/12: do not open now).** Check 1 only if new evidence shows gex solves the 64-bit Windows data
layout in wasm; check 2 only once a game runs on path A (before that it would measure no real workload):

1. Read gex's Wine sources (AGPL, read only, nothing copied into the repo) to see how it handles 64-bit PE pointers
   with a wasm32 Unix side. If it solved LLP64 in wasm, B2's blocker becomes effort, not impossibility.
2. With `perf` [native], measure how much of a small D3D9 demo's CPU time is in the game, in Wine's PE DLLs, and in
   Wine's Unix side. That turns B's speed estimate into a number.
3. The section 4 memory64 line on the owner's iPhone and iPad, when a device test is next needed anyway.

**Sources** (read 28/12/2026)

- Hangover README: https://github.com/AndreRH/hangover · Hangover 11.0: https://phoronix.com/news/hangover-11.0-released
- FEX ARM64EC/WoW64 notes: https://wiki.fex-emu.com/index.php/Development:ARM64EC
- Wine 9.0 (ARM64EC, x86 emulation interface): https://www.winehq.org/news/25 · https://linuxcompatible.org/story/wine-90-released
- Boxedwine README: https://github.com/danoon2/Boxedwine
- gex: https://developer.puter.com/labs/wine-web/ · https://github.com/HeyPuter/gex (README, `LLM-README.md`, `wine/README.md`)
## 10. Step 1 result (owner authorized step 1 only, 28/12)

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
