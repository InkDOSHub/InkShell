# X86-NEXT: call/ret lever, then M3 plan (x86 ELFs inside InkShell's Linux)

Owner: W10. Area: `x86jit/` (MIT, not served) plus, for M3, a plan only. Base: `claude/x86-skeleton-1798186134` @ abf2088.

## 1. Call/ret lever (short; only if cheap)
1. **Goal**: close the call/ret gap. W11 ARM-LOOPS (CI run 51824549952, WebKit, ms, smaller is better):
   `call` JIT2 ARM 3725 vs x86 JIT+TLB 8439 (2.3x). abf2088 already has binary-search ret dispatch.
2. **Measure today**: `sum_call` in TLB mode and 7zzs `b` (17.0% of native TLB, 25.0% flat, Chromium, abf2088).
3. **Lever**: a return-address stack (predict ret = pushed address, check, fall back to dispatch) or direct call/ret
   between compiled blocks. Stop after ~1 h of work if the gain is not clear.
4. **Test**: insn diff tests (native = interp = JIT = JIT TLB) stay green; `sum_call` and 7zzs `b`, one CI run each.
5. **Done when**: `sum_call` TLB is >=20% faster and 7zzs `b` is not worse. Otherwise, write a short no-go note in
   `x86jit/README.md` and move to M3.

## 2. M3 plan (write in session; no code yet)
Write `docs/briefs/X86-M3.md`, about 1 page, naming:
- **Hook**: how an x86-64 ELF started from the shell reaches x86jit. Today the guest runs x86 through binfmt_misc
  (`x86_64` entry -> `/etc/kw-qemu`, flags P; X86-MEASURE). Options to compare: a binfmt_misc entry pointing at a new
  interpreter that hands the process to the page-side x86jit, or a kernel-side loader (a patch in `tools/jit2/patches`, GPL).
- **Licence line**: kernel-side code stays GPL in `tools/jit2/patches`; x86jit stays MIT; nothing GPL goes into the
  page, bridge or worker.
- **Syscalls**: how x86-64 syscall numbers and the register ABI map to the guest kernel (aarch64 numbers).
- **Smallest first proof**: a static x86-64 `hello` and `sum_reg` run from the InkShell shell, with output checked.
- **Test homes**: CI for the build and the proof (one workflow); iPad only for the speed that decides something.
- **Done when**: the plan is reviewed by S and approved by G.

## Rules
One home per test. No long local loops or builds: push, ask C to dispatch, wait in the background, read the log.
Every reported number carries a CI run id (or the iPad). Blocks of ~2 h; if the usage limit cuts you, resume where you were.
