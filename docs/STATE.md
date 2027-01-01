# Open items

One line per open item. Update it in the item's PR; delete it when merged or dropped. Updated: 2027-01-01.

| item | branch/PR | next step | blocker |
|---|---|---|---|
| WEBCODECS-BITRATE | #1043 (was on #1039, closed) | redo on main when video is back on the list | off the priority list |
| JIT1-TAG | branch `claude/jit1-reference` | tag `jit1-reference` at e2813f77 before deleting any branch | - |
| MEM-RELOAD-CONTROL | none | the chromium "no fix" control row no longer shows the fault (failed on #1078 and #1040 heads); make the control reproduce it or mark it report-only with the reason | - |
| WEBKIT-AB | none yet | CI workflow with paired main/head WebKit runs; measure main-vs-main noise before using it for merges | - |
| KWVK-7C | branch `claude/kwkv-7c-null-vertex-buffer` | pipeline vertex binding with no buffer bound (VK_NULL_HANDLE: DXVK's compacted dummy stream for the attributes a vertex declaration lacks) gets a zero vertex buffer, a null handle in vkCmdBindVertexBuffers unbinds (`tests/kwvk-7c.mjs` 16/16). [container-Chromium, SwiftShader, 01/01]: `d3d9 OK bits=64 clear=ff8000 tri=0000ff frames=10 ms_per_frame=12.94` via DXVK on kwvk (32-bit still CreateDevice, KWVK-7B). Next: owner runs `DXVK=1` d3d9clear on the iPhone (Safari WebGPU) | - |
| KWVK-7B | none | `VK_EXT_map_memory_placed` in kwvk, so DXVK 32-bit passes CreateDevice (`docs/briefs/DX9.md`) | after KWVK-7C |
| SAFARI-VK-FEATURES | none | owner runs the vulkaninfo feature list on the iPhone; rows 8-10 of the DX9 brief where Safari lacks them | owner |
| MEMORY-4CORES | none | deferred by the owner 01/01 (WebKit garbage with 4 cores; 1 GB guest peaks ~1.4 GB, owner uses 700-768 MB). [iPhone 01/01, 768 MB]: roomtest closed the tab at +1408 MB; memtest 3G OK twice, write 1505/1312 MB/s, read back 151/119 MB/s, 357 MB zram + 2380 MB disk swap | owner: later |
| BENCH-GREP-1CPU | none | [iPhone 01/01] bench's fast grep takes ~1040 ms with 1 CPU in 3 of 3 runs (4 CPUs: 9-10 ms); xbench's grep-40mb with the same binary is 0 ms at 1 CPU. The cause is in how bench runs grep at 1 CPU; small | after DX9 |
| ZINK-EGL | none | report only: edge Mesa 26.3.3 Zink fails `eglInitialize` on kwvk (`zink-why` row); path A not chosen | - |
| SED-SPEED | none | [iPhone 01/01, 4 CPUs, 768 MB] xbench total 4090 ms; `sed-replace` 1650 ms (40% of the total) and `200-cmd-starts` 810 ms (20%); find why sed is slow (which sed runs, wasm or BusyBox; the pattern) and compare with native; after DX9 (owner: "Sim") | after DX9 |
| WASM-NATIVE | none yet | Wine parts and graphics as direct wasm, heaviest first, each measured against the aarch64 build | after DX9 |

Stage 4 done 01/01: owner's iPhone (4 CPUs, 1024 MB) `winefex-setup && winefex-test`: hello64 loop_ms=200, hello32 loop_ms=237, apk 424 MB in 46 s (#1087).
Stage 5 (DX9) 01/01: owner's iPhone `winefex-test d3d9` (WineD3D, CPU): 64-bit 22.9 ms/frame, 32-bit 25.6 (#1095, #1098); DXVK on kwvk in Safari clears at 2.38 ms/frame (#1091-#1097).
CORES-DEFAULT closed 01/01 (owner: "Sim"): [iPhone, 768 MB] xbench total 1 CPU 4330/4090 ms, 4 CPUs 4090/4290 ms; bench BusyBox-only 1 CPU 21787/16354 ms, 4 CPUs 17089/17169 ms. Equal within run-to-run spread, so no single-task cost on the device; memory stays in MEMORY-4CORES.
