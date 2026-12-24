# STEAM: the SteamOS-like path to Windows games, measure first

Goal (owner 20/12, ROADMAP EXE-WEB): Windows games in the page, through the same layers as SteamOS:
game → Wine → DXVK / VKD3D-Proton → Vulkan → the page's WebGPU. Wine, DXVK and Mesa stay unchanged; the new pieces are on
our side. Each step starts with a measurement on the owner's iPhone; a step that misses its number does not go on.

## Where we are (24/12)

| Layer | State | Number |
|---|---|---|
| Vulkan in the guest | on by default since app 536 (#897); its parts load at the first Vulkan program | start time unchanged: first visit -7 to +6 ms, return -4 to +10 ms (WebKit, 4 machines x 30 rounds) |
| Vulkan conformance | Khronos CTS subset, CI Chromium on SwiftShader (`docs/briefs/VK-CTS.md`) | 97.5% of supported cases pass (6698 / 169 failed) |
| Windows on screen | guest Wayland windows over the terminal (`?wl=1`) | proof 2: `vkcube` on the iPhone in airplane mode (20/12) |
| A real 3D game | GZDoom 4.14 + Freedoom on its Vulkan renderer (`docs/GAMES.md`) | owner's device: **104-184 presents/s**, driver flush 0.21-0.30 ms per frame (21/12: 6 fps). Target 60-100 met |
| OpenGL games | Mesa Zink on kwvk blocked by `nullDescriptor` (`docs/briefs/GL-ZINK.md`); llvmpipe (CPU) runs out of memory for GZDoom in a 1 GB guest | none |
| Memory | the iPhone tab holds about 2 GB (1984 MB, `docs/LIMITS.md` MEM-CEILING); the guest gets 1 GB by default | a Windows game plus Wine must fit in it |
| x86 code | not started; design in `docs/FUTURE.md` X86-USER (Rosetta-like: x86-64 straight to wasm, at install + JIT fallback + kept cache). First measure (Friday): one x86-64 loop translated ahead of time against the same loop built for wasm, bar ≤ 2x | qemu-user 9-12x the guest's aarch64 (`docs/briefs/X86-MEASURE.md`) |
| Wine / DXVK | not started. Alpine packages (aports master, 24/12): `wine` 11.21 for **aarch64**, x86, x86_64; `dxvk` 3.2.1 in testing, **x86_64 only** | none |

Not measurable in CI: WebKit there has no WebGPU, so every Vulkan fps number for Safari comes from the owner's device.

## Next measure steps (no x86 needed; the CPU path runs apart, see above)

| # | Step | Measure (on the iPhone) | Go on when |
|---|---|---|---|
| 1 | **WINE-ARM**: Alpine's aarch64 `wine` in the guest runs a tiny aarch64 Windows program (a console hello, then `notepad`) in a Wayland window | start time, memory, what fails | starts and draws within the 1 GB guest |
| 2 | **D3D-SAMPLE**: a tiny D3D11 sample built for aarch64 Windows, on Wine's own D3D (wined3d, Vulkan renderer) over kwvk; Alpine has no aarch64 DXVK | frames/s; Vulkan features it asks for that kwvk lacks | it draws; the missing features listed |
| 3 | **DXVK-ARM64**: DXVK built for aarch64 Windows (llvm-mingw), the same sample | frames/s against step 2 | faster than step 2: DXVK becomes the D3D path |

Then: x86 games need the CPU path (X86-USER) on top of 1-3; proof 6 of the ladder is a public D3D11 sample through DXVK.
Zink (`nullDescriptor`) is a separate item for OpenGL games.

## Rules for this path

- Proof ladder (owner 20/12): each public claim names only the step reached, says what does not work, and gives the link and command.
- Licences: Wine (LGPL), DXVK (zlib), VKD3D-Proton (LGPL), Mesa (MIT) run in the guest as Alpine packages or catalog programs,
  never in our served code.
- Disk: the x86 translation cache is written once per program and never rewritten when unchanged.
