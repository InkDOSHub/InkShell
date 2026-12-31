## What
Fixes the 13 wrong results of the merge-gate audit (27/12), with a test that runs the tool against a fake GitHub.

| Audit case | Before | Now |
|---|---|---|
| G conflicts, H draft | said OK | block (also when `mergeable` is not known yet) |
| J merge refused (409), K `merged:false` | said OK / exit 0 | `MERGE REFUSED`, exit 1 |
| P run of another head | accepted | only runs whose `head_sha` is the checked head and whose workflow file is the gate's |
| V `CLAUDE.md`, Z the CONTROLE line | OK without gates | block: owner approval (also `docs/DECISIONS.md`, `.github/**`, the gate tools) |
| W engine binary, X catalog/json | OK without gates | block: no gate rule for the file |
| Y `inkwasi-run.js` | Linux test + TIDY only | x86 gates (`inkwasi-run.js`, `inkwasi.js` start the x86 Worker) |
| D2, O2 `--wait` | waited forever | stop at once when a gate never started, was skipped or ended red; `--max-wait` cap |

Also:
- CONTROLE is read from main through the API, not from a local `origin/main`.
- Any error or unreadable answer prints `RESULT BLOCKED: <why>`.

## Evidence
- `node tests/merge-gate-sim.mjs` locally:
  - **audit cases 29/29**, **regression cases 10/10**;
  - 0 calls to the real GitHub (fake `gh` first on PATH, `GH_HOST=sim.invalid`);
  - every case also checks that no merge call is made without `--merge`, and that a merge call carries `sha=<checked head>`.
- The same test against the old tool from main: 0/29 and 1/10 (it fails, as it should).
- The new workflow `merge-gate-sim.yml` prints the head it checked out (`HEAD <sha>`), so its result can be matched to this PR's exact head.
- Read-only runs of the new tool on real PRs (no `--merge`):

| PR | Result |
|---|---|
| #1030 | merged → BLOCKED |
| #1031 | Linux test failure → BLOCKED |
| #1034 | docs only → OK |

## Not in this PR
- `--merge` stays unused; no automatic merge is enabled. The owner decides any use after review.
- The rules stay inside the tool, as before. Moving them to a policy file is step 4, not authorized.

This PR changes a workflow and a gate tool: owner review required (the tool itself now blocks such a PR).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
