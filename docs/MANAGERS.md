# Manager and sub-manager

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

## Who does what
| | Manager (M) | Sub-manager (S) |
|---|---|---|
| `CONTROLE:` line, `ROADMAP.md`, `docs/GERENTE.md`, `CLAUDE.md` | owns | proposes in the channel (`ASK`) |
| Priorities, owner questions, device tests | owns | prepares the 1 command for the owner, M sends it |
| Briefs `docs/briefs/ITEM.md`, board of #694 | reviews | owns |
| Measurement before an item (CI run of an existing test, read-only scans) | yes | yes |
| Implementing an item | yes | only an item M gave it (`[M→S] CLAIM ITEM`) |
| Merge to main | engine, disk, network and UI items | only its own docs (`docs/briefs/`, this file's board rows) |

- `CONTROLE: PARAR` stops both. 00h-07h (São Paulo): S only does safe steps (briefs, read-only measures).
- S never undoes an owner decision recorded in `ROADMAP.md` "Not doing" or `docs/history/` without new data, and says which.

## Brief (what S hands to M)
`docs/briefs/ITEM.md`, short, so one worker session can start cold:
1. **Goal** and the launch principle it serves (1-4).
2. **Measure first**: the command or workflow and the number today (or "to measure").
3. **Files it touches** (and files it must not touch). Two briefs that touch the same file are not run in parallel.
4. **Test**: new or existing `tests/*.mjs` ending with `=== SUMMARY ===`, and the one workflow to run.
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
