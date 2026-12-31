First lever from docs/WORKFLOW.md: the merge rule as a script, replacing the poll loops done by hand.

- `node tools/merge-gate.mjs PR [--wait] [--dispatch] [--merge]`
- It reads the PR's files to pick the gates: x86 (X86-M3, X86-MATRIX, Linux test, TIDY), relay (RELAY-FALLBACK, R1-R4, Linux test, TIDY), disk (DISK-CUT, DATA-OPFS, DISK-SAFE, START-PARTS, Linux test, TIDY), other code (Linux test, TIDY). Docs only means no gates (CLAUDE.md).
- Gate runs count only at the exact head: cancelled runs are ignored and the newest run per gate counts. Every other red run is named.
- `--merge` merges at that exact SHA only when every gate is green, the head hasn't moved, the PR is open and CONTROLE isn't PARAR. `--dispatch` starts X86-M3 (dispatch-only) when it's missing.
- Dry runs: #1028 (merged) shows its 4 x86 gates green and says "PR is merged"; #1027 (open, code) shows OK at its head; #1029 (docs) has no gates.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
