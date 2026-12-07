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
