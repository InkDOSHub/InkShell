# JIT-LATENT: the latent items of docs/JIT-REVIEW.md as tests

`run.sh` runs `latent_tests.zig` on kwemu (upstream commit of `tools/jit2/build.sh` plus `tools/jit2/patches`), about
5 min on 4 cores, no kernel build. CI: `jit-latent.yml`, also when a jit2 patch changes.

| Item | Today | The test | What brings it to life (mutant) |
|---|---|---|---|
| `max_plan_ops` against `max_block` (mem.zig) | not reproducible: 64 against 64, and op 65 can only be a `goto` | loops of 6-64 instructions with the base written at different ops; the 65-op self-loop | raising `max_block` to 96 alone made a 67-instruction loop read the wrong memory. Since patch 0006 a comptime guard stops that build (1b) |
| `fpSlow` / `vecFpSlow` drop `jitFp`'s return value (generic.zig, vec.zig) | not reproducible: always 0 for all 14,635 opcodes that can reach them, 6 FPCR values each | every opcode, called directly | FP traps modelled (2). A guest cannot set the trap bits: `MSR FPCR` masks them |
| `setVq` instead of `setFpRes` in four emitters (vec.zig) | not reproducible: 52,085 FP/AdvSIMD words match the interpreter in all of Vd | every opcode, compiled against interpreted, 4 register sets | scalar FCVT{N,M,P,A}{S,U} sent to `emitFpCvti` (3a); correct again with `setFpRes` (3b) |

Found on the way, slower but not wrong, fixed by patch 0006: `scalarMiscFp` (vec.zig) was never reached, so scalar
`FCM<cc> #0.0` always called the interpreter (0 of 10 words compiled; now 10 of 10). Speed gain not measured.

`latent_tests.zig`, `build.patch` and `mutants/` build into kwemu, so they are GPL-2.0-or-later like it; nothing here is served.
