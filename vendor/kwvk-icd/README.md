# kwvk-icd: the guest's Vulkan ICD with write tracking (item VK-SCAN)

`libvulkan_kw.so` is the Vulkan driver (ICD) that guest programs load. It sends their Vulkan calls to the page's WebGPU renderer.

- **Source:** the unkernel engine's [`vk/icd`](https://github.com/pithings/unkernel/tree/8c60aa603a3e57e385b2abc7217702faf9a6cf81/vk/icd), at the engine version InkShell vendors (8c60aa6, which is the same `vk/icd` as upstream 580e63d), plus `vk-scan.patch`, `vk-dedicated.patch`, `vk-scan2.patch`, `vk-json.patch`, `vk-bin.patch`, `vk-hot.patch`, `vk-hot2.patch`, `vk-hot3.patch`, `vk-submit-stats.patch`, `vk-win.patch`, `vk-lost.patch`, `vk-callcost.patch` `vk-nulldesc.patch` (VK-FIXES: `VK_EXT_robustness2` with `nullDescriptor` only) `vk-devtype.patch` (GL-ZINK-PRESENT: `KWVK_DEVICE_TYPE=cpu` reports a CPU-type device, opt-in, for Zink's window path) `vk-d3d9a.patch` (KWVK-D3D9-A: reports robustBufferAccess, occlusionQueryPrecise and multiViewport, below) and `vk-d3d9b.patch` (KWVK-D3D9-B: reports fillModeNonSolid, shaderCullDistance and shaderStorageImageWriteWithoutFormat, below).
- **License:** GPL-2.0-or-later (`LICENSE`). This is part of the GPL engine, kept in its own folder apart from InkShell's MIT code.
- **Owner's decision (21/12):** "Faça essa parte sem precisar dos autores".

## What the patch changes

Host-visible memory is a guest-side shadow. At each flush, upstream compares the whole mapping with its last-sent copy to find what the CPU wrote. GZDoom compares 55–97 MB per frame this way: 630–945 ms per frame with musl's memcmp.

With the patch:

- A mapping that stays mapped for 3 flushes, and is at least 256 KB, is made **read-only**.
- The first write to a page faults. A SIGSEGV handler marks the page dirty and makes it writable again.
- A flush compares only the dirty pages. It then makes them read-only again if they match the last-sent copy.
- Pages written at most flushes ("hot", 3 times) stay writable and are compared at each flush. They become read-only again after 64 flushes without a change.
- Faults that are not in a tracked mapping go to the app's previous SIGSEGV handler, or to the default action.
- If the app later replaces the SIGSEGV handler, tracking stops: every mapping becomes writable and is compared whole again.
- `KWVK_WRITE_TRACK=0` turns tracking off.

**Measured** (local Chromium, GZDoom MAP01, `KWVK_STATS=1`):

| | per frame |
|---|---|
| Compared, before | 72 MB |
| Compared, after | 68–197 KB |
| Flush time, after | 17–49 ms |
| Image | the same |

## What vk-dedicated.patch changes (item VK-DEDICATED)

- `vkGetBufferMemoryRequirements2` and `vkGetImageMemoryRequirements2` fill a `VkMemoryDedicatedRequirements` in the chain. Both flags are `VK_FALSE`; before, the struct was left unwritten.
- An image's memory size is now its texels' size: all mip levels and layers, by the format's block size. Before, it was a fixed 256 bytes, so the CTS mapped a dedicated image's memory and wrote past its end.
- `vkGetImageSubresourceLayout` uses the format's block size, not 4 bytes per texel.
- Integer (UINT/SINT) and depth/stencil formats lose `BLIT_DST` (optimal tiling). The page's scaled blit writes only float formats. A scaled blit into `r32_sint` lost the device, and deqp-vk then aborted the CTS run.

## What vk-scan2.patch changes (item VK-SCAN2)

- `vkUnmapMemory` no longer stops write tracking. The mapping keeps its last-sent copy and its read-only pages until the next map.
- Before, each unmap stopped tracking. The next map rebuilt the last-sent copy, compared the whole range for 3 flushes, then compared every page again to restart tracking.
- GZDoom maps and unmaps each frame. That restart was 75% of the ICD's memcmp bytes (4 KiB calls from `wt_start`).
- Unmapped, only readbacks write the shadow. They fault and mark the page like an app write.
- `KWVK_SCAN2=0` restores the old behaviour, for measuring.

GZDoom MAP01 in CI (PERF-GAME run 50795281606, SwiftShader, 1 vCPU, smaller is better):

| | before (`KWVK_SCAN2=0`) | after |
|---|---|---|
| ICD flush per frame | 40–113 ms | 2.8–3.3 ms |
| gzdoom CPU per frame | 218 ms | 117 ms |
| engine samples per frame | 84 | 13 |
| sent per frame | 61 KiB | 61 KiB |

Vulkan CTS memory/api.buffer/copy_and_blit (run 50795281391): 176 pass, 0 crash, as before.

## What vk-json.patch changes (items ICD-JSON step 1, ICD-CMP)

- `jb_printf` writes `%u %d %llu %lld %zu %x %s %c %%` itself, with an optional 0-padded width. These are the only conversions the ICD's JSON uses. Anything else still goes to `vsnprintf`.
  - The output is byte for byte what `vsnprintf` gives: 67 cases compared in a unit test.
  - Raw GZDoom's busy scene (DEMO1) spent about 32% of its CPU in musl's `vfprintf`, building about 1 MB of JSON a frame.
- `kw_ne` replaces `memcmp` in every compare of the shadow against the last-sent copy. It compares 32, then 8, bytes at a time.
  - musl's `memcmp` goes a byte at a time. It took 15% of DEMO1 when `libkwfast.so` was not preloaded, which is the case for programs started outside a login shell.
- With `KWVK_STATS=1`, a `kwvk json` line gives the submitted JSON's bytes per frame by command name.

## What vk-bin.patch changes (item ICD-BIN)

The recorded commands go to the page as binary records, not JSON. This is a protocol amendment; the page side is `tools/patch-unkernel-vk.mjs`.

- **Handshake:** `hello` carries `"cmdsBin":1`. The ICD uses binary only when the reply also says `"cmdsBin":1`.
  - An older page doesn't answer it, so the ICD sends JSON as before.
  - An older ICD doesn't ask, so the page gets JSON as before.
  - `KWVK_BIN=0` keeps JSON, for measuring.
- **Submit:** `{"op":"vkQueueSubmit","cmdsBin":1}`. The records are the frame's binary part (`vk/PROTOCOL.md`, "Framing"). One command buffer is sent from where it is, with no copy.
- **Record layout:** `u16 op`, `u16 0`, `u32 len`, then `len` bytes and zeros up to a multiple of 4. Little endian.

| op | command | fields (u32 unless named) |
|---|---|---|
| 1 | any other command | one command's JSON object, as before |
| 2 | vkCmdBindPipeline | bindPoint, pipeline |
| 3 | vkCmdBindDescriptorSets | bindPoint, layout, firstSet, n, ndyn, sets[n], dynamicOffsets[ndyn] |
| 4 | vkCmdBindVertexBuffers | firstBinding, n, buffers[n], offsets[n] (u64) |
| 5 | vkCmdBindIndexBuffer | buffer, indexType, offset (u64) |
| 6 | vkCmdSetViewport | first, n, n × (x, y, width, height, minDepth, maxDepth) as f32 |
| 7 | vkCmdSetScissor | first, n, n × (x i32, y i32, width, height) |
| 8 | vkCmdDraw | vertexCount, instanceCount, firstVertex, firstInstance |
| 9 | vkCmdDrawIndexed | indexCount, instanceCount, firstIndex, vertexOffset (i32), firstInstance |
| 10 | vkCmdPushConstants | layout, stageFlags, offset, size, the bytes |

- The page decodes the records into the same command objects the JSON gave, so the rest of the renderer doesn't change.
- With `KWVK_STATS=1`, the `kwvk json` line counts the records' bytes by command. It finds a command's slot by a hash, not by comparing every name with `strncmp`. In the first binary run that compare was about a third of DEMO1's guest frame.
- `KWVK_TRACE` still logs only each message's JSON.

**Measured:** PERF-GAME run 50853449974 (SwiftShader, 1 vCPU, raw GZDoom, default cvars). Binary (`r-*`) and JSON (`KWVK_BIN=0`, `j-*`) ran interleaved in the same run. Smaller is better.

| per frame | JSON | binary |
|---|---|---|
| DEMO1 gzdoom CPU (median of 3) | 156 ms | 69 ms |
| DEMO1 engine samples | 30 | 13 |
| DEMO1 ICD + musl samples | 27.0 | 9.8 |
| corridor gzdoom CPU | 52 ms | 54 ms |
| MAP07 gzdoom CPU | 68 ms | 61 ms |
| DEMO1 commands sent (local run) | 998 KiB | 295 KiB |
| DEMO1 page work (median of 3) | 8 ms | 7.3 ms |

- Vulkan CTS memory/api.buffer/copy_and_blit (run 50853449812): 176 pass, 0 crash, as before.
- vkmark headless (local): score 807.

## What vk-hot.patch changes (item ICD-HOT)

With binary records, the per-draw bookkeeping was half of the ICD's time in raw GZDoom's DEMO1: `mark_written` (the ranges each draw may read or write), `kw_ranges_add` and `cb_list_add`.

- `mark_written` skips a draw whose bound pipeline, sets and dynamic offsets are the ones it listed for the last draw. Its ranges are already in the lists.
  - Rebinding the same sets with the same offsets doesn't count as a change.
  - Any descriptor write, set free, pool reset or buffer destroy makes the next draw list again.
- `kw_ranges_add` handles the common cases with no sort and join: the range is already in, it overlaps the last range, or it comes after it. A randomized test of 200,000 cases checks that the ranges stay sorted, apart, at most 8, and cover everything added.
- `cb_list_add` tries the buffer it found last before searching the list.
- `KWVK_HOT=0` turns all three off, for measuring.
- `build.sh` also writes `libvulkan_kw.syms`, the code symbols of the same link, so `tests/perf-game.mjs` can give the ICD's samples by function.

## What vk-hot2.patch changes (item ICD-HOT, step 2)

Raw DEMO1 has about 1,390 draws and 2,790 descriptor-set binds per frame, and each draw gives a new dynamic offset, so the step 1 skip rarely fires.

- `mark_written` re-lists only the sets whose binding or offsets changed since it last listed them. It still re-lists every set after a pipeline change, a descriptor write or a reset. The lists only grow until the reset, so the unchanged sets' ranges are already there.
- `cb_list_add` keeps, in each buffer, its index in the reads and written lists. It checks that index before using it, and falls back to the search. This removes the scan of the list when draws alternate between buffers, which defeated the step 1 hint.
- `KWVK_HOT=0` also turns these off.

## What vk-hot3.patch changes (item ICD-HOT, step 3)

Raw DEMO1 flushes about 880 KiB per frame and sends 695 KiB of it: most of the uniform and vertex data is new every frame, so the compare finds nothing to skip.

- A buffer whose last 4 flushes changed at least 90% of the flushed range is sent without the compare, one message per range, while no GPU write is pending on it. Where a GPU write is pending, sending unchanged words would overwrite it, so the compare stays.
- Every 32nd flush of such a buffer compares again, so a buffer that stops changing leaves this mode.
- `KWVK_HOT=0` turns it off.

## What vk-submit-stats.patch changes (item ICD-SUBMIT)

Two more lines with `KWVK_STATS=1`. There is no behaviour change. Without it, a submit makes two more clock reads and a write makes none.

- `kwvk submit split`: wall time in the vsock write (`link_send`'s `sendmsg`) during the flush, during the submit and elsewhere; time waiting for in-flight submits (`inflight_reap`); and the stats tally's own cost, which is now taken out of the submit time.
- `kwvk submit vsock`: messages and KiB written, wall time, the wall time and KiB of the messages that blocked (the thread gave up the CPU inside the write), the thread's CPU time, and its context switches.
- Read waiting from the blocked messages, not from wall minus CPU: when the kernel runs on the page's thread (`?data=0`), part of a blocked wait is charged to the thread's CPU time (docs/COMPARE.md, "Our layer under GZDoom").

## What vk-win.patch changes (item ICD-VKWIN)

How much may be on its way to the page before a write waits: the smaller of the page's window and this socket's buffer, 256 KiB each.

- `KWVK_WIN=N` (MiB, at most 16; 0 = the default) or `kw.vkwin=N` on the kernel's command line (the page's `?vkwin=N`, which also raises the page's end) sets `SO_VM_SOCKETS_BUFFER_MAX_SIZE` and `SO_VM_SOCKETS_BUFFER_SIZE` before the connect. Without them no option is set.
- With `KWVK_STATS=1`, the `kwvk submit vsock` line ends with the window this end really has (`getsockopt`).
- **Bound:** what is on its way waits in the page's memory, and neither the page nor the ICD limits how many programs there are. So at most 4 connections at a time, in the whole guest, get the larger window (`KW_WIN_SLOTS`); the others keep 256 KiB. A slot is an abstract socket name, which the kernel frees even after `kill -9`. This bounds programs that use this driver. A program that opens vsock connections of its own can still fill the page's window on each of them, as before with 256 KiB.
- `KWVK_WIN_AB="256 1024 2048 4096"` (KiB, with the stats, for measuring) gives each window a turn of half a second in one running program, in an order that changes every round (each window at each place and after each other one), and prints one `kwvk turn` line for each. Each turn ends with a round trip, so the page has done its frames. That also avoids a hang: the page reports its progress only when the window it knows runs low, so a window made smaller while data is on its way would wait for good.
- The turn line also has `done` (from a submit to the page's GPU being done with it) and `inflight` (submits sent in that time), measured on every fourth submit by a thread that waits for the page's answer.
- **What limits frames in flight:** submits with a fence, 8 (`KW_INFLIGHT`); a program that presents, one frame, because `vkQueuePresentKHR` waits for the page's answer, whatever the window; submits with neither, only the window.

## What vk-lost.patch changes (item VK-LOST-HANG)

- `vkCreateBuffer` sends nothing. The page makes the GPU buffer when the buffer gets its memory (`vkBindBufferMemory`), and `vkDestroyBuffer` tells the page only about a buffer it has.
- **Why:** in Vulkan a buffer without memory takes none, but WebGPU takes it at once. The CTS case `api.object_management.max_concurrent.buffer_storage_large` makes 2048 buffers of 16 MiB and binds none: 32 GiB. Chromium's GPU process has 16 GiB of addresses for this, so it ended, and every Vulkan program in the page lost its device.
- **Waiting after a loss** needed no change here: all waits already gave `VK_ERROR_DEVICE_LOST`. The endless wait was in the page (`tools/patch-unkernel-vk.mjs`: no time limit on the browser's answer to a new program).
- **Test:** `tests/vk-lost.mjs`.

## What vk-callcost.patch changes (item ICD-CALLCOST)

Recording a draw or a set bind costs less. What is sent does not change.

- Room for a record is taken inline while the buffer has it, without a call.
- Dynamic offsets and scissors, a few words each, are copied and compared word by word instead of with `memcpy` / `memcmp`.
- One "changed" bit per set replaces the two version tables of `vk-hot2.patch`.
- A set layout keeps its number of dynamic offsets.

`tests/vk-icd-ab.mjs` runs two builds in one boot. Local headed Chromium, median of 8 runs, ns per call, smaller is better; the machine was noisy, so read the direction, not the exact ratio:

| call | before | after |
|---|---|---|
| bind, same offset | 729 | 448 |
| bind, new offset | 776 | 398 |
| bind (new offset) + draw | 1675 | 1186 |
| 2 binds, push, scissor, draw | 3073 | 2284 |

- That is under 1 ms in a frame of 600 such draws. The submit is not touched.
- The same test compares every message of both builds: compute work with readbacks, then a seeded random mix with descriptor writes, pipeline changes and up to 40 dynamic offsets.

## Build

```
sh vendor/kwvk-icd/build.sh
```

- Needs clang and lld.
- It fetches Alpine v3.24's musl, musl-dev, linux-headers and vulkan-headers, and checks their sha256.
- Output: `libvulkan_kw.so.gz`.

`unkernel.js` installs it with `?vk=1`. It writes `/usr/lib/kw/libvulkan_kw.so` in the root's upper layer only when the file differs.

**When the engine is updated:** take the new `vk/icd`, apply the patch, rebuild, and bump `?v=` in `unkernel.js`.

## What vk-d3d9a.patch changes (item KWVK-D3D9-A, path D rows 1-3 of docs/briefs/DX9.md)

DXVK 1.10.3's d3d9 asks for these three features. The guest ICD now reports them:

| feature | Vulkan asks | kwvk now |
|---|---|---|
| robustBufferAccess | a shader read out of range gives a value from inside the buffer binding or 0; a write out of range is dropped or lands inside it; no crash | reported: WebGPU bounds-checks every shader buffer access the same way. Not the same: a vertex fetch past a vertex buffer is a WebGPU validation error (that draw is dropped), where Vulkan draws with values in range or 0 |
| occlusionQueryPrecise | with `VK_QUERY_CONTROL_PRECISE_BIT`, the query gives the number of samples that passed | reported: the renderer patch (`tools/patch-unkernel-vk.mjs`, tag .b10) gives WebGPU's occlusion count to `vkGetQueryPoolResults` (before: 0/1; `vkCmdCopyQueryPoolResults` already gave the count). Dawn gives a sample count on Vulkan, Metal and D3D12; Safari/Metal still to confirm on a device (count or 0/1; 0/1 still works for "> 0" tests) |
| multiViewport | up to `maxViewports` (at least 16) viewports and scissors per pipeline | reported, `maxViewports` 1 -> 16: the page honours viewport and scissor 0 only (D3D9 uses one). A pipeline or command with more, or from index > 0, is logged once: `... only the first is used (logged once)` |

## What vk-d3d9b.patch changes (item KWVK-D3D9-B, path D rows 4-6 of docs/briefs/DX9.md)

| feature | Vulkan asks | kwvk now |
|---|---|---|
| fillModeNonSolid | polygon modes LINE (edges) and POINT (vertices) | reported. The renderer patch (`tools/patch-unkernel-vk.mjs`, tag .b12) draws a LINE pipeline's triangles as a line list of their edges (indices built on the CPU for draws without indices, by a compute pass before the render pass for indexed draws) and a POINT pipeline's as a point list. Not the same: faces are not culled in these modes (except FRONT_AND_BACK), lines are 1 pixel wide, a strip or fan with primitive restart pads with zero-length lines, indirect draws give a line list of their indices (logged once) |
| shaderCullDistance | a primitive is dropped when one cull distance is < 0 at all its vertices | reported where `clip-distances` exists (as shaderClipDistance), `maxCullDistances` 8: the renderer's shader step (`cullToClip`) turns cull distances into clip distances. A primitive wholly out is dropped as Vulkan does; one partly out is clipped at distance 0 where Vulkan draws it whole. A shader with both clip and cull distances is refused by the translator (pipeline error) |
| shaderStorageImageWriteWithoutFormat | a write-only storage image declared without a format takes the bound view's format | reported: the renderer already compiles a pipeline per format of the bound storage image views (`storageVariant`, cached per format), and the translator types the image with it |
