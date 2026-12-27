# Brief: TAB-DROP — less work lost when Safari closes a background tab

Status: proposed (G, 27/12, from the owner's iPhone test). Authority: investigation; any change of what the page does
when hidden is a small stability change, proposed below; restoring sessions is the owner's (SESSION-OFF #972).

## Goal
Fewer tab discards in the background, and less lost when one happens, without promising background execution the
browser does not give (owner 27/12).

## Context (facts)
- Owner's iPhone 27/12: tab in the background ~25 min, Safari discarded it, the next visit started Linux fresh (2337 ms).
  `docs/briefs/UPTIME-LOGS.md` keeps the three states apart: suspended, discarded, restarted.
- Since SESSION-OFF (#972, owner 26/12) no running session is saved: files in ~ and /data, shell history and the folder
  come back; running programs, shell variables, background jobs and /tmp (RAM) do not. #1042 fixes the note that still
  promised a saved session.
- Already in the page: the drop note (TAB-DROP), a "set Memory one step lower" hint after a drop on WebKit, the
  background note ("paused, continues now"), XEOS-MEM2 (spare Workers freed on memory pressure, XeOS only) and ROOM-TRIM
  (`roomtest --trim`: frees spare program Workers and compiled programs; they come back on use, ~0.1-1 s once).
- SOAK-SAFARI-MEM: on the iPad, page memory did not grow measurably with use; Safari's discard rule is not documented,
  but more memory held in the background is the usual reason.

## Options (smallest first)
| # | Change | Gain | Cost / risk | Needs |
|---|---|---|---|---|
| 1 | When hidden for 30 s, run ROOM-TRIM (spare Workers + compiled programs) | less memory held in the background, so fewer discards (inference until a device check) | first program after return 0.1-1 s slower once | CI: memory and Worker count hidden vs shown; then one iPhone check |
| 2 | Show what was running in the drop note (list of running commands kept at hide, a few hundred bytes in localStorage) | the user knows what to start again | one small write per hide (only when it changed) | small UI |
| 3 | Restore the running session (TERM-SNAP again) | nothing lost | it caused most of the erratic behaviour (owner 26/12) | owner only, new data first |

## Tests
Option 1: a CI test hides the page (visibilityState), waits, checks Workers released and JS heap (Chromium) before/after,
and that the next program still runs; `=== SUMMARY ===`. Option 2: app-parts style check of the note text.

## Done when
Option 1 measured in CI with numbers, and the owner's iPhone repeats the 25 min background once (optional) to see if the
tab survives more often. Nothing claims background execution.
