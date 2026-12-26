# mesa-egl: Mesa's libEGL with Zink on the software path (item MESA-KOPPER)

`libEGL.so.1` lets GL and GLES apps run on Mesa Zink present their frames through kopper: Zink's Vulkan WSI path, on
kwvk's swapchain. Without it, Zink gets no frame onto the page in the guest. See `docs/briefs/MESA-KOPPER.md`.

- **Source:** Mesa [26.1.6](https://archive.mesa3d.org/mesa-26.1.6.tar.xz) (sha512 as in Alpine v3.24's
  `main/mesa/APKBUILD`; Alpine ships it as `mesa-egl 26.1.6-r0`), plus `0001-egl-zink-software-path.patch` (about 10
  lines in `src/egl/main/eglapi.c`).
- **What the patch changes:**
  - It acts only when `MESA_LOADER_DRIVER_OVERRIDE=zink` is set and the DRM init fails (the guest has no render node).
  - Then `eglInitialize` tries once more with the software path and Zink kept on. On Wayland that path loads Zink with
    kopper on the first Vulkan device, which is kwvk.
  - If that try fails, the old fallback (llvmpipe) runs. Nothing else changes.
- **Build:** `build.sh`, run in an `alpine:3.24` arm64 container. The workflow `mesa-egl.yml` does that on
  `ubuntu-24.04-arm`.
  - The build has the same feature options as Alpine for everything libEGL sees. So it imports the same versioned
    symbols from Alpine's `libgallium-26.1.6.so`, and works only next to that file.
  - The build checks that against Alpine's real files: the imports, the exports and the NEEDED list.
  - Its output is `libEGL.so.1.gz`. When that file is committed, the workflow checks that a new build gives the same
    bytes.
- **License:** MIT, like Mesa's EGL code (`docs/license.rst` in the Mesa tarball); the patch is MIT too. Guest-only; it is
  never linked with the page, the bridge or the worker.
- **New Alpine Mesa:** when Alpine's `mesa` moves past 26.1.6, `/usr/lib/libgallium-26.1.6.so` is gone. The guest then
  uses its stock libEGL (llvmpipe) as before, until this folder is rebuilt for the new version.

## MIT license (Mesa)

Copyright (C) Mesa contributors. Permission is hereby granted, free of charge, to any person obtaining a copy of this
software and associated documentation files (the "Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the
Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
