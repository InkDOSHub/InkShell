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
| x86 code | not started; design in `docs/FUTURE.md` X86-USER (Rosetta-like: x86-64 straight to wasm, at install + JIT fallback + kept cache) | qemu-user 9-12x the guest's aarch64 (`docs/briefs/X86-MEASURE.md`) |
| DXVK / Wine | not started | none |

Not measurable in CI: WebKit there has no WebGPU, so every Vulkan fps number for Safari comes from the owner's device.

## Plan: one measurement per step, cheapest first

| # | Step | Measure (on the iPhone unless said) | Go on when |
|---|---|---|---|
| 1 | **X86-LOOP**: one small x86-64 compute loop translated ahead of time to wasm by hand-written rules, against the same loop built for wasm | time ratio | ≤ 2x the wasm build (= owner's bar, ≤ 3x native) |
| 2 | **DXVK-NATIVE**: DXVK's own D3D11 sample built for aarch64 Linux (no x86, no Wine: DXVK as a library), on kwvk | frames/s, Vulkan features it asks for that kwvk lacks | it draws; the missing features listed |
| 3 | **WINE-ARM**: Wine for aarch64 (first check that Alpine ships it) runs an aarch64 Windows test program (no x86) in the guest | start time, memory | starts under 10 s in the 1 GB guest |
| 4 | **X86-READER**: the x86-64 decoder + flags on JIT2's back half; a real small x86-64 Linux program (`busybox` x86-64) | time vs the aarch64 build | ≤ 3x |
| 5 | **FIRST-EXE**: a free old D3D9/D3D11 Windows game through 3 + 4 + 2 | frames/s, start time, memory | proof 6 of the ladder (a public D3D11 sample through DXVK) |

Order reason: step 1 decides whether the CPU path can meet the bar at all, for one small item. Steps 2 and 3 need no x86 and
show which Vulkan and Wine pieces fail, in parallel with step 4. Zink (`nullDescriptor`) is a separate item: OpenGL games,
not on this path.

## Rules for this path

- Proof ladder (owner 20/12): each public claim names only the step reached, says what does not work, and gives the link and command.
- Licences: Wine (LGPL), DXVK (zlib), VKD3D-Proton (LGPL), Mesa (MIT) run in the guest as Alpine packages or catalog programs,
  never in our served code.
- Disk: the x86 translation cache is written once per program and never rewritten when unchanged.
