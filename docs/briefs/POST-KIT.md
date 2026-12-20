# POST-KIT: script for the first public post (EXE-WEB proof 2)

1. **Goal**: a first public post that anyone can repeat on their own iPhone, claiming only what is proven (owner rule 20/12,
   ROADMAP EXE-WEB "proof ladder": no public post before proof 2; each post claims only the step reached, says what does
   not work, gives the link + command; uncut video with the address bar visible). Principles 1 (same in every browser)
   and 4 (close to macOS: a real window, a real Linux program).
2. **Gate (all must be true before posting)**:
   | Proof | What | State 20/12 |
   |---|---|---|
   | 1 | `vulkaninfo` in the guest names a Vulkan device | done on the owner's iPhone: `kwvk (WebGPU: a.p.p.l.e)`, API 1.2.314 |
   | 2 | unmodified Alpine `vkcube` spinning in iPhone Safari, `sha256sum` equal to the Alpine package, still spinning in airplane mode | CI only (DISP-WL #736, Chromium); **owner's iPhone: to do** |
   | 3 | a known benchmark score | vkmark headless 4305 on the owner's iPhone (offscreen, a small scene) |
   Proof 2 on the owner's iPhone is the only thing missing. Proofs 3+ go in later posts, not this one.
3. **Reference hash** (Alpine 3.24 `main/aarch64/vulkan-tools-1.4.347-r0.apk`, computed by S from the package, 20/12):
   - `vkcube` sha256 `f4ec84c581036d46cd51a7c3931158dad4d3a3019ae7bb6360d2a906f638c17b` (265072 bytes)
   - `vulkaninfo` sha256 `09e4d91d1ece05fd875634d5b57d24e8f61de55619365d44a282d805c4efaf97`
   If Alpine moves `vulkan-tools` to a new release, the hash changes: recompute (command in step 5) and say which version.
4. **The one command (owner, iPhone Safari)** - open `https://hub.inkdos.workers.dev/InkShell/?vk=1&wl=1`, Start, then paste:
   ```
   apk add -q vulkan-loader vulkan-tools && apk info -v vulkan-tools && sha256sum /usr/bin/vkcube && wland vkcube
   ```
   Then: turn on airplane mode while the cube spins, wait 30 s, the cube must still spin; close the window; type
   `vulkaninfo --summary | grep deviceName` (still offline). Video: one take, address bar visible, from opening the page.
5. **How anyone checks the hash without InkShell** (PC with Docker):
   `docker run --rm --platform linux/arm64 alpine:3.24 sh -c 'apk add -q vulkan-tools && apk info -v vulkan-tools && sha256sum /usr/bin/vkcube'`
6. **Post text (draft, English; M and the owner edit)**:
   > Unmodified Alpine Linux `vkcube` (Vulkan) spinning in iPhone Safari, no app, no server GPU.
   > InkShell runs a real Linux kernel compiled to WebAssembly; Vulkan calls go to the page's WebGPU (Vulkan 1.2,
   > `vulkaninfo` says `kwvk (WebGPU: Apple)`). The binary is Alpine's own (`sha256sum` below = the package). Airplane
   > mode after load: it keeps spinning, it runs on the phone.
   > Try it: <link> then paste <command>.
   > **What does not work yet**: no OpenGL apps on the GPU (GL-ZINK measures it), no games yet (GAME-PICK), no Windows
   > `.exe` (the goal, later steps), not a conformance claim (Vulkan CTS not run yet), first load downloads ~N MB,
   > iPad XeOS not tried with `?wl=1`.
   Numbers to fill from the owner's run: first-load MB, time to prompt, vkcube fps if the page shows it.
7. **Where**: one place first (M and owner choose; the README "Try it in one minute" section gets the same link + command).
   No other claims (no "runs Windows games", no "native speed").
8. **Files**: none in the product. M may add a line to README after the post. **Bumps**: none.
9. **Done when**: owner's uncut video exists, sha256 on screen = step 3, airplane mode part shown; M posts.
