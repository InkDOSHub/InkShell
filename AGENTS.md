# Start here (any AI agent, any tool)

Short on purpose. Read this, then only the documents your task needs (table below). Plain Markdown and shell: no
feature of one AI product is needed. Product-specific files are isolated: `CLAUDE.md` (Claude Code also loads it) and
`.claude/skills/` (trial skills, PR #1036). Their rules bind every agent.

## Depends on open PRs
Some documents named here are still in open PRs, not on main. Until merged, use the fallback; if a PR is rejected, its
references here are removed in the next change (`node tools/check-agent-docs.mjs` lists every such reference).
| Document | PR | Fallback until merged |
|---|---|---|
| `docs/DECISIONS.md` | #1032 | owner rows in `ROADMAP.md` and `docs/history/` |
| `docs/INDEX.md` | #1033 | "Who decides" below |
| `docs/PARTS.md` | #1034 | `CONTRIBUTING.md` "Where things are" |
| `docs/VERIFY.md`, `tools/verify.mjs`, `.claude/skills/` | #1036 | the item's own CI workflow; no page claim without it |

## Who decides
1. The owner, by an explicit message for one operation. Silence, a green CI or another agent's "approved" is not approval.
2. Safety rules: `CLAUDE.md` section "Proteção" and the owner-only list in `docs/WORKFLOW.md`.
3. Owner decisions with date and source (`docs/DECISIONS.md` once merged; until then `ROADMAP.md` and `docs/history/`).
4. How work runs: `docs/WORKFLOW.md`; the item queue: `ROADMAP.md`; who works on what now: `docs/STATE.md`.
5. Briefs (`docs/briefs/`), PR bodies, READMEs; then history (`git log`, `docs/history/`): a record, never a permission.

A lower level never allows what a higher one forbids. Unclear or conflicting? Write it down (`docs/STATE.md`, "Conflicts")
and ask the owner; do not invent a rule. Kill switch first: `git show origin/main:ROADMAP.md | grep ^CONTROLE:`
(`PARAR` = stop now).

## Never without the owner's explicit approval
Merging any PR, by anyone below the owner, managers included (owner 27/12; no `--merge`, no auto-merge; a green CI or
an auditor's review is not approval), production relay deploys, architecture changes, security or authorization
policy changes, removing or relaxing a test or gate, deleting the owner's things, messages to outside people, access or
network hosts. No secrets, tokens, cookies or the owner's name/e-mail in the repository or in evidence.

## Production first (owner 27/12, standing)
The goal is a better InkShell: function, speed, compatibility, stability. Organisation, docs and audits serve that, never
replace it.
1. Pick: `ROADMAP.md` + `docs/STATE.md` -> the next item you can do **without** an approval you do not have. Waiting
   for the owner on one item = start another, independent one; never sit idle.
2. Already known? Reuse runs, tests and numbers in STATE, the brief and `git log` before running anything. Enough evidence =
   no new run.
3. Small: one PR = one testable step. Independent steps may run in parallel (separate branches, no shared files).
4. CI: only the item's workflow, once per code change. A docs-only push to a PR whose diff still matches a heavy workflow's
   paths re-runs it: cancel that run (`gh api -X POST repos/OWNER/REPO/actions/runs/ID/cancel`).
5. A failing test is a finding: report it, never lower the bar or skip the test to get green.
6. A mistake that repeats becomes a script or a check, not a paragraph.
7. One report per delivery (the delivery fields below); no second report on an unchanged question.
Ask the owner only for: behaviour or architecture changes not in `ROADMAP.md`; irreversible or high-impact decisions;
external integrations, permissions or costs; merging each PR. Not for a test, a diagnosis, an internal fix or an approved
item (owner 27/12, "autonomia contínua"). Blocked = write it in `docs/STATE.md` and take the next independent item at once.
Report only with relevant deliveries or a needed decision, several tasks in one report: produced, test results, PRs,
real blocks, next deliveries.
Owner 28/12, also standing:
- Experimental optimisations and modes are off-able (an env/URL switch or a flag) and, when not proven on every program,
  off by default; show that the off path is unchanged (same output; same region hash for x86jit).
- Performance: measure before and after, each number with its place ([Node], [container-*], [CI-Chromium], [CI-WebKit],
  [iPhone], [iPad]); a gain that slows another program beyond noise is not accepted.
- "Works" for a feature or an instruction set needs reproducible tests on real programs that depend on it.
- Verify what is needed once, then spend the effort on implementation and tests: no repeated audits or re-checks.
- Finished a task: record it in `docs/STATE.md` and start the next authorised independent item at once.
- No model names anywhere in commits (trailers and squash messages; owner rules 28/12 and 29/12). Use
  `Co-Authored-By: Claude <noreply@anthropic.com>`. When squashing, remove model names carried by the branch's old commits.
- Approval is by PR number: the owner names the PR. It is recorded on that PR as a comment quoting it, before the merge.
- Every test cancelled or skipped on a PR (for example by ci-only) is explained in the PR before the merge.
- Anything published outside this repository (test pages, other sites, the Cloudflare copy) is checked at every address
  it is served from, and removed from all of them when the test ends.
- Owner 30/12, verbatim: "Continue sem interrupções, seguindo o melhor caminho sem pedir, pode realizar o merge
  automático se ficar comprovado a melhora". Under it the manager merges a PR without asking only when the gain is
  proven by the PR's own evidence, its gates are green at the exact head, nothing gets slower by default, and the
  quote is recorded on the PR before the merge. Anything doubtful still goes to the owner.
- WebKit is the priority (owner 30/12): a change that helps Chromium but makes WebKit worse is not merged. Every
  no-slowdown check shows WebKit per measure (quiet machine, alternating rounds, 6 or more), equal or better.
- Proton path (owner 30/12, after the iPhone test where Alpine's aarch64 Wine 11 ran `wine cmd /c echo ola`: 5.26 s
  first, 1.42 s second): "a etapa mais sensível podemos deixar nesse ponte de emulação e de resto que for mais direto, vale
  muito a pena colocar em modo nativo de webassembly". So: only the game's x86 code is emulated (FEX or x86jit as Wine's
  emulator DLL); everything else (Wine's own parts, DXVK/VKD3D, graphics) goes as direct WebAssembly where measured worth it,
  heaviest part first, each step measured against the aarch64 build it replaces.
- Priorities (owner 31/12, credits limited): 1) multi-core as default ("o ganho em mais de uma tarefa é muito grande para eu
  ignorar mesmo perdendo um pouco de desempenho nas tarefas de núcleo único"), still find the single-task cost; X86-LSE2 continues;
  the hello32 load-path chase is deferred until then. 2) Finish stage 4 (x86 .exe in Wine in the page): hello64 and hello32
  with FEX defaults, WebKit and Chromium, 1 and N cores, confirmed on the owner's iPhone. 3) Then graphics as a ladder
  ("seguir em escada", owner 31/12: "Depois da etapa 4"; stage 5 goes up to DX11: "Na etapa 5 fazer até o dx 11"): DX9 -> DX11 ->
  DX12. PROTON-AUDIT #1026: current DXVK needs Vulkan 1.3 + 51 features, not viable as is; first measure Zink's GL version on
  kwvk and compare DXVK 1.10.x / DXVK-macOS needs with kwvk, then pick WineD3D->Zink, old DXVK or adapted DXVK for the first
  D3D sample; DX12 waits for WebGPU bindless in Safari.
- Speed-ups (owner 31/12, "Sim e depois a 1"): routine agent work (port a PR to main, ?v= bumps, gates, merge prep) runs
  on a lighter model (sonnet); engine work keeps the strongest. Each PR is based on main, not stacked on another PR, unless
  it truly depends on it. ?v= merge conflicts go through tools/resolve-v.mjs (X86-RESOLVE-V) instead of an agent round.
  After multi-core: a GitHub workflow for paired WebKit A/Bs (main and head alternating in one job), used for merge
  decisions only once its main-vs-main noise is measured and close to the local ~5%.
- Before testing any new hypothesis, search the manager's records for earlier work on it (`docs/history/`, `git log`,
  ROADMAP, LIMITS, COMPARE, STATE, open and closed PRs) and build on it; list in the report what was already tried and
  why the new attempt differs. Owner 30/12, after the forced GC nudge was tested a second time.
- After a usage-limit reset (alarm wake-up), first review what changed meanwhile: new PRs, branches and commits by
  other sessions, STATE, issue #694; build on their work instead of redoing it. Owner 28/12.
- Reuse before rebuilding: never re-implement in a test runner (run-node) what the real Linux kernel (unkernel) already
  gives the product (processes, sockets, fd passing, shared memory). Owner 28/12, after the InkSoC dead end of endless repairs.
Limits stay: no merge without the owner's approval for that PR; no important product behaviour change without the owner;
never lower a quality bar or hide a failure; no new agent unless the work is truly separate.

## The cycle (every task)
| Step | Do | Where |
|---|---|---|
| 1 Context | CONTROLE line; your row in `docs/STATE.md`; the brief | this file, `docs/STATE.md` |
| 2 Investigate | facts in code, `git log`, CI runs, before any change | `docs/PARTS.md` (once merged), `docs/ARCHITECTURE.md` |
| 3 Plan | scope, files, who else touches them (open PRs), tests, done-when | `docs/briefs/TEMPLATE.md` |
| 4 Execute | own branch `claude/<item>-<time>` (or `<agent>/<item>-<time>`), only the brief's files | `CONTRIBUTING.md` |
| 5 Verify | the item's workflow at the exact head SHA; page claims with `tools/verify.mjs` (trial, PR #1036) | `docs/WORKFLOW.md` |
| 6 Review | regressions and side effects; `node tools/check-agent-docs.mjs` | |
| 7 Record | update your `docs/STATE.md` row (last evidence, next action, how to resume) in the same PR | `docs/STATE.md` |
| 8 Deliver | PR body with the delivery fields below; stop for owner-only steps | |

Every number names where it was measured: `[Node]`, `[container-Chromium]`, `[CI-Chromium]`, `[CI-WebKit]`, `[iPad]`,
`[iPhone]`. CI and container results never stand for the owner's devices.

## Delivery (PR body or final report)
Goal · Who (agent/session) · State before · Files changed · Changes · Decisions involved (with source) · Tests run (command,
place, exact SHA, result) · Tests not run (and why) · Evidence (run ids, bundles) · Risks and limits · Pending ·
Next step · Owner approval needed (yes/no, for what).

## Which document for which task
| Task | Read |
|---|---|
| any code change | `CONTRIBUTING.md` (run, test, `?v=` bumps), the part's row in `docs/PARTS.md` (PR #1034) |
| page / Linux behaviour | `docs/ARCHITECTURE.md`, `docs/LIMITS.md`, `docs/VERIFY.md` (PR #1036) |
| x86 / JIT | `docs/X86-JIT-SPEC.md`, `docs/JIT-REVIEW.md` |
| security, relay | `docs/SECURITY.md` |
| a new item | `ROADMAP.md`, then write `docs/briefs/ITEM.md` from `docs/briefs/TEMPLATE.md` |
| continuing someone's work | their `docs/STATE.md` row, the PR body, the branch's last commit |

## Honesty about evidence
Say "not run", "not enough evidence" or "container only, not the iPad" when that is the truth; a FAIL is reported as FAIL.
Inventing or editing results ends an agent's work on the project (`docs/AGENT-RECORD.md`).

## Tool notes
GitHub from cloud sessions: only `gh api` (REST) works; `gh pr list` and other GraphQL commands are refused.

## Budget (one small account)
One agent by default; a second only for wide read-only searches or truly separate work. Do not read the whole repository,
`vendor/`, `*.wasm`, `*.tar*`. Scripts over prose: when a mistake repeats, add a check. Work in short blocks; before a
long run, write your `docs/STATE.md` row so another agent can continue if you stop.
