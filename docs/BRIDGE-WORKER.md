# Repair 1: a program's Worker talks to Linux without the page (design, 23/12)

A design to review. Nothing here is built. Numbers are CI WebKit 27.2, ms, smaller is better.

## Where one Linux call spends its time
One `stat`, after WAKE-MESSAGE (#875). Medians of 3 rounds, run 51328074806, Xeon 8573C.

| Part | ms | Repair 1 removes it? |
|---|---|---|
| program's Worker wakes the page | 0.03 | yes |
| page to kernel Worker and back, two messages | 0.11 | yes |
| Linux itself, packet in to packet out | 0.05 | no |
| page wakes the program's Worker | 0.03 | yes |
| the program itself | 0.03 | no |
| **total** | **0.25** | |

The third row was measured inside the kernel Worker (3 rounds, 0.04 to 0.06). The second is the rest of page -> Linux -> page (0.16).

## What it can gain, at most
- Two Workers that wait for each other need 0.026 ms for a question and its answer on that machine. So a call can fall from 0.25 to about 0.11 ms: **0.14 ms less**.
- The ten steps of realbench make 11,007 calls (counted 23/12 with #875 and #872, local Chromium). So this is **at most about 1.5 s of 9.5 s (16%)**. An
  estimate, not a measurement: programs of one pipe wait at the same time, so the real gain is lower.
- Before #875 a call cost 0.57 to 0.76 ms. Most of what this repair was meant to win is already won by #875: 11,555 -> 9,715 ms.
- The iPad's own times are not known. `tests/wake-up.html` (#867) gives the first one.

## How it would work
1. **Start, as today.** The page accepts the program's connection, reads its first frames and starts the Worker.
2. **Handing over.** The page makes one shared block per program (a ring each way and one bell word) and gives it to both Workers, with the state of the
   connection (`Connection` can already save and load it, for saved sessions). From then on the page drops packets of that connection.
3. **A call.** The program's Worker writes the request into its ring, rings the kernel Worker's bell and sleeps in `Atomics.wait`, as it does now. The kernel
   Worker turns it into a vsock packet, and the packet that answers goes into the other ring, not to the page.
4. **The kernel Worker must be awake.** An idle kernel waits in its event loop, and waking that costs what a message costs. So after an answer it first
   sleeps in a blocking `Atomics.wait` on its bell, 1 ms at most, and only then goes to the event loop. Without this step the gain is only the page's
   part, 0.06 ms.
5. **Forks.** Each fork has its own connection. The page still accepts it, then hands it over in the same way.
6. **End, kill, saved session.** The connection goes back to the page with its state; the page ends the program as today. A session is saved only when no
   call is under way, as now.
7. **No shared memory, or the kernel on the page** (Chromium's default): the path of today stays. Two paths to keep and to test.

## What can go wrong
| Risk | What the test must show |
|---|---|
| A key press or a network packet waits up to 1 ms while the kernel Worker blocks | typing and a download are not slower; both also ring the bell |
| One packet reaches both page and Worker at the handover | 500 short programs and forks, no lost or doubled byte |
| The flow control count (bytes the other side may still send) is wrong after handing back | a 100 MB pipe through a program |
| The change is inside the minified engine (`vendor/unkernel/web.mjs`) | a patch that is applied again at each engine update |
| Battery | the blocking wait happens only after an answer, never when idle |

## The cheaper way first: fewer calls
A call that is not made saves its whole 0.25 ms, and needs no engine patch. Calls in the ten steps, by kind:

| Calls | Count | What could go |
|---|---|---|
| `read` | 1,717 | little: pipes, and the data itself |
| open and read a whole file | 1,175 | no |
| `stat` | 1,150 | few: git asks for `packed-refs` 52 times, but another process may change it |
| `pwrite` | 962 | all from sqlite, 4 KB each |
| `close` | 864 | the wait: nobody needs the answer |
| `write` | 761 | 123 are clang's, 5 bytes each |
| `fstat` | 597 | those on a pipe the program has just made |
| `lseek` | 373 | 258 are clang's |
| `fcntl` | 280 | the flags of a descriptor the program has just made |
| all others | 3,128 | fork, wait, exit, folders |

One `$(command)` in dash makes 9 calls: pipe, fork, close, fstat, fcntl, read, read, close, wait. Four of them (both closes, fstat, fcntl) need no wait.

## Recommendation
**Fewer calls first, this after.** In order:
1. #875 and #872, already built.
2. `close` without waiting for its answer, and no `fstat` / `fcntl` for a pipe the program has just made: about 1,000 to 1,500 calls, so 0.2 to 0.4 s
   (an estimate). No engine patch.
3. realbench on the iPad, and `tests/wake-up.html` there, to know what a call costs on the device.
4. Then a first version of Repair 1 behind an address option. Stop if it takes less than 500 ms off realbench in CI WebKit: it needs a patch in the
   engine and a second path to keep.

## Ceiling measured, parked (24/12)
GAP-MAP on main 399047e (app 537), CI WebKit 27.2, Xeon 6975P-C, run 51480071820, medians of 3 rounds, ms, smaller is better.
realbench first run 7,980 (second 6,260; native Linux on the same machine 2,950).

| Part of the first run | ms | Repair 1 |
|---|---|---|
| call: program's Worker to page | 421 | removed |
| call: page to program's Worker | 303 | removed |
| call: Linux answers (page <-> kernel Worker, and Linux) | 1,650 | about 2/3 removed (0.11 of 0.16 ms per call, table above) |
| direct Worker <-> Worker wake that replaces them | about +290 | added (0.026 ms x ~11,000 calls) |

**Ceiling: about 1.5 s of 7,980 (19%)**, as estimated above; the real gain is lower (programs of one pipe wait at the same time). It passes the
500 ms stop rule on paper, so only a build can decide. Parked by M on 24/12 until there are credits for it: the build is a patch inside the
minified engine (ring per connection, handover of the flow-control state, a 1 ms blocking wait in the kernel loop) and a second path to keep.
SHORT-PROGS (W10, measuring) overlaps with these calls and may change the order.
