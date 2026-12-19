# MAC-CMDS2: macOS commands that have a meaning here

1. **Goal**: more of the macOS Terminal list works (principles 2 and 4). After COMPAT-FIX (#693) macOS is 21/36 (58%, local Chromium).
2. **Measure first**: `tests/compat-score.mjs` (workflow COMPAT-SCORE) on main after #693; list which of the 13 "no meaning" commands
   still MISS. Candidates with a plain meaning (each one line in `help mac`):
   | Command | Meaning here | Built on |
   |---|---|---|
   | `sips -Z 800 a.jpg`, `sips -s format png` | resize / convert images | `magick` (catalog) |
   | `textutil -convert txt/html` | convert documents | `pandoc` if in catalog, else txt/html only |
   | `afplay file` | play a sound | the page's `<audio>` via OSC, like `say` (MAC-CMDS #689) |
   | `plutil -convert json/xml1`, `-p` | plist files | python3 `plistlib` (catalog) |
   | `defaults read/write DOMAIN KEY` | settings store | plist files in `~/Library/Preferences` |
   | `xattr -l/-w/-d` | extended attributes | `getfattr`/`setfattr` (`attr`), if /data keeps xattrs (measure) |
   | `networkQuality` | download / upload speed | `curl` through the relay; prints Mbps |
   | `pmset -g batt` | battery | Battery API is not in Safari: print a clear "not available in the browser" line |
   `osascript`, `diskutil`, `networksetup`, `screencapture`, `qlmanage`: no meaning; keep MISS, help says why.
3. **Files**: `overlay/usr/local/bin/<cmd>` (new files), `overlay/` help/man text, `tests/compat/compat.sh` only if a check is wrong;
   `app.js` only for `afplay`. Not: engine (`unkernel.js` core, `vendor/`).
4. **Test**: `tests/mac-cmds2.mjs` + workflow `mac-cmds2.yml` (CI WebKit), one check per command, `=== SUMMARY ===`.
5. **Done when**: macOS on COMPAT-SCORE >= 28/36 out of the box, Linux unchanged.
6. **Bumps**: `overlay.tar`, `app.js` (if `afplay`). Waits for #693 (same files).
