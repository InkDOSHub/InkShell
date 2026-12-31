## What
Step 3 of the docs reorganization (owner 27/12): `docs/PARTS.md`. It builds on `CONTRIBUTING.md` "Where things are" and doesn't repeat it.

- **Where code runs**: page, engine, engine Workers, disk copy Worker, WebAssembly program Workers, x86 Worker, service worker, Linux guest, relay.
- **13 parts**, each with:
  - files;
  - loads / talks to (imports, `new Worker`, `/dev/inksoc` frames, Wisp);
  - which parts it reaches;
  - PR tests (workflows whose `paths` match);
  - tests to run by hand (dispatch-only gates, merge rules).
- **Shared files**: the `?v=` chain, `SERVED.sha256`, `overlay.tar`, `catalog/mirror.txt`, `uk-env.js`, `wasi-linux.js`, `mnt-common.js`, `web.mjs`, and the shared scope of `app/`.
- **Generated files** and what makes and checks each.
- **Gaps found** (facts, not fixed here):
  - six `uk-*.js` files with no workflow by name;
  - `x86jit/**` is served but not in `SERVED.sha256`;
  - X86-M3 and R1-R4 run only by dispatch.

## How the facts were taken (main 8db10682)
- A script read the imports, `new Worker`, `importScripts` and `<script src>` of every served file, plus the `?v=` references.
- A second one inverted each workflow's `pull_request` `paths` into "file → workflows".
- Every workflow named in the page exists (checked by script).

## Notes for the review
- Docs only, no other file changes. The CI check that keeps this page true is listed as a later step and needs the owner's approval.
- Not merged without the owner's review.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
