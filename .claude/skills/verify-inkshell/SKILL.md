---
name: verify-inkshell
description: Check a change of InkShell in the real page (Linux in the browser) and keep evidence of the exact commit. Use when a claim about the page or the guest needs proof ("it works", "fixed", a number), before saying so. Trial: not required yet.
---

# verify-inkshell (trial)

A claim about the page counts only with a bundle from `tools/verify.mjs` at the commit you claim it for.

1. Commit first. A bundle from a tree with changes says `exact_head: false` and is not evidence of the head.
2. Write a steps file (format and examples: `docs/VERIFY.md`; a known-good one: `tests/verify/basic.json`). Each claim
   becomes a step with an `expect`: the exit code and a regex of the output. Never a step that only checks the screen.
3. Run it: `node tools/verify.mjs --steps FILE --browser chromium --out DIR` (also `--browser webkit` for a WebKit claim),
   or dispatch the VERIFY-INKSHELL workflow at the branch for CI evidence and a kept artifact.
4. Read `DIR/summary.txt`. Report the verdict, the SHA, the browser and each failed step's reason, as written there.
   FAIL is reported as FAIL. Do not edit a bundle; `node tools/verify.mjs --check DIR` catches edits to files; report the `ANCHOR` line the run
   printed, since only `--check DIR --anchor DIGEST` also catches a rewritten manifest.
5. Never put a token, password or cookie in a steps file: the step is refused and the run fails.

What a PASS is not: proof on the owner's iPhone or iPad. Say `[CI-Chromium]` / `[CI-WebKit]` / `[container-Chromium]`.
