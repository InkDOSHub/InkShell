# MNT-BRIDGE: can a device folder be a bridge (not a copy) on WebKit?

Item B1 (measure, 1 pt, 2026-12-01). Owner wish: the iPad Files / Windows Explorer folder shows at `/mnt/NAME`, readable and writable, no duplicate data on the device, usable from `ls /mnt/NAME` and from the Hub command menu (`inkmenu.py` asks for a folder).

## 1. What the code does today (read from the repo, no new run)

- `app/mounts.js` `$('mount').onclick`: with `window.showDirectoryPicker` -> `mountDir(dir)`; without it -> hidden `<input webkitdirectory multiple id=mountdir>` -> `mountFiles(list)` (`ro: true`). On unkernel it also calls `mountBrowserFolder()` (`/mnt/browser`, OPFS).
- Unkernel path: `addMount` -> `hostMount(src)` in `mnt-fs.js` -> 9p over vsock. `filesFs(files)` (input/drop) and `handleFs(dirHandle)` (picker, OPFS).
- **Reads are lazy, not copies**: a file is never read whole; each guest read asks `File.slice(a,b).arrayBuffer()` for 1 MB pieces, one LRU <= 16 MB, read-ahead 4 pieces. Nothing is stored in OPFS, IndexedDB or the guest disk. Proven by `tests/m4-fs.mjs` (Node: 4.5 GiB virtual file, cache peak <= 17 MB, a `dd skip` slices <= 8 MB) and `big-mnt.yml` (10 GB sparse file in the real page, item 61). `tests/page-unkernel.mjs` mounts a File list and an OPFS handle in the real page and checks `cat` and `sha256sum` (WebKit and Chromium in CI), so the existing hook already covers "mount + ls/read"; no new CI test was added (it would repeat that one).
- **Writes**: `filesFs` is read-only (`ro: true`, the guest gets EROFS). `handleFs` writes 64 KB dirty extents back with `createWritable({keepExistingData:true})` / `createSyncAccessHandle`, but only exists with `showDirectoryPicker` or an OPFS handle.
- WebKit today therefore: lazy read-only bridge of the picked files, plus a writable `/mnt/browser` that is a COPY (private OPFS, only if the write probe passes; the CI WebKit failed it with `UnknownError`, M14/M14b, then `/mnt/browser` is empty read-only and Export/Import is the way out).
- `ls /mnt/NAME` works (listing is built from `webkitRelativePath` up front; for 50 000+ files the list is still built eagerly in the page). `inkmenu.py` and the other Hub scripts only need a normal path in the guest, so a read-only `/mnt/NAME` works for read-only commands (inkfinder sizes/search/dupes, inkmedia inputs); commands that write next to the source (zip, convert, rename, clean) fail with "Read-only file system" and need an output folder (`~` or `/mnt/browser`). Not run on a real iPad in this item.

## 2. What WebKit allows (Safari 17/18/26, iPadOS)

| Need | WebKit | Source |
|---|---|---|
| `showDirectoryPicker` | **No** (iOS/iPadOS Safari up to 26.x and 27.x per caniuse; WebKit position "oppose", security) | [caniuse](https://caniuse.com/mdn-api_window_showdirectorypicker), [WebKit bug 231706](https://bugs.webkit.org/show_bug.cgi?id=231706), [Apple forum](https://developer.apple.com/forums/thread/816515) |
| `showOpenFilePicker` / `showSaveFilePicker` | No | [caniuse](https://caniuse.com/mdn-api_window_showsavefilepicker) |
| `DataTransferItem.getAsFileSystemHandle()` (drag a folder, gives a writable handle) | Not available in Safari (Chromium-only part of File System Access); not tested in CI (Playwright WebKit is not iPadOS and iPad has little folder drag-drop) | [web-features](https://web-platform-dx.github.io/web-features-explorer/features/file-system-access) |
| `webkitGetAsEntry()` (drag-drop) | Yes, read-only `FileSystemEntry`; same result as the folder input | existing behavior |
| `<input webkitdirectory>` | Yes (iPadOS Files picker); read-only `File` objects. Safari/iOS may materialize the picked files in its own temp area before handing them over (not measured here: this is the main doubt about "no duplicate data") | existing code |
| OPFS | Yes, private to the site (a COPY, not the Files app); `createWritable` on OPFS arrived with Safari 26 but failed with "out of memory" in the CI WebKit 27.2 (M14); `createSyncAccessHandle` only in workers | M8/M14 |
| `FileSystemWritableFileStream` on a user-chosen file | Only usable if a handle is obtained; WebKit gives no handle to a user file | search 1/12 |
| Share sheet `navigator.share({files})` | Yes, needs a user gesture; lets the user send a file to Files / another app | platform |
| `<a download>` / Blob download | Yes, goes to the Downloads folder, not back into the original folder | platform |

XeOS: `app/mounts.js` says XeOS adds its own `showDirectoryPicker` to pages (a host feature of that browser, not of WebKit). No public documentation was found for how it does so, so nothing here can be copied or relied on; the code already uses it automatically when the property exists (`mountDir`, read + write back).

## 3. Verdict

- **A read-write bridge to the real Files/Explorer folder is impossible in plain Safari/WebKit**: no API gives a page a writable handle to a user-chosen folder. Desktop Chromium and XeOS (when `showDirectoryPicker` exists) already get the real bridge (lazy read + write back of dirty extents).
- **On WebKit the best bridge is: lazy read-only mount + explicit write-out.** Reads stay lazy (no copy by InkShell); results leave through a path the user triggers.
- Open doubt to measure: whether Safari itself copies a picked folder into temp storage (then disk use doubles on the device, outside our control).

## 4. Proposed queue (points are estimates; none started)

| # | Item | Pts | Ganho/Gain |
|---|---|---|---|
| B2 | **Writable overlay on a read-only mount**: guest writes (new/changed files) go to a per-mount OPFS/RAM layer shown merged at `/mnt/NAME` (copy-on-write only for what changes); `ls`, edit and `zip` next to the source work; a banner lists "N changed files, not yet saved". Needs a probe: OPFS write works on the iPad (CI WebKit failed it), else RAM-only layer with a size cap | 2 | Hub commands that write next to the source work on iPad |
| B3 | **"Save changes"** in the mount menu: for each changed file `navigator.share({files})` (Files app: Save to Files, replaces by name after the user confirms), many files -> one `.tar`/zip; desktop falls back to `<a download>`. Also `mount-sync` command in the guest printing the changed list | 1.5 | the write-back the owner asked for, with the user's tap |
| B4 | **Measure**: on a real iPad, does Safari copy the picked folder (storage before/after a 1 GB folder; `File` size vs temp); needs the owner or the iPad bench | 0.5 | proves or disproves "no duplicate" |
| B5 | Hub `inkmenu.py`: list `/mnt/*` first when it asks for the folder, plus output default to the overlay; check `ls /mnt/NAME` with 50 000 files (lazy listing) | 1 | folder pick = one tap |

Do first: B4 (cheap, decides how much B2/B3 matter), then B2 + B3 together. Not worth doing: a service-worker / WebDAV trick (no way to reach the device folder), polling for changes (no handle).
