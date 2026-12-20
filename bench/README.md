# Tests you can run yourself

| File | What | How |
|---|---|---|
| [xeos.html](xeos.html) | What a browser gives a web terminal (XeOS against Safari): memory sharing and pressure, WebAssembly features, storage, memory ceiling, staying alive in the background, speed | open <https://hub.inkdos.workers.dev/InkShell/bench/xeos.html> in each browser, copy the summary |
| [gpu.html](gpu.html) | What a browser's WebGPU gives a Vulkan-on-WebGPU game layer (EXE-WEB F0): D3D11 slots against the GPU limits, the features a Vulkan/DXVK layer wants, draw calls per frame at 30/60 fps (simple and game-like), fill rate, compute GFLOPS, GPU memory ceiling | open <https://hub.inkdos.workers.dev/InkShell/bench/gpu.html> in Safari, XeOS and Chrome, run the tests, copy the summary |
| [seccheck.sh](seccheck.sh) | Read-only security check of the Linux inside InkShell (listeners, accounts, keys, startup hooks, changed programs) | in InkShell: `curl -sLo seccheck https://raw.githubusercontent.com/InkDOSHub/InkShell/main/bench/seccheck.sh; sh seccheck` |
| [memlimit.sh](memlimit.sh) | Memory pushed close to the limit: a memory disk filled to 85% of free RAM + swap by 4 writers in parallel while SQLite queries run, live bars for RAM / zram / swap disk / `/data` with peaks, every byte read back. Owner's iPhone 17 Pro Max (14/12): 6915 MB written and verified on 304 MB of RAM, swap disk peak 6697 MB, 3 min 10 s | in InkShell: `curl -sLo memlimit https://raw.githubusercontent.com/InkDOSHub/InkShell/main/bench/memlimit.sh; sh memlimit` (several minutes; keep the browser in front) |
| [realbench](../overlay/usr/local/bin/realbench) | 10 real tasks timed, the same script on InkShell, a-Shell, iSH, JSLinux, WebVM, Termux | [docs/COMPARE.md](../docs/COMPARE.md) |

Reports: [docs/SECURITY.md](../docs/SECURITY.md) (security review) and [docs/COMPARE.md](../docs/COMPARE.md) (results table).
