## What
The night soak on main `140e320` (run 52114525250) failed one check: `one live document after every reload: 2 2 2`.

## Why it is the test, not a leak
- `2` is read on **every** page load, the first one included, which has no page before it. A held old page would show 1 on the first load and more after reloads.
- The last green soak (`fbef2bd`, run 51952671513) read `1 1 1`.
- Between them, #1009 (SEC6-ASSETS) serves `hub/terminal.svg` from the page's own origin. Before, the `<img>` pointed at `/assets/icones-inkdos/terminal.svg`, which the test server does not have.
- Chromium counts an SVG image as a document. Local check with CI Chromium and Playwright: a page without the `<img>` reads `Documents = 4`, the same page with it reads `6`.

## Change (tests only, no product change)
- `tests/soak.mjs`: the first page load's document count is "one live page". Every later load must have the same count.
- `tests/mem-reload.mjs`: the same, and its "fault is seen" case (fix off) still requires more documents than the first load. So the check still catches a held page.

This changes how a gate counts. It is for the owner's review; not merged without it.

## Evidence at this head
- push runs of `soak` (smoke) and `mem-reload` on this branch: listed in a comment once they finish.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
