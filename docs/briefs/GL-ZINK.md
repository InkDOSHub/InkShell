# GL-ZINK: OpenGL for guest apps through Mesa Zink on kwvk

1. **Goal**: OpenGL / GLES apps and games (most free Linux games: SuperTuxKart, Luanti, gzdoom's GL path) draw on the
   device GPU through the guest's Vulkan (`?vk=1`, kwvk -> WebGPU), with stock Alpine Mesa (`mesa-dri-gallium`, MIT).
   Principle 3 (function gain); EXE-WEB step 2.
2. **Measure** (done by S): `tests/exe-web-measure.mjs` `MODE=zink`, workflow `exe-web-measure.yml` (`zink` in
   `tests/exe-web/run.txt`). [CI-Chromium, SwiftShader WebGPU, run 50668994834]
   | Try | Result |
   |---|---|
   | `MESA_LOADER_DRIVER_OVERRIDE=zink` | no DRM render node in the guest: EGL falls back to **llvmpipe** (CPU) |
   | `LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=zink` | `ZINK: CPU device requested but none found` (kwvk is IntegratedGpu) |
   | `GALLIUM_DRIVER=zink` | Zink picks kwvk, then **`Zink requires the nullDescriptor feature of KHR/EXT robustness2`**: no GL context |
   | default (llvmpipe, CPU) | works: `es2gears_wayland` window 51-53 frames/s, 115 MB RSS |
   | `wland vkcube` (Vulkan, same window path) | 43-60 frames/s |
   So the one blocker is a kwvk feature: `VK_EXT_robustness2` (or `VK_KHR_robustness2`) with `nullDescriptor = VK_TRUE`.
   Mesa 26.1.6 has no switch to skip it.
3. **Fix item (for M)**: expose `robustness2.nullDescriptor` in kwvk: a null descriptor reads zeros / drops writes;
   on WebGPU it can be a 1x1 zero texture / small zero buffer bound in place of VK_NULL_HANDLE. Where: upstream
   unkernel kwvk (`vendor/unkernel/**`, guest ICD + `web.mjs` renderer), or the planned page-side Rust layer. Then rerun
   `zink` and list Zink's next missing feature (likely others from its required list: check `ZINK_DEBUG=validation`).
   Files: `vendor/unkernel/**` (M's). Must not touch: anything else.
4. **Test**: `MODE=zink` (`=== SUMMARY ===`): eglinfo renderer must name `zink` on `kwvk`; gears window on Zink; frames/s.
5. **Done when**: `GALLIUM_DRIVER=zink eglinfo -B -p surfaceless` shows `zink Vulkan ... (kwvk ...)` and `es2gears_wayland`
   runs on it in CI; then the owner's iPhone number.
6. **Bumps**: `unkernel.js` if the engine changes (M).

## virgl (read from the engine docs only)
The engine also has a GL path: `gpu: 'virgl'` = virglrenderer 1.3.0 compiled to wasm on WebGL (`virgl.mjs`/`virgl.wasm`,
`vendor/unkernel/THIRD-PARTY.md`), guest Mesa `virgl` driver. Not vendored in InkShell (no `virgl.wasm`). License:
the module is GPL-2.0-or-later (like `kwvk-naga.wasm`, the engine's own). Compared with Zink: virgl = GL 4.x/GLES 3.x on
WebGL2 (no compute, older feature level, an extra GL->GL translation); Zink = GL on the Vulkan path the owner chose
(SteamOS-like, DXVK later uses the same Vulkan). S's view: fix nullDescriptor first (one feature, same stack as DXVK);
virgl only as a fallback if Zink needs many more kwvk features. Owner decision if virgl is wanted.
