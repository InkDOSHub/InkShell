# Open items

One line per open item. Update it in the item's PR; delete it when merged or dropped. Updated: 2026-12-31.

| item | branch/PR | next step | blocker |
|---|---|---|---|
| X86-LSE2 | `claude/jit2-lse2-1798715862` (no PR) | finish build 53008219704, item tests, open PR; pass = hello64 with default FEX (TSO on) in WebKit and Chromium, no WebKit loss; use the 6 A/B rounds, redo only 6 if the new binary voids them | - |
| WINE-HELLO | `docs/history/x86-wine-fex-ci.md` (#1081) | hello64 and hello32 in the page with FEX defaults, WebKit and Chromium, 1 and N cores | hello64: needs X86-LSE2; hello32: i386 load path empty in the page (not found yet); then owner's iPhone |
| X86-WINE-WEBKIT | #1077 | redo on main | conflicts with main |
| X86-WINE-GARBAGE | #1078 | redo on main after #1077 | WebKit hello-page 5/6, not reliable yet |
| X86-V2-FLAGS | #1060 | redo on main after #1078 | conflicts with main |
| X86-TIDY step 2 | #1040 | redo on main after #1078 | conflicts with main |
| PROTON-P1 | #1027 | decide: merge or close, one line why | - |
| VERIFY-INKSHELL | #1036 | decide: merge or close, one line why (trial) | - |
| WEBCODECS-ROUTE | #1039 | decide: merge or close, one line why | conflicts with main |
| WEBCODECS-BITRATE | #1043 (on #1039) | decide: merge or close, one line why | follows #1039 |
| X86-WINE-PAGE | #1055 | decide: merge or close, one line why | conflicts with main |
| JIT1-TAG | branch `claude/jit1-reference` | tag `jit1-reference` at e2813f77 before deleting any branch | - |
| DOCS-RESET | this PR | owner reads the text; then merge and close #1032 #1033 #1034 #1037 | owner |
| CORES-DEFAULT check | merged #1083 | one long iPhone session at the new default (`bench --par 4`, then normal use) | owner |
| WEBKIT-AB | none yet | CI workflow with paired main/head WebKit runs; measure main-vs-main noise before using it for merges | - |
| DX9 | none yet | measure Zink's GL version on kwvk, compare DXVK 1.10.x / DXVK-macOS needs, pick the path for the first D3D sample | after WINE-HELLO |
| WASM-NATIVE | none yet | Wine parts and graphics as direct wasm, heaviest first, each measured against the aarch64 build | after WINE-HELLO |
