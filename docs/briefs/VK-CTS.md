# VK-CTS: Khronos Vulkan CTS pass rate on kwvk (EXE-WEB proof 4)

1. **Goal**: a pass rate anyone can repeat for the guest's Vulkan (`?vk=1`, kwvk -> WebGPU), proof 4 of the ladder,
   and the list of failing groups that the page-side Vulkan layer (Rust/wgpu, ROADMAP EXE-WEB) must fix first.
   Principle 1 (same behaviour in every browser) and 3 (function gain: games need a conformant Vulkan).
2. **Measure first** (done by S, CI): Alpine has no CTS package, so `tests/exe-web/build-deqp-vk.sh` builds `deqp-vk`
   (Khronos VK-GL-CTS `vulkan-cts-1.4.7.2`, Alpine 3.24 aarch64 musl, headless) on an arm64 runner; the package reaches
   the guest through a picked device folder (OPFS stands in for the picker in Chromium), and `tests/exe-web-measure.mjs`
   `MODE=cts` runs a subset group by group. Workflow `exe-web-measure.yml` (add `cts` to `tests/exe-web/run.txt`).
   Numbers: see "Result" below.
3. **Files**: none in the product for the measure. A fix item touches what the failing groups point to
   (`vendor/unkernel/**` = upstream unkernel kwvk, or the new page-side layer). Must not touch: anything served, for the measure.
4. **Test**: `tests/exe-web-measure.mjs` `MODE=cts` (`=== SUMMARY ===`: passed / failed / not supported, rate of supported).
   `CTS_GROUPS` env picks other groups (comma list of `--deqp-case` patterns).
5. **Done when** (proof 4): a pass rate on the owner's iPhone for the same subset (needs the package on the device:
   a catalog release `wasm-tools-N` from M, or `/mnt`), and the CI rate published next to it. Fix items: each failing
   group to 0 fails.
6. **Bumps**: none for the measure.

## Result 20/12 [CI-Chromium, WebGPU on SwiftShader = software GPU; run 50664014428, deqp-vk vulkan-cts-1.4.7.2]
**6698 passed, 169 failed, 5151 not supported: 97.5% of the supported cases pass** (higher is better).
Without `api.info` (driver queries, 5604 of the passes): 1094 passed, 14 failed = 98.7%. Not a conformance claim.

| Group | Pass | Fail | Not supported | Note |
|---|---|---|---|---|
| api.smoke.* | 8 | 0 | 0 | |
| api.info.* | 5604 | 155 | 4731 | format / limit queries |
| api.version_check.* | 1 | 1 | 1 | |
| api.device_init.* | 236 | 3 | 13 | |
| memory.allocation.basic.* | 102 | 0 | 0 | |
| compute.pipeline.basic.* | 15 | 4 | 4 | |
| ubo.single_basic_type.std140.* | 726 | 0 | 402 | |
| draw.renderpass.simple_draw.* | **0** | **4** | 0 | **drawing fails: first fix target for games** |
| glsl.arrays.constructor.* | 0 | 1 | 0 | |
| spirv_assembly.instruction.compute.opnop.* | 0 | 1 | 0 | |
| synchronization.basic.fence.* | 6 | 0 | 0 | |
| query_pool.occlusion_query.* | - | - | - | deqp-vk crashed (SIGSEGV, rc 139) |
| pipeline...triangle_list, binding_model...single_descriptor.* | - | - | - | pattern matched 0 cases (S fixes the names) |

Build notes: Alpine has no CTS package; the `default` target needs `-DDEQP_USE_HEADLESS=ON` on Linux without X11, else
`FATAL ERROR: Vulkan is not supported`. The guest needs `libstdc++ libgcc zlib libpng vulkan-loader`. Build 15 min on
ubuntu-24.04-arm (cached by the script's hash), package 45 MB, copy into the guest 18-28 s, subset ~3 min.

## Next
1. S: fix the 2 empty patterns, add drawing groups (`draw.*` basic, `renderpass.*` simple, `pipeline.monolithic.*` small),
   list the failing case names of draw/compute/glsl/spirv (from the .qpa) for the fix item.
2. M: a fix item for `draw.renderpass.simple_draw` (kwvk, upstream unkernel or the page-side layer) - games need it.
3. Owner's iPhone run of the same subset = proof 4 (needs the 45 MB package on the device: catalog release or /mnt).
