# InkShell: how it works (full technical document)

Item DOC3, 2026-12-03; storage updated 2026-12-06 (DATA-OPFS, DATA-OPFS2). This document explains the whole machine: what runs where, why it is built this way, what was measured and what was not.

**Rule of this document:** every number comes from `ROADMAP.md` (and its history files), `docs/*.md` or a merged PR, with its tag. If something was never measured, the text says **not measured**.

Tags: **[CI-WebKit]** = Playwright WebKit on a Linux GitHub runner (WebKit 27.2 unless another version is written); **[CI-Chromium]** = Playwright Chromium on a runner (140 unless written); **[CI-Node]** = Node 24 on a runner; **[CI-Safari-macOS]** = real Safari 27.2 on a macOS runner; **[dev machine]** = a developer computer. **None of these is a real iPad.** A real iPad was measured only by the owner by hand, and those results are not in the repository as numbers.

Contents: 1 Goal · 2 The machine · 3 JIT · 4 Speed · 5 Memory · 6 Storage · 7 Network · 8 Testing and licenses.

---

## 1. Goal and why this platform is unusual

**Goal:** a real Linux terminal (Alpine Linux) inside the web page, first for Safari on iPad (and the XeOS host app), then iPhone Safari and PC. After the first load it works offline, except for things that need the internet. It is one app of [InkDOS Hub](https://hub.inkdos.workers.dev/).

Why not a normal app? On iPhone and iPad the rules of the platform shape every decision:

| Rule of the platform                                                                                                                              | Consequence for InkShell                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every browser on iOS and iPadOS uses WebKit (Safari's engine).                                                                                    | There is one engine to target. Chrome-only features do not exist there. Example measured in the CI: WebKit has no `showDirectoryPicker` (M8, B1). |
| No native app for us, no sideloading: the user opens a web page.                                                                                  | Everything must be a web page: HTML, JavaScript, WebAssembly. Nothing to install.                                                                 |
| Just-in-time (JIT) compilation of machine code is allowed only inside WebKit (and Safari); an app or a page cannot generate its own machine code. | An emulator cannot make its own native code. The only JIT it can use is WebKit's WebAssembly compiler. See section 3.                             |
| Memory limits: the system ends a tab that uses too much.                                                                                          | The design budget is about 1 GB for the whole tab (section 5). The owner's goal is a page peak under 1000 MB.                                     |
| Site data can be erased by the browser after a period without use (about 7 days in Safari).                                                       | Export/Import, "open it from the home screen", and a clear warning in the README.                                                                 |
| Only WebKit APIs: no raw TCP sockets, no way to write back to a user-chosen folder.                                                               | A relay for the network (section 7) and an overlay plus "Save changes" for device folders (section 6).                                            |

Offline matters because the target use is a tablet used away from a desk: after the first load the page, the kernel, the Alpine image and installed programs come from the browser's storage. Since item OFFLINE1 (2026-12-06) the service worker `sw.js` keeps every same-site file whose URL has a version (`?v=N`: kernel, Alpine image, `overlay.tar`, scripts) or a content hash (`?sha=`: big catalog modules behind apk stubs, such as python3) in the Cache API, served cache-first (byte ranges cut from the cached copy); other small files (the page) are network-first with the cached copy offline. Installed programs and your files live on `/data` (OPFS or IndexedDB). A new version of a file always comes with a new `?v=`, so updates are fetched once. A newer page comes only when the person asks: Settings > Update > "Update now", or `inkupdate` typed in the shell (item INK-UPDATE-OSC: at every start the page makes a 128-bit code kept in `/run/inksoc-updkey`, root only (0600, tmpfs), written by `unkernel.js`; the command sends it back in an OSC 1337 `InkUpdate` sequence, compared in constant time and replaced after each use, so an escape sequence in printed text gets silence; only to a different `app.js?v=`, at most once per 10 min, same origin only; from a shell that is not the console (SSH, upterm, no terminal) the sequence goes to `/dev/hvc0`, never to that shell, and the page's answer comes back in `/run/inksoc-updres`, tagged with the start of the used code (D547 INKUPDATE-SSH); test `tests/ink-update.mjs`). Update knob (owner exception 26/12, "no taps on the iPad"): `sw.js` holds `const UPD_MIN`; an installed copy older than that build is refreshed once when the new `sw.js` installs (all files or none, no-store, offline keeps the old copy, no skipWaiting), so reload 1 installs `sw.js` and reload 2 serves the new build; at `UPD_MIN` or newer nothing is fetched. G may raise `UPD_MIN` to update the devices; otherwise BOOT-INSTALLED (owner 10/12) holds.

---

## 2. The machine in WebAssembly mode

### 2.1 Layers

```mermaid
flowchart TB
  subgraph Page["Page: index.html, app.js, app/"]
    UI["xterm.js terminal plus menus: Files, Store, Mount, Settings, Monitor, About"]
    UKJS["unkernel.js: boot, with uk-*.js: relay choice, swap plan, storage"]
    MNT["mnt-*.js: 9p file system for the mount folder"]
    MON["monitor.js: resource panel"]
  end
  subgraph SW["Service worker sw.js"]
    SWB["offline cache and bridge channel for pages without cross-origin isolation"]
  end
  subgraph Kernel["Kernel: unkernel SDK, web.mjs"]
    LK["Linux kernel compiled to WebAssembly, aarch64, JSPI"]
    HJIT["host JIT: guest code to WebAssembly modules"]
    CH["host channels: vsock, NIC, 9p, block disk"]
  end
  subgraph Guest["Guest: Alpine Linux 3.24 aarch64"]
    SH["busybox, apk, native Alpine programs"]
    STUB["inkwasi stub: binfmt_misc handler for .wasm files"]
    OV["overlay commands: dl, memtest, inkmenu, inkvideo, apk wrapper"]
  end
  subgraph Bridge["WASI bridge"]
    IW["inkwasi*.js: compile once, one Worker per program"]
    WW["wasi-worker.js, wasi.js and wasi-*.js: WASI calls"]
  end
  CAT["WASM catalog: python3, git, clang, vim, jq ... separate .wasm files"]
  MIRROR["same-origin Pages mirror of big catalog files"]
  RELAY["Wisp relay on the internet"]
  STORE["Browser storage: OPFS for /data (WebKit) and the swap disk; IndexedDB for /data elsewhere"]
  UI --> UKJS --> LK
  LK --> HJIT
  LK --> CH
  CH --> MNT
  CH --> RELAY
  CH --> STORE
  SH --> STUB --> IW --> WW
  IW --> CAT
  IW --> MIRROR
  SW --> IW
```

### 2.2 Element by element

**Page (`index.html`, `app.js`, `app/`).** A normal web page. The terminal is xterm.js 5.3.0 (MIT, `vendor/xterm.js`). The page's code is in plain scripts by subject in `app/` (each starts with what it is for and what it uses); `app.js` loads last, starts Linux and handles the engine's messages. Together they build the three-line menu: Files (upload, download, view, edit), Export/Import, Mount, WASM programs (the "Store"), Settings (memory, swap, cores, network), Monitor, About. It also holds the engine choice: `UK_DEFAULT = true`, so the unkernel is the default in every browser that has JSPI and memory64 (owner decision 29/11, WebKit since #179). If the browser lacks them or boot fails, the page falls back to the reserve engine (section 2.8).

**Engine: unkernel.** [pithings/unkernel](https://github.com/pithings/unkernel) is a real Linux kernel compiled to WebAssembly (aarch64, with a guest of Alpine Linux 3.24 aarch64, `vendor/unkernel/alpine.erofs`). The vendored version is `0.3.0-261211-8c60aa6` (file `vendor/unkernel/VERSION`, and the unkernel row of `THIRD_PARTY_LICENSES.md`). The SDK is MIT; `unkernel.wasm` (the kernel) is GPL-2.0. The kernel the page loads is `vendor/unkernel-jit2/unkernel.wasm`, built from the same upstream commit plus `tools/jit2/patches/` (`jit-build.yml`). The npm package's own kernel (JIT1, the default until app 528) left the code in app 533 and is kept on the branch `claude/jit-reference-1797901650`. It needs WebAssembly JSPI. The vendored kernel imports a 32-bit memory (`env.memory`, limits flags 0x1), so memory64 is not needed; the owner's iPad Safari reports memory64 "no" (bench/xeos.html, 13/12) and runs it. Measured support [CI-WebKit 27.2]: JSPI yes, memory64 yes, `SharedArrayBuffer` only with COOP+COEP, OPFS quota 1000 MB, no `showDirectoryPicker`, no `performance.memory` (M8). Safari and iPadOS 27 have JSPI (owner confirmed on iPadOS 27, M0).

**Kernel in a Worker versus in the page.** Settings has a "cores" setting: 1 means the kernel runs on the page thread, 2 or more means kernel work runs in Web Workers (README). Since CORES-DEFAULT (owner 31/12) a page with no saved choice gets the device's cores up to 4 (`app/memory-plan.js` `DEF_CPUS`; 1 without cross-origin isolation); a saved choice is kept, and a start that dies with the default many cores makes only the next start use 1 core (two such deaths save 1 core). In WebKit the default is the kernel in a Web Worker with the swap disk (item S3): this keeps the swap disk's synchronous OPFS writes off the page's event loop. Consequence found by F1: the Wisp WebSocket, the TCP stack and the NIC queue live in the SDK's inline kernel Worker, not in the page; this is why a hook on the page's `window.WebSocket` never fired (F2). On the page thread (Chromium's default) every guest task is a suspended WebAssembly stack (JSPI), which Chromium never collects by itself: at `pagehide` the page stops the kernel and wakes the yielding task, or each reload would keep the old page and the guest's RAM (item MEM-RELOAD, `tests/mem-reload.mjs`).

**WASI bridge and the WASM catalog.** Many programs come as separate WebAssembly files (python3, git, clang, vim, jq, sqlite, ripgrep, OpenSSL, ffmpeg and more; the full list is in `overlay/etc/inksoc/wasm-catalog`). `apk add NAME` installs the WASM build; `apk add --native NAME` installs the Alpine aarch64 package instead. Catalog lines hold name, url, sha256, size, license, files, description. The bridge keeps InkShell's own `wasi.js` (the unkernel's own WASI host refused imports outside WASI, which vim and nano need, and owns the fd table; M3) and replaces only the layer below it:

| Piece                                                                                         | What it does                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inkwasi` in the guest (own C code, MIT, 7 KB aarch64, no libc)                               | registered by `binfmt_misc`; when the shell runs a `.wasm` file it makes the Linux calls the bridge asks for (x86-64 call numbers translated to aarch64; a fork becomes a new vsock connection)           |
| `inkwasi.js` and `inkwasi-*.js` on the host (the list is at the top of `inkwasi.js`)          | compiles the module once per file version, reuses Workers, talks over a `SharedArrayBuffer` channel or, on a page without cross-origin isolation, through `wasi-worker.js` and the service worker `sw.js` |
| `wasi.js` (start and end of a program), `wasi-*.js` (its calls, by subject), `wasi-worker.js` | the WASI calls for the program (files, pipes, tty, `/mnt`, cwd)                                                                                                                                           |
| `inksoc-uk-setup`                                                                             | installs the overlay into the guest at boot                                                                                                                                                               |

Measured: `python3 -c pass` takes 110 ms median in the guest [CI-Node] (M9; 85 ms in the first M3 test); nearly all of it, about 73 ms, is Python itself running in WebAssembly. The first run, which has to compile and send a 31 MB module, takes 315 ms [CI-Node].

**Same-origin mirror (item M11d).** Big catalog files are mirrored on the same GitHub Pages site as the page (the release hosts of GitHub send no CORS header, so the page cannot fetch them, M11b). `apk add` writes only a small stub: a WebAssembly header plus a custom section `inksoc.mirror` with sha256, size and name. When the program runs, `inkwasi.js` gets the bytes from the mirror by a page `fetch`, checks sha256 and size, compiles, and keeps the module by sha256. Switches: `?ukmirror=0`, `apk add --no-mirror`. The point is memory: the bytes never pass through the guest (section 5). Measured [CI-WebKit]: peak PSS over `apk add python3` and the first run 949 MB without the stub, 642 MB with it (-307 MB); guest file 106 bytes against 31 MB.

**`/dev/inksoc` bridge.** The retired x86 engine had a device `/dev/inksoc` for tty, process and network helpers. On the unkernel the same job is done by the `inkwasi` stub and vsock; programs that spawn children (make, git, subprocess) work through it (M3).

**Overlay commands** (`overlay/usr/local/bin`): `dl` (download through the browser, section 7), `memtest SIZE` (touches memory to prove the swap plan on a device), `inkmenu` (wrapper of the Hub command menu), `inkvideo` (WebCodecs H.264/HEVC, a JavaScript program fed with the bytes), `apk` (wrapper that knows the catalog), `pip`, `openssl`, `sudo`, `bench`, `inksoc-help`. `inkdos-setup` installs what the Hub scripts need (python3, pillow, ffmpeg, imagemagick, qpdf, 7zip). `winefex-setup` (WINE-FEX-PKG, `winefex/README.md`) installs Wine aarch64 from Alpine edge plus FEX's Windows DLLs (MIT, served from `winefex/`, fetched with `dl site:`) for Windows x86 programs; `winefex-test` runs hello64.exe and hello32.exe.

**Storage and network** are described in sections 6 and 7.

### 2.3 Boot

Measured: page load to prompt 741 ms [CI-Chromium 140] in the first M2 test (kernel compiled in 48 ms, boot starts at 137 ms, "Welcome to Alpine" at 381 ms). Gate test M6: 593 ms [CI-Chromium], 912 ms [CI-WebKit]. Real iPad: not measured by CI.

### 2.4 Monitor

`monitor.js` (menu Monitor) is a port, with no code copied, of the idea and layout of the unkernel web app's overview: CPU, memory, disk, network, processes. It reads guest data through the SDK.

### 2.5 Safety switches

`?mem=MiB`, `?net=0`, `?wisp=wss://...` (only `wss://`, SEC3), `?data=0`, `?swap=0|1`, `?swapdisk=0|1`, `?swapgb=N`, `?zram=0|1`, `?ukmirror=0`, `?kwemu=name=N` (switches of the JIT, for measuring; `?jit2=` is ignored since app 533), `?ukjit=0`, `?snd=1` (a sound card for the guest, ALSA, played by the page after the first tap or key; off by default; a continued session keeps the setting it was saved with), `?engine=x86`. Query values beat saved settings.

### 2.6 Why a real kernel and not an emulated shell

Earlier InkShell ran its own x86 engine. The owner moved to the unkernel (M0, decided 29/11) because a real kernel with Alpine's aarch64 packages gave the Hub commands (`inkfinder`, `inkclean`, `inksec`, `inkmedia`) a complete system (M7), and the comparison `b-compare` #144 (L3) showed the unkernel with the WASM catalog at 37.7 s against 65 to 127 s on the old engine, with catalog hangs gone (M0 row).

### 2.7 What the guest sees

Alpine 3.24 aarch64 (`apk`, busybox 1.37), a root file system from an EROFS image (4 MB) plus a persistent data disk for `/data`, and `/mnt` for device folders.

### 2.8 Old engine (retired)

InkSoC (own x86-64 emulator in Rust, `engine-src/`, `engine.wasm`, Alpine 3.21 x86-64) was the reserve engine until item X86-OUT (6/12). The owner retired it; its source and Linux test now live only in InkDOSHub/InkSoC (`linux/`, `linux-x86.yml`): the page has no `?engine=x86`, no Settings button and no automatic fallback; when JSPI or memory64 is missing or boot takes too long, the page says so and opens Settings. Its numbers in sections 3.3 and 4 stay as history.

---

## 3. JIT: the Apple barrier

### 3.1 The only JIT that exists on iOS

On iOS and iPadOS a page cannot create executable machine code itself. The only fast path is **WebAssembly**: the page gives WebKit a WebAssembly module and WebKit's own compiler (in JavaScriptCore, a JIT) turns it into ARM machine code. Everything fast in InkShell goes through this one door.

```mermaid
flowchart LR
  A["Guest program: aarch64 or x86 or WASM"] --> B["Our translation: guest code to WebAssembly"]
  B --> C["WebKit compiles WebAssembly: the allowed JIT"]
  C --> D["ARM machine code on the iPad"]
```

Every layer costs time. A program that is native on a PC is here: guest instruction set, then WebAssembly, then JIT-compiled ARM. The extra translation layer (guest to WebAssembly) is the price of the Apple rule; a native emulator on a PC could emit machine code directly. A program that is **already WebAssembly** (the catalog, section 2.2) skips the first translation, which is one reason the project's focus is "WASM first".

### 3.2 How guest code runs on the unkernel

The kernel and the programs of the native Alpine system are aarch64 instructions. The unkernel SDK includes a host JIT: the kernel module imports `kw_host_jit_compile` and `jit_free` (found by `grep` in `vendor/unkernel/web.mjs`, which was not read whole), so hot guest code is compiled to WebAssembly modules at run time and run by the browser. Evidence in the repository: in M11 `?ukjit=0` switches this off, with 470 to 530 live modules and about 8 MB of code measured [CI-WebKit]. The inner workings of the SDK's JIT were **not studied** by InkShell; they belong to the upstream project.

Measured consequences:

- The JIT is not the memory problem: with `?ukjit=0` the `apk add` memory step was +307 MB against +334 MB with it [CI-WebKit] (M11).
- Speed against the old x86 engine on the same Python benchmark: see section 4 (M12). The cause named by M12 is compute of the emulated aarch64 busybox, not I/O or spawn.
- V8 tiers up on its own: forcing only the top tier (`--no-liftoff`) made it slower (unkernel +19%, InkSoC +11%, [CI-Chromium 140], M12).

### 3.2a x86-64 programs: qemu-x86_64 by default, x86jit opt-in (X86-M3)

An x86-64 file run in the shell goes to `qemu-x86_64` (binfmt_misc, `/etc/kw-qemu`): x86 -> aarch64 -> the kernel's JIT -> WebAssembly. Opt-in since X86-M3: `x86run PROG [ARGS]` runs a static x86-64 ELF on **x86jit** (`x86jit/`, own clean-room x86-64 -> WebAssembly JIT, MIT, `docs/X86-JIT-SPEC.md`), with no ARM step:

- `x86run` is the bridge's guest stub `/usr/lib/inksoc/inkwasi` itself (`/usr/local/bin/x86run` is a link to it; X86RUN-EXEC): run under that name it finds PROG (usage, `$PATH`, status 127 when missing) and serves it as binfmt_misc's run does for `.wasm`. So the pid a shell sees is the one that serves the x86 program, and `timeout` or `kill` on it reaches the program, as after an `exec` on Linux (until X86RUN-EXEC it was a script, whose `exec` the WebAssembly `sh` runs as spawn + wait: the signal ended only the script).
- `inkwasi-module.js` sees ELF bytes instead of a WebAssembly module; `inkwasi-run.js` starts `x86-worker.js` (a Worker of its own, never reused) instead of `inkwasi-worker.js`.
- In the Worker, x86jit runs the program in its own memory window (flat mode). `x86jit/remote.mjs` sends the file, pipe, terminal and cwd calls to the stub over the same SharedArrayBuffer channel and wire format as WebAssembly programs (x86-64 numbers; pointers copied through the stub's buffer). So the program's files and terminal are the guest Linux's. Memory, brk/mmap, FS base, clocks and exit stay inside x86jit.
- Dynamic ELFs (X86-M4a): the PT_INTERP interpreter (e.g. musl's `ld-musl-x86_64.so.1`) is read through the stub from the user's x86-64 sysroot, `$X86_ROOT` (default `/usr/x86_64-alpine`, then `/`), and `LD_LIBRARY_PATH` points at its `lib` and `usr/lib`. `x86setup [PKG...]` (overlay script, X86-ROOT-SETUP) makes that sysroot in one command: Alpine's x86-64 `musl`, `libgcc`, `libstdc++` and `gcompat` (glibc-built programs) plus any PKG, via `apk --root --arch x86_64 --initdb --no-scripts`, with this Linux's repositories and the `alpine-keys` x86_64 keys; a second run reads apk's installed list and writes nothing; offline it says so and removes a sysroot it started. glibc-built programs (X86-GLIBC): their interpreter `/lib64/ld-linux-x86-64.so.2` is gcompat's loader, a small program that execve's the absolute `/lib/ld-musl-x86_64.so.1`, which from x86run is the guest's aarch64 `/lib`; so `x86-worker.js` does what it does inside the sysroot: `ld-musl-x86_64.so.1` is the interpreter and `lib/libgcompat.so.0` is preloaded (`libc.so.6` and friends link to it), with `/usr/lib/inksoc/x86/libinkglibc.so` (overlay, InkShell's own, source `x86jit/shim/inkglibc.c`, 5 KB, no libc) for what gcompat lacks (`pthread_attr_setaffinity_np`, which 7zz calls); as with the loader's `--preload`, its children get the shell's `LD_PRELOAD` back (`remote.mjs` `envSwap`), so `system()`'s aarch64 `/bin/sh` loads no x86-64 library. The general option (run a missing absolute execve path from the sysroot) is not enough: the loader's `--preload /lib/libgcompat.so.0` and every other absolute open would still name the guest's `/lib`. `x86run` passes the program's real path and `x86-worker.js` makes any relative one absolute, so `readlink /proc/self/exe` is absolute as on Linux (glibc's `$ORIGIN` asserts it; D547 X86-RELPATH); argv[0] and AT_EXECFN stay as typed. Test: `x86jit/x86-setup.mjs` (7zz `i`, also as `./7zz`, and an `a`/`x` round trip are gates). File `mmap` is a private copy (zeroed pages filled by pread through the stub); a shared writable file mapping gets `ENODEV`, because it cannot stay in step with the file from here.
- Spawn and exec (X86-M4b): `clone(CLONE_VM|CLONE_VFORK)`/`vfork`, as musl's `posix_spawn` and `system()` use them, run the child in place: its registers are saved, its dup2 (onto 0-2), close and chdir are recorded, and its `execve` becomes one SPAWN-FAST call (nr 1001) in the stub; then the parent goes on with the pid. A plain `execve` replaces the stub with the new program. A real `fork` (X86-M5) copies the memory. `x86jit` (`forkSnapshot`) takes only the used parts of the window plus the 64 KB CPU state. `remote.mjs` forks the stub (nr 57), and the child stub connects again (CHILD). `x86-worker.js` posts the snapshot (transferred) to the page. There `inkwasi-run.js` (`runKid`) starts another x86 Worker from it (`restoreFork`, rax = 0); that Worker's calls go to the child's pid. One program and its forks share a count of live forks, at most 8: past that, `fork` gives `EAGAIN` after waiting up to 200 ms for a place. The page counts a fork out once, at its exit_group or at any other end (its stub killed, or its Worker failed). Each fork is a Worker with its own window: there is no copy-on-write, no signals between machines, and no threads. X86-FORK-POOL: the page keeps one spare x86 Worker with x86jit loaded (`inkwasi-run.js` `x86Worker`/`parkX86`); a fork that ends by itself gives its Worker back as the spare (its decoded code dropped, `resetCaches`), so fork + exit + wait loops start no Worker. A spare holds no window (each run makes its own machine), goes after 30 s unused and on low memory (trim). `window.__uk.inkwasi.fork` sums where the forks' time went.
- Memory per x86 Worker in WebKit (X86-WEBKIT-MEM, `docs/briefs/X86-WEBKIT-MEM.md`): JavaScriptCore counts the Worker's wasm memory as live heap and let JS garbage grow to about its size (256 MB machine: ~0.3-0.5 GB resident per process; V8 ~30 MB). The interpreter runs `rep stos`/`rep movs` in one typed-array call (no BigInt per element), and an opt-in GC nudge (`X86_GC_NUDGE=50`, off by default until python3 in WebKit is measured, owner 28/12) drops an untouched 32 MB ArrayBuffer every 50 ms so JavaScriptCore collects sooner. Live `x86run` with 20 MB and the nudge on: 565 -> 34 MB per process [container-WebKit 26.6]. Tests: `x86jit/tests/x86run-mem.mjs`, `worker-mem.mjs`, `rep-bulk.mjs`.
- Direction flag (X86-STD-DF): `std`/`cld`, and `popfq`/`iretq`/`rt_sigreturn` with bit 10, set DF (q[26] of the CPU state, `cpu/fpstate.mjs` `Q_DF`); string ops then step down as on x86 (musl's `memmove` uses `std; rep movs` when the copy overlaps upward; before, x86run stopped there with `opcode fd not decoded`). `pushfq`, `syscall`'s r11 and a signal's ucontext show it; a handler starts with DF clear; DF is per green thread. The JIT does not compile string ops, so it needs no change; the interpreter's bulk `rep` also runs down.
- Wine memory mode (X86-WINE-PAGE step 4, opt-in, off by default): `X86_MEM=wine x86run PROG` makes `x86-worker.js` build the machine on x86jit's two-area layout (`x86jit/cpu/mem2.mjs`: area L = guest 0x10000-2 GB identity, for Wine's low reserve and KUSER_SHARED_DATA at 0x7ffe0000; area H = guest 8 GB + up to 2 GB for the program, its libraries, `mmap(NULL)` and the stack; a PROT_NONE reserve writes nothing). The wasm memory is 2 GB + H; `X86_WINE_H=MB` (16-2047, default 2047) sizes H. fork copies only the accessible parts of both areas (`os/fork.mjs`), and in this mode an `execve`/`posix_spawn`/`vfork` of an x86-64 ELF stays on x86jit in the same mode (`remote.mjs` turns it into an execve of the stub on that file, as `x86run` does) instead of going to binfmt_misc/qemu. Also in this mode only: `fchdir` (chdir to the path `/proc/self/fd/N` names; wineserver needs it) and `X86_SYSLOG=1` (each call to the console). Without `X86_MEM` nothing changes. Test: `x86jit/m3-inkshell.mjs` (WINE-PAGE rows), `x86jit/tests/wine-page.mjs` (Wine itself, local). Brief: `docs/briefs/X86-WINE.md` step 4.
- Shared memory in Wine mode (X86-BRIDGE-SHM, only with `X86_MEM=wine`): `MAP_SHARED` maps (a memfd, a `/dev/shm` file, any file mapped writable, and `MAP_SHARED|MAP_ANONYMOUS` across fork) live once in a page-wide pool, a shared `WebAssembly.Memory` that `inkwasi-run.js` makes at the first Wine-mode program and hands to every Wine-mode x86 Worker and fork (`x86jit/os/shm.mjs`, objects keyed by the kernel file's dev/inode). The JIT's fast windows stop at the shared maps; an access outside them is checked against each map inline and only a shared byte calls into JS. `memfd_create` is the stub's (a real kernel memfd, so SCM_RIGHTS stays real). Between x86 processes the maps are exact; the kernel file gets the bytes back before a read/pread of it and when a process lets go of its last map. A `MAP_PRIVATE` map of a file that has an object in the pool reads the object until the process writes a page (that page is then its own copy), as Linux shows a private map the file's pages (X86-WINE-NEXT2: Wine's read-only views, such as wineserver's session memory, are private maps). Brief: `docs/briefs/X86-BRIDGE-SHM.md`.
- Sockets (X86-BRIDGE-UNIX): `socket`, `socketpair`, `bind`, `listen`, `accept`/`accept4`, `connect`, `getsockname`/`getpeername`, `shutdown`, `setsockopt`/`getsockopt`, `sendto`/`recvfrom` and `sendmsg`/`recvmsg` go to the stub like file calls, so an x86 program's sockets are the guest kernel's (AF_UNIX paths and abstract names, socket pairs, and the other families the kernel has). sockaddr, msghdr, iovec, cmsghdr and the option values have the same layout on x86-64 and aarch64: `remote.mjs` copies them into the stub's buffer with buffer pointers (one iovec for the data). SCM_RIGHTS needs no translation, because the program's descriptors are the stub's. A call that may wait (accept, recvmsg, sendmsg) blocks in the stub when the program has one thread; with green threads the stub only tries (AGAIN, as a pipe read does since M19) and `remote.mjs` parks that thread (`os/threads.mjs` `blockOn`) and tries again every 5 ms, so the other threads go on. `read`/`write` on a socket still block in the stub (as on a pipe, the program's other threads wait). Measured (`x86jit/tests/procipc-page.mjs`, CI step in `x86-m3.yml`): the 8 socket rows of the X86-WINE-PAGE harness pass in [container-Chromium] and [container-WebKit], and busybox `syslogd` + `logger` (x86-64, over `/dev/log`) log the same lines as the guest's own busybox; a socketpair round trip costs ~0.23 ms (two bridge calls), like a pipe's.
- Signals (X86-BRIDGE-SIG, `docs/briefs/X86-BRIDGE-SIG.md`): the program's process is the stub's, so the kernel routes every signal (kill from anywhere, a child's exit, `alarm`/`setitimer` timers, Ctrl-C) and `getpid` is the stub's real pid (`getppid`, `kill`, `tgkill` to other processes ask the kernel). x86jit keeps only what is the program's own (`os/signals.mjs`, `os/sigsys.mjs`): its handlers, each green thread's mask, the pending signals, which thread takes one, and the handler frame (siginfo + ucontext, `rt_sigreturn` takes registers and mask back from it). At the program's first signal call the stub starts catching (nr 1005): it catches what the program handles and what every thread blocks, ignores what it ignores, and leaves the rest at the kernel's default, so a signal with no handler ends the stub with that signal and the parent's `wait4` sees it; signals ignored at start (`nohup`, `&`) stay ignored. A caught signal is recorded with its siginfo; the stub sends frame 7 (before the next answer, or at once while it waits for a call: a self-pipe in its `ppoll`), the page raises a flag shared with the x86 Worker, and x86jit takes the signals (nr 1006) at a safe point: the end of a system call, a JIT region exit (budget exits included: a loop without calls still gets it within one budget) or an interpreted block. A call the stub was making returns EINTR when a caught signal comes; as on Linux it is made again after a handler with SA_RESTART, or when no handler ran (the signal was blocked). `tgkill`/`tkill` to the program's own green threads stay inside x86jit (a waiting thread is woken with EINTR); a default action raised inside (`raise`) ends the stub with the signal (nr 1007). `rt_sigsuspend`, `pause` and `rt_sigtimedwait` wait on the page's flag. Measured: the 12 signal rows of `x86jit/tests/procipc-page.mjs` (CI step in `x86-m3.yml`) pass in [container-Chromium] and [container-WebKit], and busybox `sh` traps and `timeout` give the guest busybox's output.
- Bridge cost (X86-BRIDGE-COST, `docs/briefs/X86-BRIDGE-COST.md`): a forwarded call is mostly thread wake-ups, not copies: x86 Worker -> page message and page -> Worker `Atomics.notify` (~45-55 of ~100 us [CI-Chromium], kernel in the page), plus page <-> kernel Worker messages when the kernel runs in a Worker (Safari's default with its OPFS disk: ~190 us [CI-Chromium], ~130 us [CI-WebKit]). `X86_BRIDGE=fast` (opt-in, off by default): both ends watch the channel briefly before sleeping (no 'call' message when the page is watching) and the stub sends a reply in one `writev`: ~50% less per call with the kernel in the page, ~25-35% in a Worker; same answers (24-row harness identical). Test: `x86jit/tests/bridge-cost-page.mjs` (CI `x86-bridge-cost.yml`).
- Copies on the page's main thread (X86-WINE-GARBAGE, `docs/briefs/X86-WINE-GARBAGE.md`): every byte between a bridge program and its stub crossed the main thread as 3-5 new arrays (bridge frame copies, SDK packet copies); WebKit frees main-thread garbage only at its timed full collection, and Wine's hello-page then passed vm.max_map_count. Now one new array per byte and direction: answers go straight into the program's shared buffer (`inkwasi-link.js` `Link.call(..., into)`), and `tools/patch-unkernel-vsock.mjs` adds three opt-ins to the SDK's vsock (reused array for packets the page's own host reads at once, `conn.ownedWrites`, header + view for data packets to the guest; the SDK's default is unchanged).
- Needs SharedArrayBuffer (cross-origin isolated page, the default). Fork (X86-M5) and threads (X86-THREADS, green threads in one Worker) work, see above. Not yet (measured in `docs/briefs/X86-WINE-PAGE.md`): no SIGSEGV on protected pages (`mprotect` changes nothing in x86jit's window), no `signalfd`, no job-control stops, no memory shared between processes (MAP_SHARED across fork, memfd, `shm_open`), eventfd/epoll (ENOSYS in the page), fixed maps outside the 256 MB window; an x86 program's `execve` of another x86 ELF goes to qemu-x86_64 (binfmt_misc). Test: `x86jit/m3-inkshell.mjs` (CI `x86-m3.yml`).
- arm64 glibc programs (STEAMSETUP): Valve's arm64 `steamcmd` runs natively (aarch64), with Ubuntu's arm64 glibc beside musl. `steamsetup` (overlay script) downloads `libc6` 2.39 (pinned sha256), unpacks only `usr/lib/aarch64-linux-gnu` (the `.deb` is read as an ar archive with `tail`/`head`, its `data.tar.zst` through `zstd`) into `/usr/lib/aarch64-linux-gnu` next to Mesa's `dri/`, lists each added file in `.inkshell-libc6` (sha256 first) and links `/lib/ld-linux-aarch64.so.1`; musl never reads these paths. Valve's bootstrapper (pinned sha256) goes into `~/.local/share/steamcmd` (the user's, because steamcmd updates itself there). The `steamcmd` wrapper sets `CPU_MHZ` and `LD_LIBRARY_PATH` and reruns on exit 42 (self-update); it never prints or keeps its arguments. Alpine's `gcompat` cannot run it (`pthread_rwlockattr_setkind_np` missing). Test: `tests/steamsetup.mjs` (page, CI relay, anonymous app 1007); native reference: `tests/steamcmd-arm64/run.sh`.

### 3.3 The older x86 JIT (InkSoC), frozen

InkSoC had its own JIT: it groups hot x86 basic blocks into "regions" and emits a WebAssembly module per region once a block has run `HOT` times. Work done (CI numbers from the item rows):

| Item           | Result                                                                                                                                                                                                                                                            |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 46             | fib(32): native 3.74 ms; first run 138 to 140 ms (37x); steady **14.5x** native; fib(42) 6.3 s against 438 ms (14.4x). Warm-up is 62% of the first run (Rust translation, `new Module`, V8 lazy compile). 28 regions held only 32 unique blocks (88% were copies) |
| 48 and 52      | Sweep of `HOT` and region size. Default raised from 40 to **500** (region 16 blocks). [CI-WebKit 18.2] python3 x86 second `-c pass`: 1956 to 1124 ms (-43%); fewer and larger modules also cut WebKit's compile time (it is about 4x more expensive than V8)      |
| 49             | Region without copies: **travado**, a regression of more than 5% (sort +5.5%, python +6.3%) even though python start fell 20%                                                                                                                                     |
| 54             | After HOT 500 and x.init 2 ms: page to prompt 290 ms [CI-Chromium 131] and 347 ms [CI-WebKit 18.2] (was 634 and 779)                                                                                                                                              |
| 55             | Measuring JIT compile cost in WebKit against Chromium: travado, partial data only                                                                                                                                                                                 |
| 59, 60, 63, 66 | calls-faster work and measurements; 66 travado                                                                                                                                                                                                                    |

**Why it is frozen.** The owner froze x86 speed on 26/11 ("Velocidade do motor x86 CONGELADA", `CLAUDE.md`): the gains were small against the cost, and the unkernel replaced the engine as the main one. The x86 engine receives only bug fixes. Dedicated tests: `bench.yml`.

---

## 4. Speed against native: only what was measured

**Not measured:** the unkernel against real native hardware; any test on a real iPad of the speed numbers (the iPad was used by the owner by hand only); the Hub's own commands against native.

| What                                                                                          | Number                                                                                                                                                                                                                                                                               | Tag and item                                       |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| InkSoC x86, steady fib(32) against native                                                     | **14.5x** slower                                                                                                                                                                                                                                                                     | CI, item 46                                        |
| InkSoC x86 `cpubench` total against native                                                    | 6.2x (Chromium 131), 7.6x (WebKit 18.2)                                                                                                                                                                                                                                              | CI, item 58                                        |
| InkSoC x86 against v86 (same job)                                                             | v86 1.7x slower on total (Chromium), 1.3x (WebKit); v86 wins on short calls (cold code)                                                                                                                                                                                              | CI, item 58                                        |
| python3 `-c pass` second run, x86 against WASM, Chromium to WebKit                            | x86 496 to 1384 ms; WASM 65 to 105 ms                                                                                                                                                                                                                                                | CI, item 47, [CI-Chromium 131] to [CI-WebKit 18.2] |
| python3 loop 1M, x86 against WASM, Chromium to WebKit                                         | x86 1747 to 3282 ms; WASM 436 to 365 ms                                                                                                                                                                                                                                              | CI, item 47                                        |
| python3 `-c pass` on the unkernel, WASM catalog, median of 20                                 | **110 ms**                                                                                                                                                                                                                                                                           | [CI-Node], M9                                      |
| `b.py` L1+L2 (the "daily commands" script), unkernel against InkSoC                           | 33.2 against 25.9 s (+28.4%)                                                                                                                                                                                                                                                         | [CI-Chromium 140], M12                             |
| same script                                                                                   | 40.2 against 39.4 s (+2%)                                                                                                                                                                                                                                                            | [CI-WebKit], M6                                    |
| busybox `true` start                                                                          | 1.7 / 1.3 ms (unkernel) against 1.3 / 1.3 ms (x86), first 30 / again                                                                                                                                                                                                                 | [CI-Chromium], M18                                 |
| WASM program start, old measurement                                                           | 42 to 75 ms per start against busybox 1.3 to 2 ms                                                                                                                                                                                                                                    | [CI-Chromium 131], M9                              |
| pipe of two WASM programs, 10 MB                                                              | 5.46 MB/s [CI-Chromium], 6.99 MB/s [CI-WebKit]; busybox pipe 29.4 MB/s [CI-Chromium]                                                                                                                                                                                                 | M19, M18                                           |
| reading `/mnt`, sequential 64 MB, in the guest                                                | 409 MB/s                                                                                                                                                                                                                                                                             | [CI-Node], M4                                      |
| swap disk, 539 MB written out (compressible data, zram-assisted)                              | 261 MB/s, about 2.6x slower than RAM                                                                                                                                                                                                                                                 | [CI-WebKit], S3                                    |
| swap disk (OPFS), incompressible data, zram off, 492 MB program                               | 164 MB/s swapped (340 MB out); with zram on: 220 MB/s incompressible, 157 MB/s compressible. The 261 MB/s above was zram-assisted                                                                                                                                                    | [CI-WebKit], DISK1                                 |
| `/data` file write, batched fsync, 512 MB incompressible                                      | 1004 MB/s write, 1024 MB/s read back: an SDK write-back cache on a CI runner (`/data` was IndexedDB then), not a disk speed                                                                                                                                                          | [CI-WebKit], DISK1                                 |
| `/data` in OPFS (WebKit default since DATA-OPFS2), 1 GB written to `~` by `head /dev/urandom` | 18-31 MB/s write, sha256 32-145 MB/s, page memory 0.7-1.0 GB; IndexedDB before: 2-3.5 MB/s and 4.1-5.6 GB                                                                                                                                                                            | [CI-WebKit], STAB-BIG, DATA-OPFS                   |
| iPad: `memtest 3G`, write / read back, zram 120 MB, swap disk 3379 MB                         | OK, 221 MB/s / 95 MB/s                                                                                                                                                                                                                                                               | [iPad-real], owner 3/12                            |
| `bench` on an iPad (A16), BusyBox vs the faster installed versions (WASM catalog), 6/12       | grep 32 MB 9650 -> 20 ms (480x), awk loop 3390 -> 60 ms (WASM awk; mawk 210 ms), sort 300k lines 14010 -> 280 ms (50x), gzip 32 MB 11630 -> 1000 ms (12x), wc -l 770 -> 110 ms (7x), sha256 460 -> 180 ms (2.5x); total 40.8 s -> 2.5 s; shell loop 20k steps 810 ms (no WASM shell) | [iPad-real], BENCH-WASM                            |
| 385 MB install estimate                                                                       | network 3 MB/s [iPad-real] = 128 s + disk 1.7 s at 221 MB/s: about 130 s, the network is the limit                                                                                                                                                                                   | DISK1                                              |

**Honest gaps.**

1. On the unkernel the gap to the old engine on text tools is in the emulated aarch64 busybox code (gzip 2.27x slower, shell loop 1.81x slower than InkSoC) while some loops are faster (awk 0.73x, sha256sum 0.81x) [CI-Chromium 140], M12. Why the SDK's JIT is slower on byte loops is not known.
2. WASM programs pay a start cost (about 110 ms for python3) and a slow pipe path (one serialized bridge). M19 fixed the WebKit hang of two WASM programs in a pipe; it did not make Chromium faster.
3. WebKit is slower than Chromium in compile cost (x86 JIT modules: 526 ms in V8 against 2100 ms in JavaScriptCore for the same 7287 modules, item 47). Real iPad hardware may differ: not measured.

---

## 5. Memory

This is the central constraint, so it has the most measurements.

### 5.1 The hard limit

The owner reports that iOS ends the tab near 1 GB (a page that touches that much is unloaded; the code comment in `unkernel.js` (`readSettings`) says "iPad crashes the page near 1 GB"). The owner's goal is a page peak under 1000 MB. Real Safari on macOS gave footprint peaks of 1159 MB (`memtest 3G`, T4) and 777 MB (installing and starting Claude Code, C2) [CI-Safari-macOS]; those peaks are not iPad numbers.

### 5.2 Findings

| Item            | Finding                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **MEM1** (#249) | [CI-WebKit] peak PSS **1370 MB** in one realistic sequence (boot, `apk add python3`, 60 MB `wget`, `apk add --native nodejs`, `memtest 512M`): JS heap and other anonymous memory 736 MB (54%), guest WebAssembly memory 360 MB (26%), files 143, net and UI 100, code 30. WebKit's garbage collector (GC) ran fully once near **750 MB** anonymous memory (743 down to 391). Network garbage 3.2 bytes per byte received |
| **M10** (#156)  | PSS by part at `?mem=384`: blank page 274 MB; after boot 487 MB; after `apk add --native python3` 843 MB (the biggest step, +356); `?mem` 192 instead of 384 saves only 10 to 16 MB [CI-WebKit]                                                                                                                                                                                                                           |
| **M11, M11c**   | The step is not the JIT (`?ukjit=0`: +307 against +334), not IndexedDB, not `?mem`; it is **garbage from every byte that enters the guest** through the SDK host channels (about 2 to 3 bytes left per byte). Copying the file from a mirror into the guest made it worse (+80 MB). Forced GC nudge in the page: no gain                                                                                                  |
| **M16**         | WebKit keeps about 1 byte of PSS per byte allocated in short-lived typed arrays until a rare full GC; the channels allocate 2 to 4 buffers per byte (Wisp TCP 3.74 B/B)                                                                                                                                                                                                                                                   |
| **M11d** (#176) | Keep big `.wasm` out of the guest: peak PSS 949 to 642 MB (-307 MB)                                                                                                                                                                                                                                                                                                                                                       |
| **M17**         | Zero-copy receive in the SDK: only -20 MB; travado                                                                                                                                                                                                                                                                                                                                                                        |
| **F1**          | Fewer JS copies in the Wisp path: garbage 3.4 to 1.8 bytes per byte, and the whole-sequence peak did **not** fall (1098-1118 to 1153-1169 MB) because WebKit's natural GC near 750 MB anonymous sets the ceiling. travado                                                                                                                                                                                                 |
| **F2 and F2b**  | Forced GC bursts by received volume: F2's hook never fired (socket is in the Worker); F2b bursts fired but the peak got **worse** (off 1100-1114, burst 1279-1291 MB). descartado                                                                                                                                                                                                                                         |
| **F3** (#267)   | The swap-disk write path leaves almost no garbage: **0.05 MB of anonymous memory per MB swapped** (about 680 MB swapped). The 20x lower figure than MEM1's estimate; no fix needed                                                                                                                                                                                                                                        |
| **F4** (#264)   | Guest RAM default in WebKit **256 MB** (was 384): s3 test on 256 gave page **peak PSS 815 MB** (at 384 on the same day: 946 to 1009), a program sized to the quota ran with rc 0                                                                                                                                                                                                                                          |
| **S3**          | Idle base 816 MB; `memtest` of 820 MB on 384 MB RAM rc 0, 539 MB out at 261 MB/s, peak PSS 937 MB; about **+65 MB PSS per GB swapped**                                                                                                                                                                                                                                                                                    |
| **D2**          | `dl` adds web PSS +158 to +290 MB per 34 MB download with range pieces: retained JS garbage of the fetch and bridge copies                                                                                                                                                                                                                                                                                                |

Measurement lesson: **less garbage does not lower the peak** when WebKit's GC fires near 750 MB anyway. The levers that worked: keep bytes out of the guest (M11d), fewer guest and swap pages in RAM (F4, zram, disk swap).

### 5.3 The memory tiers

```mermaid
flowchart TB
  R["Guest RAM: WebAssembly memory, 256 MB default in WebKit"]
  Z["zram: compressed swap inside the guest RAM, priority 100, half of the RAM size"]
  O["OPFS swap disk: sized from the storage quota, 8 GB default setting"]
  F["Swap file on /data: fallback only, not in WebKit"]
  R -->|"pages out first"| Z
  Z -->|"then"| O
  O -.->|"if OPFS fails"| F
```

- **Guest RAM** (`?mem=`): 256 MB default in WebKit since F4. The wasm64 memory counts only touched pages.
- **zram** (S3, kernel rebuilt with CONFIG_ZRAM and LZ4): the first tier, half of the guest RAM, priority 100. Measured [CI-WebKit]: a 378 MB program ran with rc 0 at 945 MB/s (not slower). Real iPad [iPad-real] (owner, 3/12): `memtest 3G` OK, write 221 MB/s, read back 95 MB/s, zram 120 MB, swap disk 3379 MB.
- **OPFS swap disk** (S3): an SDK disk in OPFS (`kwdisk/inkswapN-v1`) written with synchronous file calls straight from guest memory. Size = min(Settings value, quota - usage - max(512 MB, 20% of quota)) after `navigator.storage.persist()`; below 64 MB: zram only. [CI-WebKit] with a 1000 MB quota this gave a 488 MB disk plus 183 MB zram. The size setting goes 2 to 128 GB; sizes above free storage are turned off. S4 deletes the swap disks at boot and on `pagehide` so iOS "Site Data" does not keep several GB (the owner saw 3.3 GB after `memtest 3G`).
- **Swap file on `/data`** (S2): the older design, still the fallback outside WebKit (kernel with CONFIG_SWAP, `fallocate`, overcommit 1). In WebKit it is not used: it raised the page to 2.1 to 2.6 GB PSS [CI-WebKit] because every swap write passed through the SDK buffers.

### 5.4 Why swap is set this way

The policy is "slow is fine, a crash is not" (owner). So: little real RAM (256 MB), compressed memory first, a disk after it, and a low swappiness value (1 in S2's measurement, 10 in S3) so the kernel does not reclaim eagerly while the working set fits. A program that needs more memory than the tab can hold runs slower instead of killing the tab. The cost measured: about 2.6x slower than RAM for pages that really leave RAM (S3, [CI-WebKit]). The exact swappiness effect on a real iPad is **not measured**.

### 5.5 The budget

```mermaid
flowchart LR
  A["Browser floor, blank page: 274 MB, CI-WebKit M10"] --> B["Page, SDK, JS heap, code"]
  B --> C["Guest RAM 256 MB plus zram"]
  C --> D["Swap disk: +65 MB PSS per GB swapped, S3"]
  D --> E["Target: stay under 1000 MB, tab ended near 1 GB"]
```

Measured examples against the budget: s3 test on 256 MB RAM peak 815 MB; same on 384 MB 946 to 1009 MB; the long MEM1 sequence 1136 down to 931 MB (average, with F4's 256 MB, round 1 of the F4 job) [CI-WebKit].

### 5.6 How the platform squeezes a web app (facts)

- The system ends a tab that uses too much memory; the page cannot catch it in time.
- A tab in the background can be frozen or unloaded; programs of the running session stop, while files remain (section 6).
- Site data (IndexedDB, OPFS, caches) can be erased after about 7 days without use; "home screen" use and `navigator.storage.persist()` help but do not promise.
- No JIT outside WebKit (section 3). No `SharedArrayBuffer` without COOP and COEP headers, and those headers would break pages of the Hub that share the origin (M2), so the main path uses the service worker bridge.

---

## 6. Storage and persistence

| Place           | What                                                | How it is kept                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/data`         | the user's home and installed programs              | the SDK data disk, with a lock (one tab owns it; a second tab gets an in-memory copy). WebKit: OPFS (`kwdisk/kwdata-v1`, written by the kernel Worker, no page copy of written blocks; DATA-OPFS/DATA-OPFS2); other browsers: IndexedDB. A saved IndexedDB disk is moved to OPFS at the first start (the SDK's `migrateDataDisk`, 4 MiB batches, quota checked first; the IndexedDB blocks are removed after a good boot). The disk size is a Settings slider |
| OPFS swap disk  | swap pages only                                     | private browser storage, deleted at boot and on `pagehide` (S4)                                                                                                                                                                                                                                                                                                                                                                                               |
| `/mnt/NAME`     | a folder of the device                              | read in 1 MB pieces with `File.slice`, one LRU cache of at most 16 MB, read-ahead of 4 pieces; never the whole file in RAM                                                                                                                                                                                                                                                                                                                                    |
| `/mnt/browser`  | writable, a **copy** in OPFS                        | exists only if a write probe passes; otherwise it is empty and read-only and the message says to use Export/Import (M14b)                                                                                                                                                                                                                                                                                                                                     |
| Export / Import | a file or folder (as `.tar`) to and from the device | reuse the Files panel and the sliced upload                                                                                                                                                                                                                                                                                                                                                                                                                   |

**The browser's quota decides the real room.** The disk says 4 GB, but the browser may let the site keep less (CI WebKit: about 1 GB in all, 362 MB left for `/data`). Past it, a write failed with `QuotaExceededError` and ext4 remounted `/data` read-only (STAB-BIG). Now the page sends the room (quota - usage - the swap disk - a margin) to the guest, and `inksoc-uk-setup` holds the rest in a `fallocate` reserve file (`/data/.inksoc-reserve`, no data written, costs nothing in the browser): a big write ends with `No space left on device` and `/data` stays writable. `cat /run/inksoc-room` shows the room. Measured [CI-WebKit]: 1 GB in `~` on OPFS = page memory 0.7-1.0 GB (IndexedDB: 4.1-5.6 GB), write 18-31 MB/s (IndexedDB 2-3.5), 4-14 MB/s near the room; a 16 MB disk moved in under a second.

**Why Safari cannot write back.** WebKit has no `showDirectoryPicker`, gives no writable handle for a chosen folder, and OPFS is private. A read-write bridge is **impossible** in plain Safari (B1, `docs/MNT-BRIDGE.md`). So on WebKit the mount is a lazy read-only view; changes are written into an overlay and a banner lists them; **Save changes** hands them over through the Share sheet or a download. Desktop Chromium and the XeOS host (which adds its own picker) get the real folder: dirty 64 KB extents are written back. Measured [CI-Node]: a 4.5 GiB virtual file read by `dd` and `sha256sum` without loading it, only about 6 MB read from the host per `dd` call (M4).

**What survives.** Closing or reloading the tab keeps files in `/data`, installed packages and settings. A killed tab (for example by low memory) loses the **running session**: programs, shell, anything in RAM. Safari may erase all site data after about 7 days unused: Export often. **Reminder (C2):** when the page is not a Home Screen app (`navigator.standalone` and `display-mode: standalone` both false), not inside the Hub (`?inkos=1`), the home folder has a non-hidden file and the last Export (a time kept in `localStorage`) is older than 3 days or missing, a small non-blocking banner offers _Export now_ or _Later_ (snooze 3 days). Settings > Memory shows `navigator.storage.persisted()` ("Storage kept: yes/no").

**How the user uses it.** Open the menu: Files to upload and download; Mount to pick a folder (`/mnt`); Export to keep a backup; Settings > Memory for swap and RAM; `memtest 3G` in the terminal to prove a device handles big memory.

---

## 7. Network

### 7.1 Why a relay

A browser page cannot open a raw TCP or UDP socket. It has `fetch` and WebSocket only. The guest's kernel has a real TCP/IP stack, so its packets are carried over a WebSocket to a **Wisp relay**, a server that opens the real sockets. TLS is done inside the guest (see D1's note below).

### 7.2 Which relay

- **Order (item R1, `uk-relay.js` `pickRelay`)**: the page tries the relays one by one, each for at most 4 s (WebSocket open plus the Wisp CONTINUE packet), and gives the SDK only the first that answers (the SDK raced a list and took the fastest to answer; since APK-SLOW a small patch, `tools/patch-unkernel-relay.mjs`, makes the list an order: the next relay is opened when the one before fails or is silent for 3 s. It matters when our relay is late, BOOT-4G: the list is then anura, mercurywork, and mercurywork's 0.5 MB/s used to win about half the starts). (1) our own relay `wss://wisp.feitores-varanda-0a.workers.dev/` (source `relay/worker.js`, Cloudflare Worker on a separate account, not the Hub's), (2) `wss://anura.pro/`, (3) `wss://wisp.mercurywork.shop/v86/` as the last resort. The three are "ours/known": no banner (SEC3). Why: N3 measured, one raw Wisp stream, 24 MB file: mercurywork 0.48 MB/s, anura 33 MB/s, curl direct 377 MB/s [CI-WebKit runner], so the old default relay was the bottleneck.
- **Our code in the engine's Workers (`uk-worker-text.js`)**: the engine makes its Workers from a text. The memory probe (`gcprobe.js`), the relay sessions (`relaymux.js`) and the tail-call choice put code in front of it, all through this one file: each once, also when a start that failed is tried again in the same page.
- **During the session (item NET-DROP, `relaymux.js`)**: one session on our relay opens **50** guest connections (25 to a Cloudflare-hosted host), then answers every new one with CLOSE 0x42 while it lives (measured 22/12 on `wisp-ci`; the numbers fit the free plan's 50 outgoing requests per Worker call). The SDK keeps one session, so the guest had no new connection until a reload. The SDK's WebSocket is now a front over several real sessions: after 15 to 20 connections (our relay), 96 MB, a refusal for limits or no answer, new connections go to a new session and the old one stays until its last connection ends. The public relays stay behind ours for the whole session, so a relay that dies, answers 401 or says nothing is passed over; `gcprobe.js` runs in WebKit only, this runs everywhere. Seen in Settings, Network and in `window.__uk.relayLog`. Test: `tests/net-drop.mjs`.
- **Own relay locks** (`relay/README.md`): only Origin `https://hub.inkdos.workers.dev`, `https://inkdoshub.github.io`, `http://localhost[:port]`; private/loopback/link-local/CGNAT IP literals and localhost names refused; only ports 80, 443, 22, 9418 allowed (R3; so 25, 465, 587 and everything else refused); per WebSocket session at most 300 CONNECTs per minute (60 until 20/12) and 2 GB of data (R3, in-memory counters, over = CLOSE 0x49); at most 16 streams per socket; TCP only. A Worker cannot open sockets to Cloudflare-hosted hosts; since R2 only those streams (after every lock) are forwarded one by one through `wss://anura.pro/` inside the Worker (see `relay/README.md`, Fallback).
- **Relay token (R4)**: the Origin check alone can be forged by any non-browser client, so since R4 the own relay's WebSocket upgrade needs `?t=<token>` (else HTTP 401). The page (`uk-relay.js` `relayWithToken`) runs an invisible Cloudflare Turnstile check (script only from `challenges.cloudflare.com`, sitekey `0x4AAAAAAGeWfmyO-G3-w2yV`) while swap and disks are prepared, posts the response to the Worker's `POST /token` (siteverify with the widget secret) and gets `exp.HMAC-SHA256(RELAY_HMAC, exp)`, valid 10 min; it is reused for new connections until 60 s before it expires. Any failure (Turnstile blocked or unsupported, /token refused, 12 s timeout) drops the own relay from the list and the order continues with anura and mercurywork exactly as before; the terminal never depends on Turnstile. Not yet checked: Turnstile inside the cross-origin isolated Hub page (COEP `require-corp`); if its iframe is blocked there, the Hub silently uses anura.
- The public relay `wss://wisp.mercurywork.shop/v86/` was the only default before R1.
- An InkDOS Hub relay existed and was removed from the unkernel path on 30/11 (owner decision, `docs/history/GERENTE-until-2026-12-14.md`, section 9): a Cloudflare Worker cannot open sockets to Cloudflare hosts (TLS end-of-file on `hub.inkdos.workers.dev` itself), and a binary-message problem was found. The history is in the commits of the Hub repository `inkdoshub.github.io`, which was not readable from this worker session; the exact dates are therefore not repeated here. Some code (`HUB_WISP` in `unkernel.js`) still accepts that address as a known value.
- Earlier history (inkdoshub.github.io commits): the Hub tunnel was added on 5/11 on the Cloudflare Worker (Wisp for Linux, DNS over HTTPS); on 12/11 it read empty frames after Cloudflare started delivering binary WebSocket messages as Blob (fixed by reading them as ArrayBuffer), and the same day the Alpine terminal switched to the public relay only. Today `wss://hub.inkdos.workers.dev/net/wisp/` answers 404.
- `?wisp=` accepts only `wss://`; another relay shows a banner (SEC3). `?net=0` switches the network off.

### 7.3 Measured speed

| Path                                                                                                                                                                   | Number                                                                                                                                                           | Item              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Raw Wisp client, 1 stream, 24 MB http file, from the runner                                                                                                            | mercurywork 0.48, anura 33, curl direct 377 MB/s [CI-WebKit runner]                                                                                              | N3 round 1        |
| Own relay (R1), 24.4 MB http file                                                                                                                                      | raw Wisp client 17.4 MB/s, **guest `wget` 16.8 MB/s** [CI-WebKit 27.2]; anura guest 36, raw 109 (N3 round 2)                                                     | R1, N3            |
| Own relay after R2/R3 (live, 2 CI runs, R2b), 24.4 MB                                                                                                                  | raw 14.50 (3 reps) and 10.38 MB/s (5 reps, 2.9 to 12.5), guest `wget` 13.75 and 12.07 MB/s [CI-WebKit 27.2]: lower than R1 (regression likely, cause not proven) | R2b               |
| **Real iPad** (Safari, home Wi-Fi, 3/12, live R3 relay): `apk add --native python3` 7.1 MB in 2.5 s, `apk fix python3` 8.3 MB in 2.5 s, `apk add htop` 434 KB in 1.0 s | **2.8, 3.2 and 0.4 MB/s** (the last is latency-bound) [iPad-real]; about 4 to 5x below CI; cause (Wi-Fi/ISP versus relay distance) unknown                       | R2b               |
| Page JavaScript WebSocket alone                                                                                                                                        | 237 MB/s (local relay), 199 MB/s (public) [CI-WebKit]                                                                                                            | N1                |
| Guest `wget` through a local relay                                                                                                                                     | 53 (cold) to 105 (warm) MB/s [CI-WebKit]                                                                                                                         | N1                |
| Guest `wget` through the public relay                                                                                                                                  | **0.57 to 1.24 MB/s** [CI-WebKit]; page idle 99.6 to 99.8%                                                                                                       | N1, N1b, N2       |
| Public relay on a dev machine, **per WebSocket**                                                                                                                       | 0.46 MB/s with 1 or 4 streams alike; 4 sockets together 1.86 MB/s; another candidate (anura) 1.5 MB/s                                                            | N2, [dev machine] |
| Gaps between messages                                                                                                                                                  | one message of about 62 KB every 131 ms, regular; the guest's TCP window never zero (0 of 977 packets)                                                           | N1b               |

Reading: the slowness is on the relay side (pacing per WebSocket), medium confidence (N1b's control run failed). It is not the page, not the SDK copies, not the disk (41 MB/s `dd`, N1b).

### 7.4 Limits and workarounds

- **CORS.** A page `fetch` works only for hosts that send `Access-Control-Allow-Origin`: npm and PyPI do (`*`); the Alpine CDN, GitHub releases, `downloads.claude.ai` do not (D1, M11b).
- **`dl URL [OUT]`** (D2): downloads through the browser inside the program's Worker (2 MB `Range` pieces, one guest write each) for `registry.npmjs.org`, `files.pythonhosted.org`, `pypi.org`, and `site:PATH` = a file of InkShell's own site (same origin; WINE-FEX-PKG). Measured [CI-WebKit], 33.7 MB PyPI wheel: **26 to 62 MB/s** end to end, against 0.58 MB/s for `wget` over Wisp; sha256 equal. D1: page `fetch` 92 to 99 MB/s (stream), 128 MB/s (arrayBuffer). The memory caveat is real (section 5): +158 to +290 MB of web PSS per 34 MB; do not chain several 100 MB downloads on an iPad.
- **Same-origin mirror** (M11d): big catalog `.wasm` files are fetched by the page from GitHub Pages, no relay.
- **No inbound.** Servers started in the guest are reachable only inside the terminal.
- **Guest TLS.** The guest has no TLS client of its own in the plain image: `wget https` hung, `curl` was a shim (D1). The WASM catalog provides curl and Python with TLS through the bridge (item 82, 76).

- **Phase timing (item P1)**: on a terminal, the `apk` wrapper ends `apk add|upgrade|fix|update` with `apk: download 24.4 MB in 1.5 s (16.3 MB/s) | install 2.1 s | total 3.8 s`; download = the window where the guest rx counter grew (sampled every 0.5 s), install = total minus download, so slow download points at the relay and slow install at swap/disk.

### 7.5 A download, step by step

```mermaid
sequenceDiagram
  participant U as User in terminal
  participant G as Guest program
  participant K as Kernel and SDK Worker
  participant R as Wisp relay
  participant S as Server
  Note over U,S: Path A: apk add, wget. About 0.5 MB/s
  U->>G: wget URL
  G->>K: TCP through the NIC
  K->>R: Wisp frames over a WebSocket
  R->>S: real TCP
  S-->>R: bytes
  R-->>K: one message about every 131 ms
  K-->>G: frames, about 3 bytes of JS garbage per byte
  Note over U,S: Path B: dl, npm and PyPI. 26 to 62 MB/s
  U->>G: dl URL
  G->>K: ask the program Worker
  K->>S: fetch with 2 MB Range pieces, from the browser
  S-->>K: bytes
  K-->>G: write into the guest file
```

### 7.6 Results and what is left

- **N3** (PR #270, measure only) [CI-WebKit 27.2], 24.4 MB http apk, 3 reps interleaved, median MB/s: raw Wisp client mercurywork 0.48, anura 108.85; guest `wget` mercurywork 0.60 (wispcopy 0.55), anura 36.11 (wispcopy 33.48). Verdict: the old limit was the **relay**, not our client; F1's `wispcopy` gives no gain (stays off).
- **R1** (PR #272): own relay first, guest `wget` 16.8 MB/s (about 30x the old 0.5 MB/s); anura second, mercurywork last.
- **R2** (Cloudflare-hosted hosts): fixed. `connect()` still fails for them; the Worker then pipes that stream through anura (per-stream fallback, locks first). Measured numbers: ROADMAP row R2.
- **RELAY-FALLBACK** (22/12): one WebSocket per public relay for a whole session instead of one per stream, anura or mercurywork, with new tries before the server's first byte. Numbers and rules: `relay/README.md`, Fallback.

---

## 8. Testing method and licenses

### 8.1 Testing

- Tests run **only on GitHub Actions**: `test.yml` is a light Linux test on every pull request; there is one measurement workflow per item (`m10-memory-parts.yml`, `s3-swap.yml`, `f4-guest-ram.yml`, `d2-dl.yml` and others); benchmarks in `bench.yml`.
- Browsers: Playwright WebKit (27.2 for the new engine; 18.2 in older rows), Playwright Chromium (131, 140, 159 in different rows), Node 24, and real Safari 27.2 on a macOS runner for two items (T4, C2).
- Playwright WebKit on Linux is **not** Safari on iPad: memory behavior, quotas and speed can differ. The tag on each number says where it was taken. A final check on the owner's iPad (`inkcheck`, `memtest 3G`) is by hand.
- Every job ends with a `=== SUMMARY ===` block; a bot comment on the pull request collects the summaries.
- Each item has a cap on CI rounds (2 x points) and "no gain means not done": items that failed are recorded as `travado` or `descartado` with their numbers (for example M11, M17, F1, F2b, N2 in this document).

### 8.2 Licenses

| Part                                                        | License                                                                                                                                             |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| InkShell's own code: page, bridge, catalog tooling, scripts | MIT                                                                                                                                                 |
| unkernel SDK                                                | MIT                                                                                                                                                 |
| unkernel kernel (`unkernel.wasm`)                           | GPL-2.0, a separate piece; source: the pithings/unkernel repository at the version used                                                             |
| Catalog programs                                            | each their own (GPL, LGPL, BSD, Apache and others); GPL programs are separate `.wasm` files downloaded on demand, with source and patches published |
| Alpine Linux, busybox                                       | per package; busybox GPL-2.0                                                                                                                        |

Rule of the project (`CLAUDE.md`): GPL code never enters the page, the worker or the bridge. The owner authorized the GPL-2.0 kernel as the engine on 29/11. Full inventory: [THIRD_PARTY_LICENSES.md](../THIRD_PARTY_LICENSES.md).

---

Related documents: [README](../README.md), [ROADMAP](../ROADMAP.md) (open items; all past items and numbers in [history](history/ROADMAP-until-2026-12-31.md) and [older](history/ROADMAP-until-2026-12-14.md)), [LIMITS](LIMITS.md), [MNT-BRIDGE](MNT-BRIDGE.md), [DEVICE-CHECK](DEVICE-CHECK.md), [INKTOOLS](INKTOOLS.md).
