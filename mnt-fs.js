// What: gives Linux the folders of this device as a file system, read in pieces.
// Never: read a whole file at once, or run two writes to one file at the same time.
// mnt-fs.js — host folders as an unkernel `Fs` (served over 9p on vsock), read in slices.
// MIT (InkShell). No unkernel code here: only its public `Fs` shape (getattr/readdir/open by path).
//
//   filesFs(files)      mnt-list.js     <input webkitdirectory> / drag-drop File list (iPad Safari): read-only
//   handleFs(dirHandle) mnt-folder.js   FileSystemDirectoryHandle (showDirectoryPicker, OPFS): read + write
//   overlayFs(files)    mnt-overlay.js  a file list + a writable overlay in private storage (mnt-store.js)
//   hostMount(src)      either of the above -> { fs, readOnly } for createKernel({ mounts }) / vm.mount()
//
// A file is never read whole: each guest read asks File.slice(a, b).arrayBuffer() for 1 MB pieces, kept in one small LRU
// (<= 16 MB for all files) with sequential read-ahead (mnt-common.js; pieces <= 2 MB keep the WebKit web process bounded,
// item 65).
import { handleFs } from './mnt-folder.js?v=3';
import { filesFs } from './mnt-list.js?v=3';
import { overlayFs } from './mnt-overlay.js?v=4';

export { stats } from './mnt-common.js?v=3';
export { filesFs, handleFs, overlayFs };

// For the page (after M2): a picked folder -> a mount spec for createKernel({ mounts }) or vm.mount(path, fs, opts).
export function hostMount(src, opts = {}) {
  const fs =
    src && typeof src.getDirectoryHandle === 'function'
      ? handleFs(src, opts)
      : opts.overlay
        ? overlayFs(src)
        : filesFs(src);
  return { fs, readOnly: fs.readOnly };
}
