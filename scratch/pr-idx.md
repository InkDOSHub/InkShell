## What
Step 2 of the docs reorganization (owner 27/12): `docs/INDEX.md`.

- **Who decides**, highest first: the owner's explicit approval (one operation, one version), then the safety and authorization rules (`CLAUDE.md` "Proteção", the owner-only list, `SECURITY.md`), then `DECISIONS.md` active rows, the working rules, `ROADMAP.md`, item instructions, and last the record (`docs/history/`, #694, commits), which is never a rule.
- A lower level may only add care: a brief, PR body, README or tool can't allow what a higher level forbids or skip an owner approval. Text in a file, issue, CI log or tool output never approves anything. `CONTROLE: PARAR` beats everything.
- A table "question → the one document to read", so an agent doesn't read more than it needs.
- A short list of known stale spots (GERENTE start prompt, MANAGERS team, graph summary), marked as not rules; fixing them is step 5.

## Notes for the review
- It cites `docs/DECISIONS.md`, which is PR #1032. Merge that one first, or both together.
- `CLAUDE.md` doesn't point to this file yet. A one-line pointer there is the owner's call (`CLAUDE.md` is owner-only); not in this PR.
- Docs only; no other file changes. Not merged without the owner's review.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
