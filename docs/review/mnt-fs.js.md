# Review: mnt-fs.js (CLEANUP-PAGE, worker W5, 22/12)

Read at main `d1d72ae`, 576 lines. Status: **confirmed** = a test fails before the fix; **suspect** = read only, no failing test; **note** = no bug, worth knowing.

## What each part does

| Lines | Part | What it does |
|---|---|---|
| 16-75 | Piece cache, `Reader` | Reads a host file in 1 MB slices, one LRU of 16 MB for all files, 4 pieces read ahead on sequential reads. |
| 79-128 | `filesFs` | Read-only tree from a file list (folder input, drag and drop); drops the common top folder. |
| 137-174 | `extentStore` | 64 KB blocks of the writable overlay in IndexedDB, in RAM when IndexedDB fails. |
| 176-353 | `overlayFs` | Writable layer over `filesFs`: changed blocks, new files, deletes, renames; `changes()` / `blobOf()` for Save changes. |
| 356-370 | Errors | Browser error names to Linux ones (`wrap`, `guard`). |
| 372-456 | `HandleFile` | One open file of a folder handle: snapshot reads, dirty 64 KB blocks, flush through `createWritable`. |
| 458-570 | `handleFs` | Folder handle (picker, OPFS): lookup, create, remove, rename, truncate. |
| 573-576 | `hostMount` | Picks one of the three for `vm.mount`. |

## Findings

| # | Where | Finding | Status | Fix |
|---|---|---|---|---|
| F1 | 193, 229, 399, 434 | Writes, truncates and flushes of one file overlap: one of two writes is lost, no error. Guest: 94 and 55 of 256 pages lost. | confirmed, `tests/mnt-race.mjs` | MNT-RACE |
| F2 | 454, 480 | Two opens at once keep separate dirty data; a close can end a file opened again meanwhile. | confirmed, same test | MNT-RACE |
| F2b | `close` after #780 | A file opened, written and closed again while the last close flushes: the next open reads old bytes (found by W1). | confirmed, same test | MNT-OPEN |
| F3 | 538 | `rm` of an open file: `_gone` is set and never read, so a new file of that name gets the old state. | confirmed, `tests/mnt-open.mjs` (fake folder) | MNT-OPEN |
| F4 | 540-554 | `mv` over an open file, or writes after `mv` of an open file: old size and content, or ENOENT. | confirmed, same test | MNT-OPEN |
| F5 | 157-173 | After one IndexedDB error, changes stored before read back as the old file. A full storage reported at the commit is missed. | confirmed, `tests/mnt-store.mjs` (fake IndexedDB) | MNT-STORE |
| F6 | 147 | The clean-up of sessions older than a day also deletes those of a tab still open. | confirmed, same test | MNT-STORE |
| F7 | 324, 555 | `setattr` by path ignores the time, so `touch -d` on a closed file changes nothing. | suspect | - |
| F8 | 460, 484 | `createSyncAccessHandle` branch: runs only in a Worker, and the page imports this file in the main thread. | note: unused today | - |

Not checked on a real browser folder: every test above uses fakes in Node.
