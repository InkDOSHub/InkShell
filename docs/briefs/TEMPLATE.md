# ITEM-NAME: one line with the user-visible goal

Status: open | in progress (who) | done (PR) | dropped (why)
Authority: owner message (date) or ROADMAP row that makes this item allowed

## Goal
What the user sees when this is done, and which launch principle (ROADMAP) it serves.

## Context
The minimum to start cold: links to the PR, run ids, doc sections. No conversation excerpts.

## Investigate first
Facts to check in code, `git log`, CI or the device before changing anything.

## Files
- Touches: `path`, `path`
- Must not touch: `path`
- Shared or generated it may hit (`docs/PARTS.md`, PR #1034): `?v=` chain, `overlay.tar`, `SERVED.sha256`
- Open PRs touching the same files: #N (or none)

## Tests
- Measure first: command or workflow, and the number today (or "to measure").
- Proof: the one workflow to run at the exact head, and any `tools/verify.mjs` steps file (PR #1036).

## Done when
A number or a check that a reviewer can rerun.

## Evidence required
Run ids at the exact SHA, bundles with their anchor, place of each number (`[CI-WebKit]`, `[iPad]`...).

## Limits and approvals
What the agent may not do here, and what needs the owner (owner-only list in `AGENTS.md`).
