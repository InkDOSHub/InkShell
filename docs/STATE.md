# Open items

One line per open item. Update it in the item's PR; delete it when merged or dropped. Updated: 2027-01-01.

| item | branch/PR | next step | blocker |
|---|---|---|---|
| WEBCODECS-BITRATE | #1043 (was on #1039, closed) | redo on main when video is back on the list | off the priority list |
| JIT1-TAG | branch `claude/jit1-reference` | tag `jit1-reference` at e2813f77 before deleting any branch | - |
| CORES-DEFAULT check | merged #1083 | one long iPhone session at the new default (`bench --par 4`, then normal use) | owner |
| MEM-RELOAD-CONTROL | none | the chromium "no fix" control row no longer shows the fault (failed on #1078 and #1040 heads); make the control reproduce it or mark it report-only with the reason | - |
| WEBKIT-AB | none yet | CI workflow with paired main/head WebKit runs; measure main-vs-main noise before using it for merges | - |
| DX9 | `claude/dx9-measure-1798770000` (`docs/briefs/DX9.md`) | owner 01/01: path D (kwvk features for DXVK D3D9, then D3D11); step 2 = kwvk rows 1-7 of the brief's section 5 | page: Direct3DCreate9 NULL was the trim removing libgallium/libLLVM (fixed); llvmpipe `d3d9 OK` not yet seen |
| KWVK-D3D9-B | this PR (`claude/kwvk-d3d9-b-1798820000`) | path D rows 4-6: kwvk reports fillModeNonSolid, shaderCullDistance (where clip-distances is), shaderStorageImageWriteWithoutFormat; merge if vk-on (incl. the new drawn-pixels job) is green and vk-scan-cts passes as many as main (167/328) | CI runs |
| KWVK-7A | this PR (`kwvk-7a-dense-locations`) | path D row 7a: the renderer renumbers a pipeline's vertex inputs (and attribute locations) and vertex outputs / fragment inputs to 0..N-1 when one is 16 or more (DXVK's D3D9 linker slots); merge if vk-on (incl. the drawn location-20 check) is green and vk-scan-cts matches main; DXVK page run: DXVK's fixed-function vertex shader declares 18 inputs (locations 0-17, unused ones on dummy binding 16), refused as more than 16; next: count only the inputs the entry point reads, then row 7b (32-bit placed mapping) | - |
| KWVK-GUEST-FIND | #1092 (`kwvk-guest-find`) | merge; then why Zink (edge Mesa 26.3.3) still fails `eglInitialize` on kwvk (a report row, `zink-why`) | - |
| DX9-PHONE | this PR (`dx9-phone`) | owner's device check: page with `&wl=1`, then `winefex-test d3d9` (D3D9 sample on llvmpipe, 64 + 32-bit, `ms_per_frame`) | owner's iPhone run |
| WINEFEX-RESTORE | this PR (`claude/winefex-restore-1798850000`) | `winefex-setup` brings back the Direct3D/OpenGL files an older setup trimmed (`apk fix`), and `wineboot -u` adds them to `~/.wine` | owner's iPhone: `winefex-setup && winefex-test d3d9` |
| WASM-NATIVE | none yet | Wine parts and graphics as direct wasm, heaviest first, each measured against the aarch64 build | after WINE-HELLO |
| DXVK-D3D9-TRY | this PR (`dxvk-d3d9-try`) | first run done (`docs/briefs/DX9.md` "DXVK on kwvk: first run"): 64-bit clear OK through DXVK, triangle refused (vertex location 16); 32-bit CreateDevice fails (WoW64 mapping). Next: kwvk rows 7a, 7b | - |
| DATA-WRITE-ERRORS | branch `claude/data-write-errors-1798790000` | review and merge: folder close() warns and keeps unsaved changes; empty catches on user-data writes reviewed | - |

Stage 4 done 01/01: owner's iPhone (4 CPUs, 1024 MB) `winefex-setup && winefex-test`: hello64 loop_ms=200, hello32 loop_ms=237, apk 424 MB in 46 s (#1087).
