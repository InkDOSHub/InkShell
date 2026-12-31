When `main` is merged into a PR branch, served files often conflict only because both sides raised a `?v=` number. This adds `node tools/resolve-v.mjs`, run inside the conflicted merge:

- hunks that differ only in `?v=` numbers: higher number, +1 when both sides changed it in different ways; the file is staged;
- any other difference: the file stays as git left it and is listed;
- chain: a served file that differs from the parent that had its number gets a higher one, up to `app.js`;
- `overlay.tar` and `SERVED.sha256` are made again (the list waits while files are left), then `check-versions` runs.

Also: the reference pattern moved to `tools/version-refs.mjs`, shared by both tools. `check-versions` now handles a merge in progress (base of both parents, compared with the working tree). Without a merge it behaves as before. Short note in CONTRIBUTING.

**Tests:** `tests/resolve-v.mjs` (new step in Linux test), 17/17.

**Replay of real merges of this repository** (scratch worktree, nothing pushed):

| Merge | Conflicted | Settled by the tool | Left |
|---|---|---|---|
| `69d55162` (#1077 branch, main `8c10d70e`) | 19 | 14 | 4 files + `SERVED.sha256` |
| `dafeb930` (#1077 branch, main `78876f82`) | 15 | 12 | 2 files + `SERVED.sha256` |

The left hunks of `dafeb930` were read and are real code conflicts. In 11 replayed merges with leftovers, taking the hand merge's text for them and running the tool again ended with `check-versions` OK. Where the result differs from the hand merge, the diffs sampled are version numbers only.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
