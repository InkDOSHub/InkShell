Measurement only (docs/PROTON-AUDIT.md, section 6, steps 1-2). No served file changes.

- `tests/proton-p1.mjs` boots InkShell in CI Chromium (`?mem=3072`). It installs Alpine's x86-64 `wine` with `X86_ROOT=/data/x86 x86setup wine` (fetched at test time through wisp-ci, never in the repository), then runs `wine64 cmd /c echo hello-p1` two ways:
  - on `qemu-x86_64` (the page's default x86 path);
  - on `x86run` (x86jit).
- Each run records time, exit code, the most wine processes seen at once, prefix MB and the last lines. Then it removes the sysroot and prefixes.
- Report-only: the run fails only if the page doesn't boot or the install fails. Ends with `=== SUMMARY ===`.
- Workflow `proton-p1.yml`: pull_request on its own files, plus workflow_dispatch. It has the concurrency block from test.yml. check-workflows and TIDY are OK locally.

State to continue: read the SUMMARY of the proton-p1 run on this PR's head and add the numbers to docs/PROTON-AUDIT.md (P1 page rows).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
