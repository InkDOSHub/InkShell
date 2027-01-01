# DX9 step 1: measure, then pick the path for the first Direct3D 9 sample

Owner's ladder, stage 5: DX9, then DX11; DX12 waits for WebGPU bindless in Safari. Stage 4 is done (iPhone 01/01:
`winefex-test` hello64 loop_ms=200, hello32 loop_ms=237; Wine 11.21 aarch64 + FEX 2612.1, #1087).

- **Question:** which path puts the first D3D9 sample on screen soonest, at the lowest risk?
- **Decision it changes:** the path for DX9 step 2.
- **Time limit:** one agent, at most 2 page runs.

Labels: [CI-Chromium] GitHub runner, WebGPU on SwiftShader; [container-WebKit] / [container-Chromium] Playwright's
Linux builds in the agent container (the WebKit build has **no WebGPU**, so kwvk and Zink cannot start there);
[native x86-64] the container's CPU, Alpine edge x86_64 Wine 11.21 in a chroot, Xvfb, llvmpipe; [code] read from
source, nothing run. Nothing here ran on an iPhone or iPad.

## 0. Page run (pending)

`tests/dx9/d9-page.mjs` run 1 [container-WebKit] (01/01): `winefex-setup` rc=0 in 84.8 s on the 2 GB root,
removed 423 files, kept the 13 D3D/GL files, disk +821 MB (was +775); `mesa-add` OK; then the script stopped on two test
bugs (eglinfo is in `mesa-demos`, not `mesa-utils`; an undefined variable before the D3D9 rows), both fixed after the
run, not re-run. Run 2 [container-Chromium, SwiftShader WebGPU] not started. Pass criterion: `winefex-setup`
rc=0 with the 13 D3D/GL files present; `egl-zink` prints the compat profile version and which WineD3D extensions Zink
has (`has GL_ARB_shader_texture_lod`, FBO, NPOT); `d3d9-zink-64` prints `d3d9 OK ... clear=ff8000 tri=0000ff`
(Chromium only: WebKit's Linux build has no WebGPU, so there only the llvmpipe rows can pass).

## 1. What Zink gives on kwvk

[CI-Chromium] gl-zink run 51985472465 (26/12, `claude/gl-zink-webkit-*`; kwvk has not changed since, last commit #986):
`eglinfo -p surfaceless` with Zink on kwvk:

| | value |
|---|---|
| renderer | `zink Vulkan 1.2(kwvk (WebGPU) (MESA_VENUS))` |
| OpenGL core profile | **none** (no core context at all) |
| OpenGL compatibility profile | **2.1** Mesa 26.1.6, GLSL **1.20** |
| OpenGL ES | **2.0**, GLSL ES 1.0.16 |
| Zink's own warning | base requirements missing: `logicOp`, `scalarBlockLayout`, `EXT_custom_border_color`, `EXT_line_rasterization` |
| vkcube / es2gears on Zink | 56-60 frames/s (vsync); es2gears no vsync ~105 frames/s; peglgears 752 frames/s (SwiftShader) |

Why 2.1 and not 3.x [code]: Mesa's `compute_version` (src/mesa/main/version.c) needs `EXT_transform_feedback` for
GL 3.0 and for GLES 3.0; Zink offers stream output only with `VK_EXT_transform_feedback`, which kwvk does not have and
WebGPU cannot give (no transform feedback, no vertex-stage storage writes). So **GL 3.x through Zink on kwvk is
blocked by transform feedback**, not by a small kwvk switch.

## 2. What WineD3D needs for D3D9 on OpenGL [code, Wine master, dlls/wined3d]

- Hard minimum (`wined3d_adapter_gl_init`): GLSL **1.20** and `ARB_texture_non_power_of_two`; framebuffer objects
  (`ARB_` or `EXT_framebuffer_object`) for off-screen targets. No core profile needed: WineD3D runs on a legacy
  (compatibility) context.
- Shader model (`shader_glsl_get_shader_model`): SM3 with `ARB_shader_texture_lod` (or GLSL 1.30 / `EXT_gpu_shader4`),
  else SM2. SM4 needs GLSL 1.50 + more (D3D10).
- Feature level (`feature_level_from_caps`): **9_3** with SM3 + texture size >= 4096 + 4 draw buffers; 9_2 with
  occlusion query, mirror-clamp, separate blend; **10_0 and up need GL 3.2** (`WINED3D_GL_VERSION_3_2`).

So Zink's 2.1 / GLSL 1.20 meets WineD3D's D3D9 minimum; D3D10/11 through WineD3D needs GL 3.2, which Zink on kwvk
cannot give (section 1). Proof that WineD3D runs D3D9 on a 2.1 context, [native x86-64] (`tests/dx9/d3d9clear.c`,
Wine 11.21 x86_64, llvmpipe):

| run | adapter WineD3D reports | VS / PS | pixels (clear, triangle) | ms per frame |
|---|---|---|---|---|
| 64-bit, GL 4.6 | GeForce GTX 470 (FL 10+) | 3.0 / 3.0 | ff8000, 0000ff: OK | 1.99 |
| 64-bit, `MESA_GL_VERSION_OVERRIDE=2.1 MESA_GLSL_VERSION_OVERRIDE=120` | GeForce 6800 (FL 9_3) | 3.0 / 3.0 | OK | 1.27 |
| 32-bit, GL 4.6 | GeForce GTX 470 | 3.0 / 3.0 | OK | 1.10 |

(The override keeps llvmpipe's extensions; Zink's real 2.1 list is in the page results above.)

## 3. What DXVK 1.10.3's D3D9 needs vs kwvk [code]

DXVK v1.10.3 (`src/d3d9/d3d9_device.cpp GetDeviceFeatures`, `src/dxvk/dxvk_extensions.h`, instance API 1.1):
required extensions `VK_KHR_surface`, `VK_KHR_swapchain`, `VK_KHR_image_format_list` (kwvk has all three); core
features set to VK_TRUE (device creation fails without them):

| feature | kwvk (`vendor/kwvk-icd/src/icd.c`) |
|---|---|
| imageCubeArray, independentBlend, sampleRateShading, depthBiasClamp, fullDrawIndexUint32, hostQueryReset | yes |
| depthClamp, textureCompressionBC, shaderClipDistance | only if the browser's WebGPU has `depth-clip-control`, `texture-compression-bc`, `clip-distances` |
| **geometryShader** | no (WebGPU has none; DXVK uses it for meta copies) |
| **robustBufferAccess** | no (WebGPU bounds-checks every access: could be reported) |
| **shaderStorageImageWriteWithoutFormat** | no (WebGPU storage textures need a format) |
| **fillModeNonSolid** | no (WebGPU has no polygon mode) |
| **shaderCullDistance** | no (WebGPU has clip distances only) |
| **occlusionQueryPrecise** | no (set 0; WebGPU occlusion results may be boolean) |
| **multiViewport** | no (WebGPU: one viewport) |

7 features always missing + up to 3 per browser. Current DXVK (PROTON-AUDIT #1026): Vulkan 1.3 + 51 features, kwvk 20.

## 4. Paths

| path | what it needs | missing today | rough effort | risk | WebKit vs Chromium |
|---|---|---|---|---|---|
| **A** WineD3D -> OpenGL -> Zink -> kwvk | Wine's own d3d9/wined3d/opengl32 (Alpine, LGPL, kept now), Wayland driver GL through EGL, Zink (Mesa, MIT) | to prove in the page (section 0); [native] WineD3D D3D9 runs on a 2.1/GLSL 1.20 context | small: packaging + fixes found by the sample | D3D9 only (GL 2.1 caps D3D10/11); slower (D3D->GL->Vulkan->WebGPU); Zink warns on 4 missing base features | same stack; Safari WGSL differences already covered by gl-zink's safari-wgsl leg |
| **B** DXVK 1.10.3 (zlib) | Vulkan 1.1 + 16 features | 7 features always + up to 3 per browser | medium-large: kwvk must report or emulate 7 features (geometry shader cannot be emulated cheaply) | lying about features breaks some draws; x86 DXVK DLLs run under FEX (not native like Wine's ARM64X DLLs) | texture-compression-bc, clip-distances and depth-clip-control differ per browser/device |
| **C** DXVK-macOS-style fork (1.10.x relaxed for MoltenVK) | same as B minus the features MoltenVK lacks (geometry shader) | the fork's branch was not reachable from this session; still needs fillModeNonSolid, cull distance, storage-image-without-format, multiViewport | medium: a patch set we keep | a fork to maintain; same per-browser gaps as B | as B |
| **D** complete kwvk's features | each missing feature emulated on WebGPU | 7 (B) or 31 (current DXVK) | large (geometry shader as a compute pass, transform feedback, bindless) | slow emulations; months | Safari's WebGPU lags Chromium's in optional features |

## 5. Recommended step 2

**Path A.** It is the only path with nothing missing on paper: Zink on kwvk gives GL 2.1 / GLSL 1.20, WineD3D's D3D9
minimum is GLSL 1.20 + NPOT + FBO, and the sample passes on a 2.1 context natively. Wine's d3d9/wined3d are ARM64X, so
for 64-bit games the D3D->GL work runs as native aarch64 (only game code under FEX). B/C/D each need 4-7 kwvk features
WebGPU lacks. Step 2 = finish the two page runs above, fix the first failing call, then `d3d9clear` on the owner's
iPhone. **Pass:** `d3d9 OK bits=64 clear=ff8000 tri=0000ff` on Zink (vk submits > 0) [CI-Chromium], then [iPhone].
Note for DX11: WineD3D needs GL 3.2 for feature level 10+, and Zink on kwvk stops at 2.1 (transform feedback), so
DX11 needs B/C/D or transform-feedback emulation in kwvk.

## Licenses

Wine (LGPL-2.1+) and Mesa (MIT) come from Alpine's mirror through `apk`: not served by InkShell. DXVK and DXVK-macOS
are zlib; nothing of them is added here. `tests/dx9/d3d9clear.c` is ours (MIT); its .exe is built by the test, not
committed.

## Reproduce

- Page: `BROWSER=webkit|chromium FILES=DIR CACHE=DIR QUERY='&data=0&mem=4096&vk=1&wl=1' node tests/dx9/d9-page.mjs`
  (DIR holds `d3d9clear64.exe` / `d3d9clear32.exe`: `x86_64-w64-mingw32-gcc -O1 -o d3d9clear64.exe tests/dx9/d3d9clear.c
  -ld3d9 -lgdi32`, `i686-w64-mingw32-gcc` for 32-bit).
- Trim rule: `sh tests/dx9/trim-keep.sh`.
