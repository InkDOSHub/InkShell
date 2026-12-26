# MESA-KOPPER: Zink presents through kopper on kwvk, with a one-file Mesa patch

**Result (26/12): no-go.** The patch builds and the page delivers it, but kopper still finds no DRI config. Details are
in "Outcome" at the end. Mesa stays stock, and GL apps keep running on llvmpipe.

## Goal
`es2gears_wayland` (and other GL/GLES apps) on Mesa Zink put frames on the page through kopper. kopper is Zink's
Vulkan-WSI path: kwvk's swapchain does the presenting, with no CPU copy. This is the "present" half of GL-ZINK-PRESENT
(PR #950). #950's step 1 found why no frame appears; this item is option 1 of its list.

## Why there is no frame today (Mesa 26.1.6, Alpine v3.24 `mesa-*-26.1.6-r0`; read in the source)
- **drisw never shows a Zink frame.** `drisw_present_texture` calls `flush_frontbuffer`, and Zink returns at once for
  anything that is not a kopper swapchain (#950 step 1).
- **kopper is chosen only when the driver is `zink`** (`dri2_detect_swrast_kopper`, `src/egl/drivers/dri2/egl_dri2.c:556`).
  On Wayland the two ways in are:
  - **The DRM init** (`dri2_initialize_wayland_drm`). It needs a render fd. The guest has none, so it fails ("failed to
    get driver name for fd -1", run 51877843590).
  - **The swrast init** (`dri2_initialize_wayland_swrast`, `platform_wayland.c:3200`). It loads `zink` with kopper when
    `Options.Zink` is set, and it is taken only when `Options.ForceSoftware` is set (`platform_wayland.c:3283`).
- **`eglInitialize`'s fallback never combines the two** (`src/egl/main/eglapi.c:695-711`). When the DRM init fails, it
  first retries with Zink on, but only if Zink wasn't asked for and `GALLIUM_DRIVER` is unset. That retry goes through
  the DRM init again and fails again. Then it sets `Zink = false` and `ForceSoftware = true`, and so falls back to
  llvmpipe. That is the silent fallback #950 saw (run 51879036307).
- **The user can't force the combination.** `ForceSoftware` comes from `LIBGL_ALWAYS_SOFTWARE`. Zink reads the same
  variable in `choose_pdev` (`zink_screen.c:1760`) and then accepts only a CPU-type device. kwvk is IntegratedGpu, so
  this ends in "ZINK: CPU device requested but none found".

## The patch (MIT, Mesa's own licence; about 10 lines in `src/egl/main/eglapi.c`)
In the fallback, before Zink is turned off: if Zink was asked for (`MESA_LOADER_DRIVER_OVERRIDE=zink`) and the DRM init
failed, try once with `ForceSoftware = true` and Zink kept on. The Wayland swrast init then loads Zink with kopper.

Zink still sees no `LIBGL_ALWAYS_SOFTWARE`, so `choose_pdev` takes the first device, which is kwvk. `dev_major` is -1,
so `zink_picks_device` is false. `dri2_setup_device(disp, true)` gives the software EGLDevice. If this try fails, the
old path (llvmpipe) runs as today. Nothing changes without `MESA_LOADER_DRIVER_OVERRIDE=zink`, and nothing changes on a
machine with a DRM device: the DRM init succeeds first there. X11/GLX is not touched; the guest uses Wayland (`wland`).

## Size (smaller is better)
| part | size |
|---|---|
| patch | ~10 lines, one file (`eglapi.c`) |
| shipped file | `libEGL.so.1` only: 330656 B, 126751 B gzip -9 (Alpine's own build, measured) |
| unchanged | `libgallium-26.1.6.so` (Zink, llvmpipe), `mesa-dri-gallium`, `mesa-gbm`: they still come from Alpine through `apk` |

The patched libEGL imports 68 versioned symbols from `libgallium-26.1.6.so` (`dri2_*`, `kopper*`, `loader_dri3_*`,
`_mesa_glapi_*`; `readelf` on Alpine's binary). So it must be built from the same tag with the same feature options as
Alpine (platforms `x11,wayland`, gbm, `glx=dri`, libdrm, expat). It works only next to `libgallium-26.1.6.so`.

## How it reaches the guest
- Path: `vendor/mesa-egl/libEGL.so.1.gz`, with the patch, the build script and the source link next to it (like
  `vendor/kwvk-icd`).
- It is fetched only when Zink is used: it installs to `/usr/lib/inksoc/egl/`, and a small wrapper (or `wland`) sets
  `LD_LIBRARY_PATH=/usr/lib/inksoc/egl MESA_LOADER_DRIVER_OVERRIDE=zink`. So the system's `/usr/lib/libEGL.so.1` (owned
  by apk) is never overwritten, and `overlay.tar` doesn't grow for everyone.
- Version guard: if `/usr/lib/libgallium-26.1.6.so` is missing (Alpine moved Mesa on), the wrapper prints one line and
  runs the stock libEGL (llvmpipe), as today. Each new Alpine Mesa version needs a rebuild: one CI job, pinned to the
  version.

## Licences (GPL placement)
- Mesa's EGL code and the patch are **MIT**, not GPL. They run in the guest only, and are never linked with the page,
  the bridge or the worker. So they may sit in `vendor/` like other guest pieces.
- `THIRD_PARTY_LICENSES` section 2 gets a row: the file, Mesa 26.1.6, the MIT text, links to `mesa-26.1.6.tar.xz` and
  the patch in the repo.
- Nothing GPL is added. kwvk's ICD (GPL-2.0-or-later) is unchanged. Alpine's `libgallium` (with LLVM) is not
  redistributed by us; the user's `apk` fetches it.

## Build and test in CI (two jobs; nothing is run before G's OK)
1. **Build** (`ubuntu-24.04-arm`, free for this public repo and already used by `fullcheck.yml`; `alpine:3.24` arm64
   container, so the build is native, not emulated):
   - Get `mesa-26.1.6.tar.xz` (sha256 pinned) and apply the patch.
   - Run meson with Alpine's APKBUILD options for everything libEGL sees, but `-Dgallium-drivers=zink`, LLVM off and
     no Vulkan drivers, so the build stays short. Build only `libEGL.so.1`.
   - Gate, `=== SUMMARY ===`:
     - every `@libgallium-26.1.6.so` symbol the new libEGL imports is exported by Alpine's real `libgallium-26.1.6.so`;
     - the new libEGL exports the same `egl*` symbol list as Alpine's.
   - Print the size and the sha256.
2. **Run** (gl-zink's driver, `tests/exe-web-measure.mjs` on #950's branch, Chromium + WebKit):
   - The `gearsKopper` row runs with the new libEGL. It must have presents > 0 on the page's vk meter, GL_RENDERER
     containing "zink", and pixels above the tight bar from GL-ZINK-PRESENT (empty-window baseline × 5, same run).
   - Rows that must not change: llvmpipe gears with the stock libEGL, `eglinfo -B -p surfaceless`, vkcube.
   - Print frames per second against llvmpipe (bigger is better).

## Risks
| risk | how we see it | way out |
|---|---|---|
| kopper opens but finds no matching config ("No DRI config supports native format", seen in 51879036307 when Zink had no device) | step 1's first log, `EGL_LOG_LEVEL=debug` | fix kwvk's surface formats (`vkGetPhysicalDeviceSurfaceFormatsKHR`) or the wl_shm format list; no Mesa change |
| Zink's next missing features (`logicOp`, `scalarBlockLayout`, custom border colour, line rasterization; #950 "Open" 2) break real games | Mesa warnings, VKERR | separate kwvk items; gears needs none of them |
| ABI mismatch with Alpine's libgallium | the build job's symbol gate, then a crash in the run job | build with Alpine's full option set (slower), or ship the whole `mesa` set (12 MB apk: too big) |
| Alpine updates Mesa | version guard | rebuild job, one pinned version per Alpine release |
| kopper on Wayland without DRM is not what Mesa's authors test | crashes under resize/close | the WL-KEYS close test, plus a resize in the run job |

Not chosen:
- **An `LD_PRELOAD` shim that hides `LIBGL_ALWAYS_SOFTWARE` from Zink only.** It would need caller detection with
  `dladdr`, which is fragile.
- **A guest DRM render node** (vgem, plus wland dmabuf feedback). That means kernel config and compositor work, a much
  bigger item.
- **Reporting kwvk as a CPU device.** That is rejected in #950.

Upstream: the patch could also go to Mesa, but nothing goes to outside authors without the owner's approval.

## Steps
0. This brief (G's OK needed).
1. Build job, plus one local check: the patched libEGL on Alpine's libgallium in qemu-aarch64, running
   `eglinfo -B -p surfaceless` with `MESA_LOADER_DRIVER_OVERRIDE=zink`. Report the size, the symbol gate and the first
   kopper log.
2. The `gearsKopper` row green in gl-zink, with the numbers above. Then the delivery: the wrapper, the `?v=` of the
   changed files and the chunk tag, and the full 8 at the exact head, because served files change.

## Done when
The gl-zink `gearsKopper` row passes with no KNOWN in Chromium and WebKit: presents > 0, GL_RENDERER "zink" and pixels
above the tight bar. llvmpipe and vkcube rows are unchanged, and fps are printed next to llvmpipe. Making Zink the
default is not part of this item (it needs numbers and the owner's go).

## Outcome (26/12): no-go

- **The build works.** Mesa 26.1.6 + the patch builds in an `alpine:3.24` arm64 container (job `mesa-egl.yml` on
  branch `claude/mesa-kopper-1798300000`, run 51939628070).
  - It imports the same 68 versioned symbols from libgallium as Alpine's libEGL, with the same 48 exports and the same
    NEEDED list.
  - It initializes a surfaceless display next to Alpine's libgallium.
  - Size: 330504 B (Alpine's own is 330656 B), 115559 B gzipped.
  - A rebuild gives the same bytes (run 51940366758).
- **The delivery works.** The page wrote the file to `/usr/lib/inksoc/egl/libEGL.so.1` (`[vk] zink egl: new`).
- **Kopper still fails.** Seen in the gl-zink run 51941027572, branch `claude/mesa-kopper-zink-1798302000` (stacked
  on #950), on a new row `gearsKopperEgl`: `wland env LD_LIBRARY_PATH=/usr/lib/inksoc/egl
  MESA_LOADER_DRIVER_OVERRIDE=zink EGL_LOG_LEVEL=debug es2gears_wayland`.
  - The EGL log ends on the same wall as the stock libEGL in #950's WLPATH probe:
    - `No DRI config supports native format PIPE_FORMAT_*` for all 17 formats;
    - `DRI2: failed to validate config` (270 lines);
    - `conflicting surface type and native visual/texture binding`;
    - `EGL user error 0x300d (EGL_BAD_SURFACE) in eglSwapBuffers`.
  - Then the window draws with llvmpipe: 11625 px changed in 1 s, 22 fps against llvmpipe's 24 fps in the same run
    (bigger is better), and no vk meter, so no presents on Vulkan.
- **Why:** the missing piece is not EGL's choice of path. Zink's screen offers no config that matches a Wayland native
  format when kopper runs on kwvk. That sits in Zink's format support on kwvk (the Vulkan side), which this item
  excludes ("if No DRI config comes back, stop; don't widen into kwvk").
- **Test gap for later:** es2gears_wayland does not print `GL_RENDERER`. A Zink row needs another source for it, for
  example `eglinfo` or `es2_info` under the same environment.
- The patch, `build.sh` and the job stay on branch `claude/mesa-kopper-1798300000` if the Vulkan side is ever done.
