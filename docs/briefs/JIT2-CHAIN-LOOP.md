# JIT2-CHAIN-LOOP: module chaining on the iPhone/iPad (no tail calls), from upstream 9ed4458

1. **Goal.** Every iPhone and iPad runs the engine with WebAssembly tail calls off (`KW_JIT_TAIL=0`, `uk-measure.js`
   ~258: they crashed the iPad's tab, IPAD-JIT #556). The vendored `web.mjs` then sets no chaining at all
   (`n = tail && KW_JIT_CHAIN !== '0'`, cap bit 512 only with bit 128), so on the owner's devices **every jump between
   compiled modules goes back through `run`**: about 2x dearer per jump (JIT-HOPS, run 51049931550: WebKit 9.4 -> 16 ns
   at 64 blocks, 12 -> 27 at 512), and such jumps are 20-50% of the time of sh/python3 (JIT-HOPS). Upstream
   `9ed4458` (#342, 25/12, "work around a Wasm tail-call crash on iPadOS 27.2.1") chains **without** tail calls: a v1
   module returns the budget and `code_chain` to `enter`, whose loop calls the next module. Found by JIT2-UPSTREAM
   (`docs/JIT2-UPSTREAM.md`, pick 1). Principles 1 (same behaviour/speed in every browser) and 3; device first (owner).
2. **Measure today.** RAW-SET in CI WebKit with `?jittail=0` (the device setting), `VARIANTS=jit2` (nightly 25/12, run
   51792917486, tail calls on there: sh loop 30.1x, python3 18.0x, GBA 16.6x native; the `jittail=0` row of today's
   engine is the A side of the A/B below, same run). iPad: realbench warm 4,550-4,750 ms (app 535-538, D).
3. **Files.** New `tools/jit2/patches/0010-*.patch` (port of 9ed4458's 14 hunks; 7 are rejected on our tree in
   `src/emu/jitcore.zig`, re-write by hand), with a kernel-command-line switch read like `kwemu.ldarc` in 0003
   (`kwemu.chain=loop`, on by default only when tail calls are off; off = today's behaviour), because the minified
   vendored `web.mjs` never sets cap bit 9 without bit 7. Then `vendor/unkernel-jit2/unkernel.wasm` + `VERSION` from
   `jit-build.yml` (CI build), `tools/jit2/README.md` row. Not: `vendor/unkernel/web.mjs` unless the switch is
   impossible (then ASK first), `x86jit/` (W10), `tests/jit-split/`, `tools/jit2/stats/` and `docs/JIT-COST.md`
   (W7's JIT2-WHERE). **Keep 0010 on the item branch until W7's JIT2-WHERE has its CI counts** (its stats build applies
   0001-0009).
4. **Test. Two homes, each for what only it can show.**
   - **CI** (correctness and the A/B, via C): `jit-build.yml` (jit2), `jit-fuzz.yml` (must stay `OK 8 FAIL 0` and the
     fuzz with `KWEMU_JIT_CHAIN=1`), then RAW-SET WebKit `jittail=0`, `VARIANTS=jit2,jit2@kwemu=chain=0`, median of 3,
     same run; Chromium `jittail=0` as a second engine.
   - **iPad** (only the device shows the crash that made us turn tail calls off, and the speed that decides): after CI
     is green, D opens the page with the new engine (`?jittail=0`, the default there): the tab stays up through boot
     and realbench x3 (warm mean vs 4,550-4,750 ms), then once more with `?kwemu=chain=0`. One command, D runs it.
   Session: design and port only; no local engine build (CI's job).
5. **Done when.** CI: jit-fuzz green; RAW-SET WebKit `jittail=0` geometric mean better than `chain=0` in the same run,
   no program more than 3% worse. iPad: no tab reload, realbench warm mean not worse. Then G merges (engine item).
6. **Bumps.** `unkernel-jit2/unkernel.wasm?v=` and `VERSION?v=` (now 4, in `uk-env.js` / `unkernel.js`), app version.
   `BASE=origin/main node tools/check-versions.mjs`.
