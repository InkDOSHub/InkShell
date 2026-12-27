# PROTON-AUDIT: what InkShell lacks to run Proton

Owner question (27/12/2026): *what does InkShell lack to run Proton with stability, speed and Apple GPU access?*
This audit is docs only. It doesn't change the roadmap, the architecture or the served page, and the owner decides
what comes next.

## Product, as the owner set it

- `proton` in the terminal opens a library window. From there you install programs and games, see them in a list,
  and tap one to play. The library is also reachable from the terminal's menu.
- Proton does the Windows compatibility: Valve's Wine, DXVK, VKD3D-Proton and game fixes. InkShell is only the machine
  Proton runs on: CPU, memory, processes, files, network, audio, input and GPU.
- There's no second Windows layer and no product of our own for Windows compatibility.

## Labels used here

| Label | Meaning |
|---|---|
| [native] | Real x86-64 Linux, in the session container (Alpine v3.23 chroot). |
| [run-node] | x86jit in Node (`x86jit/run-node.mjs`), in the same container. This is the test bench, **not** the page. |
| [code] | Read from our source or upstream source; nothing was run. |
| to measure | Not measured yet. |

None of these numbers come from Safari, an iPhone or an iPad.

## 1. First measurement: upstream Wine under x86run

Wine 10.19-r0 from Alpine v3.23 community, x86_64 (Alpine's own build, not Proton), unchanged.
The command was `wine64 cmd /c echo hello` with a new `WINEPREFIX` and `WINEDEBUG=-all`.

| Run | Where | Result | Detail |
|---|---|---|---|
| P1 | [native] | **OK** (`hello-native`) | first run 10.8 s (creates the prefix), second ~3 s |
| P1 | [run-node], main as is | **stop 1** after 47,850 instructions: `wine: cannot get path to ntdll.so` | x86jit's `readlink` (89/267) answers the program's own path for **any** path, so musl's `realpath` can't resolve `/usr/bin/wine64` or `/proc/self/exe` |
| P1 | [run-node], local probe patch: real `readlink`, not committed | **stop 2**: `wine: could not exec the wine loader` | run-node has no `execve`. The page's x86run has spawn/exec (X86-M4b), but that path was not run here |
| P1 | [run-node], probe patch + `WINELOADERNOEXEC=1` | **stop 3**: wasm trap `unreachable` | Wine looks for the top of the address space with `mmap(MAP_FIXED_NOREPLACE)` at 2^63 … 2^32: every one gives ENOMEM. Its low reserve from 0x10000 (asking 0x67ff0000 bytes, then halving) succeeds only at 0xcff0000 bytes (~207 MB). Then the trap. The trap's exact cause isn't isolated yet; it may be an access past the 256 MB window (see memory below) |

What Wine needs, measured natively [native] for the same `cmd /c echo`:

| Measure | First run (new prefix) | Second run |
|---|---|---|
| Processes at once | 9 (wineserver, wine, wineboot, services, svchost, winedevice, plugplay, explorer, rundll32) | 10 |
| Threads at once (all processes) | 41 | 47 |
| RAM (RSS, sum of all processes) | 120 MB | 116 MB |
| Time | 10.8 s | ~3 s |
| Prefix on disk | 424 MB (written once) | — |

This is plain Wine, not Proton. Proton adds DXVK, VKD3D-Proton and its own builds on top, so it needs at least this much.

## 1b. The same test in the page (CI Chromium)

`tests/proton-p1.mjs` (workflow `proton-p1.yml`, run 52124933759) boots InkShell in CI Chromium with `?mem=3072`. It installs
the guest Alpine release's x86-64 `wine` (that day v3.24 and **wine 11.0-r0**, not the 10.19 above) into `/data/x86`, then runs
`wine64 cmd /c echo hello-p1` three ways. This is one run, so the times are a ballpark.

| Way | Result | Time | Most `wine` lines in `ps` at once |
|---|---|---|---|
| qemu-x86_64 through binfmt (the page's default x86 path) | **OK** (`hello-p1`) | 347 s | 21 |
| qemu-x86_64 -L sysroot | **OK** (`hello-p1`) | 351 s | 20 |
| x86run (x86jit) | stop: `could not load ntdll.so ... /usr/lib/inksoc/../lib/wine/...` | 0 s | — |

- Native is ~10 s for the same first run (new prefix), so the page's qemu path is ~35x slower here: one run, [native] container vs [CI-Chromium].
- x86run's stop: inside the page, `readlink /proc/self/exe` answers the guest stub's path (`/usr/lib/inksoc/inkwasi`) for musl programs. Wine looks for `ntdll.so` next to its own path, so it looks beside the stub. LIMITS already notes that x86run answers that path only for programs that run through gcompat.
- To get there, the test works around 3 things in the page. These are findings, not product changes:
  - The guest's `LD_PRELOAD` (`/usr/lib/inksoc/libkwfast.so`, aarch64) reaches the x86 loader and kills it ("unsupported relocation type 1026"). The test drops it for the x86 run.
  - `/etc/kw-qemu` keeps its own x86 sysroot (`/usr/gnemul/qemu-x86_64`). The test points that at the wine sysroot.
  - The guest lists only `main`; wine comes from `community`.
- Install: 711 MB on `/data` in 44 s. One try of three failed with "I/O error" while extracting, and the next try passed (runs 52124250739 and 52124933759 saw the same error). Cause not found yet: a cut download or a `/data` write.
- Prefix size in the page: not measured (the row printed 0, a test bug).

## 2. Area by area

| Area | Have | Missing | Risk | Proof |
|---|---|---|---|---|
| **CPU (x86-64)** | x86jit: 6693/6693 single-instruction tests equal native (Node); SSE, x87 | Instructions Wine/Proton use that aren't covered: to measure (P1 stopped before much code ran) | 32-bit: many games and launchers run 32-bit Windows code. Wine 10's new WoW64 mode runs it inside a 64-bit process, but it is still 32-bit x86 code, so x86jit needs a 32-bit mode (owner: later) | P1, then P2 |
| **Speed** | 7-Zip `b`: 9.6% of native on iPad, 19.5% in CI; 5-7x faster than qemu | 50% of native first (owner goal), 1:1 later | Wine starts ~10 processes; at ~10% of native, the 3-10 s native start becomes roughly 30-100 s (estimate from the ratio, not measured) | P1 time, in the page |
| **Memory and addresses** | Flat 256 MB guest window per program (`WIN_SIZE`, guest 0x10000 to 0x10010000) [code] | Wine reserves large fixed ranges: 0x10000 to 0x68000000 at start, then PE images (often at 0x140000000) and high areas across the 47-bit space | **The biggest CPU-side gap.** A sparse 47-bit address space in a wasm memory is an architecture change (owner decision). Safari's tab limit sets the ceiling: iPhone 1984 MB, iPad 3008 MB | P1 stop 3 |
| **Processes** | posix_spawn, vfork, exec in the page (X86-M4b); fork snapshot (run-node) | Measured wine run: 9-10 processes at once | Each x86 process is its own Worker and window: memory times 10 | P1 in the page |
| **Threads and sync** | pthreads as green threads on one host thread; futex [code] | 41-47 threads, all on one core | Wine suspends threads with signals sent from wineserver; x86jit signals are synchronous only. Wine's waits run through wineserver or fast in-process sync | P2 |
| **Syscalls** | file, pipe, terminal, cwd, statfs, mmap and others (`x86jit/os/syscalls.mjs`) | `readlink` correct for every path (stop 1); `userfaultfd` gives ENOSYS (harmless); the full list Wine calls: to measure | Unknown calls return ENOSYS; Wine may need more | P1, P2 |
| **Files** | the page's files through the stub; `/data` on the device's disk | A Wine prefix is 424 MB before any game | Disk rule: write the prefix once and keep it in `/data`, never rebuild it per start | P2 |
| **Network and IPC** | Guest network through the relay (arm64 programs) | x86 has **no socket syscalls** (41, 42… unknown; steamcmd stops there). wineserver talks to every Wine process over unix sockets with fd passing (SCM_RIGHTS) and shared memory | Without unix sockets Wine can't start beyond one process | P2 |
| **Audio and input** | Wayland windows (`wland`, closed front), keyboard and touch in the terminal | Wine drivers: winewayland or X11; audio through ALSA or PulseAudio — what x86 code can reach: to measure | Graphics, video and audio fronts are closed by the owner; any work there needs a new decision | P3, P5 |
| **Graphics** | kwvk: Vulkan 1.2 over WebGPU; vkcube and GZDoom (arm64) run on the iPad; Mesa Zink (OpenGL) over kwvk (#986, #997) | See section 3 | **The biggest GPU-side gap** | P3, P4 |
| **Proton's own packaging** | arm64 glibc beside musl (steamsetup) | Proton is built for glibc and normally runs inside the Steam Linux Runtime container (pressure-vessel, bubblewrap namespaces) | The container won't run here; Proton's files would have to run without it, with an x86-64 glibc | P1 with Proton's own build |

## 3. Graphics: DXVK and VKD3D-Proton vs kwvk / WebGPU

DXVK (master, read 27/12/2026, `src/dxvk/dxvk_device_info.cpp`) wants **Vulkan 1.3** and marks **51** device features
as required. kwvk (`vendor/kwvk-icd/src/icd.c`) reports **Vulkan 1.2**. A code search finds **20 of the 51** turned on,
some only when the browser's WebGPU has them [code; to confirm with `vulkaninfo` on the iPad].

| | Features |
|---|---|
| Required and present in kwvk (20) | depthBiasClamp, depthClamp, dualSrcBlend, fragmentStoresAndAtomics, fullDrawIndexUint32, imageCubeArray, independentBlend, multiDrawIndirect, sampleRateShading, samplerAnisotropy, shaderClipDistance, shaderSampledImageArrayDynamicIndexing, textureCompressionBC, shaderDrawParameters, storageBuffer16BitAccess, storageBuffer8BitAccess, hostQueryReset, timelineSemaphore, dynamicRendering, nullDescriptor |
| Required and missing (31), e.g. | **geometryShader**, **shaderCullDistance**, **shaderInt64**, shaderInt16, **robustBufferAccess2**, **bufferDeviceAddress**, **descriptorIndexing** and runtimeDescriptorArray, vulkanMemoryModel, scalarBlockLayout, synchronization2, maintenance4/5/6, fillModeNonSolid, multiViewport, occlusionQueryPrecise, shaderDemoteToHelperInvocation, depthClipEnable |

What WebGPU itself lacks (spec level, not our code): geometry shaders, tessellation, transform feedback, 64-bit
integers in shaders, bindless resources and buffer device addresses. These can't be switched on in kwvk; each would be
emulated (for example a geometry shader as a compute pass), and that is large work and slower.

| Path | What it needs | Verdict today |
|---|---|---|
| DXVK (D3D9/10/11 → Vulkan) | the 51 features + Vulkan 1.3 | **Not viable as is.** The missing features are mostly ones WebGPU doesn't have |
| VKD3D-Proton (D3D12 → Vulkan) | more than DXVK: heavy bindless use, descriptor heaps, bufferDeviceAddress | **Not viable.** |
| WineD3D (D3D → OpenGL) → Zink → kwvk | OpenGL 3.2+ (4.x for D3D10/11) from Zink on kwvk | **To measure.** It doesn't need DXVK; Zink already draws on kwvk. Slower, and Proton supports it as a fallback (`PROTON_USE_WINED3D=1`). The GL version Zink offers on kwvk is not recorded: to measure (`eglinfo` in the existing gl-zink workflow) |
| x86 graphics libraries | x86 code calls x86-64 builds of Mesa/Vulkan loader | Every GL/Vulkan call would run through x86jit too; forwarding them to the arm64 libraries (Box64's idea) is study only |

## 4. Proof ladder

| Step | What | State |
|---|---|---|
| P1 | `wine64 cmd /c echo` | [native] OK; [run-node] stop 3 (address space); [CI-Chromium page] **OK on qemu-x86_64** (~350 s), x86run stops (section 1b) |
| P2 | wineserver + a program without a window | blocked by unix sockets and the address space |
| P3 | x86-64 Linux vkcube through kwvk | not started |
| P4 | a DX9/DX11 sample: via WineD3D → Zink (DXVK isn't viable, section 3) | not started |
| P5 | a light game | not started |

## 5. Biggest risks, in order

1. **Address space** (CPU side): Wine needs a sparse 47-bit space, and x86jit has a flat 256 MB window. Fixing it
   changes x86jit's memory model, so it is an owner decision.
2. **Graphics**: DXVK and VKD3D-Proton need features WebGPU doesn't have. Only WineD3D over Zink looks reachable, and
   it is slower.
3. **wineserver IPC**: unix sockets with fd passing and shared memory, across ~10 processes and ~45 threads.
4. **Speed**: x86 is ~10% of native on the iPad, so a Windows game is CPU-bound before the GPU matters.
5. **Memory**: ~10 x86 processes, each with its own window, under the 3 GB iPad tab limit.
6. **32-bit**: many Windows games and launchers are 32-bit (owner: later).

## 6. Next measurements (no architecture change)

1. P1 in the page with `x86run` (x86-m3 harness or the iPad). It shows the page path's real stops: exec exists there;
   the address space and sockets probably stop it the same way.
2. P1 under the page's default x86 path, `qemu-x86_64` (it already has a full address space, threads, signals and
   sockets). That separates what Wine needs from what x86jit lacks.
3. The Zink GL version on kwvk (`eglinfo -B`) in the gl-zink workflow, for the WineD3D path.
4. `strace -f -c` of the native P1 run: the full syscall list Wine uses.

## Licenses

Wine and VKD3D-Proton are LGPL-2.1+, DXVK is zlib, and Proton mixes BSD-3 scripts with LGPL parts. Any of them would
be catalog-only programs, separate from our served code, with source and licence in THIRD_PARTY_LICENSES. Nothing is
added by this audit.

## Reproduce [native] and [run-node]

```
R=https://dl-cdn.alpinelinux.org/alpine/v3.23
apk.static --root ROOT --arch x86_64 --initdb --allow-untrusted --no-scripts -X $R/main -X $R/community add wine nodejs busybox
cp -r x86jit ROOT/opt/
chroot ROOT env -i PATH=/usr/bin:/bin HOME=/tmp WINEPREFIX=/tmp/p WINEDEBUG=-all wine64 cmd /c echo hello
chroot ROOT env -i PATH=/usr/bin:/bin HOME=/tmp SYSLOG=1 GUEST_WINEPREFIX=/tmp/p GUEST_HOME=/tmp GUEST_PATH=/usr/bin:/bin \
  GUEST_WINEDEBUG=-all node /opt/x86jit/run-node.mjs /usr/bin/wine64 cmd /c echo hello
```
