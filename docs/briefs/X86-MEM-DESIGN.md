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

| Process (one run) | Mapped (VSZ) | of it PROT_NONE reserve | Accessible | RSS |
|---|---|---|---|---|
| cmd.exe | 32,811 MB | 32,755 MB | 55 MB | 11.8 MB |
| start.exe, services, svchost, plugplay, winedevice x2 | ~32.8 GB each | ~32.7 GB each | 36–74 MB each | 6.3–14.4 MB each |
| wineserver | 16 MB | 0 | 16 MB | 14.3 MB |
| **all 8 processes** | | | **~390 MB** | **~87 MB** |

cmd.exe's accessible memory sits in about 7 clusters: low 0x10000–0xb10000 (10.5 MB of NLS files, apiset, heaps),
KUSER at 0x7ffe0000, cmd.exe at its preferred base 0x140000000 (1.9 MB), the PE DLLs at 0x6ffffe790000–0x6ffffffff000
(18 MB, placed top-down by Wine under a 47-bit limit), the Unix side (ntdll.so, musl and libraries, 24 MB, where Linux
puts `mmap(NULL)`), and the stack. strace counted 8,624 mmap, 4,432 munmap, 4,296 mprotect, 17 fork, 36 clone,
13 execve, 644 sendmsg, 9 socketpair, 2 memfd_create and 11 tgkill.

| Required (evidence) | Hypothesis / future (why not proven) |
|---|---|
| **Room for the Unix side's `mmap(NULL)` outside Wine's low reserve.** Evidence: stop 4 [Node] | **A sparse 47-bit space.** Wine adapts to the limit the emulator reports (4 GB under x86jit). The stop-4 run went on with that limit until the view block. The 0x6fff…/0x7ff0… addresses are Wine's choice on a 47-bit host [source] |
| **KUSER_SHARED_DATA at fixed 0x7ffe0000.** Evidence: stop after 4 [Node], `virtual.c` | **Guest addresses above 4 GB.** Needed only by exes that have a fixed base (0x140000000) and no relocations. Wine relocates the others. Not measured on real games |
| **PROT_NONE/NORESERVE reservations must cost no memory.** Evidence: 32.7 GB reserved per process vs 55 MB accessible [native] | **Page protections that fault** (guard pages, write watch, SEH on access violation). x86jit enforces none today. No evidence that cmd needs them. .NET runtimes and games probably do. Not measured |
| **Real backing only for touched pages: ~55 MB accessible, ~12 MB RSS per Windows process; ~8 processes.** Evidence: table above [native] | **Real shared memory between processes** (USD `MAP_SHARED`, 2 memfd). Wine maps it. Whether a private copy is enough has not been tried |
| **munmap'd ranges reusable** (4,432 munmap per run [native]). Today's allocator never reuses them [source] | DXVK/VKD3D-Proton: future, and not viable on WebGPU (PROTON-AUDIT) |
| **Fork/exec that follows the maps.** 17 fork, 13 execve [native]. Today fork copies [lo, brk), [mmapTop, stack) and misses fixed maps (X86-WINE) | 32-bit (WoW64) programs: later (owner) |
| Not memory, but it blocks the next step: unix sockets with SCM_RIGHTS (PROTON-AUDIT P2) | |

The deciding fact: **Wine needs about 4 GB of address room and a separate area for its Unix side, not 47 bits.**
The real memory it touches is about 55 MB per Windows process.

## 3. Alternatives

Per-access costs are from section 5: min ns per access, sequential / random over 16 MB, on
[container-Chromium | container-WebKit].

| | How it works | Satisfies | Cost per access vs today (0.43/1.43 \| 0.40/1.48 ns) | Code and effort [estimate] | Risks |
|---|---|---|---|---|---|
| **(a) Bigger flat window** (1–4 GB wasm32) | Same check with a bigger limit; identity map | KUSER only | **same** (flat on a 4 GB memory: 0.36/1.46 \| 0.45/1.45) | ~1 day | **Fails stop 4 alone.** Wine reserves every free byte below its limit, so `mmap(NULL)` has no room. It must be combined with (d) |
| **(b) Software page table** (4 KB pages behind the existing TLB) | `tlbFill` walks a per-process table instead of `lin()`. The JIT fast path is the existing `MEM=tlb` code | Everything, plus protections, lazy file maps and a basis for shared pages | **+1.3–1.9 ns** (tlb 1.68/3.02 \| 2.05/3.35). Real JIT, `7zzs b`, `MEM=tlb` vs flat [Node]: rating 905–1044 vs 1225–1409, **−25 to −36%** | Moderate. The fast path exists; add a table, faults to SIGSEGV, and a page allocator | Slowest. Its TLB fill and miss paths are in JS |
| **(c) memory64** | Guest = linear up to 8–16 GB, one compare; x86jit places the Unix side above Wine's 8 GB | Room above 8 GB, KUSER, exes at 0x140000000 | Chromium **same** (0.47/1.47); WebKit **+0.2–0.35 ns** (0.75/1.70) | Moderate: i64 addresses in every emitted access, and a second module flavour | **Maybe on the owner's devices**: the iPhone ran iOS 27.3 in the README's background test (LIMITS' bench of 7/12 was on 27.2.1); unmeasured there. Safari has it since 27.3, "at a performance cost" [spec]. Not sparse: the linear size is real virtual memory |
| **(d) Two-segment window, "reserve is not commit"** (recommended) | One wasm32 memory: segment L = guest 0x10000 to ~2.25–3 GB, identity (holds KUSER and Wine's reserve). Segment H = the ELF, interpreter, `mmap(NULL)` and stack at a high guest base, e.g. 0x7f0000000000, placed in linear memory after L. PROT_NONE maps are bookkeeping only, with no zero-fill. Freed ranges are reused | All the "required" rows except shared memory | L side **+0.1–0.2 ns** (0.61/1.48 \| 0.55/1.57). H side **+0.4–0.9 ns** (1.29/2.00 \| 0.95/1.90) | ~3–5 days: layout per machine instead of constants, 88 `lin()` call sites, the check emitter, mmap/munmap, fork by maps | 4 GB wasm32 memory on iOS is unmeasured. No protections. Shared memory between processes still missing |
| (e1) Blink's design (ISC) | 4-level page table + 16-entry TLB, or "linear" identity + skew on hosts with a huge address space [source: Blink README] | = (b) or a native-only (a) | as (b) | — | Linear mode needs host virtual memory a page does not have |
| (e2) v86 (BSD-2) | `tlb_data[addr >> 12]` with valid/readonly flags on every access [source: `cpu.rs`] | = (b) | as (b) | — | — |
| (e3) box64, FEX (MIT) | Guest address = host address (native mmap) | — | — | not possible in wasm | — |
| (f) qemu-x86_64 in the guest | The kernel gives the full 47-bit space, sockets and shared memory | Everything; **it already runs Wine in the page** | slow (not compared per access) | none | 347 s for `cmd /c echo` [CI-Chromium, PROTON-AUDIT] |
| (g) x86jit in the kernel (spec M3) | The kernel's page tables through the same inline TLB | Everything Linux does | as (b) | Kernel work (GPL side), large | The long-term answer, not a step |

## 4. Browser facts

| | Node 22.24 [Node] | Chromium 159 [container-Chromium] | WebKit 26.6 [container-WebKit] |
|---|---|---|---|
| Largest wasm32 memory | 4 GB (initial and grow) | 4 GB | 4 GB |
| RSS of a new 4 GB memory, then after touching 55 MB | +2 MB, then +61 MB | +4 MB, then +66 MB (all browser processes) | +8 MB, then +64 MB |
| memory64 module 4–8 GB, load/store past 4 GB | OK (also 16 GB) | OK; 16 GB: "Out of memory" | OK (also 16 GB) |
| memory64 JS API | `index: 'i64'`, Number (old form) | `address: 'i64'`, BigInt | `address: 'i64'`, BigInt |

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

| Scheme | [Node] | [container-Chromium] | [container-WebKit] |
|---|---|---|---|
| no check (unsafe floor) | 0.45 / 1.45 | 0.40 / 1.45 | 0.38 / 1.45 |
| **today's flat check** | 0.51 / 1.56 | 0.43 / 1.43 | 0.40 / 1.48 |
| flat check on a 4 GB memory | 0.42 / 1.52 | 0.36 / 1.46 | 0.45 / 1.45 |
| (d) two segments, access in L | 0.77–1.14 / 1.57 | 0.61 / 1.48 | 0.55 / 1.57 |
| (d) two segments, access in H | 0.86 / 2.06 | 1.29 / 2.00 | 0.95 / 1.90 |
| (b) product TLB, inline hit | 1.29 / 3.12 | 1.68 / 3.02 | 2.05 / 3.35 |
| (b) 2-level table walk, no TLB | 1.34 / 2.96 | 1.96 / 2.88 | 2.05 / 2.95 |
| (c) memory64, guest at > 4 GB | 0.40 / 1.46 | 0.47 / 1.47 | 0.75 / 1.70 |

**Real program** [Node]: `7zzs b 1 -mmt1 -md18` under `run-node.mjs`, 3 interleaved pairs, rating (bigger is
better): flat 1398 / 1409 / 1225, `MEM=tlb` 1044 / 890 / 905.

**Whole-program estimate** for 7zzs (X86-POC: 34.6 G instructions, 22% touch memory, so about 7.6 G accesses in
~27 s):

| Scheme | Extra time per access | Estimate | Measured |
|---|---|---|---|
| (b) TLB | +1.3–1.9 ns | +35–50% time | rating −25 to −36% |
| (c) memory64 | WebKit +0.2–0.35 ns, Chromium ~0 | +6–10% WebKit | — |
| (d) for programs that opt in | L +0.05–0.2 ns, H +0.4–0.9 ns | +2–5% for L-heavy code, up to +25% for H-heavy code | — |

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

- *Why:* it meets every required row except shared memory. It runs on every browser today (wasm32). It costs
  nothing for programs that work now. For Wine it is close to flat speed (+0.1–0.9 ns per access vs +1.3–1.9 ns
  for a page table, which cost 25–36% on 7zzs).
- *Cost:* about 3–5 days of agent work [estimate]. Speed: 0% by default, and a few % to ~25% for Wine processes [estimate].
- *Uncertain:* whether iOS Safari gives a 3–4 GB wasm32 memory per Worker; whether Wine works with a private USD
  copy; whether real games need fixed bases above 4 GB or page protections (then (b) is needed, at its measured cost);
  device memory for ~8 processes.

**Staged plan:**

1. *Small and reversible:* in run-node only, behind `X86_MEM=wine` (default off), add PROT_NONE as bookkeeping
   (no zero-fill), munmap reuse, and the per-machine two-segment layout. Gate: tests 1–6. Result: Wine's next stop
   recorded. Revert = remove the flag path.
2. Unix sockets + SCM_RIGHTS (its own item, PROTON-AUDIT P2).
3. Decide shared memory with data: try Wine with a private USD copy. If it needs real sharing, (d) is not enough,
   and the choice becomes (b) for Wine processes or (g).
4. Only then the page path (x86-worker) and the device test of section 4. (c) can replace (d) later if Safari's
   memory64 proves cheap on the device.
