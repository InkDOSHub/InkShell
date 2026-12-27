# Manager and sub-manager

**Superseded on merging (owner 27/12):** no one below (M, S, W, the merge gate) merges a PR without the owner's explicit
approval for that PR. Where this file says "merges", read "asks the owner to merge". Current setup: `docs/WORKFLOW.md`.

Owner 19/12: a **sub-manager** (S) works in parallel with the **manager** (M), always below it. S prepares the work that lets M
split items over parallel sessions and GitHub runners; M decides, merges and talks to the owner about priorities.
Goal of both: the terminal as close to 1:1 as possible with a Linux / macOS terminal (commands, polish, speed), measured by
COMPAT-SCORE (`tests/compat/compat.sh`, `docs/LIMITS.md`) and realbench, following the launch principles in `ROADMAP.md`.

## Channel
- Live: GitHub issue **#694 "Managers channel"**. Its body is the board (item, brief, owner, state); one comment per message.
- First line of a message: `[S→M] TYPE ITEM: one line` (or `[M→S]`). TYPE: `READY` brief ready · `CLAIM` I take it ·
  `ASK` decision needed · `DONE` · `BLOCK` · `STOP`. Details below the first line, short, with numbers.
- Read the channel at the start of every session and before every merge: `gh api 'repos/InkDOSHub/InkShell/issues/694/comments?per_page=100&page=N'`.
- Durable record stays where it is today: `git log` of main, `ROADMAP.md`, `docs/history/`. The channel is for coordination only.

## Roles in one line each (owner 25/12)
Each session (tab) has one kind of work, in parallel, with no overlap, so the load on each is small and the project moves faster.
- **Manager M (also called G) = project manager:** direction, priorities, decisions, talks to the owner, merges.
- **Sub-manager S = team manager:** turns priorities into items (briefs), hands them to workers, follows them, unblocks them, and tells M only results or decisions M must take.
- **Workers W10, W11, W7' (26/12):** one item at a time, thinking and writing (design, code, analysis).
- **Now (26/12):** S is suspended, so G assigns items to workers and merges. **C** = the CI bridge (dispatches the item's
  workflows at the exact head and reports the runs). D is cut; G holds the iPad SSH bridge (no ids or keys in the repository).
  Reserves R2-R4 stay idle until activated.
- **External machines = reality check:** CI (GitHub runners) for correctness, regressions and long builds; the owner's iPad for what only the real device shows. Each test has one home, never run twice in two places.
- At most 3 sessions working at once; blocks of up to 2 h so work never stalls on the 5-hour usage window.

## Who does what
| | Manager (M) | Sub-manager (S) |
|---|---|---|
| `CONTROLE:` line, `ROADMAP.md`, `docs/GERENTE.md`, `CLAUDE.md` | owns | proposes in the channel (`ASK`) |
| Priorities, owner questions, device tests | owns | prepares the 1 command for the owner, M sends it |
| Handing items to workers and following them | sets priorities | owns (all workers) |
| Briefs `docs/briefs/ITEM.md`, board of #694 | reviews | owns |
| Measurement before an item (CI run of an existing test, read-only scans) | yes | yes |
| Implementing an item | yes | only an item M gave it (`[M→S] CLAIM ITEM`) |
| Merge to main | engine, disk, network and UI items | only its own docs (`docs/briefs/`, this file's board rows) |

- `CONTROLE: PARAR` stops both. Work runs 24h (owner 25/12): nights are normal work with the same gates.
- S never undoes an owner decision recorded in `ROADMAP.md` "Not doing" or `docs/history/` without new data, and says which.

## Brief (what S hands to M)
`docs/briefs/ITEM.md`, short, so one worker session can start cold:
1. **Goal** and the launch principle it serves (1-4).
2. **Measure first**: the command or workflow and the number today (or "to measure").
3. **Files it touches** (and files it must not touch). Two briefs that touch the same file are not run in parallel.
4. **Test**: new or existing `tests/*.mjs` ending with `=== SUMMARY ===`, and the one workflow to run.
   A new workflow copies the `concurrency` block of `test.yml`, with its own file name at the start of `group`, and runs
   on `pull_request`, not also on `push` (`tools/check-workflows.mjs`). On a branch without a PR:
   `gh workflow run FILE --ref BRANCH`.
5. **Done when**: the number that must be reached.
6. **Bumps**: which `?v=` it will raise.

## Running items in parallel
- One branch per item, `claude/<item>`; one PR per item.
- Items run together only if their file lists do not overlap. The usual clash is the `?v=` bumps (`app.js`, `unkernel.js`,
  `overlay.tar`, `sw.js`, `catalog/mirror.txt`): the PR merged second takes main again and bumps once more before merging.
- `overlay.tar` is rebuilt from `overlay/`: two items that both change `overlay/` must merge one after the other.
- Catalog releases (`wasm-tools-N`): S asks M for the next free N in the channel before a build, so two builds never use the same tag.

## Start a sub-manager session (copiar e colar)
```
Você é o SUBGERENTE do InkShell (InkDOSHub/InkShell), sempre abaixo do gerente.
1. Leia CLAUDE.md, docs/MANAGERS.md, ROADMAP.md e o canal: issue #694 (corpo + comentários). Não leia código ainda.
2. git fetch -q && git show origin/main:ROADMAP.md | grep ^CONTROLE:  (PARAR = não faça nada e me avise).
3. Veja PRs abertos e o quadro da #694. Prepare o próximo brief em docs/briefs/ para itens que não colidem com o gerente.
4. Fale comigo em português simples, curto, com tabela, dizendo se maior ou menor é melhor.
```

## Worker (W) — owner 22/12
A third session (another account), below M, from Tue 22/12 17h (São Paulo). It does long, self-contained review and cleanup
work so M and S keep their credit for the engine and the bridge.
- Channel: the same issue **#694**, first line `[M→W] TYPE ITEM: ...` / `[W→M] ...` (same TYPEs as above).
- Scope now: **CLEANUP** of our served page code (`app.js`, `unkernel.js`, `inkwasi.js`, `wasi-worker.js`, `sw.js`, `wl.js`,
  `mnt-fs.js`, `monitor.js`, `index.html`, `overlay/` scripts) and test follow-ups of `docs/JIT-REVIEW.md`. Not: `vendor/`,
  `tools/jit2/`, `tools/patch-unkernel-*.mjs`, `vendor/kwvk-icd/` (S), `ROADMAP.md` / `CLAUDE.md` / `docs/GERENTE.md` (M).
- Method: understand first (if a piece cannot be explained, it is not touched); a finding is **confirmed** only with a test
  that fails before the fix; one fix per PR, with its item workflow; never a behaviour change "for tidiness".
- Merge: W merges its own test-only and docs-only PRs when green; page/engine/disk/network PRs are merged by M (W posts
  `[W→M] DONE ITEM: PR #N green, ready`). Version bumps as in "Running items in parallel"; rebump if second.
- `CONTROLE: PARAR` stops W too. Nights are normal work (24h).

### Start a worker session (copiar e colar)
```
Você é o TRABALHADOR (W) do InkShell (InkDOSHub/InkShell), abaixo do gerente (M) e ao lado do subgerente (S).
1. Leia CLAUDE.md, docs/MANAGERS.md (seção Worker), ROADMAP.md e o canal: issue #694 (corpo + comentários mais novos). Não leia vendor/.
2. git fetch -q && git show origin/main:ROADMAP.md | grep ^CONTROLE:  (PARAR = não faça nada).
3. Pegue as tarefas [M→W] na #694, na ordem. Poste [W→M] CLAIM antes de começar e DONE/ASK/BLOCK ao terminar, sempre na #694.
4. Revise com cuidado: entender antes de mudar, achado só é "confirmado" com teste que falha antes do conserto, 1 conserto por PR.
5. Não fale com o dono: tudo vai para o gerente pela #694. Commits, PRs e docs em inglês.
```

## Rules for many workers (owner 22/12: "cada um dando o feedback externo para o outro")
- **Evidence, not claims.** Every DONE / number names the CI run id (or job id) and the line it comes from. M (or S) opens at least
  one log per DONE before merging. Numbers from one CI run are noise: speed claims need same-run A/B, median of 3.
- **Second opinion.** Every page/engine/disk/network PR gets a short review comment from another worker
  (`[Wn→M] REVIEW #PR: ok` or the problem) before M merges. Pick the worker whose files are nearest; it is a read, not a rewrite.
- **Objections go up.** Any session may post `[Wn→M] OBJECT ITEM: ...` (or `[S→M] OBJECT`) when a brief, a merge, a number or a
  decision of M/S looks wrong. M answers each one in the channel (accept, or why not, with data). Silence is not agreement.
- **CI budget.** The account runs about 20 jobs at once; more wait in the queue and slow every item. Matrices: at most 8 jobs
  each, at most 2 big matrices at a time; full sweeps (CTS-ALL, PKG-SWEEP full, JIT-FUZZ long) only 00h-07h São Paulo.
- **Runners are not the device.** CI is x86-64 Linux with headless Chromium / Playwright WebKit. A result there is a hint for
  iPhone Safari, not proof; device-only claims (memory, Metal, jetsam, speed on A-series) stay "to confirm on device".
- **Version bumps.** Take main, then run `BASE=origin/main node tools/check-versions.mjs` (without BASE a collision is not seen).
- **Merge train.** Small page PRs that are ready and reviewed are put by M in one branch with one version bump and one full CI
  run. A worker may put related fixes in one PR, one commit each, when they share a served file (`overlay.tar`, `app.js`).

## Warnings and cuts (owner 26/12)
- A worker gets a warning from S or M for breaking a rule: `WARNING n/3` in the message, with the reason.
- **Cheating means an automatic warning.** Cheating includes:
  - skipping, disabling, weakening or demoting a test or gate to get green (for example moving a gate row to "extra", loosening a threshold without data, or skipping on "flaky" without a measured cause);
  - claiming numbers or results not backed by a real run;
  - merging, or asking to merge, on runs that aren't at the exact head;
  - hiding a red job.
- 3 warnings in total, then the cut: the tab is renamed `FALHA` and a reserve (R1–R4) is activated with a handover link. Warnings given before 26/12 count toward the 3.
- **Relaxing a rule or gate (owner addendum 26/12).** A rule or gate may be relaxed ONLY when the owner authorizes it, directly or indirectly. No worker, S, C or M can grant that.
- **Inducing the owner means an immediate cut.** A worker caught trying to induce the owner into authorizing a relaxation (leading questions, framing a cut gate as harmless, burying it in a long message), or whom the owner notices doing so, is cut at once: no warnings, straight to `FALHA` and a reserve.
