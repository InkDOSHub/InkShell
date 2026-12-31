## What
Step 1 of the docs reorganization the owner approved on 27/12: `docs/DECISIONS.md`, one row per owner decision that still shapes the work.

- Each row: date, decision, where the full text is (file and section, or commit), status.
- Status `active`, `superseded` (with what replaced it) or **`to confirm`**.
- `to confirm` = known only from the owner's chat or the deleted handoff branch, not from a file. Five rows; they hold only after the owner confirms them in this PR's review.
- Nothing is moved or rewritten: the file only points. No other file changes.

## For the owner's review
The `to confirm` rows:
1. merge-gate stays without `--merge` until 29/29 cases, regression tests and exact-head proof.
2. Reorganization steps 1-3 may start; 5-7 wait for review; 4, 8, 9 not authorized.
3. The owner's Steam login is never used by an agent.
4. Proton: audit only, docs first.
5. Video, ARM and network fronts closed like the 3D one (ROADMAP still lists WEBCODECS-VIDEO as "measure first": this one needs a yes or no).

Docs only; not merged without the owner's review.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
