# Work in progress (operational memory)

Who works on what now, so any agent can continue without the previous agent's conversation. One row per open item.
Update your row in the same PR as the work (last evidence, next action, how to resume). Remove the row when the item is
merged or dropped; the record then lives in `git log` and the PR. No secrets, tokens or private data here.
`node tools/check-agent-docs.mjs` checks this table (owner, next action, date, file overlaps).

Updated: 2026-12-27

## Items

| Item | Who | PR | Files | Last activity | Last evidence | Blocked by | Next action | Resume |
|---|---|---|---|---|---|---|---|---|
| SOAK-SVG-DOC | G 01Sq8Xj1 | #1031 | `tests/soak.mjs`, `tests/mem-reload.mjs` | 2026-12-27 | SOAK smoke 52129447346, MEM-RELOAD 52129447352 (no-fix case still caught) | owner review | owner decides merge | rerun SOAK smoke at the PR head; read the comment with run ids |
| DECISIONS | G 01Sq8Xj1 | #1032 | `docs/DECISIONS.md` | 2026-12-27 | docs only | owner review; 5 rows "to confirm" | owner confirms or rejects each "to confirm" row | edit rows only with a dated owner message as source |
| INDEX | G 01Sq8Xj1 | #1033 | `docs/INDEX.md` | 2026-12-27 | docs only | owner review | owner review | keep in step with `AGENTS.md` "Who decides" |
| PARTS | G 01Sq8Xj1 | #1034 | `docs/PARTS.md` | 2026-12-27 | docs only | owner review | owner review; then ARCHITECTURE split, one part per PR | the 3 gaps at the end of PARTS.md are open findings |
| MERGE-GATE-FIX | G 01Sq8Xj1 | #1035 | `tools/merge-gate.mjs`, `tests/merge-gate-sim.mjs`, `.github/workflows/merge-gate-sim.yml` | 2026-12-27 | MERGE-GATE-SIM 52130491897: 29/29 + 10/10 at 37b7720 | owner review (gate tool and workflow are owner-only) | owner code review | read-only use: `node tools/merge-gate.mjs N` (never `--merge`) |
| VERIFY-INKSHELL | G 01Sq8Xj1 | #1036 | `tools/verify.mjs`, `tests/lib/page.mjs`, `tests/verify-selftest.mjs`, `tests/verify/basic.json`, `docs/VERIFY.md`, `.claude/skills/verify-inkshell/SKILL.md`, `.github/workflows/verify.yml` | 2026-12-27 | VERIFY-INKSHELL 52137937940 at f811383: Chromium 5/5 13/13 3/3, WebKit 5/5 12/12 | owner review; 3 clarifications asked 27/12 (COEP origin, screenshot limit, CI anchor) | document the 3 clarifications | `node tests/verify-selftest.mjs --reps 5`; comment on #1036 lists run ids |
| PROTON-P1 | G 01Sq8Xj1 | #1027 | `docs/PROTON-AUDIT.md`, `tests/proton-p1.mjs`, `.github/workflows/proton-p1.yml` | 2026-12-27 | run 6: `wine64 cmd /c echo` OK on qemu-x86_64 (~350 s); x86run stops at `/proc/self/exe` | owner review | owner review (audit only, no product change) | PR body, section "State to continue" |
| AGENT-OPS | G 01Sq8Xj1 | (this branch) | `AGENTS.md`, `docs/STATE.md`, `docs/AGENT-RECORD.md`, `docs/briefs/TEMPLATE.md`, `tools/check-agent-docs.mjs`, `tests/check-agent-docs-test.mjs`, `docs/review/AGENT-OPS-INVENTORY.md` | 2026-12-27 | [Node, container] check test 12/12 (no CI run: no workflow for it); entry agent E1 9/9 at a29a681, citations re-checked | owner and auditor review; merge-authority conflict | honesty test, then owner review | `docs/review/AGENT-OPS-INVENTORY.md`, section "Resume" |
| JIT2-JUMPS | unknown (older session) | #882 | `tools/jit2/**`, `tests/jit-split/**`, `docs/JIT2-JUMPS.md` | 2026-12-23 | PR title: 65 -> 23 jumps per 1,000 instructions | pending classification | owner decides keep or close | PR body |
| DISK-CHROME | unknown (older session) | #859 | `app.js`, `unkernel.js`, `uk-disk.js`, `uk-env.js`, `tests/mem-reload.mjs`, others | 2026-12-23 | PR body | pending classification; touches `tests/mem-reload.mjs` like #1031 | owner decides keep or close | PR body |

## Conflicts and questions for the owner
| Found | Where | Status |
|---|---|---|
| #859 and #1031 both change `tests/mem-reload.mjs` | open PRs | whichever merges second must rebase and rerun MEM-RELOAD |
| Who merges: owner's instructions of 27/12 say no merge by agents; `CLAUDE.md` (Proteção: "pode juntar") and `docs/WORKFLOW.md` step 5 describe agent merges after green gates | authority docs (found by the fresh-agent entry test, 27/12) | owner decides; until then no agent merges (the stricter rule) |
| `ROADMAP.md` "Open or watching" mixes done and open rows, has no holder column | ROADMAP | holder now in this file; ROADMAP clean-up waits for owner review |
| `CLAUDE.md` says "one manager plus a sub-manager (issue #694)"; `docs/WORKFLOW.md` (27/12) says one account, one session | authority docs | to confirm by the owner; `CLAUDE.md` is owner-only |
| `docs/GERENTE.md` "Passagem 15/12" and its start prompt predate the one-account setup | GERENTE.md | stale; fix waits for INDEX (#1033) review |
| 24 briefs have no status field: which are active is unknown | `docs/briefs/` | pending classification, not invented |
