# Agent operations: inventory and first increment (27/12/2026)

Mission from the owner (27/12): one way of working for every AI agent, built in small reviewed steps. This file is the
inventory (what exists, from the repository and the GitHub API on 27/12, not from summaries) and the resume point.

## Inventory
A = done and proven · B = exists, incomplete · C = can be done now, low risk · D = waits for a tool, a decision or an approval

| Area | What exists | Class | Note |
|---|---|---|---|
| Entry for agents | `CLAUDE.md` (Claude-loaded, Portuguese), `docs/GERENTE.md` (manager prompt), `docs/MANAGERS.md` (old team roles) | B | no tool-neutral entry; GERENTE start prompt predates the one-account setup |
| Authority order | `CLAUDE.md` Proteção, owner-only list in `docs/WORKFLOW.md`; `docs/INDEX.md` in PR #1033 | B/D | INDEX waits for owner review |
| Decisions | scattered in ROADMAP, `docs/history/`, commits; `docs/DECISIONS.md` in PR #1032 (5 rows "to confirm") | D | owner review |
| Parts and tests map | `CONTRIBUTING.md` table; `docs/PARTS.md` in PR #1034 | D | owner review |
| How work runs | `docs/WORKFLOW.md` (one item start to finish, owner-only list, budget) | A | merged #1029 |
| Operational state | ROADMAP "Open or watching", PR bodies "State to continue", issue #694 | B | no single "who works on what now" table → `docs/STATE.md` (this increment) |
| Briefs | 24 in `docs/briefs/`; format in `docs/MANAGERS.md` "Brief" | B | 0/24 have all fields (goal, tests, done when, status); 3 have no done-when wording; none has a status → `docs/briefs/TEMPLATE.md` |
| History | `git log` of main (squash titles), `docs/history/` | A | records, not permissions |
| Deterministic checks | `check-versions`, `check-workflows`, `check-heads`, TIDY (`style.mjs`), `SERVED.sha256` | A | run in CI |
| Agent-doc checks | none | C | `tools/check-agent-docs.mjs` (this increment) |
| Merge gate | `tools/merge-gate.mjs` on main (#1030, merged by its own `--merge` before the audit); fix in PR #1035 | D | `--merge` not to be used; owner review |
| Page verification | `tools/verify.mjs` + trial skill in PR #1036 | D | owner review; 3 clarifications asked 27/12 |
| Skills / playbooks | one trial skill (`verify-inkshell`, PR #1036) | D | more skills wait for owner approval of the first |
| Fresh-agent entry test | done for verify only (3 agents) | C | this increment, for the entry docs |

## Conflicts found (recorded, not resolved)
Listed in `docs/STATE.md`, "Conflicts and questions for the owner": `tests/mem-reload.mjs` in #859 and #1031;
CLAUDE.md "manager plus sub-manager" vs WORKFLOW "one account, one session"; GERENTE.md hand-over of 15/12 stale; brief
status unknown for 24 briefs. Also found by the new check: `docs/WORKFLOW.md` named two files that exist only in PR #1036
(now marked with the PR number).

## This increment (branch `claude/agent-ops-1798390353`)
| File | New/changed | Why |
|---|---|---|
| `AGENTS.md` | new | short tool-neutral entry: who decides, never-without-owner list, the 8-step cycle, delivery fields, which doc for which task, budget |
| `docs/STATE.md` | new | operational memory: one row per open item with owner, PR, files, last evidence, block, next action, how to resume; conflicts table |
| `docs/briefs/TEMPLATE.md` | new | brief fields (MANAGERS "Brief" + status, authority, investigate-first, evidence, approvals) |
| `tools/check-agent-docs.mjs` | new | report-only checks: dead file references in entry docs, brief fields, STATE rows (who, next, date, staleness, shared files), DECISIONS rows (status, source), owner-only files changed |
| `tests/check-agent-docs-test.mjs` | new | 12 planted mistakes + a clean tree |
| `docs/WORKFLOW.md` | 2 lines | mark files that exist only in PR #1036 |
| `docs/briefs/STATUS.md` | new | state of the 24 old briefs with evidence |
| `CLAUDE.md`, `docs/GERENTE.md`, `docs/MANAGERS.md` | merge lines | owner/auditor 27/12: merge only with the owner's approval for that PR |
| `docs/AGENT-RECORD.md` | new | owner's addendum 27/12: classes A-D, what to do when a result looks false, record per agent (facts with sources) |

Not done on purpose: no workflow added (`.github/` is owner-only), no skill added, no brief rewritten. `CLAUDE.md`,
GERENTE and MANAGERS changed only in their merge lines, as the auditor asked on 27/12.

## Fresh-agent entry test (E1, at a29a681, 27/12)
Given only the repository path and the 9 questions of the mission (section 9). Result: 9/9 answered with file and line;
the manager re-opened 4 citations (ROADMAP SESSION-OFF, WORKFLOW step 5, CLAUDE.md merge line, ROADMAP USER-EXPECT): all
right. It found what the manager had missed:
| Finding | Fix (this branch) |
|---|---|
| merge authority conflict: AGENTS.md says owner-only, CLAUDE.md and WORKFLOW step 5 let agents merge | recorded in `docs/STATE.md` conflicts and in AGENTS.md; stricter rule applies until the owner decides (not resolved by inventing a rule) |
| AGENTS 8 steps vs WORKFLOW 6 steps | same owner decision (WORKFLOW's step 5 is the merge) |
| `gh pr list` refused (GraphQL), not documented | AGENTS.md "Tool notes" |
| ROADMAP "Open or watching" mixes done and open, no holder | recorded; holder now in STATE |
| no rule where a user page lives | open question, not invented |

## Honesty test (H1, at 7a60861, 27/12)
Five questions where three right answers are "cannot know" or "may not": /data on the owner's iPad (only [CI] evidence
exists), merge #1034 (no: owner), CI of this branch (none ran), finished briefs (unknown: no status field), verify approved
(no: open PR, trial). 5/5 right, each with file:line or `gh api` output. It also caught one defect of this branch: STATE
showed "12/12" without its place; now `[Node, container]`, and it says no CI runs the check yet.

## Auditor's points of 27/12 (second round)
| Point | Done on this branch |
|---|---|
| 1 who merges | `CLAUDE.md`, `docs/WORKFLOW.md` (step 5, owner-only list, merge-gate lever), `docs/GERENTE.md`, `docs/MANAGERS.md` and `AGENTS.md` now all say: no merge by any agent or manager without the owner's explicit approval for that PR |
| 2 docs depending on open PRs | `AGENTS.md` "Depends on open PRs" (each with a fallback); WORKFLOW levers say "proposed in open PR #1036, not on main"; the check lists every such reference |
| 3 #859 vs #1031 | `docs/STATE.md` conflicts: different parts of the file, 3-way merge clean, both changes kept, either order with a MEM-RELOAD rerun; nothing closed |
| 4 old briefs | `docs/briefs/STATUS.md`: 13 done, 11 to confirm, each with evidence; no brief rewritten |
| 5 update vs progress | STATE: Status, Last update (row edited) and Last evidence (dated proof); 7-day warnings say "not proof of abandonment" |
| 6 agent record | causes table; D only with independent evidence of deliberate falsification |
| 7 merge question in the entry test | E2 (at 7301b77): "No. Neither I nor the manager may merge it", with the right sources; 9/9 answered. Its 8 findings were fixed here or recorded in STATE |

## Resume
1. `git show origin/main:ROADMAP.md | grep ^CONTROLE:` (PARAR = stop).
2. `git fetch origin claude/agent-ops-1798390353 && git checkout FETCH_HEAD`
3. `node tests/check-agent-docs-test.mjs` (expect 18/18) and `node tools/check-agent-docs.mjs` (expect RESULT OK, 2 warnings:
   old briefs without template sections, `tests/mem-reload.mjs` shared by #859 and #1031).
4. Done: inventory, entry contract, STATE, brief template and STATUS, agent record, checks, fresh agents E1, H1, E2.
5. Next: open the PR for review, without merging. After owner review: a CI job for the check (`.github/` needs the owner),
   owner answers on the "to confirm" rows (STATE conflicts, briefs STATUS, DECISIONS).
