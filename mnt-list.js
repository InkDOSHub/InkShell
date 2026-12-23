// What: a read-only folder made from a list of picked files.
// Never: write: a list that Linux may change is in mnt-overlay.js.
// mnt-list.js — a read-only folder from a list of files: <input webkitdirectory>, drag and drop (iPad Safari).
// MIT (InkShell). Called by hostMount (mnt-fs.js) and, for the real files below the overlay, by mnt-overlay.js.
import { err, guard, nextId, now, Reader, split } from './mnt-common.js?v=1';

// Items: File/Blob-like ({ size, slice(), name, lastModified, webkitRelativePath }) or { path, file }.
export function filesFs(files) {
  const t0 = now();
  const root = { type: 'dir', kids: new Map(), mtimeMs: t0 };
  const items = [...files].map((f) =>
    f && f.file ? { path: f.path, file: f.file } : { path: f.webkitRelativePath || f.name, file: f },
  );
  const parts = items.map((it) => split(it.path));
  // one folder picked -> every path starts with its name: strip it (the mount point is that folder)
  const top = parts.length && parts.every((p) => p.length > 1 && p[0] === parts[0][0]);
  items.forEach((it, n) => {
    const p = top ? parts[n].slice(1) : parts[n];
    if (!p.length) return;
    let d = root;
    for (const name of p.slice(0, -1)) {
      let k = d.kids.get(name);
      if (!k) {
        k = { type: 'dir', kids: new Map(), mtimeMs: t0 };
        d.kids.set(name, k);
      }
      if (k.type !== 'dir') return; // a file and a folder with one name: keep the first
      d = k;
    }
    const f = it.file;
    d.kids.set(p[p.length - 1], {
      type: 'file',
      file: f,
      size: f.size,
      mtimeMs: f.lastModified || t0,
      key: 'f' + nextId(),
    });
  });
  const node = (path) => {
    let d = root;
    for (const name of split(path)) {
      if (d.type !== 'dir') throw err('ENOTDIR');
      d = d.kids.get(name);
      if (!d) throw err('ENOENT');
    }
    return d;
  };
  const attr = (n) =>
    n.type === 'dir'
      ? { type: 'dir', mode: 0o555, mtimeMs: n.mtimeMs, nlink: 2 }
      : { type: 'file', mode: 0o444, size: n.size, mtimeMs: n.mtimeMs };
  return {
    readOnly: true,
    getattr: (path) => attr(node(path)),
    readdir(path) {
      const d = node(path);
      if (d.type !== 'dir') throw err('ENOTDIR');
      return [...d.kids].map(([name, k]) => ({ name, type: k.type }));
    },
    open(path, flags) {
      const n = node(path);
      if (n.type === 'dir') throw err('EISDIR');
      if (flags && (flags.write || flags.truncate))
        throw err('EROFS', 'read-only folder (picked with the folder input)');
      const r = new Reader(n.file, n.key);
      return { read: guard((off, len) => r.read(off, len)), getattr: () => attr(n) };
    },
    statfs: () => ({ bsize: 4096, blocks: 0, bfree: 0, files: items.length, ffree: 0 }),
  };
}
