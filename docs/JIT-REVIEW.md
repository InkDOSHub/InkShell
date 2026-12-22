# JIT review (owner request, 22/12)

What each part of the engine's JIT does, measured against our benchmarks. Source: upstream unkernel 8c60aa6 plus our `tools/jit2/patches` 0001-0004:
- 0001/0002 are upstream b6e533c/580e63d;
- 0003 is LDAR clustering;
- 0004 is the spin-loop stop;
- 0005 is kernel-only.

Seven read-only reviews, one per part. Each covers:
- (a) what the part does;
- (b) its main pieces;
- (c) redundancy, with lines saved and risk;
- (d) bugs and edge cases, marked confirmed or suspect;
- (e) speed ideas not already in the JIT2 plan, with the JIT-BRIEF class they help;
- (f) whether typical programs need it.

**No code changes come from this review without a separate item.**

JIT-BRIEF classes referred to below, in guest ns per iteration (smaller is better):

| class | ns |
|---|---|
| alu | 1.5-2 |
| load/store | 3.4-5.7 (~6x native) |
| byte loop | 3.5-4.6 |
| atomic add | 4.8-8.4 |
| LDAR | ~1 |
| call/return | 3.3-8.8 |
| indirect call | 5.8-13 |
| branch | 1.1-1.5 |

## Summary

| part | lines | essential | saveable | top bug | top speed item |
|---|---|---|---|---|---|
| jitcore.zig (shared core) | 3,147 | ~1,900 | ~390 (90 by merging + 300 for format v2, off by default) | confirmed, speed only: `chainOut` skips the clock `ref_bit`, so chained-only modules can be evicted and recompiled (past 1,024 modules) | poll only on back edges and chains (Safari's atomic load is a read-modify-write); reuse the TLB result per base register |
| mem.zig (loads/stores, SoftTLB) | 1,944 | ~620 (+830 speed-only planners) | ~130 | confirmed, speed only: a constant page-crossing V load always takes the interpreter (mem.zig:1508). Latent: assert `max_plan_ops >= max_block` | last-page cache per access site: load/store and byte loop −10 to −20% |
| branch.zig | 975 | ~280 (+642 tests) | ~30 | none (the spin stop is off in v2 regions, which are off by default) | profile-ordered or `br_table` dispatch for BR/BLR: indirect call −1 to −3 ns |
| atomic.zig | 726 | ~380 | ~30 (+20 comment) | none (0003 keeps fault semantics) | fuse LDXR/STXR pairs: atomic add −1.5 to −2.5 ns |
| alu + bits + crc | 2,251 | ~1,450 | ~90 | none | fuse RBIT+CLZ into `i64.ctz` (~60 ops → 1); lazy carry for ADCS chains (bignum/crypto 1.5-2x) |
| generic + emit + common | 3,654 | ~2,000 (+770 tests) | ~100 | none (latent: `fpSlow` drops a return value that would matter only if FP traps are ever modelled) | inline quiet-NaN FCMP (each NaN now re-runs the block interpreted) |
| vec.zig (NEON, FP, crypto) | 6,237 | ~3,100 | ~190 | none (latent: 4 emitters must switch to `setFpRes` if scalar forms are added) | load FPCR/IXC once per block, wider FP run grouping: FP NEON −10 to −30% |
| **total** | **18,934** | **~9,730** | **~960 (~660 without dropping v2)** | **no wrong-result bug found** | |

Tests: `tests.zig` (1,441 lines, 37 tests) and `kindtest.zig` (266 lines: the random-instruction harness that compares the JIT against the interpreter). The per-file test blocks above (about 3,500 lines) are CI-only and are kept.

**Speed items that appear in more than one part.** These are the candidates for a JIT2 step after the five planned ones:
1. **Reuse the address check across accesses.** jitcore proposes it per base register; mem proposes a last-page cache per access site. They overlap with the planned loop versioning, but they also cover straight-line code and loops whose base moves. Load/store is the biggest gap, at ~6x native.
2. **Load FPCR/FPSR once per block** (vec and generic): FP code −5 to −20%.
3. **Fewer polls:** only on back edges and chains, every N passes in self-loops (jitcore): branchy code on Safari.

### src/emu/jitcore.zig (3,147 lines)

**(a) What it does.** This is the ISA-neutral core of the JIT. It decides when a decoded block is hot, gathers it and nearby blocks into a "region", and emits a small wasm module that the host compiles into one of 1,024 table slots. It manages:
- slot eviction (a clock);
- invalidation;
- the cross-module transfer cache.

It also gives the A64 front end its encoder primitives: LEB encoding, the inline data-TLB check, back edges, member transfers and chaining.

**(b) Main pieces**

| piece | lines | role |
|---|---|---|
| header doc, caps/options, cmdline | ~280 | host contract, switches |
| State / BlockState / AES+CRC tables | ~120 | per-CPU JIT data |
| slots, askHost, xfer cache, init | ~190 | stub pool, transfer cache |
| block-cache policy (victim, freeSlot, drop, clock) | ~175 | eviction, invalidation |
| loop/enter glue | ~85 | entry from `run` |
| stats indices | ~95 | only with -Dkwemu-stats |
| W opcode table, offsets | ~160 | constants |
| Region, findRegion | ~210 | region model |
| emit primitives | ~235 | byte and LEB encoder |
| tlbCheck / tlbCheckSplit | ~95 | inline load/store fast path |
| backEdge, spin, toMember | ~110 | loops, member hops |
| transferV2 / leaveV2 / curV2 | ~65 | format v2 only |
| regionSide + chainOut | ~235 | side exits, chained module entry |
| compile / install | ~170 | emit, host compile, slot setup |
| noteExit / noteHot / ready / count* | ~180 | growing regions, thresholds |
| emitModuleClosed (v1) | ~130 | v1 module layout |
| emitRegionV2 | ~220 | v2 module layout (clusters) |
| candidate / gatherRegion / RPO | ~155 | choosing and ordering members |
| emitMembers / checkedEntry / regionExit | ~180 | region dispatch |

**(c) Redundancy** (about 90 lines by merging, about 300 more by dropping v2)
- The poll + budget + exit + charge sequence is written 3 times (`backEdge`, `toMember`, `checkedEntry`). About 30 lines, risk low.
- The module header/imports and the function epilogue are copied between v1 and v2. About 25 lines, risk low.
- The TLB index/tag compare is in both `tlbCheck` and `tlbCheckSplit`. About 12 lines, risk low.
- The "supported prefix" loop appears 6 times: about 10 lines. The BFS over `I.targets` appears twice: about 15 lines, risk medium.
- **Format v2** (`emitRegionV2` and friends, ~300 lines) is only on with `KW_JIT_V2=1` (js/core/jit.ts:456). It could be dropped if no data supports it. Risk low: the default path does not use it.

**(d) Bugs and edge cases**
1. **confirmed (code ≠ its doc; speed only):** `chainOut` (code 1987-2015) does not set the clock's `ref_bit` on the block it enters, although its doc says it does. Only `enter` (781) sets it. A module reached only by chaining can lose its slot after one clock sweep and be recompiled. This matters only with more than 1,024 live modules (large programs). The fix is about 6 wasm ops.
2. **confirmed (stale doc), fragile design:** the doc says `chainOut` checks an exec-TLB generation. The probe actually checks only the pc. Safety rests on `clearXfer`/`dropXfer` being called at every exec flush, code store, mark drop and re-decode. Today they are (kwemu.zig 445, 474, 487, 516, 834, 886, 968). Any new invalidation path must call them too.
3. **suspect:** `install` calls `allocSlot` (2224) before the "guest-only, no home" return (2228). It may evict a live module for nothing. Probably unreachable in practice.
4. **suspect:** `checkedEntry` (3094-3106) accepts `tgen == gen` without the `tgen != 0` test that `current()` has. It looks unreachable.
5. **suspect, harmless:** `noteHot` compares only the low 16 bits of `op`. A false match only skips one grow.

**(e) Speed, not in the JIT2 plan**
- **Poll only on back edges and chains, not on forward member hops.** `I.poll` is an atomic load (a read-modify-write on JavaScriptCore) plus 3 loads, run at every checked entry. Forward hops cannot loop. Estimated 0.3-1 ns per hop on Safari (branch, call, alu classes).
- **Poll the irq word every 8-16 passes in self-loops**, and keep `epoch_ptr` in a local. Estimated 10-25% on byte and alu loops.
- **Reuse the TLB result for the same base register** across accesses in a block: one compare instead of 2 loads + shift + add. Estimated 15-30% on load/store, the biggest gap at ~6x native. This overlaps with the planned loop versioning, but it also covers straight-line code.
- **Sample the grow-hit counting in `chainOut`**: about 0.5 ns per chained exit (call, indirect call classes).

**(f) Needed?** About 1,900 lines are essential: block state, slots, enter, emit primitives, tlbCheck, v1 regions, checkedEntry, chainOut, install/compile and invalidation. Rarely used:
- v2 (~300 lines, off by default);
- stats (~250 lines, compile-time only);
- the AES/CRC tables (~60 lines, crypto and checksums only);
- the spin logic (~40 lines);
- `tlbCheckSplit` (page-crossing loads only).

Note on branch.zig's finding: the spin stop being off in v2 regions only matters with `KW_JIT_V2=1`, which is off by default.


### mem.zig (1,944 lines)

**(a) What it does.** It turns guest loads and stores into wasm:
- LDR/STR in every addressing mode;
- LDP/STP;
- the Q (16-byte) forms and FP/SIMD scalar loads.

Each access computes its address and runs an inline SoftTLB check. On a miss the op goes back to the interpreter before it runs anything. A planner removes repeated checks:
- accesses off the same base in one block share one check (a "cluster");
- a self-loop checks a base that never changes once, before the loop;
- a region loop checks a never-written base once per function run.

It also detects spin-wait loops, and gives LDAR/STLR/LDXR/STXR a shared check (`atomicAddr`, our 0003).

**(b) Main pieces**

| piece | lines | role |
|---|---|---|
| header, kinds, Plan/Ext, `supported`, `usage` | ~170 | kinds and register use |
| address helpers, `emitAddr`, `alignTest`, `atomicAddr` | ~300 | address math, check or reuse a cached host base |
| `emit` | ~150 | wasm per load/store kind |
| `memDesc`, `atomicDesc`, `stepSym`, `isGenericCall` | ~200 | symbolic base + offset tracking |
| planner types | ~75 | Node, Cluster, Cand |
| `beginRegion` | ~133 | hoists a never-written base's check in a region loop |
| `loopPreheader` | ~158 | hoists checks out of a self-loop |
| `spinLoop` | ~55 | spin-wait detector |
| `planMember` | ~258 | clusters in a block, the 5 cache locals |
| tests | ~405 | random tests per kind |

**(c) Redundancy** (about 130 lines in total)
- `emitAddr` and `atomicAddr` hold the same `.head` and `.rg_hoist_head` code (296-337 vs 380-418). One helper saves about 40 lines. Risk low.
- The "symbolic base → offset → widen span" logic is written three times: in `beginRegion`, `loopPreheader` and `planMember`. Merging saves about 60 lines. Risk medium: the span and read/write rules differ a little.
- The `memDesc` table has 22 near-identical rows; building them from flags saves about 15 lines. Risk low.
- The non-SIMD Q paths could share one loop: about 15 lines.

**(d) Bugs and edge cases.** These were traced and found correct:
- page crossing (the check covers the last byte; a cluster checks its whole span);
- pre/post-index with Rn==Rt (the writeback is dropped);
- pairs with Rn equal to Rt or Rt2;
- STR with writeback storing the old base;
- alignment (only atomics are tested);
- LDXP/STXP and CASP being left out of the shared check;
- hoisted host pointers living only in locals, with shootdowns polled every pass.

Findings:
1. **confirmed (speed only):** a V/Q load from a constant address that crosses a page is folded as one constant (1508), even when it is marked not eligible (1351). `emitAddr` then uses a plain `tlbCheck` (265-266), so it goes to the interpreter on every pass. Fix: add `nd.eligible` at 1508. Rare.
2. **suspect (latent, would be a real bug):** `loopPreheader` looks for written registers only in the first `max_plan_ops` = 64 ops. It is safe today because a self-loop block has at most `tier.max_block` = 64 ops. If `max_block` grows, a base written after op 64 would be hoisted, and memory would be accessed with no check. Guard: a comptime assert `max_plan_ops >= tier.max_block`.
3. **suspect (speed):** a cluster's check covers bytes that later ops may never touch, for example after a side exit, or when a read cluster turns into a write cluster. A miss then sends the whole block to the interpreter every pass, for example on a copy-on-write page that is only read. Needs a counter.
4. **note:** there is no SP alignment check, the same as the interpreter.

**(e) Speed, not in the JIT2 plan**
- **A last-page cache per access site in two locals.** A loop whose base moves (post-index `ldrb w3,[x1],#1`) cannot be hoisted. With the cache, a same-page compare replaces the TLB lookup. Estimated −0.5 to −1 ns of the 3.4-5.7 ns (load/store and byte loop, 10-20%). This is close to the jitcore reviewer's "reuse the TLB per base register" idea: one item for both.
- **Region hoisting despite one generic op.** Clear the hoist bits after the call instead of turning all hoisting off (930). 5-15% on such loops; measure first.
- **Group register-offset accesses** (`[x1,x2,lsl #3]`): about 5% on indexed code.

**(f) Needed?** Yes. `emit`, the address helpers and the declarations (about 620 lines) are used by nearly every block: function prologues, LDR/STR, musl memcpy's LDP/STP Q. The planners (about 830 lines) are for speed only. `spinLoop` is only for lock waits.


### src/a64/jit/branch.zig (975 lines)

**(a) What it does.** This file turns every aarch64 branch into WebAssembly: B.cond, CBZ/CBNZ, TBZ/TBNZ, B, BL, BR, BLR and RET. A branch is one of three forms:
- a side exit in the middle of a block;
- a terminator, conditional or not;
- a "followed" branch whose target is inlined into the block (`b_f`, `bl_f`).

A branch back to the block's own start becomes a wasm loop (`e.backEdge`). Inside a region (a group of blocks compiled together), a branch jumps straight to the target member. Any other target sets `l_npc` and leaves to `run`. The file also gives jitcore the hooks `selfLoop`, `targets`, `clusterEdges` and `memberTail`. About two thirds of the file is tests.

**(b) Main pieces**

| piece | lines | role |
|---|---|---|
| header, imports, `kinds` | 1-56 (56) | docs, which ops this family handles |
| `supported`, `usage`, `link`, `mask` | 57-87 (31) | register and flag use, BL link value |
| `taken` | 88-115 (28) | pushes the condition for B.cond, CBZ, TBZ |
| `emit` | 117-240 (124) | the code generator for every branch form |
| region hooks | 242-333 (92) | selfLoop, targets, clusterEdges, isCallReturnSite, memberTail (indirect compare chain), indirect |
| tests | 334-975 (642) | random kind tests, every condition against every NZCV value, budgets, interrupts, code epoch |

**(c) Redundancy** (about 30 non-test lines in total)

| duplicate | where | lines saved | risk |
|---|---|---|---|
| The same "select target or end_pc, set l_npc and code_done" sequence appears twice | 143-151, 200-208 | ~8 | low |
| The self-loop fall-through exit is written twice in nested if/else | 130-138 | ~4 | low |
| `supported` repeats `kinds` | 59-64 | ~5 | low |
| `targets` and `clusterEdges` are nearly the same table | 263-291 | ~8 | medium (they differ for bl, bl_f and br) |
| `memberTail` works out again which paths `emit` already left on, so the two can drift apart | 303-325 | ~6 | medium |

**(d) Bugs and edge cases.** None confirmed.

These were traced and found correct:
- the CBZ W/X width handling and the TBZ bit index;
- AL and NV both treated as "always taken";
- BLR X30 reading its target before x30 is written;
- BR/BLR/RET removing the address tag (top byte) the same way the interpreter does;
- `memberTail` matching the paths `emit` takes.

Suspect, but slower rather than wrong:
- `isCallReturnSite` (293-298) treats any block at a page start as a return site, so RET compares against more members than needed.
- **The spin-loop stop (our 0004) is off in v2 regions** (`jitcore.zig:1669`, `e.v2` returns early). A spin-wait compiled inside a v2 region still burns its whole budget. v1 region members do get the stop (`jitcore.zig:3038`).

Spin detection false positives (`mem.zig:1220`) were also checked. The test rejects any loop that writes memory, has writeback, calls, jumps indirectly, or reads a register it writes later in the same pass. So loops that make progress are never flagged. A false positive would also only be slower, never wrong: the loop resumes after the kernel runs. None found.

**(e) Speed, not in the JIT2 plan.** BR/BLR inside a region use a linear compare chain over up to 16 members (`memberTail` 315-321). It could be ordered by hit count, or replaced by a `br_table` on a small hash of `l_npc`. This helps the indirect call class (5.8-13 ns): about 1-3 ns per call in regions with 8 or more members. Folding B.cond AL at compile time would gain almost nothing, since it is rare.

**(f) Needed by typical programs?** Yes. Every program runs through `taken`, `emit`, `usage`, `selfLoop`, `targets` and `memberTail`: about 280 essential lines. Less used: the v2 cluster ordering, `clusterEdges` (v2 only) and the RET return-site filter.


### atomic.zig (726 lines)

**(a) What it does.** It compiles the exclusive, ordered and LSE atomic instructions inline to wasm, plus CLREX, DMB/DSB, ISB and DC ZVA. It must match the interpreter (`excl.zig`, `lse.zig`) exactly, including the exclusive monitor state.
- With one CPU it uses plain wasm loads and stores.
- In SMP builds every access is a seq_cst wasm atomic, and STXR is a compare-and-swap against the value LDXR read. ABA goes unnoticed, as in QEMU.
- Pairs (LDXP/STXP) and CASP still call the interpreter.

**(b) Main pieces**

| piece | lines | role |
|---|---|---|
| header comment | 62 | semantics, fault and atomicity contract |
| imports, `Kind`, `A` | 35 | types |
| `decode` | 39 | encoding to inline form |
| `enabled`, `usage` | 28 | LSE gate, register read/write sets |
| offsets, scratch, `planned`, `address`, opcode tables | 134 | address, alignment and TLB check; 0003's shared-check hook |
| `sext`, `apply` | ~50 | LD<op> arithmetic |
| `emit` | 199 | per-kind code, SMP and one-CPU paths |
| tests | 185 | kindtest comparison against the interpreter |

**(c) Redundancy** (about 30 code lines plus about 20 comment lines)
- The `load/loadAt`, `store/storeAt`, `atom/atomAt` and `host/hostAt` wrapper pairs could become one form. About 12 lines, risk low.
- The monitor writes are repeated 4 times in LDXR, and the monitor close twice. A `cpuStore` helper saves about 10 lines. Risk low.
- DC ZVA repeats the tail of `address()`: about 4 lines. The LDCLR inversion appears twice: 3 lines.
- The header repeats `excl.zig`/`lse.zig`: about 20 comment lines.

**(d) Bugs and edge cases.** None confirmed.
- The monitor is cleared at each entry to user mode (`kw_clear_reservation` before `kw_run`) and on `kw_set_pgd`.
- CAS masks its narrow compares and zero-extends the old value into Rs.
- The decoder rejects CASP, so there is no pair-register risk here.
- A misaligned access is handed back before anything runs, and the interpreter raises the fault.
- SMP: every access is seq_cst, and the min/max CAS loop is correct.
- **0003 (ours) keeps fault semantics:** the shared or hoisted check hands back at the head op before any write, each member keeps its own alignment test, and `resv` gets the real address.
- **suspect (mem.zig side):** STXR relies on the cluster head using the write TLB when any member writes. Test: a cluster headed by LDXR, containing a STXR, on a read-only page.
- **suspect, speed only:** such a cluster takes a write check, so on a copy-on-write lock page LDXR is handed back until the first write. The result is correct.

**(e) Speed, not in the JIT2 plan**
1. **Fuse an LDXR/STXR pair in one block.** STXR would use locals instead of reloading the monitor. Atomic class: 4.8-8.4 ns → about 3.5-6 ns. Risk medium. A low-risk first step (drop the "holds" loads) gives 0.5-1 ns.
2. **Drop the `excl_val2` store in LDXR.** Only STXP reads it. 0.2-0.4 ns per LDXR, risk low.
3. **Let LD<op>/SWP/CAS join the shared-check planning.** Outline atomics in gcc/Rust and Go's runtime use LSE. About 1 ns per op.
4. **SMP only:** skip a DMB that sits next to a seq_cst atomic. 1-4 ns per DMB, to be measured.

**(f) Needed?** Core.
- **Essential:** LDAXR/STLXR (every musl lock, pthread mutex and refcount), LDAR/STLR (C11, Go, Rust), DMB, and the LSE ops when FEAT_LSE is advertised.
- **Rarely used:** LSE min/max (~45 lines), CLREX, LDAPR, DC ZVA.


### alu.zig + bits.zig + crc.zig (2,251 lines: 1,402 + 593 + 256)

**(a) What it does.** `alu.zig` turns the integer ALU ops into wasm i64 code: moves, ADD/SUB, logic, CSEL, CCMP/CCMN and ADC/SBC. It also owns the NZCV flags, which are already lazy:
- a flag-setting op stores A, B and R in locals;
- a consumer builds its condition straight from them, so CMP + B.cond is one i64 compare;
- a backward scan drops flags that nothing reads.

`bits.zig` covers bitfield moves (UBFM/SBFM/BFM), EXTR, variable shifts, multiplies, divides and RBIT/REV/CLZ/CLS. `crc.zig` inlines CRC32/CRC32C with slicing-by-8 table loads.

**(b) Main pieces**

| piece | lines | role |
|---|---|---|
| alu: header, kinds, Ext, usage | 130 | the flag contract, op usage |
| alu: flag analysis (effect, beginRegion, beginMember, produced, sync) | 300 | which flags are dead, eager sync, `single_dead` region pass |
| alu: conditions + materialise | 258 | condition from lazy state, NZCV word |
| alu: operand helpers, addsFlags, logicFlags | 107 | shift/mask helpers, lazy producers |
| alu: emit | 175 | per-kind code |
| alu: adc | 88 | ADC/SBC(S) with exact flags |
| alu: tests | 342 | kind fuzz, lazy-flag cases |
| bits: helpers, mulhu, mulCorr | 148 | 32x32 high-multiply fallback |
| bits: emit, sdiv, rev1 | 247 | per-kind code |
| bits: tests | 198 | |
| crc: decode, emit | 136 | slicing-by-8 |
| crc: tests | 120 | |

**(c) Redundancy** (about 90 lines in total)
- `adc` packs N/Z/C/V by hand, the same sequence as `materialise`. A shared helper saves about 25 lines. Risk low.
- `beginRegion` repeats `beginMember`'s forward scan and the target-of-terminator logic. A `targets(op, blk)` helper saves about 40 lines. Risk medium: this is subtle liveness code.
- The dead-flag paths of `adds_i` and `addsubs_r` repeat the plain add code. About 10 lines, risk low.
- alu.zig and bits.zig each have their own `shl`/`shrU`/`low32`/`mask`/`not`. Moving them to common.zig saves about 15 lines. Risk low.

**(d) Bugs and edge cases.** None confirmed. Each case was traced against the decoder (`ops.zig`) and the interpreter (`opexec.zig`):
- 32-bit forms zero the upper half.
- ADDS/SUBS/CMP: C and V are right at both widths, including the constant-B shortcuts.
- ADCS/SBCS carry and overflow are right.
- Shift counts are taken mod the width, as A64 requires.
- SDIV INT_MIN/-1 gives a negation. Divide by zero gives 0, with no trap.
- CLZ(0) and the CLS guard are right.
- EXTR lsb=0 is decoded as a MOV.
- The SBFM/UBFM/BFM immediates are right.
- CCMP reads its condition before the lazy locals are overwritten.

Suspect (slower, not wrong):
- In `beginMember` (alu.zig ~300-320), a flag writer at op index 64 or later is treated as a use. An earlier writer then syncs eagerly for nothing, and dead-flag removal is lost. Only very long members are affected.
- ANDS/BICS with a ROR shift fall back to the interpreter (`ops.zig:491`).

**(e) Speed, not in the JIT2 plan**
1. **Fuse RBIT + CLZ into `i64.ctz`.** Compilers emit count-trailing-zeros as `rbit; clz`: Rust/C++ hash tables, bitsets, string code. RBIT is about 60 wasm ops; ctz is 1. Estimated 5-10 ns less per ctz in those loops (alu class).
2. **Lazy carry for ADCS chains.** Each ADCS computes all of NZCV exactly, about 35 ops. Bignum and crypto code (OpenSSL, ssh) chains ADDS → ADCS → ADCS. Estimated 1.5-2x faster on those chains.
3. **Cheaper REV.** The rotate-and-mask byte swap uses about 30% fewer ops. Small gain.
4. **SDIV guards:** `(c+1) <=u 1` replaces two checks. Tiny gain.

**(f) Needed by typical programs?**
- **Essential, about 1,250 non-test lines:** moves, add/sub/logic, lazy flags, CSEL, CCMP, UBFM/SBFM (all shifts and extends), MADD, divides, CLZ.
- **The `mulhu` fallback:** probably the real UMULH path on Safari, which as far as is known lacks the wasm wide-arithmetic ops (not verified).
- **The `single_dead` pass (~110 lines):** an optimisation only.
- **Less common:** RBIT, CLS, BFM, EXTR and ADC/SBC, which matter for crypto and bignum.
- **CRC32 (136 lines):** probably used by the kernel's ext4/btrfs checksums when the CPU advertises CRC32, and by zlib when built for it. Not checked in this tree. Cheap to keep.


### generic.zig + emit.zig + common.zig (3,654 lines: 1,995 + 1,296 + 363)

**(a) What it does.**
- **`emit.zig`** is the A64 side of the core. It sends each op to its family: alu, bits, mem, branch, atomic, vec, crc, generic, or an interpreter call. It also writes the prologue and epilogue, which keep the guest registers in wasm locals for the whole module, and the interrupt/epoch poll.
- **`generic.zig`** decodes about 30 common "generic" words and compiles them inline: FMOV, MOVI/MVNI, vector logic, DUP/INS/UMOV, MRS FPCR/FPSR/NZCV/DCZID, SVC and scalar FP. The FP code has bit-exact fast paths and calls the interpreter for everything else.
- **`common.zig`** holds the local layout, slot get/set and the SIMD opcode table.

**(b) Main pieces**

| piece | lines | role |
|---|---|---|
| generic: Kind/Fast + decode/decodeFp | ~305 | word → fast form |
| generic: usage + emit (moves, MRS, FCMP, FCSEL, FMOV) | ~290 | simple kinds |
| generic: FP helpers (inRange, fzOk, TwoSum, FPCR tests, Fo table) | ~300 | shared FP checks |
| generic: fpFast/fpDomain/coldAddSub/coldExactOrZero | ~560 | FADD..FSQRT, FMADD without fused FMA, cvtf, fcvt |
| generic: fmaFused, fpToInt, fjcvtzs, frint, roundF64 | ~420 | FMA with relaxed SIMD, FP→int, FRINT* |
| generic: emitRangeRun, fcvtFromHalf, fpSlow | ~190 | runs, half→S/D, slow call |
| emit: dispatch, generic call, spill | ~280 | dispatch + interpreter fallback |
| emit: core hooks (prologue, kills, sync, poll, locals) | ~250 | module skeleton |
| emit: tests | ~770 | tests only |
| common: locals map, get/set/loadV/storeV | ~200 | register locals |
| common: SIMD opcodes + Use bits | ~165 | tables |

**(c) Redundancy.** About 100 lines in total (~3%). The code is dense, not copy-pasted.
- The decode chain (gen → atomic → xzrLoad → vec → crc) is written 3 times (emit.zig:152-197). One `classify(op)` saves about 25 lines and some decode time. Risk low.
- `spill` repeats `epilogue`: about 10 lines.
- The FPCR/FPSR loads and the `orIxcIf`/`orFpsr` near-copies: about 30 lines.
- The `Fo` opcode table duplicates `W`: about 20 lines.
- `coldAddSub` writes TwoSum inline: about 15 lines, risk medium.

**(d) Bugs and edge cases.** None confirmed. These were traced and found correct:
- the decode masks;
- FCMP/FCCMP NZCV;
- FCVT* saturation and IXC/IOC;
- the FRINT modes;
- high-half zeroing;
- the interpreter fallback: lazy NZCV is synced, locals are reloaded, and an SMC/IC IVAU side exit forgets the checks;
- region entry kills;
- block end on SVC;
- self-modifying code.

Suspect:
- **latent:** `fpSlow` drops jitFp's return value (generic.zig:961). Safe while FP never traps. It would be lost if FP traps are ever modelled.
- `fmaFused` assumes wasm `relaxed_madd` is fused in every engine tier, not just the probed one. Needs a test per browser.
- **doc only, confirmed:** the `mrs_k` comment lists CTR_EL0 and CNTFRQ_EL0, but only DCZID_EL0 is decoded. The others take the slower interpreter call.

**(e) Speed, not in the JIT2 plan**
- **Inline quiet-NaN FCMP** (generic.zig:466). Today any NaN hands the block back to the interpreter (2.4x slower). V8 tests NaN with `fcmp d,d`. Tens of ns per NaN compare; matters for JS engines and FP code.
- **Slim interpreter calls.** `generic` spills and reloads the module's whole register set around each call; FP calls could save and reload only the registers they touch. 10-30% in blocks with such calls.
- **FPCR/FPSR in a local per block:** about 5% on scalar FP loops. This is the same item as vec.zig's (e)1.
- **Inline FJCVTZS for NaN/Inf** (JS `x|0`).
- **Cold FP paths as shared helper functions.** The non-fused FMADD is about 150 inline ops; helpers mean smaller modules and less compile time. This matters on Safari if it lacks relaxed SIMD.
- **Constant MRS for CTR_EL0, CNTFRQ_EL0 and MIDR.** V8 reads CTR_EL0 on every icache flush. Trivial.

**(f) Needed?** About 2,000 lines are essential:
- dispatch, prologue/epilogue/sync and the fallback;
- SVC (every syscall);
- FMOV/MOVI/DUP/UMOV/logic/MRS (musl memset, printf);
- FCMP, the FADD..FSQRT fast path, cvtf/cvtz;
- common.zig.

Rarely used: `emitRangeRun`, `fcvtFromHalf`, FRINT*, fixed-point forms, `fjcvtzs` (V8 only), and the TwoProd FMADD (only without relaxed SIMD).


### vec.zig (6,237 lines)

**(a) What it does.** It turns NEON (AdvSIMD), crypto and vector floating point into inline wasm SIMD (v128) code:
- **integer ops** map almost one to one onto wasm lane ops;
- **fixed byte permutations** (ZIP, UZP, TRN, EXT, REV, DUP, narrowing) each become one `i8x16.shuffle`, and TBL/TBX become swizzles;
- **FP ops** use a guarded fast path: the wasm result is kept only when a cheap check proves it matches Arm bit for bit (nearest rounding where it matters, no NaN, normal-or-zero results, no denormal inputs under FZ, IXC already set). Anything else calls the interpreter for that one instruction;
- **crypto:** AES uses T-tables, SHA1/256/512 run on integer locals, and PMULL is a Karatsuba of 32-bit carry-less products.

**(b) Main pieces**

| piece | lines | role |
|---|---|---|
| header, `Kind`, opcode tables | ~340 | op kinds, wasm opcodes by element size |
| decode | ~1,180 | encoding to `V`, one function per encoding group |
| saturating decode | ~190 | SQADD/SQDMULH/SQXTN forms |
| usage/enabled | ~75 | register sets |
| `emit` + helpers | ~815 | main switch |
| integer extras | ~240 | ADDLV, ABD, halving, CLZ, RBIT, PMUL |
| FP fast paths | ~1,240 | guards, FMLA (fused and Dekker), FRINT, FCVT*, SCVTF, across |
| LD1-4/ST1-4, LDP/STP Q | ~285 | vector memory |
| AES / PMULL / SHA | ~425 | crypto |
| saturating emit + QC | ~390 | result plus lane mask, one `any_true` for QC |
| tests | ~1,065 | random checks against the reference |

**(c) Redundancy** (about 190 lines in total)
- `if (dbl) f64x2_X else f32x4_X` appears 53 times. An op table indexed by `dbl` saves about 60 lines. Risk low.
- Seven FP emitters repeat the same "guard, fzOk, fast result or slow call" tail. One helper saves about 50 lines. Risk low.
- `threeSameFp` and `scalarThreeSameFp` duplicate a table: about 30 lines, risk low.
- `orIxcV`/`orQc` and the FPCR/FPSR loads repeat: about 20 lines, risk low.
- The SHA256 and SHA512 helpers could share code: about 30 lines, risk medium.
- Moving the 1,065 test lines to `tests.zig` would halve the production file.

**(d) Bugs and edge cases.** None confirmed.
- NaN and FPCR.DN: every fast path rejects NaN, so NaNs always take the interpreter.
- FMIN/FMAX/FMINNM/FMAXNM: wasm orders -0 below +0, as Arm does, and NaN goes to the slow path.
- FCVTZS/FCVTZU: the range is checked before truncating, so wasm saturation never matters.
- Rounding modes: `roundV` maps RMode correctly, and FRINTA is right, including negative ties and -0.
- FZ/denormals: inputs are checked, and denormal results are excluded.
- A scalar result zeroes the upper part of Q.
- TBL/TBX out-of-range indexes are handled.
- The QC overflow formulas check out for all four forms.
- FMLA/FRECPS use `relaxed_madd` only when `fma_ok`.

Suspect:
- **latent:** `emitFpSqrt` (3164), `emitFpRint` (3805), `emitFpCvtz` (3645) and `emitFpCvti` (3860) use `setVq`, not `setFpRes`. That is correct today because no scalar form decodes to them. A future scalar FSQRT/FRINT must switch, or lanes 1-3 stay dirty.
- **speed only:** the fast paths need IXC already set. A program that clears FPSR in a loop takes the slow path once after each clear.

**(e) Speed, not in the JIT2 plan**
1. **Load FPCR/FPSR.IXC once per block**, refreshing after MSR or a slow call. Every FP op now reloads them 2-4 times. Estimated 10-20% on FP-heavy code (OpenAL mixing, game math).
2. **Widen `emitFpRun` grouping** to FMUL, 2D lanes and by-element FMLA, one guard per run. Estimated 20-30% on mixer and matrix kernels.
3. **Cheaper per-op guards:** one biased-exponent compare per operand, reused across ops. About 10%.
4. **Merge the two TLB checks of back-to-back LDP Q/STP Q on one base** (musl memcpy): 0.5-1 ns per pair, unless the anon fast region already covers it.

**(f) Needed?** Yes.
- **Used everywhere:** musl memcpy/memset use LDP/STP Q and vector stores. zlib, OpenAL and games need FP vectors, FMLA, conversions and shuffles.
- **Essential, about 3,100 lines:** integer ops, shuffles, LD/ST, the FP fast paths, saturating ops.
- **Narrower:** crypto (~520 lines), which OpenSSL uses, so apk's HTTPS benefits.
- **Rare:** SHA512/SHA3 (EOR3/BCAX/RAX1/XAR), FCVTL from half, DOT.
- No SVE.


