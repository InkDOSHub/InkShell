## X86-STD-DF: the direction flag

x86jit did not decode `std` (fd), and `popfq` dropped bit 10, so string ops always ran forward. musl's `memmove` runs `std; rep movs; cld` when a copy overlaps upward. Under x86run such a program stopped with `opcode fd not decoded`. With DF set through `popfq` it silently copied the wrong way.

**Change (interpreter only; the JIT compiles no string op, `pushf`, `popf`, `cld` or `std`):**
- **Decoding and state.** `std`/`cld` set or clear DF, which is kept in q[26] of the CPU state (`cpu/fpstate.mjs` `Q_DF`).
- **Reading DF.** `popfq`, `iretq` and `rt_sigreturn` take bit 10. `pushfq`, `syscall`'s r11 and a signal's ucontext show it.
- **String ops.** `movs/stos/lods/cmps/scas` step rsi/rdi down when DF = 1.
- **Bulk rep (#1067).** `rep stos/movs` also runs down. It uses `copyWithin` only when the element loop would not repeat a pattern; otherwise it falls back to the loop.
- **Linux rules.** A signal handler starts with DF clear. DF is per green thread, and clone copies it. exec clears it.

**Evidence [Node, container]:**

| check | result |
|---|---|
| run-insn | 9,203/9,203 cases: native = interpreter = JIT = JIT at 0x10000 |
| `tests/df.mjs` (new) | `tests/df-x86.c` prints the same as Linux under JIT and interpreter: memmove overlapping upward, DF in a handler (0) and after it (1), DF per thread |
| on main | `df-x86` stops with `opcode fd not decoded` |
| `rep-bulk.mjs` | 3,000/3,000 and 20,000/20,000 random cases with DF = 0 and 1: bulk = element loop |
| mutation checks | each of these makes the tests fail: wrong lowest address for the down range, a missing down-overlap fallback, DF not restored per thread, DF not cleared for a handler |
| JIT byte identity vs main d0272ca8 (sha256 of every compiled module) | run-insn with main's cases 44,973, busybox find 16, sum_mem 2: identical |
| other Node tests | remote-node, runaway, region-cap, devfiles, readlink, mmap, raise, mem2, shm, sweep-fds and sse42-real all OK |

The new run-insn cases cover:
- single `movs/stos/lods/cmps/scas` with `std`;
- `rep`/`repe`/`repne` with counts 0–7 on the scratch area;
- `rep movs/stos` on a 12 KB area, with counts up to 4,100, ranges across 4 KB pages, and overlap both ways;
- `cld` after `std`;
- DF set by `popfq`;
- `pushfq`, and `syscall`'s r11.

**CI:** `tests/df.mjs` and `tests/rep-bulk.mjs` are added to X86-M3's Node step.

**Overlap:** X86-JIT-MOVSMUL (branch `claude/x86-jit-movsmul-1798656974`, de48dfd4) compiles `movs`/`rep movs` in the JIT and assumes DF = 0. Its comment says "std is not decoded". It does not touch DF. Whichever of the two lands second must make the JIT's movs honour q[26], for example by leaving the block to the interpreter when DF = 1. The DF run-insn cases here will check it.

**WebKit A/B and gates:** the results will be added in a comment.

Do not merge without the owner's explicit approval for this PR.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
