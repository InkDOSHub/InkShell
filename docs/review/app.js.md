# Review: app.js and index.html (CLEANUP-PAGE, worker W5, 22/12)

Read at main `d1d72ae`, 1701 and 400 lines (lines 230-1701 and index.html by two read-only sub-agents). Status:
**confirmed** = a test fails before the fix; **suspect** = traced in the code, no failing test yet; **note** = no bug.

## What each part does

| Lines (app.js) | Part |
|---|---|
| 1-75 | Terminal, paste and Mac keys, find, fit |
| 77-226 | Preferences, memory budget, memory self-test (ST1) |
| 231-375 | Saved machine settings, boot marks, tab-closed notice, Settings controls |
| 377-532 | Update, Erase, Apply, `stop`, service worker, engine import |
| 537-721 | Memory pressure, boot trace, `start` and engine messages, busy state, saved session strip |
| 722-846 | Terminal input, key bar, arrow pad, files dropped or picked |
| 848-1016 | Files window |
| 1018-1212 | Output join, OSC commands (pbcopy, get, open), screencapture, say, afplay, caffeinate |
| 1213-1396 | roomtest, export reminder, WASM store |
| 1398-1578 | Mounted folders, Save changes |
| 1579-1683 | Mount bridge of the old engine |

## Findings, most serious first

| # | Where | Finding | Status |
|---|---|---|---|
| F1 | 936, 1193 | A file edited in a folder mounted with the folder input (Safari): Files > Save / Share / View and `afplay` use the original. | confirmed, `tests/b2-overlay.mjs` 4/6 -> 6/6: FILES-EDITED |
| F2 | 464-475 | Erase leaves the saved session (`inkshell-snap`, a copy of the old Linux's memory) on the device; a save in progress also outlived it. | confirmed with a real saved session (42 MB left on main), `tests/erase.mjs` 4/9 -> 9/9, then 11/11 with private windows (Chromium): ERASE |
| F2b | 474 | After Apply, the saved session may continue with the old memory and cores. | suspect |
| F3 | 466-469 | Erase says the disk was erased when the browser refused to delete it (OPFS file held open). With the IndexedDB disk it did erase, also with a second tab open. | confirmed for OPFS, same test: ERASE |
| F3b | Erase | Erase leaves the changes Linux made in opened folders (`inkshell-mnt-overlay`, copies of user files) for up to a day, and a write still running went on storing them (86 -> 177 pieces in 3 s). | confirmed, `tests/erase.mjs` 12/16 -> 16/16. Review (W1): it also said "erased" when the browser could not open that database; now tried again, then reported, 15/18 -> 18/18 (Chromium): ERASE-MNT |
| F4 | ~448, 605 | Update, Apply and restart reload the page without a warning when a mounted folder has changes not saved out; their index is only in RAM. | suspect |
| F5 | 812-833 | Files dropped after Linux ended are lost; `upFile` still says "your home folder". | suspect |
| F6 | 833 | A second file of the same name overwrites `Inbox/<name>` without a word. | suspect |
| F7 | 1446 | Two folders of the same name: the page says "mounted", Linux keeps showing the first. | suspect |
| F8 | 1525 | The `.tar` of Save changes cuts names over 100 bytes, so two files can get one name. | confirmed and fixed by W: CLEANUP-TAR (#786) |
| F9 | 951 | Tapping a file counts as an export and hides the export reminder. | suspect |
| F10 | 685-690 | After a quiet command, Apply can raise the browser's "leave page?" question. | suspect |
| F11 | 731, 763 | Commands sent by the pad's Enter or by paste are not marked as running (no wake lock). | suspect |
| F12 | 631-636 | A second drop during the first mixes their results. | suspect |
| F13 | 450-455 | Update keeps the new index.html even when the new `app.js` failed to download. | suspect |
| F14 | index.html 226, 284, 330-336, 357 | About text is out of date (read-only mounts, Calibrate, tab limits). | suspect |

## Possibly dead (check before removing)

- 1579 and 1581-1683 plus the messages at 640-645: `unkernel.js` sends none of them. `rootOf` (1580) is used.
- 1425-1430: after a `return`.
- 118-122: the calibration values are deleted at load (84-87), so the limit is always 0 here.
