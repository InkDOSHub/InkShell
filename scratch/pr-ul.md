**Do not merge without the owner's explicit approval for this PR.** Test and brief only; no served file changes.

## Goal
UPTIME-LOGS step 1 (`docs/briefs/UPTIME-LOGS.md`): reproduce in CI the owner's iPad slowdown of realbench `logs`
(770 ms fresh, 3500 ms after hours up), before any fix.

## Changes
- `tests/uptime-logs.mjs` (new): `logs` (taken from realbench itself) 3x fresh, ages the page with pipelines of catalog
  WebAssembly programs, `logs` 3x again; records Workers made/live and JS heap. Ends with `=== SUMMARY ===`.
- `.github/workflows/uptime-logs.yml` (new, copied from `paste-hang.yml`, same concurrency block; push on `claude/**` for its
  own files, or dispatch with `age`).
- Brief: step 1 result.

## Tests run
| Place | Exact SHA | Result (smaller is better) |
|---|---|---|
| [container-Chromium], AGE=100 | 0c36cfd (before the brief commit) | 2089 -> 1844 ms, 0.88x |
| [CI-Chromium], AGE=1000, run 52144336133 | 0c36cfd | 1123 -> 1055 ms, 0.94x; Workers live 2 -> 2 |
| [CI-WebKit], same run | 0c36cfd | 1733 -> 1747 ms, 1.01x; Workers live 2 -> 2 |

The last commit only adds the result to the brief (docs).

## Result
Not reproduced: 4000 programs do not slow `logs`, and no Worker leaks. Per the brief, no fix is guessed.

## Not tested
Hours of wall-clock time, the owner's iPad, real use. Next, only with the owner's go: one aged `logs` on the iPad.

## Owner approval needed
Yes, to merge (it adds a workflow).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
