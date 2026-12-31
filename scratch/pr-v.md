## What
A verifier for the real page, built as the owner approved on 27/12 (architecture first, then results). **Trial: nothing requires it, and no existing test changes.**

| Piece | Does |
|---|---|
| `tests/lib/page.mjs` | serves a checkout with the real headers; tells apart **page loaded**, **Linux booted** (prompt plus `cat /proc/version` answered by the guest) and **a command that ran** (output and exit code between `printf` markers that the echo of the typed line can't produce) |
| `tools/verify.mjs` | steps file → bundle: full SHA, tree state (tracked and new files), browser and version, Node, Playwright, OS, non-secret CI names, every stage and step (command, output, exit code, time), console/page/HTTP errors, crashes, screenshots, `bundle.sha256`. One bundle = one commit and one browser (a used folder is refused). `--check` catches an edited bundle and a bundle of another head |
| secrets | fresh browser context; host env values never read (fixed non-secret list); every text scrubbed (env secret values, token shapes, `Authorization`/`Cookie`, `tsk`/`token` URL parameters); a step whose command holds a secret is not run, so nothing secret is typed on screen |
| `tests/verify-selftest.mjs` | known-good suite × N; planted faults; crash and recovery; secrets; bundles; `--history` replays the night soak of 27/12 |
| `verify.yml` | self-test on PRs that change the tool (Chromium with history, WebKit), 5 repetitions; by hand: any steps file at the exact head, bundle kept as an artifact |
| `docs/VERIFY.md`, `.claude/skills/verify-inkshell/SKILL.md` | how to use it and its limits; the skill is marked trial and nothing points agents to it |

## Evidence
- Local (container Chromium 159): see the comment below with the self-test summary.
- CI: the runs of this PR at its exact head (the job prints `HEAD <sha>`).

## For the owner's review
It adds a workflow, so it needs the owner's approval (the merge-gate of #1035 blocks it as well). Not merged, no automatic merge.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
