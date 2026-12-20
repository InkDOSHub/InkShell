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

## Result (CI Chromium, WebGPU on SwiftShader = software GPU)
To fill from the run.
