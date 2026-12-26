# INK-UPDATE-OSC: update the page from the terminal

## Goal
One guest command, `inkupdate`, that runs, with no tap, the exact path of Settings > Update (`app/update.js`, `upd-btn`) and then
reloads. Today a device stays on an old app version (iPad page on app 538 while the Hub serves 544): `sw.js` is
cache-first, and only the Settings tap refreshes it.

## Measure today
- Way to update: open Settings, tap Check, tap Update (3 taps, outside the terminal).
- Gap seen: iPad page on app 538, Hub on 544 (D, 26/12).

## Safety: no tap, but output can't fake it
- Any program's output can print an escape sequence (`cat` of a downloaded file). SEC-FIX1 normally answers that
  with a tap, but the owner has no hands on the iPad here (D updates with nobody there). So a secret replaces the tap:
  - At boot the page makes a 128-bit nonce (`crypto.getRandomValues`). It writes it to a guest file only root can read,
    `/run/inksoc-updkey` (mode 0600, tmpfs, so nothing is written to the device disk), through `root()`.
  - `inkupdate` reads it and prints `OSC 1337;InkUpdate=<nonce>`. The page acts only on a match, compared in constant
    time. After each use, it makes a new nonce and rewrites the file.
  - A wrong or missing nonce: nothing happens, with no message (output can't probe it).
- No loop: it acts only if the fresh `index.html` names a different `app.js?v=` than the running one, and at most
  once per 10 min. Otherwise it prints "already latest" and stays.
- Same origin only. No new network target: the code is the same `updFetch` of `location.pathname` and its `?v=` files.
- Offline or failed fetch: same note as the button; the installed copy is kept and there's no reload.
- Before the reload: one dim line ("updating to build N, reloading"), then 1.5 s, as `InkRoom=reload` does.

## Approach
- `app/update.js`: move the `upd-btn` handler body into a named function (for example `updRun()`). The button calls
  it, and its behavior doesn't change.
- `app/mac-commands.js`: the OSC 1337 handler gets key `InkUpdate` → nonce check → version check → `updRun()`.
- The page writes the nonce file at boot (and after each use).
- `overlay/usr/local/bin/inkupdate`: reads the file and prints the sequence to /dev/tty (as `pbcopy` does), plus
  `-h` help and a clear error if the file is missing.
- Bump `?v=` of every changed served file (`app.js` chain, `overlay.tar`, `sw.js` if it changes).

## Test
New Playwright test (tests/, ends with `=== SUMMARY ===`), chromium and webkit:
1. Serve the site at version A. Open the page, let `sw.js` install, and boot.
2. Change the served version to B (same origin).
3. `printf` of the sequence with no nonce and with a wrong nonce: no reload, and the version stays A.
4. `inkupdate`: the page reloads on B (app version and a `?v=` file from B), and the nonce file changes.
5. `inkupdate` again on B: "already latest", no reload.
6. Offline (network off) with an old copy: no reload, and the version stays as it was.

## Gate
Served files change, so the full 8 at the exact final head: x86-m3, guest-bridge, guest-programs, test, tidy,
catup-page, worker-start, wasm-many.

## Done when
`inkupdate` (with the right nonce, no tap) moves a page from an old version to the served one, in chromium and webkit in CI, and the
full 8 are green.

## Addendum: one automatic update (owner exception 26/12, relayed by G)
A page on app 538 can't receive `inkupdate` (538 doesn't have it), and the owner won't tap. So, in the same PR:
- `sw.js` `install` handler (it runs even while the new worker waits): if the cached `index.html` names an `app.js?v=`
  below the build that ships `inkupdate`, fetch the fresh `index.html` and its versioned files with `no-store` (the
  same walk as `updRun()`). Write them to `inkshell-files-1` only when all of them arrived; offline keeps the old copy.
- Reload 1: the browser fetches the changed `sw.js` and installs it, which refreshes the cache. Reload 2: the new build
  comes from the cache, even with the old worker still in control.
- A copy already at that build or newer: nothing happens, ever. After that, BOOT-INSTALLED (owner 10/12) holds again:
  updates come only from the Settings tap or `inkupdate`. Nothing else is automatic.
- Write it as a dated owner exception in the `sw.js` comment and in ROADMAP.
- Test (chromium and webkit): a page on an old build gets the new `sw.js`, reloads twice, and the new build loads. A
  page already on the new build makes no extra fetches (count the requests).
- After the merge, D does the two reloads from the bridge.

## Addendum 2: the one-time update becomes a knob (owner 26/12: G may update the devices whenever needed)
- `sw.js` gets one constant, `const UPD_MIN = <build that ships inkupdate>;`. Its comment says the owner allowed G to
  raise it (26/12).
- `install`: if the cached `index.html` names `app.js?v=` < `UPD_MIN` (compared as numbers), refresh the copy
  (`no-store`, all files or nothing, offline keeps the old copy).
- Raising `UPD_MIN` in a later PR changes `sw.js`: the browser installs it on the next reload, and the reload after
  that serves the new build.
- Copies at or above `UPD_MIN`: nothing, ever. Otherwise, updates still come only from the tap or `inkupdate`.
- Document the knob in `docs/ARCHITECTURE.md` (Update section) and ROADMAP.
- Extra test: `UPD_MIN` above any served build → no loop. It fetches at most once per `install` (install runs only
  when `sw.js` changes), and the result is whatever the server has.
