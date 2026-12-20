# InkShell roadmap

CONTROLE: seguir (gerente: sessão Claude 01Sq8Xj1, 2026-12-16)
BETA: 1.0 beta 1 is out. LAUNCH (owner 18/12): work now aims at the 1.0 launch, not the beta freeze: fixes plus function gains, measured first.

## Launch principles (owner 18/12)
Every item is weighed against these, in this order. Every hypothesis is checked against the manager's records (this file,
`docs/history/`, `git log` of main, `docs/LIMITS.md`, `docs/COMPARE.md`) and real numbers before any change, even when it costs
more credit; an earlier owner decision is not undone without new data (example: SH-CHOICE, dash kept after PR #674).
1. **Same behaviour in every browser** (Safari, XeOS, Chrome...): a difference only where the browser forces it, and then the
   terminal says so (yellow line). Done so far: disk mirror without a service worker (DOOR-CACHE), dash in XeOS (XEOS-DASH).
2. **Short learning curve**: commands, options and output as on standard Linux (Alpine, GNU tools) and the macOS Terminal
   (`open`, `pbcopy`/`pbpaste`, `man`, `ssh`...).
3. **Function gain**: tools that iOS has no app for, or only paid ones (see the comparison of 18/12 in the manager chat).
4. **Close to macOS**: in Safari through functions and tools; in XeOS (desktop mode on an external display: windows, mouse and
   physical keyboard with shortcuts, iCloud files, dock) also through the look and the desktop habits. XeOS limits that no web
   page can change (developer, r/iosapps 11/2026): no native iOS apps inside, no other cameras, nothing runs with the phone locked,
   iPhone mouse input coarser than on the iPad; and no service worker (WKWebView app-bound domains).

**Goal (owner 19/12)**: close to 1:1 with the Linux and macOS terminals, a very capable terminal at close to native speed with
advanced tools, and the functions of a standard OS without problems. Measured, bigger is better: COMPAT-SCORE (`tests/compat/compat.sh`:
Linux, macOS and OS sections) and realbench time against native on the same device (smaller is better). Where the browser makes
1:1 impossible (no ICMP, nothing runs with the page hidden on iOS, no inbound connections), the terminal says so and LIMITS lists it.

Short on purpose (owner 14/12: simplify). Every finished item, all old queues, points and measurements up to 14/12:
`docs/history/ROADMAP-until-2026-12-14.md`. What was merged and why: `git log` of `main` (squash titles).

## Open or watching

| Item | What | State |
|---|---|---|
| DASH-SUBST | a big pipeline inside `$( )` under the WebAssembly dash is sometimes 2x slower on iPad Safari (2210 vs 1210 ms / 200 MB); not reproduced in CI (`dash-subst.yml`) | watch |
| IPAD-BIGFILE | 200 MB file steps on the iPad 2-4x slower than the iPhone (MB/s, bigger is better: iPhone write ~1000 / sha ~250 / pipe ~240; iPad Safari 580 / 167 / 89); bridge itself fine | watch (same cause as DASH-SUBST) |
| ALTGR | user request: AltGr characters on a German iPad keyboard (`docs/FEEDBACK.md`) | simulated 18/12 (Chromium, Mac user agent, keydown with Option + the layout's character, as Safari sends it): `@{}[]|~\` all 8 reached the shell (`read -r`); real German iPad still unconfirmed, no change needed so far |
| XEOS-SW | XeOS (WKWebView) runs service workers only for app-bound domains, so the page never gets one: no offline start (dash `/bin/sh` since XEOS-DASH). Worked around: files come from a disk mirror (DOOR-CACHE #667, second start 0 requests; Hub heavy tools via `inknosw` cookie), session save only in Safari (#665), mounted folders remembered (#666); yellow note in the terminal | owner checks on the iPad |
| COMPAT-FIX | part 1 done (#693): md5, shasum, sw_vers, ditto, brew -> apk, softwareupdate, mdfind; `sed -i ''`, `stat -f`, `date -v`, `top -l` in the interactive shell. Left: `tar czf`/`stat` after 14 packages (APK-AFTER14), node first-use timeout (NODE-WEBKIT: done, compat.sh timeout) | done |
| DASH-BG | done (#700): dash 66 (`cmd &` of one external command started directly, `$!` = its pid, `killall` finds it; aliases in sub-shells) + SNAP-PARTIAL: a session save cut short by a closing page (snap.bin without snap.json) stayed on the device for good; a boot now removes it. CI WebKit out of the box Linux 41/56, macOS 21/36 | done |
| OS-TZ + OS-SERVICES | done (#702): the console shell gets the profile on a first boot (it started before setup copied it: TZ, colors, aliases and the macOS forms were missing); `/etc/localtime` follows the browser for every program; `apk add openrc` gives `rc-service`/`rc-update` (busybox-openrc, rc_sys lxc) and default services start at boot. os-base 8/8 WebKit + Chromium | done |
| BOOT-LEAVE | done (#703): a reload during a start (the service worker's one-time reload) counted as a failed start and dropped the memory setting to 320 MB / 1 core (owner's iPhone 19/12) | done |
| FD-REUSE | done (#704): WebAssembly descriptor numbers counted up for ever; after ~500 pipes in one dash script they met the host channels (1000+): "Pipe call failed" or a hang. Lowest free number now. compat --install 2700 s hang -> 230 s; CI after apk 102/122 (84%); owner's iPhone out of the box 96/122 (79%), realbench 7450 ms 10/10 | done |
| PY-WASI | the catalog's WebAssembly python3 has no threads (`can't start new thread`) and no `AF_UNIX`; `apk add --native python3` has both (checked 19/12). Options: a WASI threads build, AF_UNIX through the bridge, or a switch to native when needed | part done (PY-AUTO); deeper options open |
| PY-AUTO | done (#706): `python3`/`python` pick the build: the WebAssembly one (fast start, about 4x faster loops) unless the code uses threads, asyncio, AF_UNIX, fork, signal.alarm, ctypes or a module the WebAssembly build lacks (mmap, fcntl, termios, resource, grp, pwd, pty, tty, curses, ssl, syslog), then native when installed. os-base python 4/4 | done |
| APK-AFTER14 | done (#707): the FAILs after 14 packages were test leftovers (same folder between passes) and python checks that needed the native build. CI WebKit after apk 107/122 (88%), OS 30/30 | done |
| PREINSTALL | done (#709): git, python3, jq, sqlite, bash, nano, make, file, xz, zip ready out of the box as mirror stubs (40 KB on disk, real module fetched on first use), installed at the first quiet moment (15 s idle), never during a user apk. CI WebKit out of the box 97/122 (80%) before, after apk 115/122 (94%); page-unkernel apk add jq 273 ms | done |
| PREINSTALL-SOONER + MAC-CMDS3 | done (#713, #715): pre-install after 4 s quiet (prompt -> first stub 17 s -> 5 s); osascript (AppleScript basics, -l JavaScript), screencapture (PNG of the terminal drawn by the page), qlmanage -p, diskutil, networksetup. Owner's iPhone 20/12 (app.js 414): COMPAT Linux 54/56, macOS 35/36, OS 28/30, total 117/122 (96%), fail 0; missing rsync, htop, zsh (installed on first use when typed) and python threads/unix socket (native python on first use) | done |
| SPEED-20/12 | owner's iPhone 17 Pro Max, smaller is better: realbench 5120-5670 ms 10/10 (19/12: 7450); bench "faster" 1327-1369 ms (8/12: 1277), dash Shell row 23-25 ms warm; BENCH-IOS 29% of native (7/12: 17%), see LIMITS. Next speed steps (owner asked, not started): busybox commands still used most -> WebAssembly builds; sha256 through WebCrypto; bigger disk write chunks | open |
| RELAY-LIMITS | done (#727, deployed 20/12 via API with the owner's Cloudflare token saved as a network secret): relay 64 streams / 300 CONNECTs per minute per session (was 16 / 60); Claude Code in the terminal got ECONNRESET. Owner XeOS v419: 24 parallel curls before = 24x exit 56 (window spent), after = 24x HTTP 404 (OK) | done |
| DATA-ROOM2 | done (#726): /data room keeps 5% when the swap plan already kept 20% (owner XeOS quota 9830 MB: 491 MB free -> ~1470 MB expected; owner check pending) | done |
| QUIET-NOTICES | done (this PR, owner 20/12: notices must not get in the way): saved-session dialog -> slim top strip that continues by itself after 5 s (Start fresh / Continue, N / Enter); export banner -> amber dot on the Machine menu and Export + one menu line (Export / Remind me later). Local Chromium iPhone check: strip gone after 5 s, dot shown. app v418, monitor v12 | done |
| READ-COPY | done: one copy fewer per bridge reply; Node read 1.4x, WebKit 143 -> 149 MB/s (noise: the WebKit read limit is elsewhere) | done |
| WRITE-GATHER | done (this PR): measured first (read-fast, CI WebKit 100 MB): a WebAssembly program's writes were the slow side (uutils cat 64 KiB writes: 4-16x more bridge calls). wasi.js gathers file and pipe writes up to 1 MiB (was 256/64 KiB). Bigger is better: WASM cat to a pipe 24 -> 49 MB/s (2.0x), to a file 39 -> 48 MB/s (1.2x), WASM cat \| WASM sha256sum 36 MB/s; output byte-identical; 25 CI runs green. Owner's iPhone 17 Pro Max v416, 100 MB in RAM (/run/memtest): WASM cat | busybox dd 419 -> 219 ms (239 -> 457 MB/s, 1.9x), WASM cat > file 309 -> 230 ms (324 -> 435 MB/s, 1.3x) | done |
| BENCH-DASH | done (#720): bench looked for /usr/local/bin/dash (gone since STALE-DASH), re-added a dash stub every run and timed its first load (1390 ms on a fresh page); now /usr/bin/dash + a warm-up run per faster program. Merge when CI is green | PR open |
| FRESH-CUT | owner's iPhone 20/12: on a freshly opened page ("starting fresh" after a saved session, battery 22%, no charger) `bench` stopped after its first row and `realbench` after its first line, back to the prompt, no message, twice; in a page already open both ran fully. Not reproduced in local Chromium (fresh disk). Data asked: `bench; echo SAIDA=$?` on a fresh page (129 = HUP, 137 = KILL, 143 = TERM). Suspects to check first: the 4 s quiet pre-install / 15 s refresh (#713) running beside the command, the console shell restart (RESH), memory pressure | open |
| R1-RELAY-TEST | `r1-relay.yml` is red: its R2/R4 checks depend on live third-party relays and Turnstile; runs only when `relay/**` changes | fix the test when the relay is next touched |

### Memory room (ROOMTEST / ROOM-LAB, 16/12)
`roomtest` = memory the tab can still take before Safari closes it (bigger is better); the page's own use = tab limit - room.
- The old probe grew ONE WebAssembly memory: it gave half the room some runs (iPhone 768 vs 1792-1920 MB; iPad 1408 vs 2944 MB),
  on a blank page too. Separate 128 MB blocks: iPad 2944 MB 8/8 (blank and InkShell alike). `roomtest` now uses blocks (#653).
- So the "python3 costs ~900 MB" reading was the probe, not InkShell: the InkShell page idle with Linux = blank page within one
  128 MB step (iPad blocks 2944 vs 2944; iPhone grow 1792 vs 1920).
- python3 (WebAssembly) growing its own memory 128 MB at a time reached the full room 3/3 (iPad 2944 MB): programs do not hit the
  half-room copy. No engine change.
- Hub apps at open (18/12, desktop Chromium, live site, after GC): JS heap 0.5-1.1 MB and 70-610 DOM nodes for every app; only the
  code editor (VS Code web) is big, 38 MB heap and ~3.9 MB downloaded (62 requests), which is VS Code itself. Nothing to trim.
- Tools kept: `roomtest`, `roomtest --lab` / `--lab2` / `--lab3` (hands-free, results on roomlab.html), `roomtest --auto`.

## Ideas for the launch (measure first; principle in brackets)

| Item | Idea |
|---|---|
| EXE-WEB | owner goal 20/12: run Windows .exe (games) in the browser, using the terminal or what it taught. Winlator's way (Box64 JIT to native ARM + DXVK/Turnip Vulkan) cannot work in a page (no native JIT, no Vulkan). Path to measure first: Boxedwine (Wine + x86 emulation in WebAssembly, WebGL; GPL: catalog/Hub app only, source published); x86 was dropped by X86-OUT, so it reopens only with new numbers. Phase 1 = one light old program on the owner's iPad (XeOS) and iPhone: start time, fps, memory. **Path chosen by the owner (20/12): SteamOS-like Vulkan** (keep DXVK (zlib) / VKD3D-Proton (LGPL) / Mesa Venus (MIT) unchanged in the guest; the new piece is a Vulkan-on-WebGPU renderer in the page behind a Venus-style command stream over the SAB channel; consistency measured with the Khronos Vulkan CTS; DX9-11 first, DX12 waits for WebGPU bindless; precedent: MoltenVK = Vulkan on Metal). Goal: something impressive on the iPhone. Steps: F0 measure the device (`bench/gpu.html`), 1 graphics window in the guest + a 2D game, 2 OpenGL/Vulkan to the page + a 3D game, 3 DXVK on it, 4 x86 translated at install (reopens X86-OUT only with new numbers). Language for the new page-side piece: Rust on wgpu + Naga (MIT/Apache, owner OK 20/12). **Proof ladder (owner rule 20/12: extraordinary claims need proofs anyone can repeat on their own device; no public post before proof 2; each post claims only the step reached, says what does not work, and gives the link + command)**: 1 `vulkaninfo` in the guest shows a Vulkan device; 2 unmodified Alpine `vkcube` spinning in iPhone Safari, `sha256sum` equal to the Alpine package, still running in airplane mode after load (local, not streaming); 3 a known benchmark score (vkmark or glmark2) next to other devices; 4 Khronos Vulkan CTS pass rate; 5 a free 3D game (e.g. SuperTuxKart) with an fps counter; 6 a public D3D11 sample through DXVK. Uncut video with the address bar visible |
| VK-ON | EXE-WEB proof 1 (owner 20/12: "pode trazer e ligar com ?vk=1"): the engine already carries Vulkan on WebGPU (guest ICD `libvulkan_kw.so` -> vsock -> the page's WebGPU, SPIR-V -> WGSL by `kwvk-naga.wasm`, Vulkan 1.2, upstream says vkcube/vkmark run); InkShell had it off. `?vk=1` passes `vk: true`; `kwvk-naga.wasm` vendored (tools/vendor-unkernel.sh). Measured locally [Chromium SwiftShader, headed]: `vulkaninfo` deviceName = kwvk (WebGPU), apiVersion 1.2.314; vkmark headless score 785 (software GPU, not a device number) | graphics | **done (#734, vk-on.yml green). Owner's iPhone, Safari, ?vk=1 (20/12): `vulkaninfo` deviceName = kwvk (WebGPU: a.p.p.l.e), apiVersion 1.2.314 (proof 1); vkmark headless cube 4448 FPS, score 4305 (proof 3, offscreen: no window, a small scene, not a game number; 5.5x the CI SwiftShader 785)**. Next: the owner's iPhone `vulkaninfo` + vkmark (proofs 1 and 3), then a window for vkcube (proof 2) |
| DISP-WL | EXE-WEB proof 2 (owner 20/12: the vkmark run showed nothing on screen): `?wl=1` shows the guest's Wayland apps as windows over the terminal. The engine's Alpine image has the kw layer's `wland` script and `kw-wayland.sh` but not wland's relay: the page writes `vendor/wland/wlandr-linux-arm64.gz` to `/usr/lib/kw/wlandr` and starts it (`wland --boot`; it dials the page on vsock 1023 only when an app connects); `wl.js` (own, MIT, after the unkernel web app's wayland.ts) loads wland's compositor (`vendor/wland`, MPL-2.0 AND MIT, only then) into a layer over the terminal with Terminal / Windows (N) buttons; buffers through kwshm (`shm: true`), Vulkan windows by external images (`vm.vk.externalImage`, no readback). Measured locally [Chromium SwiftShader, headed]: `wland vkcube` window with the spinning LunarG cube, 25 commits = 25 Vulkan external images in the check window | graphics | done when disp-wl.yml is green; then the owner's iPhone: `wland vkcube` in airplane mode (proof 2) |
| SHORT-PROGS | many short programs in a row are 2-9x a-Shell (owner: probably not worth it) |
| BOOT-CACHE | after a start that does not reach the prompt, fetch the engine files again (PR #553, closed) |
| SEC6 | terminal on its own origin (storage separate from the other Hub apps); measure data migration first |
| AS3b / AS5 / AS6a | more a-Shell programs (bat, pandoc...); yq (AS3b), fq (AS3c), sg + betterleaks (AS3d) done (sg -U cannot write files in the a-Shell build: a rebuild would fix it); shellcheck skipped (GPL-3.0, no build source published) [3] |
| DISK-RESTORE | done 18/12: Import of an Export .tar unpacks it back in one step (files already there kept) [3] |

## Not doing

SH-CHOICE (18/12, owner's devices): /bin/sh stays dash in every browser. realbench (many short programs), ms, smaller is better: BusyBox 5000 / dash 6100-6260 (iPad XeOS), BusyBox 5120 / dash 6340-6550 (iPhone Safari); 100k pure shell loop on the iPhone: BusyBox 2.58 s / dash 0.07 s (37x). Dash costs ~20% on program-heavy scripts and saves seconds on loops; BusyBox-by-default (PR #674) closed.


SWAP-RESERVE (#646, 16/12): `min_free_kbytes` 32768 / `watermark_scale_factor` 300 measured and kept (16384/100 and 8192/10 leave 27-39 MB more RAM but read swap back ~20% slower); zstd: not doing (owner 16/12: the kernel has only lz4; zstd packs more but compresses 3-5x slower on 1 CPU, the speed loss is not worth it). S3-640-CAP: the 15/12 code also peaks ~1505 MB at 640 MB in today's CI runners (runner drift, not our code); 640 cap 1600 MB.
DATA-WRITES (16/12, branch `claude/data-writes`, [CI-WebKit] x2 each): /data journal commit 1 s (engine default) vs 5 / 15 s: same MB and time for a 100 MB file, a 365-file copy and rm; a 20 s trickle of 100 lines writes 348-364 KB (1 s) vs 208 (5 s) vs 184-192 (15 s), i.e. ~27 MB per hour of non-stop small writes: kept 1 s (loses at most 1 s on a tab kill). FILE-RA: not measurable in CI (100 MB read back in 0.02-0.03 s at 128/512/1024 KB: the CI disk sits in host memory); no device test (owner has no big files in /data; Hub video and /mnt read 1 MB slices without this disk): dropped.

PREWARM (owner 14/12), HASH-FAST and RUBY-FAST (no gain), MNT-FIX (big `/mnt` files: known limit in `docs/LIMITS.md`), CORES-AUTO (no CPU hotplug), x86 path (removed by X86-OUT).
