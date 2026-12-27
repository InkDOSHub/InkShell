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

### Checking a CI bundle (reviewer)
Run by hand: `gh workflow run verify.yml --ref BRANCH -f steps=FILE` (or the Actions page). Then, with run id `R`:
1. `gh api repos/OWNER/REPO/actions/runs/R --jq '.head_sha, .path, .event'`: the commit, and that it is `verify.yml`.
2. `gh api repos/OWNER/REPO/actions/runs/R/jobs --jq '.jobs[]|"\(.id) \(.name)"'`: one job per browser.
3. `gh api repos/OWNER/REPO/actions/jobs/JOB/logs | grep -E ' (HEAD|ANCHOR) '`: `HEAD` must equal `.head_sha` of step 1;
   `ANCHOR` is the digest. The same two lines are in the job summary.
4. `gh api repos/OWNER/REPO/actions/runs/R/artifacts`, then `gh api .../artifacts/ID/zip > b.zip && unzip b.zip -d bundle`
   (artifact name `verify-BROWSER-SHA`).
5. In a clean checkout of that SHA: `node tools/verify.mjs --check bundle --anchor DIGEST` must say `RESULT OK ... (anchored)`.

Kept: the bundle 14 days (`retention-days` in `verify.yml`); job logs and summaries as long as the repository's log
retention (GitHub's default is 90 days; the setting could not be read from the session that wrote this). Only repository
admins can delete a run's logs. For longer keeping, the owner can copy the two lines into the PR. PR runs of the
self-test keep no bundle. First walk-through, run 52143488258 (27/12): steps 1-4 worked; step 5 said "tree with changes"
because the job wrote `run.log` into the checkout. Fixed: the log goes to `$RUNNER_TEMP`; run 52144053327 at ce5a375
then passed all 5 steps ("tree clean", anchor matches, `RESULT OK ... (anchored)`).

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
- Cloudflare Turnstile and COEP: the page sends `Cross-Origin-Embedder-Policy: require-corp`. Now and then Chromium blocks a
  Turnstile response (`ERR_BLOCKED_BY_RESPONSE.NotSameOriginAfterDefaultedToSameOriginByCoep`): 2 of 35 loads [container-Chromium,
  27/12]: once the script `challenges.cloudflare.com/turnstile/v0/api.js` (page `console.error`, so that run is FAIL), once a
  frame of the challenge (no console error). Each time Cloudflare's answers carried `cross-origin-resource-policy: cross-origin`
  (logged in the 33 other loads and by `curl`), so the trigger is not traced. Which feature it touches: `uk-relay.js` loads
  Turnstile only to get a token for our own relay; when the script is blocked it says so and the network uses the public
  relays ("Never: make the network depend on the token", `uk-relay.js` line 2). The effect on a real network session was not
  measured. Not on the allow list: a run that hits it is FAIL and is rerun, not hidden.
- Screenshots: scrubbing works on text only. A screenshot is skipped when secret-shaped text is on screen, but an image can
  still show a secret the patterns do not know (a password typed in a form, a QR code, a key in a picture). The scrubbing does
  not guarantee that no secret appears in an image; do not run steps that show private data.
