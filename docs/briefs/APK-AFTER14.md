# APK-AFTER14: `stat` and `tar czf` fail after installing the missing packages

1. **Goal**: installing packages never breaks a tool that worked (principles 1 and 2). COMPAT-SCORE 19/12: the checks
   `chmod, ln -s, stat` and `tar czf, xzf` pass out of the box but FAIL after `compat.sh --install` (14 packages).
2. **Measure first**: in CI WebKit, after `--install`, print `command -v stat tar gzip`, `ls -l` of them, and the error of each check.
   Suspects: a package replaced a BusyBox applet with a native aarch64 binary or a catalog wasm (switch at first use), or
   `gzip` went to a build that `tar z` cannot pipe to. Bisect the 14 packages if needed.
3. **Files**: to know after the measure (`overlay/` apk wrapper, catalog line, or the switch-at-first-use list).
4. **Test**: `tests/apk-after.mjs`: the two checks before and after the same `apk add`, `=== SUMMARY ===`.
5. **Done when**: COMPAT-SCORE "after apk add" Linux >= 52/56 (both checks OK).
6. **Bumps**: `overlay.tar` if the wrapper changes.
