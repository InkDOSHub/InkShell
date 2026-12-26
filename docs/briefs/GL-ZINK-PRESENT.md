# GL-ZINK-PRESENT: OpenGL through Zink shows pixels

## Goal
An OpenGL program in the guest (`glxgears` / the gears test) rendered by Mesa Zink on kwvk puts real frames on the
page, with proof that the engine is Zink (not an llvmpipe fallback). Follows GL-ZINK part 1 (#950).

## Measure today (#950 head 8bfc130, CI)
| what | value |
|---|---|
| Zink starts, every pipeline translates | yes (gl-zink 51879648776) |
| draws per frame / presents | about 180 / 0 |
| kopper (the WSI path) | fails: "No DRI config supports native format PIPE_FORMAT_*", then "failed to create dri2 screen" (51879036307) |
| drisw (fallback, no DRM device) | renders, readback gives 0 KB out |
| gearsZinkNoVsync pixel row | 750 px on an empty window, above the idle+500 bar: the bar is too loose |
The 3 pixel rows (gearsZink, gearsZinkNoVsync, gearsKopper) print KNOWN [GL-ZINK-PRESENT] in #950.

## Step 1: find why (no fix yet)
- kopper: which PIPE_FORMAT it asks for and which formats kwvk reports through the WSI
  (`vkGetPhysicalDeviceSurfaceFormatsKHR`, and the formats Zink's kopper maps to DRI configs). The error says no DRI
  config matches the native format, so either kwvk lists no format kopper accepts or the visual/config list is empty.
- drisw: where the frame stops. Zink renders into its own image; drisw's `put_image` / readback must copy it to the
  window. Find out whether the copy runs and copies zeros, or never runs.
- Report both with the log lines and the run id before choosing.

## Step 2: the smallest fix
One path only, the one step 1 shows is cheaper: kopper (preferred: presents through kwvk's swapchain, no CPU copy) or
the drisw readback. Fix kwvk (vendor/kwvk-icd, GPL-2.0-or-later, source shipped) or the MIT patch
(tools/patch-unkernel-vk.mjs). No Mesa rebuild unless step 1 proves it is the only way; then ask S first.

## Test
- Remove KNOWN from the 3 rows: they fail again when pixels are missing.
- Tighten the pixel bar: a row passes only above the empty-window baseline measured in the same run by a clear margin
  (set from data, for example ≥ 5× the empty-window count), so 750 px on an empty window is a FAIL.
- Engine proof on every passing row: vk presents > 0 and GL_RENDERER contains "zink".
- `tests/zink-one-index.mjs` and vk-cts: nothing newly failing.

## Gate
The full 8 at the exact final head (served files change: x86-m3, guest-bridge, guest-programs, test, tidy,
catup-page, worker-start, wasm-many), plus gl-zink, vk-on and vk-cts-full. Bump `?v=` of the changed files and the
chunk tag.

## Done when
gl-zink is green with no KNOWN rows: gears through Zink shows frames above the tight bar, with presents > 0 and
GL_RENDERER "zink", in chromium and webkit. Frames per second are printed (bigger is better) next to llvmpipe, from the
same run. Making Zink the default is not part of this item: that needs numbers and the owner's go.
