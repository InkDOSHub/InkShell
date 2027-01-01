# JIT2-UPSTREAM: upstream unkernel changes after our base, and which to port first

Item JIT2-UPSTREAM (brief `docs/briefs/JIT2-UPSTREAM.md`, 25/12). Read-only study: no build, no CI, no engine change.
Every "applies" below is a local `git apply --check` (no build), done on 25/12 against upstream `origin/main` = `0e61fec` (last engine commit `7cb512a`).

## Base and what we carry

- Our engine: upstream pithings/unkernel `8c60aa6` + `tools/jit2/patches` 0001-0009 (`vendor/unkernel-jit2/VERSION`
  `8c60aa6+9p`). 0001 = upstream `b6e533c` (#323), 0002 = upstream `580e63d` (#371); 0003-0009 are ours.
- Upstream after `8c60aa6`: **103 commits**, of which **63 touch `src/`, `include/` or `kernel/`** (the table below);
  the other 40 are SDK/JS/CLI/docs only (wasi, network stack, disks, CLI) and are left out.
- The emulator ABI (`include/kw_emu.h`, between the kernel and kwemu, both inside `unkernel.wasm`) is **7** at our base
  (the brief said 6), **8** from `eddb6d7` (LRCPC2) and **9** from `cdfbc80` (code-cache size passed to
  `kw_cpu_init`). Both sides of that ABI are in the wasm we build, so a bump does not by itself need a new `web.mjs`.
  What does need the host: the `kw_host_jit_caps` bits that `web.mjs` computes (see `9ed4458`).

## Main finding: upstream is one chain; our 0003-0009 are what conflicts

Measured with `git apply --3way`, cumulatively, in upstream order:

| check | result |
|---|---|
| upstream's 44 kwemu/include commits after 0002, one after another, on `8c60aa6` + 0001 + 0002 | **all apply** (it is upstream's own history) |
| the same chain on our jit2 tree (0001-0009) | **stops at the first one** (`57b8f28`), conflicts in `src/emu/jitcore.zig`, `src/emu/kwemu.zig` |
| one commit alone on our jit2 tree (`--check`) | 9 of 63 apply; the rest fail mostly because they need the upstream commits before them |
| our 0003-0009 on upstream at each later commit | all 7 apply up to `c9b746c` (4 kernel-only commits); from `57b8f28` on: 0003, 0004, 0007, 0008, 0009 conflict (from `cdfbc80` also 0006); **0005 (kernel yield) applies everywhere** |
| our 0003-0009 on upstream `origin/main` | 0005 applies; 0003, 0004, 0006, 0007, 0008, 0009 conflict in `jitcore.zig`, `tests.zig`, `tier.zig`, `tier_tests.zig`, `kwemu.zig`, `js/core/jit.ts`, `test/kwemu-jit-host.mjs` |

So taking one upstream commit means either taking the commits under it, or re-writing its hunks by hand on our tree.
For the three picks below, the rejected hunks on our jit2 tree are few (counted with `git apply --reject`), and on
`8c60aa6`+0001+0002 alone almost the same number, so the conflicts come from upstream predecessors, not our patches.

## Picks: port these first (at most 3)

Our worst programs (RAW-SET 25/12, run 51792917486, WebKit, times native, smaller is better): sh loop 30.1x,
python3 18.0x, GBA 16.6x. JIT-SPLIT/JIT-HOPS (`docs/history/ROADMAP-until-2026-12-31.md`, JIT2 row): jumps between compiled modules are 37-86 per
1000 instructions, about 20-50% of the time, and **without tail calls (the iPhone/iPad setting) a jump costs about 2x**.

| rank | upstream | what | why first | gain (expected, not measured here) | risk / cost |
|---|---|---|---|---|---|
| 1 | `9ed4458` (#342, 25/12) | chaining **without** tail calls: a v1 module returns the budget and `code_chain` to `enter`, whose loop calls the next module (no cross-instance `return_call_indirect`) | upstream's fix for the same iPadOS 27.2.1 tab reload we hit (IPAD-JIT #556): we turn tail calls off on every iPhone/iPad, and with them chaining (vendored `web.mjs`: `n = tail && KW_JIT_CHAIN!=='0'`). So the owner's devices run every module jump through `run`. This targets the jumps that are 20-50% of sh/python3 time | upstream gives no number; on our side the "2x per jump without tail calls" is the ceiling | 14 hunks, 7 rejected (`src/emu/jitcore.zig`); `web.mjs` (vendored, minified) never sets cap bit 9 without bit 7, so the port needs a kernel-side switch (e.g. `kwemu.chain=loop`, read like `kwemu.ldarc` in 0003) or a page-side caps change; v1 regions only (v2 off by default here) |
| 2 | `50f9c2a` + `233122b` + `12893dd` (#424) (19-23/12) | cheaper inline data-TLB check: i32 address sums on a memory32 kernel (ours is memory32), miss arms hinted unlikely (wasm branch hints), the CPU address folded into the loads' offset (one add less per check) | every load/store not covered by a hoisted/coalesced check pays it: GBA (an emulator's memory map) and python3 (object loads) | upstream gives no number; 2 instructions less per check in V8 (50f9c2a), 1 add less (12893dd). Branch hints: V8 13.7+; **JavaScriptCore support unknown** (to check), so the WebKit gain may be only the two sums | 6+7+5 hunks, 2+4+3 rejected (`jitcore.zig`, 1 in `mem.zig`); small, mechanical; port as one patch |
| 3 | `599072a` (18/12) | exec TLB 256 -> 1024 sets (2 MiB -> 8 MiB of hot code), flushAll clears only logged sets | a program with more than 2 MiB of hot code refills exec-TLB entries, and each refill revalidates blocks and kicks regions out at member checks: python3 (libpython) and busybox+musl under the sh loop are the likely ones | none given upstream; "a compiler" is their example | 10 hunks, 3 rejected (`src/emu/kwemu.zig`); 48 KiB from the op nursery, ABI and `KW_CPU_SIZE` unchanged |

Each port is its own brief with a CI A/B (RAW-SET rows sh loop / python3 / GBA, median of 3, same run) and the
jit-fuzz workflow; device claims stay "to confirm on the iPad".

### Not first, and why

- **Code-cache growth** `cdfbc80` / `d5947d1` / `f14505e` (19-20/12, ABI 9): caches grow from 9 to 24 MiB per CPU when
  a guest keeps recompiling what was dropped (python3-like). Likely a real python3 gain, but large (11 files, kernel
  CMA, `kw_cpu_init(size)`, SDK option `codeCacheMiB`), and conflicts with 0006-0009 in `jitcore.zig`. After pick 3,
  measure first whether python3 drops blocks (the ring's drop count) before taking it.
- **Page windows** `9e3e5fd` (+ `26efe63`, which removes the 1.4% slowdown it caused on sh/dpkg/npm/gcc, + `1eca6ee`):
  strided accesses in self-loops; 45 hunks, 21 rejected. Helps tight array loops, not our three worst rows.
- **FP check series** (`57b8f28`, `2531adc`, `ba972e6`, `025155d`, `5c62e13`, `0dbb368`, `95d200f`, `5a8613e`,
  `7cb512a`, `941e018`): FP-heavy code (Geekbench-like); our worst rows are integer.
- **`77755f4` / `41fa8e6`** (narrow TLB checks for blocks whose shared check keeps crossing a page end): upstream
  measured Geekbench Structure from Motion 82.7 -> 77.8 s (about 6%), others no change; 29 hunks, 19 rejected.
- **Kernel**: `606934d` (#363, timer ends a user slice: sleep latency, not throughput); `fc12fa0` (#418), `fe65886`,
  `3e0f3ce` (#359), `f84ec89`/`0f20c07`, `a7fd3fa` (#411): SMP scheduling (we build an SMP variant; the gain applies only
  where the page boots more than one CPU). `c948827` / `1cb7fb2` / `1239788` split the arch patch and rebase onto Linux
  v7.4: every later kernel commit is against that layout, so kernel fixes after 23/12 come only with a kernel rebase.
- **Clean, not speed**: `a6c5bc7` (#346, park a vfork child only after exec/exit: snapshot during `posix_spawn`)
  applies as is on our tree; worth a look if a "save Linux on leave" snapshot ever fails with -EBUSY.

### Option B: move the base instead

Rebasing onto upstream `origin/main` takes all 44 kwemu commits and the Linux v7.4 kernel at once; the cost is
re-writing 0003, 0004, 0006-0009 (conflicts listed above) and re-measuring everything (ABI 9, new kernel). Bigger than
the three picks, but the picks themselves get harder with every upstream week, since they are cut from a chain.

## All 63 upstream commits after `8c60aa6` that touch `src/`, `include/` or `kernel/`

Order: upstream history (`git rev-list --reverse 8c60aa6..origin/main`). "jit2 tree" = 8c60aa6 + 0001-0009;
"upstream-equiv" = 8c60aa6 + 0001 + 0002 (as upstream had it). "JS" = the commit also changes `js/` (host/SDK side).
Upstream number = the `(#N)` in the subject, else none. All GPL-2.0 (engine), fine as a patch.

| commit | date | area | what | upstream # | in ours? | applies on jit2 tree | applies on upstream-equiv | ABI | JS |
|---|---|---|---|---|---|---|---|---|---|
| a6c5bc7 | 2026-12-13 | kernel | kernel: park a vfork child only once it has exec'd or exited | #346 | no | yes | yes | 7 | no |
| 6a1d57d | 2026-12-13 | kernel | js: make sync() wait until the guest's sync has ended | #340 | no | no | no | 7 | yes |
| b6e533c | 2026-12-14 | kwemu | jit: SoftTLB coalescing, structured regions, 4-way block table and transfer cache | #323 | yes (0001) | no | no | 7 | no |
| d250958 | 2026-12-15 | kernel | build: fetch the pinned Zig 0.16 when the host has none, and print the command that instal | none | no | yes | yes | 7 | no |
| 580e63d | 2026-12-17 | kwemu | a64/jit: keep scalar FP in v128 and compile FMULX, FRECPS and FRSQRTS | #371 | yes (0002) | no | no | 7 | no |
| a7fd3fa | 2026-12-22 | kernel | kernel: keep the SMP kernel's fences (Binaryen 134.a), native acquire/release | #411 | no | no | no | 7 | no |
| 3e0f3ce | 2026-12-22 | kernel | kernel: give CPUs brought up after boot their fair server | #359 | no | yes | yes | 7 | no |
| e294bb4 | 2026-12-22 | kernel | kernel: keep the vsock alive when the guest runs short of memory | #417 | no | yes | yes | 7 | no |
| c9b746c | 2026-12-22 | kernel | kernel: let busy workqueue workers finish before kernel threads park on the UP kernel too | #408 | no | no | no | 7 | no |
| 57b8f28 | 2026-12-15 | kwemu | kwemu JIT: check FPCR and FPSR once per member instead of per FP op | none | no | no | yes | 7 | no |
| 2531adc | 2026-12-15 | kwemu | kwemu JIT: give fused vector FMLA/FMLS the member's FP entry check | none | no | no | no | 7 | no |
| 7b7e816 | 2026-12-17 | kwemu | a64/jit: test checked scalar FP module size, FMULX .2d, calls that write FPCR/FPSR, and FP | none | no | yes | yes | 7 | no |
| d3f4797 | 2026-12-15 | kwemu | kwemu JIT: let vector loads that miss the data TLB in their page fill it and run on | none | no | yes | yes | 7 | no |
| 93d9be5 | 2026-12-17 | kwemu | a64/jit: test vector loads with writeback that fill or fault, and a fill that evicts a hoi | none | no | yes | yes | 7 | no |
| cafd8ae | 2026-12-17 | kwemu | a64/jit: test checked FP results that round up to the smallest normal, a level-2 module en | none | no | no | no | 7 | no |
| 9e3e5fd | 2026-12-15 | kwemu | kwemu JIT: page windows for strided accesses in self-loops | none | no | no | no | 7 | no |
| 487550a | 2026-12-17 | kwemu | a64/jit: test page windows at their edges, over decoded code, and on a vector stream that  | none | no | no | no | 7 | no |
| 26efe63 | 2026-12-17 | kwemu | kwemu JIT: decide once whether a counting block is a self-loop | none | no | no | no | 7 | no |
| 23b3f2f | 2026-12-17 | kwemu | a64/jit: test what page windows must not model (32-bit adds, MOV W, LSR, W and SUB registe | none | no | no | no | 7 | no |
| 2ccd521 | 2026-12-17 | kwemu | a64/jit: test FP self-loops on page windows: strided loads and stores at every FP level wi | none | no | no | no | 7 | no |
| fed9306 | 2026-12-17 | kwemu | a64/jit: inline FCMP/FCCMP NaNs | none | no | no | no | 7 | no |
| 6ec2a74 | 2026-12-17 | kwemu | a64/jit: test for a signalling NaN in FCMP with the quiet bit alone | none | no | no | no | 7 | no |
| 91b5d93 | 2026-12-17 | kwemu | a64/jit: test inline FCMP/FCCMP NaN compares against the interpreter | none | no | no | no | 7 | no |
| e4ffe02 | 2026-12-17 | kwemu | a64/jit: keep FCMP's ordered compare to one branch | none | no | no | no | 7 | no |
| 14177dc | 2026-12-13 | kwemu | jitcore: free a grown region's old module only once the new one compiled | none | no | no | no | 7 | no |
| 50f9c2a | 2026-12-19 | kwemu | kwemu JIT: sum the data-TLB check's addresses as i32 on a memory32 kernel | none | no | no | no | 7 | no |
| 233122b | 2026-12-19 | kwemu | kwemu JIT: hint the data-TLB miss arms as unlikely | none | no | no | no | 7 | no |
| 7abfd5b | 2026-12-19 | kwemu | a64/jit: bake code_epoch address into SMP poll() | none | no | yes | yes | 7 | no |
| 599072a | 2026-12-18 | kwemu | kwemu: give the exec TLB 1024 sets and log its fills | none | no | no | no | 7 | no |
| 1eca6ee | 2026-12-21 | kwemu | a64/jit: sum page-window addresses as i32 and hint the windows' probes | none | no | no | no | 7 | no |
| 8b2077c | 2026-12-21 | kwemu | jitcore: move a grown region's members only when it has some, and test a refused grow | none | no | no | no | 7 | no |
| 606934d | 2026-12-22 | kernel | kernel: end a user slice when the CPU's timer expires | #363 | no | no | no | 7 | no |
| eddb6d7 | 2026-12-11 | kwemu | kwemu: run LDAPUR and STLUR (FEAT_LRCPC2) and advertise lrcpc and ilrcpc | none | no | no | no | 8 | yes |
| 6bd0dc3 | 2026-12-11 | kwemu | a64: half-precision arithmetic in fparith (FZ16, AHP ignored) | none | no | yes | yes | 8 | no |
| e38d275 | 2026-12-11 | kwemu | a64: implement FEAT_FP16 and expose fphp and asimdhp to guests | none | no | no | no | 8 | yes |
| 63ac157 | 2026-12-17 | kernel | kernel: start with FP16 off; kw.isa=+fp16 turns it on | none | no | no | no | 8 | no |
| fc12fa0 | 2026-12-22 | kernel | kernel: move a woken task to another idle CPU when the named one is still busy | #418 | no | no | no | 8 | no |
| cdfbc80 | 2026-12-19 | kwemu | kwemu: let a boot choose the size of the code caches (kw.cache=, codeCacheMiB) | none | no | no | no | 9 | yes |
| d5947d1 | 2026-12-20 | kwemu | kwemu: let the code caches grow when the guest keeps compiling what they dropped | none | no | no | no | 9 | yes |
| f14505e | 2026-12-20 | kwemu | kwemu: lend the guest the cache reserve, and let the caches grow by default | none | no | no | no | 9 | yes |
| 20f3049 | 2026-12-20 | kwemu | kwemu: name region members as 32-bit block indexes | none | no | no | no | 9 | no |
| f84ec89 | 2026-12-22 | kernel | kernel: kwvsock: run the send and receive work on SCHED_FIFO threads | none | no | no | no | 9 | no |
| 0f20c07 | 2026-12-22 | kernel | kernel: kwvsock: SCHED_FIFO threads only with more than one CPU | none | no | no | no | 9 | no |
| ba972e6 | 2026-12-23 | kwemu | a64/jit: check .4s and by-element FP arithmetic once per member | none | no | no | no | 9 | no |
| 1abced5 | 2026-12-22 | kwemu | kwemu: clear and read cache_hold as a release and an acquire | none | no | no | no | 9 | yes |
| 122b358 | 2026-12-22 | kwemu | kwemu: say what KW_CPU_SIZE and cache_size mean now that the caches grow | none | no | no | no | 9 | yes |
| 12893dd | 2026-12-23 | kwemu | kwemu JIT: take the CPU's address into the data-TLB loads' offset | #424 | no | no | no | 9 | no |
| fe65886 | 2026-12-23 | kernel | kernel: move a woken task to its waker's CPU when that is about to go idle | none | no | no | no | 9 | no |
| c948827 | 2026-12-23 | kernel | kernel: split the arch patch into one patch per area | none | no | no | no | 9 | no |
| 1cb7fb2 | 2026-12-23 | kernel | kernel: fix ten bugs found reviewing the patches | none | no | no | no | 9 | no |
| 1239788 | 2026-12-23 | kernel | kernel: rebase onto Linux v7.4 | none | no | no | no | 9 | no |
| 025155d | 2026-12-23 | kwemu | a64/jit: Let a module get back to a higher FP level | none | no | no | no | 9 | no |
| 5c62e13 | 2026-12-23 | kwemu | a64/jit: Check FP results at level 1 without a branch on zero lanes | none | no | no | no | 9 | no |
| ab6559d | 2026-12-24 | kwemu | a64/jit: Compile single-lane LD2-LD4, ST2-ST4 and LD2R-LD4R | none | no | no | no | 9 | no |
| 77755f4 | 2026-12-24 | kwemu | a64/jit: Stop sharing a TLB check that keeps crossing a page end | none | no | no | no | 9 | no |
| 941e018 | 2026-12-24 | kwemu | a64/jit: Keep a block's mark when FP caps share its table entry | none | no | no | no | 9 | no |
| 0dbb368 | 2026-12-24 | kwemu | a64/jit: Call the interpreter for FP results that keep failing their check | none | no | no | no | 9 | no |
| 95d200f | 2026-12-25 | kwemu | a64/jit: Check a run of .4s FP results once | none | no | no | no | 9 | no |
| 5a8613e | 2026-12-25 | kwemu | a64/jit: Drop FP environment tests the member entry check has proved | none | no | no | no | 9 | no |
| 41fa8e6 | 2026-12-25 | kwemu | a64/jit: Mark a block for narrow TLB checks by the instructions its crossings interpret | none | no | no | no | 9 | no |
| 9ed4458 | 2026-12-25 | kwemu | kwemu: work around a Wasm tail-call crash on iPadOS 27.2.1 | #342 | no | no | no | 9 | yes |
| d95564a | 2026-12-25 | kernel | kernel: take the dl_server fix acked upstream instead of our own | #433 | no | no | no | 9 | no |
| 7cb512a | 2026-12-25 | kwemu | a64/jit: Branch on a lane bitmask in the vector FP result tests | #435 | no | no | no | 9 | no |

## How it was measured (to redo)

```sh
git clone https://github.com/pithings/unkernel uk && cd uk && git checkout 8c60aa6
for p in ../InkShell/tools/jit2/patches/*.patch; do git apply --whitespace=nowarn "$p"; done   # jit2 tree
git log --oneline 8c60aa6..origin/main -- src include kernel                                     # the 63
git show --format= <commit> -- src kernel include | git apply --check                            # applies?
git show --format= <commit> -- src kernel include | git apply --reject                           # hunks rejected
```
