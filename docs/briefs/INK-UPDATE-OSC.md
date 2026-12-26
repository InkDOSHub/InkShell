# INK-UPDATE-OSC: update the page from the terminal

## Goal
One guest command, `inkupdate`, that runs the exact path of Settings > Update (`app/update.js`, `upd-btn`) and then
reloads. Today a device stays on an old app version (iPad page on app 538 while the Hub serves 544): `sw.js` is
cache-first, and only the Settings tap refreshes it.

## Measure today
- Way to update: open Settings, tap Check, tap Update (3 taps, outside the terminal).
- Gap seen: iPad page on app 538, Hub on 544 (D, 26/12).

## Safety (keeps SEC-FIX1)
- Any program's output can print an escape sequence (`cat` of a downloaded file). `app/mac-commands.js` rule: nothing
  happens without the person's tap. A reload with no tap would let any output kill the running session (or reload in a
  loop). So the sequence only shows the existing `ask()` button ("Update to the new version?", `Update`); the tap runs
  the `upd-btn` code.
- Same origin only. No new network target: the code is the same `updFetch` of `location.pathname` and its `?v=` files.
- Offline or failed fetch: same note as the button; the installed copy is kept and there's no reload.

## Approach
- `app/update.js`: move the `upd-btn` handler body into a named function (for example `updRun()`); the button calls it.
  The behavior doesn't change.
- `app/mac-commands.js`: the OSC 1337 handler gets key `InkUpdate` (no payload, or `1`) → `ask(..., 'Update', updRun)`.
- `overlay/usr/local/bin/inkupdate`: prints `\033]1337;InkUpdate=MQ==\a` to /dev/tty (as `pbcopy` does), plus
  `-h` help.
- Bump `?v=` of every changed served file (`app.js` chain, `overlay.tar`, `sw.js` if it changes).

## Test
New Playwright test (tests/, ends with `=== SUMMARY ===`):
1. Serve the site at version A. Open the page, let `sw.js` install, and boot.
2. Change the served version to B (same origin).
3. Run `inkupdate` in the guest. Check that the button shows, and that nothing reloads before the tap.
4. Tap. Check that the page reloads on B (app version and a `?v=` file from B).
5. Negative case: `printf` of the sequence with the network off → no reload, and the version stays A.

## Gate
Served files change, so the full 8 at the exact final head: x86-m3, guest-bridge, guest-programs, test, tidy,
catup-page, worker-start, wasm-many.

## Done when
`inkupdate` + one tap moves a page from an old version to the served one, in chromium and webkit in CI, and the
full 8 are green.
