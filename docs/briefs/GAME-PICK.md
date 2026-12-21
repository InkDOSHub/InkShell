# GAME-PICK: which free 3D games of Alpine aarch64 open in a window (EXE-WEB proof 5)

1. **Goal**: pick the game for proof 5 ("a free 3D game with an fps counter") by real numbers. Principle 3.
2. **Measure** (done by S): `tests/exe-web-measure.mjs` `MODE=game GAME=gzdoom|luanti|stk`, workflow `exe-web-measure.yml`
   (`game:NAME` in `tests/exe-web/run.txt`). `?vk=1&wl=1`, `wland env SDL_VIDEODRIVER=wayland ...`, frames = Wayland
   commits/s counted by wl.js over 30 s, memory = guest VmRSS. The guest lists only Alpine `main`: games come from
   `community` (`-X .../v3.24/community`). [CI-Chromium, SwiftShader = software GPU: fps are not device numbers]
   | Game | Packages (installed) | Install in CI | Window | frames/s CI | RSS |
   |---|---|---|---|---|---|
   | **gzdoom + Freedoom, Vulkan** (`+vid_preferbackend 1`) | 24 + 76 MiB | 6.4 min | **yes, 26-29 s** | 0.9-1.2 | 388 MB |
   | gzdoom, OpenGL | same | - | no: Zink blocked (GL-ZINK), segfault | - | - |
   | Luanti + VoxeLibre (GL) | 17 + 72 MiB | 5.7 min | no: `Could not initialize EGL` (GL-ZINK) | - | - |
   | SuperTuxKart (GL) | 9 + 761 MiB | 1 min | no: same | - | - |
   | Xonotic | 1.1 GB data | not tried | - | - | - |
   SDL needs `wayland-libs-egl wayland-libs-cursor libxkbcommon libdecor` for its Wayland backend (else "wayland not available").
3. **Pick (S)**: **gzdoom + Freedoom on Vulkan** for proof 5 now: the only one that opens; 100 MB; free (GPL / BSD
   data); built-in fps counter (`vid_fps 1`). SuperTuxKart after GL-ZINK (the better-known name, 770 MB is heavy on the iPhone).
3b. **Owner's iPhone 20/12 (Safari, `?vk=1&wl=1`, community added by hand, relay cleaned by hand)**: download 168.6 MB
   in 21 s, install 3.9 s; window 1024x576, `kwvk (WebGPU: a.p.p.l.e)`; then `vkCreateGraphicsPipelines: Failed to compile
   the shader source, generated metal` (pipeline 82, `VK_ERROR_INVALID_SHADER_NV`) -> segfault. A **Safari-only** shader
   failure (CI Chromium compiles it); Playwright WebKit on Linux has no WebGPU, so only the owner's devices show it.
   Blocker for proof 5: M's kwvk fix (dump the failing WGSL first).
4. **Owner command (iPhone, after the DISP-WL relay fix)** - page `?vk=1&wl=1`, then:
   `apk add -q -X https://dl-cdn.alpinelinux.org/alpine/v3.24/community gzdoom freedoom && wland env SDL_VIDEODRIVER=wayland gzdoom -iwad /usr/share/games/doom/freedoom1.wad +vid_preferbackend 1 +vid_fps 1`
   (wad path confirmed: `/usr/share/games/doom/freedoom1.wad`.) Report: fps shown in the corner, seconds to the title screen.
   Then `apk del gzdoom freedoom` (100 MB back). The current command, with the measured settings: `docs/GAMES.md`.
5. **Files**: none for the measure. Product follow-ups (M): input in Wayland windows (keys/touch for a game),
   `community` in `/etc/apk/repositories` (owner decision).
6. **Done when** (proof 5): the owner's iPhone video with gzdoom's fps counter on screen.
7. **Bumps**: none.
