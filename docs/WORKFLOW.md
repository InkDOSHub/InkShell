# How work runs here (one account, owner 27/12/2026)

This adapts Lauren Tan's pstack (public: `cursor/plugins`, folder `pstack`) to InkShell's real setup. There is **one Claude
Code Pro account and one manager session** (G), so tokens and the 5-hour window are scarce. GitHub runners are not.
`docs/MANAGERS.md` describes the old multi-account team. Its warnings and its cheating rules still apply; its roles don't,
until the owner adds accounts again.

## What we took, and why it fits

| pstack idea | Here |
|---|---|
| **Quality pyramid**: architecture → automatic checks → skills/instructions → human review | When a mistake happens twice, the fix is a check or a script, not another rule in prose. Examples already in place: `check-versions` (`?v=` cascade), `check-workflows` (concurrency, no double runs), TIDY, `SERVED.sha256`. Next: the merge gate below |
| **Verification is what you can delegate.** A change counts only when the real thing ran | Each item names its proof: a CI workflow on the exact head, or one command on the owner's device. "It compiles" or a passing Node test is not proof for a page claim. Every number names its place: [Node], [CI-Chromium], [CI-WebKit], [iPad] |
| **Build the lever**: a tool someone can rerun beats steps done by hand | Repeated by-hand steps become scripts in `tools/` (bump cascade, gate wait, merge). The script is what a reviewer reruns |
| **Autonomous run**: write the exit condition down, then drive to it without stopping | Each item gets a checkable "done when" (a number, a green workflow). Waits run as background watchers, not by asking the owner. A plateau isn't a stop. The bar is never lowered to declare victory |
| **Never block on the human** for reversible work | Reversible work goes ahead: branches, PRs, CI, docs, measurements. Stop only for the owner-only list below |
| **Benchmark checklist** (limiter, tuned, errors, repeats, end to end, did the work happen) | Every speed or memory number: same-run A/B, alternating, median and range of ≥5 runs. Name the limiter. Say "inconclusive" when it can't be named |
| **Fix root causes** and **attack the premise** | Two fixes on one premise both failed → test the premise itself before a third fix |
| **Guard the context window** | Long logs go to files in the scratchpad, read with `grep`. Never read `vendor/`, `*.wasm` or `*.tar` whole |

## What we don't take, and why

| pstack idea | Why not here |
|---|---|
| Panels of 3 models (Fable, Opus, Gemini) and arenas of several agents | One Pro account: each extra agent starts cold and costs the same tokens again. A design choice is settled with 2-3 small prototypes measured in CI, not with more agents |
| A subagent for every step, a permanent reviewer | Subagents only when the work is large and read-only (a wide search) or truly separate (its own branch, no shared files), and only when that saves tokens. Review means rerunning the proof, not reading the plan |
| Cursor-only tools (`/loop`, Slack bot, `cursor-team-kit`) | Claude Code equivalents: background shell watchers, `send_later` reminders, `gh api` REST |
| Formal verification skills | Not now. The x86 JIT already has differential tests (`run-insn`, native = interpreter = JIT). Formal proofs would be a separate decision |

## The parallel workforce is CI, not agents

With one session, the work that runs side by side is GitHub runners: up to ~20 jobs at once (`docs/MANAGERS.md`, CI budget).
- **Swarm** (different slices at once) = several item workflows dispatched together, each on its own branch.
- **Arena** (one question, competing answers) = 2-3 prototype branches measured by the same workflow, same-run A/B.
- **Architect first**: when two slices would touch one file or interface, settle the interface in one PR before the slices start.

## One item, start to finish

1. **Goal and done-when.** Write the user-visible goal, the number that must move, and what must not change.
2. **Measure first** with an existing test, or a new report-only test that ends with `=== SUMMARY ===`.
3. **Smallest change** on a branch `claude/<item>-<time>`, one item per PR, body with "State to continue".
4. **Proof at the exact head**: the item's gates (`docs/history/` and HANDOFF rules: x86, relay, disk, UI/docs). A red job outside the item is named, then rerun once to show whether it repeats.
5. **Ask the owner to merge** (one PR per approval, owner 27/12). Only after that explicit message: squash at the exact SHA.
   The item's row (ROADMAP, LIMITS or the item's doc) is updated in the same PR when possible.
6. **Lesson.** If this item needed a manual fix that could happen again, open a follow-up to make it a check.

## Owner-only (stop and ask, one decision per message)

Merging any PR (each one; no `--merge`, no auto-merge), production relay deploys (each one), architecture changes, deleting the owner's things or the old engine, messages to outside
authors, access/permissions/network hosts, `CLAUDE.md` safety rules, and any relaxing of a gate, rule or test. An approval
covers that one operation and version only.

## Next levers (in this order)

1. `tools/merge-gate.mjs PR`: reads the PR type from its files, waits for that type's gates at the exact head, lists any other
   red job, and says whether the gates are green; it never merges without the owner's approval for that PR (owner 27/12).
   Replaces the by-hand poll loops (a repeated step, so it gets encoded).
2. A shared page driver for tests (proposed in open PR #1036, not on main; if it is not merged this lever stays open: `tests/lib/page.mjs`: serve, boot, `sh`, evidence). Today each page test copies about 60
   lines of boot code. New tests use it; old tests move only when touched.
3. Proposed in open PR #1036 (not on main): `.claude/skills/verify-inkshell/`: launch, doctor, drive, evidence and cleanup for the page (Chromium/WebKit) and the
   iPad bridge, proved by running it once end to end.
