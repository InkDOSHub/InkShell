# DX9 step 1: measure, then pick the path for the first Direct3D 9 sample

Owner's ladder, stage 5: DX9, then DX11; DX12 waits for WebGPU bindless in Safari. Stage 4 is done (iPhone 01/01:
`winefex-test` hello64 loop_ms=200, hello32 loop_ms=237; Wine 11.21 aarch64 + FEX 2612.1, #1087).

- **Question:** which path puts the first D3D9 sample on screen soonest, at the lowest risk?
- **Decision it changes:** the path for DX9 step 2. **Owner 01/01: path D (complete kwvk so DXVK runs D3D9 and D3D11); path A
  (WineD3D on Zink) is not chosen.**
- **Time limit:** one agent, at most 2 page runs.

Labels: [CI-Chromium] GitHub runner, WebGPU on SwiftShader; [container-WebKit] / [container-Chromium] Playwright's
Linux builds in the agent container (the WebKit build has **no WebGPU**, so kwvk and Zink cannot start there);
[native x86-64] the container's CPU, Alpine edge x86_64 Wine 11.21 in a chroot, Xvfb, llvmpipe; [code] read from
source, nothing run. Nothing here ran on an iPhone or iPad.

## 0. Page runs: why Direct3DCreate9 returned NULL

Query `&data=0&mem=4096&vk=1&wl=1` (2 GB root, so `winefex-setup` trims).

| run | place | result |
|---|---|---|
| 1 | [container-WebKit] | `winefex-setup` rc=0 84.8 s, removed 423 files, disk +821 MB; stopped on two test bugs (fixed) |
| 2 | [container-Chromium] (manager) | `winefex-setup` rc=0 72.5 s; every eglinfo row empty; **all 4 D3D9 rows `d3d9 FAIL call=Direct3DCreate9 hr=0x00000000`**, llvmpipe too |
| 3 | [container-Chromium] | diagnostics: `eglinfo` on any platform ends in `Error loading shared library libgallium-26.3.3.so (needed by /usr/lib/libEGL.so.1)`; the Wayland compositor is up, `winewayland.so` / `winex11.so` present, no `/dev/dri`; D3D9 rows the same FAIL |
| 4 | [container-Chromium] | with the fix below: `winefex-setup` rc=0 74.5 s, removed 421 files, disk **+1028 MB**, 165 MB left on / after `mesa-add`; eglinfo llvmpipe **GL 4.6 compat, GLSL 4.60, 430 extensions** on `surfaceless` and on `wayland` (every WineD3D D3D9 extension present); Zink: `vkCreateInstance failed (VK_ERROR_INCOMPATIBLE_DRIVER)`; the first D3D9 row (Zink, 64-bit) hung > 15 min and the run was stopped before the llvmpipe rows |

**Cause (ours):** the small-disk trim list (`winefex/trim.txt`) removes `/usr/lib/libgallium-26.3.3.so` and
`/usr/lib/libLLVM.so.23.1`. Alpine edge's `libEGL.so.1` / `libGL.so.1` link `libgallium` (which links `libLLVM`), so
with them gone Mesa cannot load, Wine's Wayland driver has no OpenGL, and Direct3DCreate9 returns NULL. The display
was not the cause: the compositor starts and `winewayland.drv` loads (its `wayland_process_init` messages).
**Fix:** `winefex-setup` KEEP also keeps `libgallium-*.so` and `libLLVM.so.*` (+207 MB on a small disk;
`tests/dx9/trim-keep.sh` checks the 15 kept files). The page test now runs the llvmpipe rows first, at most 180 s per
row. Still open: one llvmpipe `d3d9 OK` in the page (run 4 did not reach it), and why Zink found no Vulkan driver in
run 4 (vulkaninfo printed nothing there either).

**KWVK-GUEST-FIND (01/01):** Zink's `VK_ERROR_INCOMPATIBLE_DRIVER` and the empty `vulkaninfo` were not the setup: kwvk
was missing **before** Wine too. The engine's canvas probe (`probeCanvas`, vendor core.mjs) ran beside every new
renderer; in [container-Chromium] 159 (SwiftShader) its OffscreenCanvas present ends the WebGPU instance ("A valid
external Instance reference no longer exists"), so the renderer's own device was destroyed at once. Fix: the probe runs
once per page, before the device (`tools/patch-unkernel-vk.mjs`, tag `.b10`). Same query, [container-Chromium]:

| run | vulkaninfo before Wine | after winefex-setup + mesa-add | eglinfo Zink | D3D9 llvmpipe 64 / 32 | D3D9 Zink |
|---|---|---|---|---|---|
| kgf-1 (main) | no device, 10 device losts | no device | `vkCreateInstance failed (VK_ERROR_INCOMPATIBLE_DRIVER)` | not run | not run |
| kgf-3 (fix) | `kwvk (WebGPU)`, API 1.2.314 | `kwvk (WebGPU)`, 0 device losts | `eglInitialize failed` (no Vulkan error; Mesa 26.3.3 edge) | **`d3d9 OK`** 107 / 68 ms per frame | killed at 60 s |

Still open: why Zink (edge Mesa 26.3.3) does not start on kwvk now that it sees it (row `zink-why`, a report); path A is
not chosen, so this is only a check.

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

| path | what it needs | missing today | rough effort | status |
|---|---|---|---|---|
| **A** WineD3D -> OpenGL -> Zink -> kwvk | Wine's d3d9/wined3d/opengl32, Wayland driver GL through EGL, Zink | one page `d3d9 OK` (section 0); [native] WineD3D D3D9 runs on a 2.1/GLSL 1.20 context | small | **not chosen (owner 01/01)**: D3D9 only (Zink on kwvk stops at GL 2.1, so no D3D10/11), a dead end for newer games |
| **B** DXVK 1.10.3 as is | Vulkan 1.1 + 16 features | 7 features always + up to 3 per browser | - | fails at device creation today; becomes path D's first target |
| **C** DXVK-macOS-style fork | as B minus geometry shader | 4+ features | medium, a fork to keep | folded into D (its relaxations are D's D3D9 shortcuts) |
| **D** complete kwvk's features, then DXVK | each missing Vulkan feature emulated on WebGPU | the table in section 5 | large, in stages | **chosen (owner 01/01)** |

Owner 01/01: "Jogo antigo é irrisório, hoje em dia tem muito emulador que roda em navegador e já dá para jogar jogos
de ps1 tranquilamente. Ou seja, o atalho não me interessa muito." So the D3D9-only shortcut (A) is not the direction.

## 5. Recommended step 2: path D, the kwvk features DXVK needs

Order: DXVK 1.10.3's D3D9 first (Vulkan 1.1, fewest features), then D3D11. For D3D11, DXVK 1.10.3's own d3d11 is
the nearer target (Vulkan 1.1). DXVK 2.x adds Vulkan 1.3 and about 35 more features (PROTON-AUDIT section 3), so it
comes last. Effort: S = days, M = 1-3 weeks, L = a month or more. "kwvk today" is [code] (`vendor/kwvk-icd/src/icd.c`);
the browser notes are the WebGPU feature names kwvk reads, to confirm with `vulkaninfo` on each device.

| # | feature (who needs it) | kwvk today | WebGPU emulation | effort | WebKit / Chromium |
|---|---|---|---|---|---|
| 1 | robustBufferAccess (D3D9, D3D11) | no | report it: WebGPU already bounds-checks every buffer access (out-of-range reads give a value in range or 0), which is what Vulkan's plain robustness allows | S | same in both |
| 2 | occlusionQueryPrecise (D3D9, D3D11) | no | report it; WebGPU occlusion queries return a sample count on Chromium's backends; where a backend returns only 0/1, games that test "> 0" still work | S | Safari/Metal: check if counts or 0/1 |
| 3 | multiViewport (D3D9, D3D11) | no | D3D9 uses one viewport: report it with viewport 0 honoured. D3D11 `SV_ViewportArrayIndex` (from a geometry shader) needs row 9 plus one draw per viewport used | S (D3D9), M (D3D11) | same |
| 4 | fillModeNonSolid (D3D9, D3D11) | **reported (KWVK-D3D9-B)** | LINE: triangles drawn as a line list of their edges (CPU-built indices without an index buffer, a compute pass before the render pass for indexed draws); POINT: drawn as a point list. Differs: no face culling in these modes (except FRONT_AND_BACK), 1-pixel lines, primitive restart pads with zero-length lines, indirect draws give a line list of their indices (logged once) | done | same |
| 5 | shaderCullDistance (D3D9, D3D11) | **reported where clip-distances is (KWVK-D3D9-B)** | `cullToClip` (renderer's SPIR-V step) swaps CullDistance and the unused ClipDistance built-ins: a primitive wholly out is dropped (as Vulkan); one partly out is clipped at 0, where Vulkan draws it whole. Not done: a shader using both clip and cull distances (translator refuses it; DXVK d3d11 may emit both: merge the arrays then); the fragment-discard fallback without clip-distances (belongs with row 10, which has the same gap) | S-M; rest M | needs `clip-distances`: Chromium yes; Safari to check |
| 6 | shaderStorageImageWriteWithoutFormat (D3D9 meta, D3D11 UAVs) | **reported (KWVK-D3D9-B)** | already in the renderer: `storageVariant` compiles a pipeline per format of the bound storage views (cached per format key), the translator types the Unknown-format image with it (`format.<set>.<binding>`) | done | same |
| 7 | geometryShader (D3D9: only DXVK's meta copies; D3D11: game shaders) | no | D3D9: give DXVK's meta copies a non-GS path (what DXVK-macOS did) and report the feature only for them. D3D11: run VS+GS as a compute pass that writes the output vertices to a buffer, then draw it (the MoltenVK/DXVK-macOS approach for Metal, which also has no GS) | M (D3D9), L (D3D11) | same; compute limits differ per device |
| 8 | depthClamp (D3D9, D3D11) | only with `depth-clip-control` | fallback: clamp `frag_depth` in the fragment shader (loses early depth test) | S | Chromium yes; Safari: check |
| 9 | textureCompressionBC (D3D9 DXT, D3D11 BC1-7) | only with `texture-compression-bc` | fallback: decode BC to RGBA8 on upload (compute pass; CPU first), 4-8x more memory | M | desktop Chromium yes; iPhone/iPad Safari: per GPU, to check |
| 10 | shaderClipDistance (D3D9 user clip planes, D3D11) | only with `clip-distances` | fallback: pass the distances to the fragment shader and discard | S | as row 5 |
| -- | **D3D9 through DXVK 1.10.3 can run after rows 1-10** (rows 8-10 only where the browser lacks them) | | | | |
| 11 | transform feedback / stream output (D3D11) | no | VS (and GS) as a compute pass writing the stream-output buffer, then the normal draw (same compute pass as row 7); also lifts Zink above GL 2.1 | L | same |
| 12 | tessellationShader (D3D11 FL 11_0) | no | hull/domain shaders as compute passes that write the tessellated vertex buffer (MoltenVK does this on Metal) | L | same |
| 13 | shaderInt64 / shaderInt16 (DXVK 2.x) | no | WGSL has no 64-bit integers: rewrite i64 as `vec2<u32>` in the shader translator; i16 as i32 with masks | L / M | same |
| 14 | Vulkan 1.3 core: synchronization2, maintenance4-6, dynamicRendering (present) (DXVK 2.x) | 1.2 | API work inside kwvk only (no WebGPU gap) | M | same |
| 15 | robustBufferAccess2 + nullDescriptor (DXVK 2.x) | null descriptor yes | explicit bounds checks in the translated shader so out-of-range reads give exactly 0 | M | same |
| 16 | descriptorIndexing / runtimeDescriptorArray, bufferDeviceAddress (DXVK 2.x) | no | fixed-size binding arrays (WebGPU binding arrays are still being specified); device addresses as offsets into one large buffer | L | Chromium ahead on binding arrays |
| 17 | scalarBlockLayout, vulkanMemoryModel, shaderDemoteToHelperInvocation (DXVK 2.x) | no | translator work: repack scalar layouts; WGSL `discard` already demotes | M | same |

Step 2 = rows 1-6 (all S-M, no WebGPU gap), then row 7 for D3D9 only, then DXVK 1.10.3's `d3d9.dll` with
`tests/dx9/d3d9clear.c` in the page. **Pass:** `d3d9 OK bits=64 clear=ff8000 tri=0000ff` through DXVK on kwvk
[CI-Chromium], then [iPhone]. D3D11 (rows 11-12, then 13-17 for DXVK 2.x) follows as its own items.

## DXVK on kwvk: the triangle (KWVK-7C, 01/01)

#1102 binds a zeroed vertex buffer for DXVK's dummy binding. Same sample, 64-bit, 60 frames (smaller is faster):

| path | ms per frame |
|---|---|
| WineD3D on llvmpipe (CPU) [iPhone, 4 CPUs, 768 MiB] | 22.9 |
| WineD3D on llvmpipe (CPU) [iPhone, 4 CPUs, 1024 MiB] | 44.95 |
| DXVK 1.10.3 on kwvk (Safari WebGPU) [iPhone, 4 CPUs, 1024 MiB] | **2.32**, `tri=0000ff` |
| DXVK 1.10.3 on kwvk [container-Chromium, SwiftShader] | 12.46 |

After a fresh Linux, DXVK first stopped at `Failed to load libvulkan.so.1`: winefex-setup did not install vulkan-loader (earlier runs had it from vulkaninfo). winefex-setup now installs it and adds it to an existing install. 32-bit DXVK still stops at CreateDevice (KWVK-7B).

## DXVK on kwvk: first run

Item DXVK-D3D9-TRY. **Question:** what stops DXVK 1.10.3's d3d9.dll from running `tests/dx9/d3d9clear.c` on kwvk in the
page? **Decision it changes:** the next kwvk item (row 7, rows 8-10, or something not in the plan). **Limit:** 3 page runs
under 8 min; one was used (the budget ended there).

DXVK 1.10.3 release tarball (zlib, `github.com/doitsujin/dxvk/releases/download/v1.10.3/dxvk-1.10.3.tar.gz`; no checksum
published, recorded): tarball sha256 `8d1a3c912761b450c879f98478ae64f6f6639e40ce6848170a0f6b8596fd53c6`, x64 d3d9.dll
`7129d7e6...c383`, x32 d3d9.dll `b6cfa2cd...b56b6`. Not committed. Each DLL sits next to its exe, `WINEDLLOVERRIDES=d3d9=n`,
`DXVK_LOG_LEVEL=info`, `VK_LOADER_DEBUG=error,warn`, `WINEDEBUG=err+all,fixme-all,+vulkan,+loaddll`, 10 frames.
Run: `DXVK=1 tests/dx9/d9-page.mjs`, [container-Chromium] (WebGPU on SwiftShader), query `&data=0&mem=4096&vk=1&wl=1`,
total 150 s (`winefex-setup` 94 s).

**The Windows-to-kwvk bridge works, 64-bit and 32-bit.** `loaddll`: the exe and `d3d9.dll` native, `vulkan-1.dll` and
`winevulkan.dll` builtin (x64 DLL in the ARM64EC process; i386 DLL through WoW64's `thunk32_*`). DXVK sees
`kwvk (WebGPU)`, Vulkan 1.2.314, and creates its instance (`VK_KHR_surface`, `VK_KHR_win32_surface`,
`VK_KHR_get_surface_capabilities2`). DXVK's D3D9 never checks features before `vkCreateDevice` (only d3d11 calls
`checkFeatureSupport`), and kwvk's `vkCreateDevice` does not refuse unreported features, so the device is made with
`geometryShader : 1` although kwvk reports it 0. In Chromium every browser-dependent feature (rows 8-10) is present:
vulkaninfo `depthClamp`, `textureCompressionBC`, `shaderClipDistance`, `shaderCullDistance` true; only `geometryShader` false.

| # | bits | DXVK / sample line | cause | brief row |
|---|---|---|---|---|
| 1 | 64 | `d3d9 FAIL call=pixels bits=64 clear=ff8000(want ff8000) tri=ff8000(want 0000ff) frames=10 ms_per_frame=21.09` | the triangle's pipeline is refused by WebGPU: `kwvk: vkCreateGraphicsPipelines: Attribute shader location (16) exceeds the maximum number of vertex attributes (16).` DXVK's D3D9 gives each vertex semantic a global linker slot (`dxso_util.cpp RegisterLinkerSlot`, up to 32), so vertex input locations can be 16 or more while a pipeline uses far fewer than 16 | **not in the plan: new row 7a** (kwvk renumbers a pipeline's vertex input locations to 0..15 in the SPIR-V and the vertex state; S) |
| 2 | 32 | `d3d9 FAIL bits=32 call=CreateDevice hr=0x8876086a` (D3DERR_NOTAVAILABLE) | the last `+vulkan` calls repeat `thunk32_vkAllocateMemory`, `thunk32_vkMapMemory`, `thunk32_vkFreeMemory`: every host-visible mapping is dropped. WoW64's winevulkan must map device memory below 4 GB, which needs `VK_EXT_map_memory_placed` (or `VK_EXT_external_memory_host`) from the host driver; kwvk has neither. The DXVK error line itself fell outside the 60 lines kept (next run: keep the whole DXVK log) | **not in the plan: new row 7b** (kwvk: `VK_EXT_map_memory_placed`, its host-visible memory is already guest memory; S-M) |
| - | 64 | warnings, not blockers yet: `view format r32float of a r32uint image is unsupported`, `CLAMP_TO_BORDER is approximated as clamp-to-edge`, `unnormalizedCoordinates is unsupported` | DXVK meta and presenter objects | watch after 7a |

The clear went through DXVK and read back right (`ff8000`) at 21.09 ms per frame [container-Chromium] (the WineD3D +
llvmpipe rows in step 1: 98/56 ms). Row 7 (geometry shader) did not block: DXVK's meta copies make their GS pipelines
only when used, and none ran. When one does, reporting `VK_EXT_shader_viewport_index_layer` with layer 0 honoured makes
DXVK drop the GS from its meta copy, blit and resolve pipelines (`dxvk_meta_copy.cpp`, `_blit`, `_resolve`: GS only
without that extension), a smaller row 7 for D3D9.

**Next kwvk item:** rows 7a (vertex location renumbering, 64-bit pass) then 7b (placed mapping, 32-bit), then this run
again for `d3d9 OK bits=64`. Rows 8-10 are not needed in Chromium; check Safari with vulkaninfo on the iPhone first.

## Licenses

Wine (LGPL-2.1+) and Mesa (MIT) come from Alpine's mirror through `apk`: not served by InkShell. DXVK and DXVK-macOS
are zlib; nothing of them is added here (DXVK-D3D9-TRY downloads the release for the test only). `tests/dx9/d3d9clear.c` is ours (MIT); its .exe is built by the test, not
committed.

## Reproduce

- Page: `BROWSER=webkit|chromium FILES=DIR CACHE=DIR QUERY='&data=0&mem=4096&vk=1&wl=1' node tests/dx9/d9-page.mjs`
  (DIR holds `d3d9clear64.exe` / `d3d9clear32.exe`: `x86_64-w64-mingw32-gcc -O1 -o d3d9clear64.exe tests/dx9/d3d9clear.c
  -ld3d9 -lgdi32`, `i686-w64-mingw32-gcc` for 32-bit).
- Trim rule: `sh tests/dx9/trim-keep.sh`.
