# Open items

One line per open item. Update it in the item's PR; delete it when merged or dropped. Updated: 2027-01-01.

| item | branch/PR | next step | blocker |
|---|---|---|---|
| WINE-HELLO | WINE-FEX-PKG `claude/wine-fex-pkg` (PR soon) | one-command `winefex-setup` / `winefex-test`; page test WebKit then Chromium; then the owner's iPhone | guest does not see the new overlay files yet |
| X86-WINE-GARBAGE | #1078 | main merged (#1077 in); X86-M3 and CI green at the head before a merge | WebKit hello-page 5/6, not reliable yet |
| X86-TIDY step 2 | #1040 | redo on main | conflicts with main |
| WEBCODECS-BITRATE | #1043 (was on #1039, closed) | redo on main when video is back on the list | off the priority list |
| JIT1-TAG | branch `claude/jit1-reference` | tag `jit1-reference` at e2813f77 before deleting any branch | - |
| CORES-DEFAULT check | merged #1083 | one long iPhone session at the new default (`bench --par 4`, then normal use) | owner |
| WEBKIT-AB | none yet | CI workflow with paired main/head WebKit runs; measure main-vs-main noise before using it for merges | - |
| DX9 | `claude/dx9-measure-1798770000` (`docs/briefs/DX9.md`) | path A (WineD3D -> GL 2.1 Zink -> kwvk) chosen on code + native numbers; page runs `tests/dx9/d9-page.mjs` WebKit then Chromium: `d3d9 OK` on Zink | page runs pending |
| WASM-NATIVE | none yet | Wine parts and graphics as direct wasm, heaviest first, each measured against the aarch64 build | after WINE-HELLO |
