# Games: GZDoom (Freedoom) on the terminal

The command we give for GZDoom, with the settings measured to run best. Turn on Settings > Graphics > Windows, or open the page with `?vk=1&wl=1`: the engine's
Vulkan (`?vk=1`, boot line `[vk] icd: new`) and Wayland windows (`?wl=1`). Since app 536 Vulkan is on without `?vk=1` too
(VK-DEFAULT): then nothing of it is fetched before the first Vulkan program, and the faster ICD comes after that program, so the
first game start runs on the engine's own ICD. `?vk=1` fetches all of it at the start; `?vk=0` turns Vulkan off and is remembered.

## 1. Install (about 100 MB on the data disk, once)

```
apk add -q -X https://dl-cdn.alpinelinux.org/alpine/v3.24/community vulkan-loader gzdoom freedoom
```

## 2. Play

```
wland gzdoom -iwad /usr/share/games/doom/freedoom2.wad -width 640 -height 400 -warp 1 +vid_preferbackend 1 +vid_fps 1 +r_scene_multithreaded 0 +gl_multithread 0 -nosound
```

- `+vid_preferbackend 1`: Vulkan (OpenGL does not open: GL-ZINK).
- `+r_scene_multithreaded 0 +gl_multithread 0` (PERF-CPU2, 21/12): with these on, GZDoom's main thread spins on an
  atomic (`ldar`) waiting for a worker; with 1 vCPU (the default) the worker only runs when the spin's time slice ends.
  Off: the spin is gone, engine samples per frame 17 to 12 (-30%), gzdoom CPU 87 to 78 ms per frame [CI-Chromium].
- `-nosound`: for sound, open the page with `?snd=1` and leave this out. The cost is a fixed amount per second of audio (OpenAL's reverb and output stage, plus the music synth). Installing a game with OpenAL also installs `openal-fast`, the same OpenAL version built for speed (about half the CPU of Alpine's build; `apk del openal-fast` goes back to Alpine's). In CI (GAME-SOUND run 51062650425, three runners, Freedoom MAP01, 640x400, WebGPU on SwiftShader, 1 guest CPU, x86) gzdoom used 7-9% of the guest CPU quiet, 57-62% with sound and this build, 89-94% with Alpine's, which also lost up to 4 s of every 30 s of audio.
- `+vid_fps 1`: the fps counter on screen.

## 3. Measure (paste, then send the last lines)

```
wland env KWVK_STATS=1 gzdoom -iwad /usr/share/games/doom/freedoom2.wad -width 640 -height 400 -nosound -warp 1 +vid_preferbackend 1 +vid_fps 1 +r_scene_multithreaded 0 +gl_multithread 0 2>/tmp/kw.log; grep 'kwvk stats' /tmp/kw.log | tail -3; rm /tmp/kw.log
```

`kwvk stats` lines: per frame, the Vulkan driver's flush (smaller is better) and the page's present time.

VK-DEMO (24/12), on a page opened without `?vk=1` (Vulkan on by default): install, then two 40 s games; the first runs on the
engine's own ICD, the second on the faster one installed after the first. `presents/s` = frames per second (bigger is better).

```
apk add -q -X https://dl-cdn.alpinelinux.org/alpine/v3.24/community vulkan-loader gzdoom freedoom && for i in 1 2; do wland env KWVK_STATS=1 timeout 40 gzdoom -iwad /usr/share/games/doom/freedoom2.wad -width 640 -height 400 -nosound -warp 1 +vid_preferbackend 1 +vid_fps 1 +r_scene_multithreaded 0 +gl_multithread 0 2>/tmp/kw$i.log; done; for i in 1 2; do echo run $i; grep 'kwvk stats' /tmp/kw$i.log | tail -2 | cut -c1-120; done; rm /tmp/kw?.log
```

CI (perf-game, Chromium, WebGPU on SwiftShader, MAP01 corridor; runs 51459585266, 51472750133, 51474383205): Vulkan 0.8 fps
with `?vk=1`, 1.2 fps by default (first game: engine ICD, flush 77-129 ms, 72 MB compared per frame); the frame waits on
SwiftShader (present 625-1255 ms), so CI fps say nothing of the iPhone. OpenGL (`+vid_preferbackend 0`, Mesa llvmpipe on the
CPU) opens no window: gzdoom is `Killed` (out of memory, 1 GB guest). CI WebKit has no WebGPU: no Vulkan number there.

Owner's device (24/12, app 537, the command above, session continued): game 1 184 then 104 presents/s, game 2 140 and 138
presents/s, driver flush 0.21-0.30 ms per frame (21/12: 6 fps). The 60-100 fps target is reached on MAP01 without sound (presents/s = frames handed to the page; the screen may show fewer at 60/120 Hz).

## 4. Remove (100 MB back)

```
apk del gzdoom freedoom
```

History: docs/briefs/GAME-PICK.md (why GZDoom), docs/JIT-COST.md (where the engine's CPU time goes).
