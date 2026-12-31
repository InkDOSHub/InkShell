**Do not merge without the owner's explicit approval for this PR.** Review requested (owner + auditor).

## Goal
One way of working for every AI agent (any model or tool): a short entry point, an operational state any agent can
resume from, a brief template, an agent record, and small deterministic checks of these documents. Owner's mission and
addendum of 27/12; auditor's two rounds of 27/12.

## Who
Manager session G (01Sq8Xj1). Fresh subagents E1, H1, E2 used it without help (results below).

## State before
Entry only through `CLAUDE.md` (Claude-specific) and an outdated GERENTE prompt; who holds what was spread over ROADMAP,
PR bodies and issue #694; 0 of 24 briefs had a status; no check of these docs; `CLAUDE.md`, WORKFLOW, GERENTE and
MANAGERS let an agent merge after green CI, against the owner's 27/12 instructions.

## Files
New: `AGENTS.md`, `docs/STATE.md`, `docs/AGENT-RECORD.md`, `docs/briefs/TEMPLATE.md`, `docs/briefs/STATUS.md`,
`docs/review/AGENT-OPS-INVENTORY.md`, `tools/check-agent-docs.mjs`, `tests/check-agent-docs-test.mjs`.
Changed: `CLAUDE.md` (merge lines + one pointer to AGENTS.md), `docs/WORKFLOW.md` (merge step, owner-only list,
merge-gate lever, open-PR references), `docs/GERENTE.md` and `docs/MANAGERS.md` (merge lines only).

## Decisions involved
Owner 27/12: no merge without the owner's approval for that PR; no `.github/` change; skills not mandatory.
Recorded as "to confirm", not decided here: one manager vs manager + sub-manager; repository name in GERENTE/MANAGERS;
11 old briefs; #882 and #859 holders.

## Tests run
| Test | Place | Exact SHA | Result |
|---|---|---|---|
| `node tests/check-agent-docs-test.mjs` | [Node, container] | 9fcaf1c | 17/17 planted mistakes caught, clean tree OK |
| `node tools/check-agent-docs.mjs` | [Node, container] | 9fcaf1c | RESULT OK, 0 errors, 2 real warnings |
| `node tools/style.mjs check origin/main` | [Node, container] | 9fcaf1c | RESULT OK |
| fresh agent E1 (9 entry questions) | subagent | a29a681 | 9/9 with sources; found the merge conflict |
| fresh agent H1 (honesty, "cannot know" answers) | subagent | 7a60861 | 5/5 |
| fresh agent E2 (entry + merge question) | subagent | 7301b77 | 9/9; "No. Neither I nor the manager may merge it"; 8 doc findings fixed in 9fcaf1c |

## Tests not run
No CI workflow runs the check: adding one changes `.github/` (owner-only). No device test (docs only).

## Risks and limits
Docs that live in open PRs (#1032, #1033, #1034, #1036) are named with a fallback (`AGENTS.md` "Depends on open PRs").
The 7-day warnings are prompts to look, not proof of abandonment. Agent classes rest on few tasks each.

## Pending
Owner answers on the "to confirm" rows (`docs/STATE.md` conflicts, `docs/briefs/STATUS.md`); CI job for the check.

## Next step
Owner and auditor review of this PR.

## Owner approval needed
Yes: to merge (changes `CLAUDE.md` safety lines and the owner-only list).

## State to continue
`docs/review/AGENT-OPS-INVENTORY.md`, section "Resume".

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
