# X86-MEASURE: x86-64 programs in the guest (qemu-user) vs aarch64 vs catalog wasm

1. **Goal**: new data for X86-OUT (owner retired the x86 engine 6/12) and for EXE-WEB step 4 ("x86 translated at install").
   This brief only measures; it does not reopen X86-OUT. Principle 3 (function gain) vs principle 2 (short curve).
2. **Measure** (done by S): `tests/exe-web-measure.mjs` `MODE=x86`, workflow `exe-web-measure.yml` (`x86` in
   `tests/exe-web/run.txt`). x86-64 and aarch64 Alpine 3.24 sysroots made in the guest with `apk --arch ... --root`
   (aarch64 one because `apk add lua5.4` in the guest gives the catalog wasm Lua, not the aarch64 binary); x86-64 runs by
   `qemu-x86_64 -L /root/x86`. Time by `/proc/uptime` (10 ms steps; BusyBox `date` has no `%N`). Outputs checked
   (fib(27) = 196418, fib(32) = 2178309).
3. **Files**: none (measure only). **Bumps**: none.

## Result 20/12 [CI-Chromium, 1 vCPU guest; runs 50662531059 (wasm column) and 50662951741]
Lower is better. Runs vary about +-50% between CI jobs; the ratios hold.

| Work | catalog wasm | Alpine aarch64 (in the guest) | x86-64 (qemu-x86_64) | x86-64 / aarch64 |
|---|---|---|---|---|
| Lua fib(27) | 70-109 ms | 280 ms | 2.3-4.1 s | **12x** |
| Lua fib(32) | 170-340 ms | 2.38 s | 17.5-30.7 s | **11x** |
| BusyBox sha256 of 32 MB | - | 0.44-0.85 s | 4.2-7.1 s | **9x** |
| 50 process starts (`busybox true`) | - | 19-60 ms | 6.7-12.6 s | **180-350x** (0.13-0.25 s per x86 start) |

Facts found:
- The guest already has `/usr/bin/qemu-x86_64` and binfmt entries `x86_64`, `i386`, `arm` (interpreter `/etc/kw-qemu`,
  flags P), plus `inkwasi` and `riscv64`. A bare x86-64 binary starts through binfmt but uses the guest's libraries
  (`Error relocating ... lua_gc: symbol not found`): x86 programs need their own sysroot (`-L`).
- The catalog wasm Lua is 7-14x faster than the aarch64 Lua in the guest: the browser compiles wasm to native code,
  while guest aarch64 code is interpreted by the engine. x86-64 adds about 10x on top for compute, and ~0.2 s per process start.
- The guest's `/etc/apk/repositories` lists only `main`: `qemu-x86_64` (community) is not installable without `-X .../community`.

## What it means for EXE-WEB (for M and the owner)
- Running x86 Windows games by qemu-user inside the guest: compute ~10x slower than guest aarch64, which is itself
  ~10x slower than wasm. A game loop is about 100x behind a wasm build. Not a path to "impressive on the iPhone".
- Step 4 "x86 translated at install" (x86 -> wasm ahead of time) is the only x86 way these numbers leave open. Box64/FEX
  (JIT to native) cannot run in a page.
- X86-OUT stays as decided. These numbers are the new data if the owner asks again.
