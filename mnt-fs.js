// mnt-fs.js — host folders as an unkernel `Fs` (served over 9p on vsock), read in slices.
// MIT (InkShell). No unkernel code here: only its public `Fs` shape (getattr/readdir/open by path).
//
//   filesFs(files)      <input webkitdirectory> / drag-drop File list (iPad Safari): read-only
//   handleFs(dirHandle) FileSystemDirectoryHandle (showDirectoryPicker, OPFS): read + write
//   hostMount(src)      either of the above -> { fs, readOnly } for createKernel({ mounts }) / vm.mount()
//
// A file is never read whole: each guest read asks File.slice(a, b).arrayBuffer() for 1 MB pieces,
// kept in one small LRU (<= 16 MB for all files) with sequential read-ahead (pieces <= 2 MB keep the
// WebKit web process bounded, item 65). Writes (handleFs) go to 64 KB dirty extents and reach the
// folder as positioned writes of only those extents (createWritable({ keepExistingData: true }) +
// write({ position }), item 24), or through createSyncAccessHandle when it exists (OPFS in a worker).

const PIECE = 1 << 20;          // bytes per File.slice
const CACHE_MAX = 16 << 20;     // all cached pieces, every file
const AHEAD = 4;                // pieces read ahead on a sequential read
const EXT = 64 << 10;           // dirty extent
const DIRTY_MAX = 8 << 20;      // flush once this much is dirty

const err = (code, msg) => Object.assign(new Error(msg || code), { code });
const now = () => Date.now();
const split = (p) => p.split('/').filter(Boolean);

// ---- piece cache (shared by every file of every mount) ----
const cache = new Map(); // key -> { p: Promise<Uint8Array>, n }
let cached = 0;
export const stats = { slices: 0, sliced: 0, peakCache: 0, hits: 0, flushes: 0, flushed: 0 };
let nextId = 1;

function evict() {
  for (const [k, e] of cache) {
    if (cached <= CACHE_MAX) break;
    cache.delete(k); cached -= e.n;
  }
}
function piece(blob, key, i, size) {
  const k = key + ':' + i;
  const e = cache.get(k);
  if (e) { cache.delete(k); cache.set(k, e); stats.hits++; return e.p; }
  const a = i * PIECE, b = Math.min(size, a + PIECE), n = b - a;
  stats.slices++; stats.sliced += n;
  const p = Promise.resolve(blob.slice(a, b).arrayBuffer()).then((buf) => new Uint8Array(buf));
  const ent = { p, n };
  p.catch(() => { if (cache.get(k) === ent) { cache.delete(k); cached -= n; } });
  cache.set(k, ent); cached += n;
  if (cached > stats.peakCache) stats.peakCache = cached;
  evict();
  return p;
}
function forget(key) {
  for (const [k, e] of cache) if (k.startsWith(key + ':')) { cache.delete(k); cached -= e.n; }
}

// Reads [off, off+len) of a Blob-like (size + slice) through the cache, with read-ahead.
class Reader {
  constructor(blob, key) { this.blob = blob; this.key = key; this.end = -1; }
  async read(off, len, size = this.blob.size) {
    if (off >= size || len <= 0) return new Uint8Array(0);
    len = Math.min(len, size - off);
    const i0 = Math.floor(off / PIECE), i1 = Math.floor((off + len - 1) / PIECE);
    if (off === this.end) { // sequential: start the next pieces now
      const last = Math.floor((size - 1) / PIECE);
      for (let i = i1 + 1; i <= Math.min(last, i1 + AHEAD); i++) piece(this.blob, this.key, i, size).catch(() => {});
    }
    this.end = off + len;
    if (i0 === i1) { // inside one cached piece: a view of it, no copy (pieces are never written; item M17)
      const buf = await piece(this.blob, this.key, i0, size), a = off - i0 * PIECE;
      return buf.subarray(a, Math.min(a + len, buf.length));
    }
    const out = new Uint8Array(len);
    for (let i = i0; i <= i1; i++) {
      const buf = await piece(this.blob, this.key, i, size);
      const a = Math.max(off, i * PIECE), b = Math.min(off + len, i * PIECE + buf.length);
      if (b > a) out.set(buf.subarray(a - i * PIECE, b - i * PIECE), a - off);
    }
    return out;
  }
}

// ---- read-only: a list of File (webkitRelativePath) ----
// Items: File/Blob-like ({ size, slice(), name, lastModified, webkitRelativePath }) or { path, file }.
export function filesFs(files) {
  const t0 = now();
  const root = { type: 'dir', kids: new Map(), mtimeMs: t0 };
  const items = [...files].map((f) => f && f.file ? { path: f.path, file: f.file }
    : { path: f.webkitRelativePath || f.name, file: f });
  const parts = items.map((it) => split(it.path));
  // one folder picked -> every path starts with its name: strip it (the mount point is that folder)
  const top = parts.length && parts.every((p) => p.length > 1 && p[0] === parts[0][0]);
  items.forEach((it, n) => {
    const p = top ? parts[n].slice(1) : parts[n];
    if (!p.length) return;
    let d = root;
    for (const name of p.slice(0, -1)) {
      let k = d.kids.get(name);
      if (!k) { k = { type: 'dir', kids: new Map(), mtimeMs: t0 }; d.kids.set(name, k); }
      if (k.type !== 'dir') return; // a file and a folder with one name: keep the first
      d = k;
    }
    const f = it.file;
    d.kids.set(p[p.length - 1], { type: 'file', file: f, size: f.size, mtimeMs: f.lastModified || t0, key: 'f' + nextId++ });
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
  const attr = (n) => n.type === 'dir'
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
      if (flags && (flags.write || flags.truncate)) throw err('EROFS', 'read-only folder (picked with the folder input)');
      const r = new Reader(n.file, n.key);
      return { read: guard((off, len) => r.read(off, len)), getattr: () => attr(n) };
    },
    statfs: () => ({ bsize: 4096, blocks: 0, bfree: 0, files: items.length, ffree: 0 }),
  };
}

// ---- read + write: FileSystemDirectoryHandle ----
const ERRNO = {
  NotFoundError: 'ENOENT', TypeMismatchError: 'ENOTDIR', InvalidModificationError: 'ENOTEMPTY',
  NoModificationAllowedError: 'EBUSY', NotAllowedError: 'EACCES', SecurityError: 'EACCES',
  QuotaExceededError: 'ENOSPC', InvalidStateError: 'EIO', TypeError: 'EINVAL',
};
const wrap = (e) => (e && typeof e.code === 'string' && /^E[A-Z]+$/.test(e.code)) ? e : err(ERRNO[e && e.name] || 'EIO', e && e.message);
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { throw wrap(e); } };

async function listDir(d) {
  const out = [];
  if (d.entries) { for await (const [name, h] of d.entries()) out.push([name, h]); }
  else if (d.values) { for await (const h of d.values()) out.push([h.name, h]); }
  return out;
}

// An open file of handleFs: cached reads of a File snapshot + 64 KB dirty extents.
class HandleFile {
  constructor(fh, file, key, sync) {
    this.fh = fh; this.key = key; this.sync = sync;
    this.snap = file; this.size = file.size; this.mtimeMs = file.lastModified || now();
    this.r = new Reader(file, key); this.dirty = new Map(); this.trunc = false; this.users = 0;
  }
  async base(off, len) { // the folder's bytes (snapshot size), without dirty data
    if (this.sync) {
      const n = Math.max(0, Math.min(len, this.snap.size - off));
      const b = new Uint8Array(n); if (n) this.sync.read(b, { at: off }); return b;
    }
    return this.r.read(off, len, this.snap.size);
  }
  async read(off, len) {
    if (off >= this.size || len <= 0) return new Uint8Array(0);
    len = Math.min(len, this.size - off);
    const base = await this.base(off, len);
    let dirty = false; // no dirty extent in range: the base read as is (item M17: one copy less)
    if (this.dirty.size) for (let e = Math.floor(off / EXT); e * EXT < off + len; e++) if (this.dirty.has(e)) { dirty = true; break; }
    if (!dirty && base.length === len) return base;
    const out = new Uint8Array(len);
    out.set(base);
    if (dirty) {
      for (let e = Math.floor(off / EXT); e * EXT < off + len; e++) {
        const x = this.dirty.get(e); if (!x) continue;
        const a = Math.max(off, e * EXT), b = Math.min(off + len, e * EXT + EXT);
        out.set(x.subarray(a - e * EXT, b - e * EXT), a - off);
      }
    }
    return out;
  }
  async write(off, data) {
    if (this.sync) { // OPFS in a worker: straight to the file, no copy
      const n = this.sync.write(data, { at: off });
      this.size = Math.max(this.size, off + n); this.mtimeMs = now(); stats.flushed += n;
      return n;
    }
    const end = off + data.length;
    for (let e = Math.floor(off / EXT); e * EXT < end; e++) {
      let x = this.dirty.get(e);
      const a = Math.max(off, e * EXT), b = Math.min(end, e * EXT + EXT);
      if (!x) { // copy on write: only an extent written in part needs its old bytes
        x = new Uint8Array(EXT);
        if (b - a < EXT && e * EXT < this.snap.size) x.set(await this.base(e * EXT, EXT));
        this.dirty.set(e, x);
      }
      x.set(data.subarray(a - off, b - off), a - e * EXT);
    }
    this.size = Math.max(this.size, end); this.mtimeMs = now();
    if (this.dirty.size * EXT >= DIRTY_MAX) await this.flush();
    return data.length;
  }
  async truncate(size) {
    if (this.sync) { this.sync.truncate(size); this.size = size; this.mtimeMs = now(); return; }
    for (const [e, x] of this.dirty) {
      if (e * EXT >= size) this.dirty.delete(e);
      else if (e * EXT + EXT > size) x.fill(0, size - e * EXT);
    }
    if (size < this.snap.size) { // bytes past the new end must read back as zeros if it grows again
      this.trunc = true;
      const e = Math.floor(size / EXT);
      if (size % EXT && !this.dirty.has(e)) { const x = new Uint8Array(EXT); x.set((await this.base(e * EXT, EXT)).subarray(0, size % EXT)); this.dirty.set(e, x); }
      this.snap = this.snap.slice(0, size); this.r = new Reader(this.snap, this.key + 't' + nextId++);
    }
    this.size = size; this.mtimeMs = now();
  }
  async flush() {
    if (this.sync) { this.sync.flush(); return; }
    if (!this.dirty.size && !this.trunc && this.size === this.fh._size) return;
    const w = await this.fh.createWritable({ keepExistingData: true });
    try {
      if (this.trunc || this.size !== this.snap.size) await w.write({ type: 'truncate', size: this.size });
      for (const e of [...this.dirty.keys()].sort((a, b) => a - b)) {
        const n = Math.min(EXT, this.size - e * EXT);
        if (n <= 0) continue;
        await w.write({ type: 'write', position: e * EXT, data: this.dirty.get(e).subarray(0, n) });
        stats.flushed += n;
      }
      await w.close();
    } catch (e) { try { await w.abort(); } catch (e2) {} throw e; }
    stats.flushes++;
    this.dirty.clear(); this.trunc = false;
    forget(this.key);
    this.snap = await this.fh.getFile(); this.r = new Reader(this.snap, this.key);
    this.fh._size = this.size;
  }
  async close() { if (--this.users <= 0) { await this.flush(); if (this.sync) { this.sync.close(); this.sync = null; } this.closed = true; } }
  attr() { return { type: 'file', mode: 0o644, size: this.size, mtimeMs: this.mtimeMs }; }
}

export function handleFs(dirHandle, opts = {}) {
  const t0 = now();
  const useSync = opts.sync !== false && typeof self !== 'undefined' && typeof self.WorkerGlobalScope !== 'undefined';
  const open = new Map(); // path -> HandleFile (one per path, shared by guest opens)
  const dirOf = async (parts) => {
    let d = dirHandle;
    for (const name of parts) d = await d.getDirectoryHandle(name);
    return d;
  };
  const lookup = async (path) => { // -> { kind, h, parent, name }
    const p = split(path);
    if (!p.length) return { kind: 'directory', h: dirHandle };
    const parent = await dirOf(p.slice(0, -1)), name = p[p.length - 1];
    try { return { kind: 'file', h: await parent.getFileHandle(name), parent, name }; }
    catch (e) { if (!e || e.name !== 'TypeMismatchError') throw e; }
    return { kind: 'directory', h: await parent.getDirectoryHandle(name), parent, name };
  };
  const absent = async (path) => { // EEXIST unless nothing has this name
    try { await lookup(path); } catch (e) { if (wrap(e).code === 'ENOENT') return; throw e; }
    throw err('EEXIST');
  };
  const parentOf = async (path) => { const p = split(path); return { d: await dirOf(p.slice(0, -1)), name: p[p.length - 1] }; };
  const openFile = async (path, fh) => {
    let f = open.get(path);
    if (f && !f.closed) { f.users++; return f; }
    let sync = null;
    if (useSync && fh.createSyncAccessHandle) { try { sync = await fh.createSyncAccessHandle(); } catch (e) { sync = null; } }
    const file = await fh.getFile();
    fh._size = file.size;
    f = new HandleFile(fh, file, 'h' + nextId++, sync); f.users = 1;
    open.set(path, f);
    return f;
  };
  const handle = (path, f) => ({
    read: guard((off, len) => f.read(off, len)),
    write: guard((off, data) => f.write(off, data)),
    getattr: () => f.attr(),
    setattr: guard(async (a) => { if (a.size !== undefined) await f.truncate(a.size); if (a.mtimeMs) f.mtimeMs = a.mtimeMs; }),
    fsync: guard(() => f.flush()),
    close: guard(async () => { await f.close(); if (f.closed && open.get(path) === f) open.delete(path); }),
  });
  return {
    readOnly: false,
    getattr: guard(async (path) => {
      const f = open.get(path);
      if (f && !f.closed) return f.attr();
      const e = await lookup(path);
      if (e.kind === 'directory') return { type: 'dir', mode: 0o755, mtimeMs: t0, nlink: 2 };
      const file = await e.h.getFile();
      return { type: 'file', mode: 0o644, size: file.size, mtimeMs: file.lastModified || t0 };
    }),
    readdir: guard(async (path) => {
      const e = await lookup(path);
      if (e.kind !== 'directory') throw err('ENOTDIR');
      return (await listDir(e.h)).map(([name, h]) => ({ name, type: h.kind === 'directory' ? 'dir' : 'file' }));
    }),
    open: guard(async (path, flags = {}) => {
      const e = await lookup(path);
      if (e.kind === 'directory') throw err('EISDIR');
      const f = await openFile(path, e.h);
      if (flags.truncate) await f.truncate(0);
      return handle(path, f);
    }),
    create: guard(async (path) => {
      await absent(path);
      const { d, name } = await parentOf(path);
      const fh = await d.getFileHandle(name, { create: true });
      return handle(path, await openFile(path, fh));
    }),
    mkdir: guard(async (path) => {
      await absent(path);
      const { d, name } = await parentOf(path);
      await d.getDirectoryHandle(name, { create: true });
    }),
    remove: guard(async (path, dir) => {
      const e = await lookup(path);
      if (dir && e.kind !== 'directory') throw err('ENOTDIR');
      if (!dir && e.kind === 'directory') throw err('EISDIR');
      if (dir && (await listDir(e.h)).length) throw err('ENOTEMPTY');
      await e.parent.removeEntry(e.name);
      const f = open.get(path); if (f) f.fh._gone = true;
    }),
    rename: guard(async (from, to) => {
      const e = await lookup(from);
      const { d, name } = await parentOf(to);
      const f = open.get(from); if (f && !f.closed) await f.flush();
      if (e.h.move) { await e.h.move(d, name); }
      else if (e.kind === 'file') { // copy in pieces, then drop the old name
        const src = await e.h.getFile();
        const dst = await d.getFileHandle(name, { create: true });
        const w = await dst.createWritable();
        for (let a = 0; a < src.size; a += PIECE) await w.write(new Uint8Array(await src.slice(a, a + PIECE).arrayBuffer()));
        await w.close();
        await e.parent.removeEntry(e.name);
      } else throw err('EXDEV', 'this browser cannot rename a folder');
      if (f) { open.delete(from); open.set(to, f); }
    }),
    setattr: guard(async (path, a) => {
      if (a.size === undefined) return;
      const e = await lookup(path);
      if (e.kind === 'directory') throw err('EISDIR');
      const f = await openFile(path, e.h);
      await f.truncate(a.size); await f.close();
      if (f.closed && open.get(path) === f) open.delete(path);
    }),
    async statfs() {
      let blocks = 1 << 24, bfree = 1 << 23;
      try { const q = await navigator.storage.estimate(); blocks = Math.floor(q.quota / 4096); bfree = Math.floor((q.quota - q.usage) / 4096); } catch (e) {}
      return { bsize: 4096, blocks, bfree, files: 1 << 20, ffree: 1 << 19 };
    },
    async close() { for (const f of open.values()) { try { f.users = 1; await f.close(); } catch (e) {} } open.clear(); },
  };
}

// For the page (after M2): a picked folder -> a mount spec for createKernel({ mounts }) or vm.mount(path, fs, opts).
export function hostMount(src) {
  const fs = src && typeof src.getDirectoryHandle === 'function' ? handleFs(src) : filesFs(src);
  return { fs, readOnly: fs.readOnly };
}
