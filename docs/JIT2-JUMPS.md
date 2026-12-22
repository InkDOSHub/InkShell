# JIT2: fewer jumps between compiled modules (design, 22/12)

A design to review. Nothing here is built. Numbers come from `docs/JIT-COST.md` (JIT-HOPS) unless a line says otherwise.

## The problem
The JIT compiles guest code into WebAssembly modules of up to 16 blocks (a *region*). Inside one, registers stay in locals. A jump to a block outside it stores the registers, looks the target up, tail-calls the other module and loads them again.

| per 1000 guest instructions, warm | sh loop | gzip | python3 |
|---|---|---|---|
| jumps to another module | 65 | 86 | 37 |
| of them leaving a full region | 39 | 45 | 31 |
| of them leaving a self-loop's own module | 16 | 38 | 0.2 |

One costs 9-17 ns in Chromium and 15-44 ns in WebKit.

**On the iPhone it is a different path.** Chaining needs WebAssembly tail calls. Upstream turns them off on phones (one kernel was 13% slower), and we also force them off because they killed the iPad's tab on 13/12 (IPAD-JIT, #556). Without them, every one of these jumps goes back through `run`. Its cost is being measured in CI WebKit (`jit2@jittail=0`, run 51049931550). Fewer jumps helps both paths.

## What upstream tried, and why it lost
All measured by upstream on x86-64 with V8 (`.agents/kwemu.md`, Rejected designs), on Perl, node, python, a C build and a shell process loop. gzip was not in the set.

| tried | jumps | time | why it lost |
|---|---|---|---|
| regions of 32 and 64 blocks | -4 to -25% | +2 to +17% | more compiled code, instruction-cache misses |
| regions from recorded edges, with copies | -27 to -32% | +3 to +4% | module bytes +10 to +80% |
| registers as parameters, links per target | - | +4 to +17% | more code per block and per module |
| module format v2 | none | +20 to +34% | a full prologue and epilogue per cluster |
| self-loops at home in a region | - | slower (1150 against 1880 MIPS) | the loop no longer runs as a plain `loop` in a small module |

Their rule from this: **a change pays only if it adds no hot code.**

## What is different here
Keep 16 blocks and the module format. Change only **which** blocks get the seats. I found no such attempt in upstream's notes. The code today:

1. **Seats go by address, not by heat** (`pageWarm`). It walks the page from its start and takes every block that has counted a quarter of the way to the threshold, until 16 are in. A hot block late in the page finds the region full.
2. **A full region is closed for good** (`page_closed`). Its hot exits are no longer counted, whatever its members do.
3. **Small loops cannot be in a first region.** They may join later as a guest, through growth, but a region that starts full never grows. That fits gzip: hot code in about 53 blocks, 38 exits from self-loops, 45 from full regions.

## Steps, cheapest first
Each has its own switch, and is dropped if it does not pay.

| step | change | emitted code | who should gain |
|---|---|---|---|
| **A. Heat order** | `pageWarm` takes the warmest blocks first | none | code with many blocks per page: sh, python3 |
| **B. Free seats** | a first region takes at most 12 blocks, so growth can add 4 hot exits, self-loops included | smaller first modules, more regrowth compiles | gzip |
| **C. Swap in full regions** | a full region counts exits as an open one does; when a target is hot enough, the region is compiled again with it, in place of its coldest member | exit counting in full modules | all three, after A and B |

- **C needs a way to know which member is cold.** Compiled code keeps no count per member, and adding one costs every hop. Proposal: use the pc where the timer stops compiled code, which `run` already receives. Open question: whether that is enough samples. C is not started before A and B are measured.
- **C must not flip-flop:** at most two swaps per region.

## Risks
- Upstream measured that counting exits in modules that cannot grow has a cost. That is C's price; A and B do not pay it.
- B means more compiles early on. Short commands could get slower, so 1,000 short programs (RAW-SET `spawn`) is part of the gate.
- A self-loop as a guest has a second copy, inside a larger module. A TLB miss there hands back from a bigger function. Memory-heavy loops must be watched (gzip, 7-Zip, mGBA).
- Correctness: member choice does not change what a member computes. The kwemu suite and JIT-FUZZ run anyway.

## Gate
Per step, on against off in the same build, interleaved, median of 3 or more:

1. **Count first** (stats build): jumps to another module fall by at least 20% on one of the three programs, and bytes compiled rise by no more than 10%. Otherwise stop there; no browser run.
2. **Then time:** RAW-SET in Chromium and WebKit. Keep it if the geometric mean improves and no program loses more than 3%.
3. PERF-GAME `r-corr` and `r-demo`: no loss.
4. The iPhone, before JIT2 becomes the default.

**No gain is promised.** The ceiling is the share of these jumps in JIT-HOPS: 18-53% of the time in the shell loop, 36% or more in gzip, 16-47% in python3. A step that removes a third of the jumps could win at most a third of that.
