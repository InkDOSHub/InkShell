# Owner decisions

One line per decision of the owner that still shapes the work, with the date, where it is written, and whether it holds.
Date = the owner's date in the cited text; for `CLAUDE.md` rules without one, the short `CLAUDE.md` of 2026-12-10 (b655a397).
This file only points: the full text stays where it is cited. When a decision changes, its row gets status `superseded by`
and a new row is added; rows are never deleted.

Status:
- `active`: holds today.
- `superseded`: replaced by the row named; kept so an old file is not read as a rule.
- `to confirm`: the manager knows it from a chat or a deleted handoff branch, not from a file of this repository. It holds
  only once the owner confirms it in the review of the PR that adds it; until then, work treats it as the stricter reading.

What an approval covers: one operation and one version (`docs/WORKFLOW.md`, "Owner-only"). A decision here is not an approval.

## Authority and safety

| Date | Decision | Source | Status |
|---|---|---|---|
| 2026-12-10 | `main` only through a squash PR; no force-push; a merged branch name is not reused | `CLAUDE.md` "Proteção" | active |
| 2026-12-10 | No GPL in our served code (page, bridge, worker); a GPL program only in the catalog with source and license | `CLAUDE.md` | active |
| 2026-12-10 | No secrets, owner name or e-mail in the repository | `CLAUDE.md` | active |
| 2026-12-10 | Engine, disk or network change: the item's CI green before merge; UI or docs only: may merge without CI | `CLAUDE.md` | active |
| 2026-12-10 | Kill switch: `CONTROLE:` line of `ROADMAP.md`; `PARAR` stops all work at once | `CLAUDE.md`, `ROADMAP.md` line 3 | active |
| 2026-12-26 | Only the owner relaxes a rule, gate or test; inducing the owner to do it is a cut | `docs/MANAGERS.md` "Warnings and cuts" (#949, 2dd5f64c) | active |
| 2026-12-26 | Cheating: skipping, weakening or demoting a test for green; numbers without a real run; merging on runs not at the exact head; hiding a red job | `docs/MANAGERS.md` (#949, a6f14feb) | active |
| 2026-12-27 | Owner-only list: each production relay deploy, architecture changes, deleting the owner's things or the old engine, messages to outside authors, access/permissions/network hosts, `CLAUDE.md` safety rules, relaxing a gate | `docs/WORKFLOW.md` (#1029, 4b9cf3aa) | active |
| 2026-12-27 | A production relay deploy approval covers that one version; #1016 deployed with #1011 (version 1b2f2955) as rollback | `docs/SECURITY.md` (#1025, 80873a4) | active |
| 2026-12-27 | `tools/merge-gate.mjs` stays without `--merge` until it passes 29/29 simulated cases, has regression tests and proof at the exact head; no automatic merge is enabled | owner chat 27/12 | to confirm |
| 2026-12-27 | Reorganization steps 1-3 (DECISIONS, INDEX, PARTS) may start as separate PRs; 5-7 wait for their review; 4, 8, 9 not authorized | owner chat 27/12 | to confirm |
| 2026-12-27 | The owner's Steam login is never used by an agent | handoff branch (deleted) | to confirm |

## Product direction

| Date | Decision | Source | Status |
|---|---|---|---|
| 2026-12-18 | Work aims at the 1.0 launch (fixes plus function gains, measured first), not the beta 1 freeze | `ROADMAP.md` line 4, `CLAUDE.md` (#676, b18b7c54) | active |
| 2026-12-18 | Launch principles, in order: same behaviour in every browser; short learning curve; function gain; close to macOS | `ROADMAP.md` "Launch principles" | active |
| 2026-12-18 | An earlier owner decision changes only with new data | `ROADMAP.md` "Launch principles", `CLAUDE.md` | active |
| 2026-12-19 | Goal: close to 1:1 with the Linux and macOS terminals; measured by COMPAT-SCORE and realbench vs native | `ROADMAP.md` "Goal" | active |
| 2026-12-24 | Main goal: the system lives around the Linux terminal, WebKit features as its hardware | `ROADMAP.md` "Main goal" | active |
| 2026-12-26 | Direction by part (session tag, ARM JIT2, x86, 3D, video, the rest) | `ROADMAP.md` "Direction by part" | active |
| 2026-12-26 | Video card (3D) front closed (Zink on Vulkan #986, #997) | `ROADMAP.md` "Direction by part" | active |
| 2026-12-26 | x86 programs and games: 64-bit only for now | `ROADMAP.md` "External audit" | active |
| 2026-12-26 | External audit items: X86-TIDY, PATHS-DOC, USER-EXPECT, PROC-SLIM, CI-PIPES, CLAIMS | `ROADMAP.md` "External audit" | active |
| 2026-12-26 | SESSION-OFF: every page load starts Linux fresh; `/data` keeps files | `ROADMAP.md` "Not doing" (#972, 005c631f) | active |
| 2026-12-21 | GAME-WASM: no per-game WebAssembly ports | `ROADMAP.md` "Not doing" | active |
| 2026-12-18 | SH-CHOICE: `/bin/sh` stays dash in every browser | `ROADMAP.md` "Not doing" | active |
| 2026-12-20 | EXE-WEB: run Windows `.exe` games in the browser | `ROADMAP.md` EXE-WEB, `docs/STEAM.md` | active |
| 2026-12-27 | Proton: audit only, docs first, no roadmap or architecture change at this stage | owner chat 27/12; `docs/PROTON-AUDIT.md` (#1026) | to confirm |
| 2026-12-27 | Video (WebCodecs), ARM and network fronts closed like the 3D one | handoff branch (deleted); `ROADMAP.md` still lists WEBCODECS-VIDEO as "measure first" | to confirm |

## How work runs

| Date | Decision | Source | Status |
|---|---|---|---|
| 2026-12-15 | Spare the device's disk (17/12: weigh it, not absolute) | `CLAUDE.md` | active |
| 2026-12-25 | Work runs 24h; nights use the day's gates; only owner approvals wait | `CLAUDE.md` (#933, ac7128f5) | active |
| 2026-12-27 | One account; work runs as in `docs/WORKFLOW.md`; reversible work does not wait for the owner | `docs/WORKFLOW.md` (#1029) | active |
| 2026-12-27 | Owner talk: short simple Portuguese, tables, say whether bigger or smaller is better; repository text in English | `CLAUDE.md` | active |
| 2026-12-22 | Evidence: every DONE names the CI run and line; speed claims need same-run A/B, median of 3; CI is not the device | `docs/MANAGERS.md` "Rules for many workers" | active |
| 2026-12-22 | CI budget: about 20 jobs at once; matrices at most 8 jobs, at most 2 big ones; full sweeps 00h-07h São Paulo | `docs/MANAGERS.md` "Rules for many workers" | active |
| 2026-12-06 | Points: a metric only, no weekly cap | #359 (b84020fa) | superseded by the one-account workflow (2026-12-27): points are no longer kept |
| 2026-12-19 | Manager + sub-manager + workers (S, W10, W11, C, D, reserves R1-R4), channel issue #694 | `docs/MANAGERS.md` | superseded by one account (2026-12-27); #694 still receives the NIGHT-TESTS and NIGHTLY reports |
| 2026-12-06 | X86-OUT: x86 path removed from InkShell | `docs/ARCHITECTURE.md` 2.8, `ROADMAP.md` "Not doing" | superseded by EXE-WEB (2026-12-20) and x86jit X86-M3 (298f0a59, 25/12) |
| 2026-11-26 | Focus only on WebAssembly; fixed priority order of 2/12 | `docs/history/CLAUDE-rules-until-2026-12-10.md` | superseded by the launch principles (2026-12-18) |
| 2026-11-26 | Manual merge Log in `docs/GERENTE.md` | `docs/history/GERENTE-until-2026-12-14.md` | superseded: `git log` of main is the record (`CLAUDE.md`) |
| 2026-12-15 | No more swap tests on the owner's device (they wrote 8-12 GB each) | `docs/GERENTE.md` "Passagem" | active |

`docs/history/` keeps old rules and queues as a record. Nothing there is a rule unless a row above says `active`.
