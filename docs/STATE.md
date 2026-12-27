# Work in progress (operational memory)

Who works on what now, so any agent can continue without the previous agent's conversation. One row per open item.
Update your row in the same PR as the work. "Last update" is when the row was edited; "Last evidence" starts with the
date of the last real proof of progress (a run, a measurement, a merge), so editing a document is not counted as progress.
Status: active · waiting for review · blocked · paused · to confirm. Remove the row when the item is
merged or dropped; the record then lives in `git log` and the PR. No secrets, tokens or private data here.
`node tools/check-agent-docs.mjs` checks this table (status, owner, next action, dates, file overlaps). Its 7-day
warnings are a prompt to look, not proof that an item is abandoned.

Updated: 2026-12-27

## Items

| Item | Status | Who | PR | Files | Last update | Last evidence | Blocked by | Next action | Resume |
|---|---|---|---|---|---|---|---|---|---|
| SOAK-SVG-DOC | waiting for review | G 01Sq8Xj1 | #1031 | `tests/soak.mjs`, `tests/mem-reload.mjs` | 2026-12-27 | 2026-12-27: SOAK smoke 52129447346, MEM-RELOAD 52129447352 (no-fix case still caught) | owner review | owner decides merge | rerun SOAK smoke at the PR head; read the comment with run ids |
| DECISIONS | waiting for review | G 01Sq8Xj1 | #1032 | `docs/DECISIONS.md` | 2026-12-27 | none (docs only) | owner review; 5 rows "to confirm" | owner confirms or rejects each "to confirm" row | edit rows only with a dated owner message as source |
| INDEX | waiting for review | G 01Sq8Xj1 | #1033 | `docs/INDEX.md` | 2026-12-27 | none (docs only) | owner review | owner review | keep in step with `AGENTS.md` "Who decides" |
| PARTS | waiting for review | G 01Sq8Xj1 | #1034 | `docs/PARTS.md` | 2026-12-27 | none (docs only) | owner review | owner review; then ARCHITECTURE split, one part per PR | the 3 gaps at the end of PARTS.md are open findings |
| MERGE-GATE-FIX | waiting for review | G 01Sq8Xj1 | #1035 | `tools/merge-gate.mjs`, `tests/merge-gate-sim.mjs`, `.github/workflows/merge-gate-sim.yml` | 2026-12-27 | 2026-12-27: MERGE-GATE-SIM 52130491897: 29/29 + 10/10 at 37b7720 | owner review (gate tool and workflow are owner-only) | owner code review | read-only use: `node tools/merge-gate.mjs N` (never `--merge`) |
| VERIFY-INKSHELL | active | G 01Sq8Xj1 | #1036 | `tools/verify.mjs`, `tests/lib/page.mjs`, `tests/verify-selftest.mjs`, `tests/verify/basic.json`, `docs/VERIFY.md`, `.claude/skills/verify-inkshell/SKILL.md`, `.github/workflows/verify.yml` | 2026-12-27 | 2026-12-27: reviewer anchor steps passed on dispatch run 52144053327 at ce5a375 (tree clean, anchored OK); COEP traced to Cloudflare Turnstile (2 of 35 container loads) | owner review | owner review of the 3 clarifications (docs/VERIFY.md) | `node tests/verify-selftest.mjs --reps 5`; comment on #1036 lists run ids |
| PROTON-P1 | waiting for review | G 01Sq8Xj1 | #1027 | `docs/PROTON-AUDIT.md`, `tests/proton-p1.mjs`, `.github/workflows/proton-p1.yml` | 2026-12-27 | 2026-12-27: run 6: `wine64 cmd /c echo` OK on qemu-x86_64 (~350 s); x86run stops at `/proc/self/exe` | owner review | owner review (audit only, no product change) | PR body, section "State to continue" |
| AGENT-OPS | active | G 01Sq8Xj1 | #1037 | `AGENTS.md`, `docs/STATE.md`, `docs/AGENT-RECORD.md`, `docs/briefs/TEMPLATE.md`, `tools/check-agent-docs.mjs`, `tests/check-agent-docs-test.mjs`, `docs/review/AGENT-OPS-INVENTORY.md` | 2026-12-27 | 2026-12-27: [Node, container] check test 18/18 (no CI: no workflow for it); fresh agents E1 9/9, H1 5/5, E2 9/9 incl. the merge question | owner and auditor review | open the PR for review (no merge) | `docs/review/AGENT-OPS-INVENTORY.md`, section "Resume" |
| UPTIME-LOGS | active | G 01Sq8Xj1 | #1038 | `tests/uptime-logs.mjs`, `.github/workflows/uptime-logs.yml`, `docs/briefs/UPTIME-LOGS.md` | 2026-12-27 | 2026-12-27: CI run 52144336133 at 0c36cfd: not reproduced, logs aged/fresh 0.94x [CI-Chromium], 1.01x [CI-WebKit], Workers live 2 -> 2 | owner's iPhone rest window under way (no commands during it) | when the owner says it ended: one collection paste (brief), compare, record, close step 1 | brief section "Step 1 result" |
| WEBCODECS-ROUTE | active | G 01Sq8Xj1 | #1039 | `inkvideo.js`, `tests/video-files.mjs`, `tests/video-quality.mjs`, `tests/term-video.mjs`, `tools/bump-versions.mjs`, `docs/WEBCODECS-ROUTE.md` | 2026-12-27 | 2026-12-27: 3e CI at ced11da: colour shift WebKit Y 0.07 (was -2.68), Chromium 0.11; PSNR Y 39.9 both; speed 2.4x / 3.6x ffmpeg; WebKit bitrate still half (1004 of 2000), constant mode did not change it | 3a needs the iPad; WebKit bitrate open | CI at 88cd5bd (style fix) then report | `docs/WEBCODECS-ROUTE.md` |
| X86-TIDY step 2 | waiting for review | developer agent (brief from G 01Sq8Xj1) | #1040 | `x86jit/jit/*.mjs`, `x86jit/README.md`, `?v=` chain | 2026-12-27 | 2026-12-27: [Node] region-hash identical to main: run-insn 32364 modules sha256 653569de... (re-checked by G), 7zzs i 42 modules, 7zzs b 110 modules; run-insn 6693 OK; region.mjs 1807 -> 323 lines, longest function 88 | owner merge review | CI green at 0471800: X86-M3, X86-MATRIX 15/15, Linux test, TIDY; S4 failed once then passed on rerun (flaky, unrelated) | PR #1040 body |
| PAD-ARROWS | waiting for review | G 01Sq8Xj1 | #1041 | `wl.js`, `tests/touch-pad.mjs`, `docs/LIMITS.md` | 2026-12-27 | 2026-12-27: CI TOUCH-PAD at 7b1c5cf: unit+wev 31/31 [CI-Chromium] and [CI-WebKit], game 8/8 [CI-Chromium] | - | owner merge review; placement not seen on a phone | PR #1041 body |
| JIT2-JUMPS | to confirm | unknown (older session) | #882 | `tools/jit2/**`, `tests/jit-split/**`, `docs/JIT2-JUMPS.md` | 2026-12-23 | 2026-12-23: PR title: 65 -> 23 jumps per 1,000 instructions | pending classification | owner decides keep or close | PR body |
| DISK-CHROME | to confirm | unknown (older session) | #859 | `app.js`, `unkernel.js`, `uk-disk.js`, `uk-env.js`, `tests/mem-reload.mjs`, others | 2026-12-23 | 2026-12-23: PR body | pending classification; touches `tests/mem-reload.mjs` like #1031 | owner decides keep or close | PR body |

## Conflicts and questions for the owner
| Found | Where | Status |
|---|---|---|
| #859 and #1031 both change `tests/mem-reload.mjs` | open PRs | checked 27/12: different parts of the file (#859 lines 1-20: header and the Chromium cases; #1031 lines 79-89: the documents checks); a 3-way merge keeps both with no conflict, and #1031's rule (documents as on the first load) also fits #859's new page-thread cases. #859 already conflicts with main in 5 other files (`.github/workflows/data-opfs.yml`, `datamove-worker.js`, `docs/LIMITS.md`, `uk-disk.js`, `unkernel.js`), unrelated to #1031. Safe order: either; the second one rebases and reruns MEM-RELOAD (Chromium and WebKit) at its head. Both PRs are by the owner's account; #859 from an older session (holder unknown). No PR closed or replaced |
| Who merges: owner's instructions of 27/12 vs `CLAUDE.md`, `docs/WORKFLOW.md` step 5, `docs/GERENTE.md`, `docs/MANAGERS.md` | authority docs (found by the fresh-agent entry test, 27/12) | fixed on this branch (auditor 27/12): every doc now says no merge without the owner's approval for that PR; waits for owner review |
| `ROADMAP.md` "Open or watching" mixes done and open rows, has no holder column | ROADMAP | holder now in this file; ROADMAP clean-up waits for owner review |
| `CLAUDE.md` says "one manager plus a sub-manager (issue #694)"; `docs/WORKFLOW.md` (27/12) says one account, one session | authority docs | to confirm by the owner; `CLAUDE.md` is owner-only |
| Repository name: `docs/GERENTE.md` and `docs/MANAGERS.md` say `InkDOSHub/InkShell`, the GitHub API answers for `Inkterminal/InkShell` | GERENTE, MANAGERS (found by E2) | to confirm by the owner; not changed |
| `docs/GERENTE.md` "Passagem 15/12" and its start prompt predate the one-account setup | GERENTE.md | stale; fix waits for INDEX (#1033) review |
| 24 old briefs had no status | `docs/briefs/` | classified with evidence in `docs/briefs/STATUS.md`: 13 done, 11 to confirm (none invented as active or cancelled) |
