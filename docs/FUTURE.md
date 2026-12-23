# Future ideas (not in the ROADMAP)

Ideas the owner wants remembered for later, **not queued and not planned**. Look at them only after the terminal is
stable and the owner asks. Each one starts with a measure, like any other item.

## X86-USER: run x86 Linux programs fast, by translating only the program (owner, 7/12)

- The old way (InkSoC, removed in X86-OUT) emulated a whole PC: CPU, kernel, devices. Every instruction of the kernel and of
  the program went through the emulator: slow and fragile.
- The idea: translate only the x86-64 **program** into WebAssembly blocks while it runs (like Box64/FEX on ARM or
  qemu-user), let the browser compile those blocks to native code, and send the program's Linux system calls to the
  unkernel kernel through the same bridge the WebAssembly catalog already uses (wasi.js / inkwasi.js). The shell, the
  catalog and the bridge built in 2026 are the base it would stand on.
- Realistic target: compute loops ~2-3x native, ordinary programs ~3-5x (WebAssembly alone is ~1.5-2x native; flags,
  indirect jumps and memory checks add the rest). The owner's bar: **up to 3x native would already be remarkable**; today
  BusyBox inside the emulated kernel is 20-70x.
- Known prior art: CheerpX (Leaning Technologies, x86 to WebAssembly JIT, closed source), v86 (32-bit x86 PC emulator with
  a WebAssembly JIT, BSD), Box64/FEX (x86-64 on ARM, native only).
- First step when the time comes: a measure item (a tiny x86-64 loop translated by hand or by an existing translator vs the
  same loop compiled to WebAssembly, on the iPhone).

### Design update (owner, 23/12): Rosetta-like, one translation only

- **Why:** two translations cost the most. `docs/briefs/X86-MEASURE.md` (20/12) has qemu-user x86 in the guest at 9-12x the
  guest's aarch64 for compute (and 0.13-0.25 s per process start, 180-350x). The guest's aarch64 was then 3-14x a wasm build, with the
  engine before JIT2; JIT2 is now 1.2-1.9x native for register work (`docs/JIT-COST.md`). Box64 inside the aarch64 guest would be the
  same two layers. InkSoC (closed by the owner on 2026-12-14, its README) emulated a whole PC and needed per-program fixes
  ("teaching each reader a new language").
- **The shape:** x86-64 straight to WebAssembly, nothing in between, in three parts:
  1. **At install:** translate everything that can be found statically in the program and save it (like Rosetta 2 ahead of time).
  2. **JIT fallback:** while it runs, translate on the spot the code that only exists then: unpacked or protected code,
     code the program generates, jump targets that the install pass missed.
  3. **Keep:** what the JIT translated is saved too, so the next start is ready (like Box64's DynaCache). This follows the disk
     rule: write once, never rewrite what did not change.
- **Only the program's code is translated** (Hangover's model). Wine, DXVK, Mesa and the C library stay ordinary programs of our
  aarch64 guest, or catalog wasm. The new piece is the bridge between translated game code and those libraries.
- **Reuse:** the back half (emitting and optimizing WebAssembly, the cache) is JIT2's. The new part is an x86-64 reader:
  decoding, flags, the x86 memory order.
- **Graphics are shared:** every Windows game path goes DirectX → DXVK/VKD3D → Vulkan → WebGPU (EXE-WEB, SteamOS-like). The Vulkan
  work (VK-ON, Vulkan on by default in #897) is needed whichever CPU path wins.
- **First measure, after Vulkan by default (#897):** one small x86-64 loop translated ahead of time to wasm vs the same loop built
  for wasm, on the iPhone. The owner's bar decides: up to 3x native. With wasm alone at ~1.5-2x native, that is at most ~1.5-2x the
  wasm build.
