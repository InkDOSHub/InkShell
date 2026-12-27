# VERIFY-INKSHELL: checking a change in the real page, with evidence

`tools/verify.mjs` serves this checkout with the real site's headers, opens it in a fresh browser context, and runs a list
of steps in the Linux of the page. It writes one evidence bundle per run. Trial tool (owner 27/12): not required for any
work yet; the owner decides its adoption after its results.

## Run it
```
node tools/verify.mjs --steps tests/verify/basic.json --browser chromium --out /tmp/my-bundle
node tools/verify.mjs --check /tmp/my-bundle      # intact, and evidence of this exact head?
```
In CI: Actions, VERIFY-INKSHELL, Run workflow, give the steps file and the branch; the bundle is kept as an artifact
for 14 days.

## Steps file
```json
{ "query": "?mem=384", "allowConsole": ["regex of a known, harmless console error"], "bootTimeout": 240000,
  "steps": [
    { "name": "arch", "run": "uname -m", "expect": { "rc": 0, "stdout": "^aarch64$" }, "timeout": 30000 },
    { "name": "docs", "probe": "documents", "expect": { "equals": 2 } },
    { "name": "again", "reload": true },
    { "name": "docs-after", "probe": "documents", "expect": { "sameAs": "docs" } } ] }
```
`run` = a command for the guest shell. `expect.rc` defaults to 0; `stdout`/`notStdout` are regexes. `probe: documents` =
Chromium's live documents after a GC. `reload` reloads and boots again. `crash` (Chromium) kills the page; for tests only.

## What counts
| Stage | Passes when |
|---|---|
| page loaded | the document loaded and the terminal exists |
| Linux booted | the prompt is on screen and `cat /proc/version` really answered from the guest |
| a step ran | output and exit code came back between two markers only the guest's `printf` writes (the typed line holds a nonce and `%s`, so its echo never matches) |

Verdict PASS needs every stage, every step, and no page or console error outside `allowConsole`. A hung step gets Ctrl-C
and the next steps still run. A crashed page is recorded, a new page boots, and the next steps run; the verdict is FAIL.

## The bundle
`evidence.json` (verdict, reasons, full SHA, whether the tree had changes and a hash of them, browser and version, node,
Playwright, OS, non-secret CI names, every stage and step with command, output, exit code and time, console and page
errors, HTTP errors, crashes), `summary.txt`, screenshots (after load, after boot, at each failed step, at the end) and
`bundle.sha256` (hash of every file). One bundle = one commit and one browser: a folder that is not empty is refused.
`exact_head` is true only when the tree had no change at all (new files included). `--check` says whether a bundle is
intact and belongs to the current HEAD.

What `--check` can and cannot prove:

| Change to a bundle | `--check DIR` | `--check DIR --anchor DIGEST` |
|---|---|---|
| a file edited, manifest left alone | caught | caught |
| files AND `bundle.sha256` rewritten | **not caught** (it says so: "unanchored") | caught (anchor mismatch) |
| bundle from another commit, or a tree with changes | caught | caught |
| a fake run with a fake anchor, both made by the same person | not caught | not caught |

The run prints `ANCHOR <sha256 of bundle.sha256>`. Keep it where the bundle's holder cannot edit it: in CI it goes to the
job log and the job summary. The bundle alone is never proof of authenticity, only of consistency.

## Secrets
- The browser context is fresh: no cookies, storage or logins of anyone.
- Host environment values are never read into the bundle, except a fixed list of non-secret CI names.
- Every text written is scrubbed of the environment's secret-named values (`*TOKEN*`, `*SECRET*`, `*KEY*`, ...), GitHub
  and cloud token shapes, `Authorization`/`Cookie` lines, and `tsk`/`token`/`key` URL parameters.
- A step whose command holds a secret is not run, so no secret is typed on screen.
- Limit: screenshots cannot be scrubbed. The guest has no host secret, so only something the steps file itself puts on
  screen could show up; that case is refused above.

## Self-test
`node tests/verify-selftest.mjs [--browser webkit] [--reps N] [--history]` (CI: `verify.yml`, on every PR that changes the tool):
known-good suite N times; planted faults (broken `app.js`, wrong output, hung command, page error, text only in the
typed command, page crash with recovery, secrets in env/query/output/stderr/page errors/screen, bundle reuse, edits,
and forged files with a rewritten manifest); `--history` replays the night soak of 27/12.

## Known limits
- CI runners and this container are not the owner's iPhone or iPad: a PASS is `[CI-Chromium]` or `[CI-WebKit]` evidence.
- `probe: documents` is Chromium only.
- The page loads Cloudflare Turnstile from the internet; without network the relay check fails and is logged.
- Output lines longer than the terminal are joined; output past 4000 characters is cut in the bundle.
- Screenshots cannot be scrubbed: one is not taken while text shaped like a secret is on screen (noted as "withheld").
  Text the scrubber does not recognise as a secret could still be in an image.
- The page sometimes logs `ERR_BLOCKED_BY_RESPONSE...Coep` for one resource (seen 3 times in local Chromium runs on 27/12: P5, P2, F2): a real
  console error of the page, not on the allow list, so such a run is FAIL. Not yet traced to its resource.
