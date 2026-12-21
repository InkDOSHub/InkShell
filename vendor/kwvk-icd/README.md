# kwvk-icd: the guest's Vulkan ICD with write tracking (item VK-SCAN)

`libvulkan_kw.so` is the Vulkan driver (ICD) that guest programs load. It sends their Vulkan calls to the page's WebGPU renderer.

- **Source:** the unkernel engine's [`vk/icd`](https://github.com/pithings/unkernel/tree/8c60aa603a3e57e385b2abc7217702faf9a6cf81/vk/icd), at the engine version InkShell vendors (8c60aa6, which is the same `vk/icd` as upstream 580e63d), plus `vk-scan.patch`, `vk-dedicated.patch` and `vk-scan2.patch`.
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

## Build

```
sh vendor/kwvk-icd/build.sh
```

- Needs clang and lld.
- It fetches Alpine v3.24's musl, musl-dev, linux-headers and vulkan-headers, and checks their sha256.
- Output: `libvulkan_kw.so.gz`.

`unkernel.js` installs it with `?vk=1`. It writes `/usr/lib/kw/libvulkan_kw.so` in the root's upper layer only when the file differs.

**When the engine is updated:** take the new `vk/icd`, apply the patch, rebuild, and bump `?v=` in `unkernel.js`.
