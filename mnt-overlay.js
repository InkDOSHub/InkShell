// What: lets Linux write to a list of picked files, in browsers without a folder picker that can write.
// Never: change the real folder: what differs is listed, and the user saves it.
// mnt-overlay.js — a list of files that Linux may write to, for browsers without showDirectoryPicker (WebKit, B2).
// MIT (InkShell). Called by hostMount (mnt-fs.js); the page uses changes(), blobOf() and forget() (app/mount-changes.js).
//
// The picked files stay read lazily (mnt-list.js). Writes, new files, deletes and renames go to an overlay kept in
// private storage (mnt-store.js), never the whole file at once. Reads: overlay extent first, else the real file (lazy).
// Nothing goes back to the real folder: changes() lists what differs and blobOf(path) hands a file out (Save changes, B3).
import { DIRTY_MAX, err, EXT, guard, nextId, now, PIECE, queued, split } from './mnt-common.js?v=3';
import { filesFs } from './mnt-list.js?v=3';
import { ExtentStore } from './mnt-store.js?v=4';

/** A new or changed file: the extents that were written, over the real file if there is one. */
class OverlayFile {
  /** `real`: { base, size, mtimeMs } of the picked file, or nothing for a new one. */
  constructor(store, real) {
    this.store = store;
    this.type = 'file';
    this.id = 'o' + nextId();
    this.size = real ? real.size : 0;
    this.mtimeMs = real ? real.mtimeMs : now();
    this.base = real ? real.base : null;
    this.baseLimit = this.size; // the real file counts only up to here: a cut file that grows again has zeros
    this.real = !!real;
    this.changed = !real;
    this.moved = false;
    this.ext = new Set(); // extents in the store
    this.dirty = new Map(); // extents not stored yet
  }
  attr() {
    return { type: 'file', mode: 0o644, size: this.size, mtimeMs: this.mtimeMs };
  }
  flush() {
    return queued(this, () => this.flushNow());
  }
  async flushNow() {
    // inside the file's queue; an extent stays readable in dirty until it is stored
    for (const [x, u] of [...this.dirty]) {
      await this.store.put(this.id, x, u);
      this.ext.add(x);
      this.dirty.delete(x);
    }
  }
  /** One 64 KB extent of the file as it is now (zeros past the end). */
  async readExt(x) {
    const hit = this.dirty.get(x);
    if (hit) return hit;
    if (this.ext.has(x)) {
      const u = await this.store.get(this.id, x);
      if (u) return u;
      throw err('EIO', 'a saved change is gone from this browser'); // never old bytes in its place
    }
    const out = new Uint8Array(EXT);
    const a = x * EXT,
      b = Math.min(a + EXT, this.baseLimit);
    if (this.base && b > a) out.set(await this.base.read(a, b - a));
    return out;
  }
  async read(off, len) {
    if (off >= this.size || len <= 0) return new Uint8Array(0);
    len = Math.min(len, this.size - off);
    const out = new Uint8Array(len);
    for (let x = Math.floor(off / EXT); x * EXT < off + len; x++) {
      const a = Math.max(off, x * EXT),
        b = Math.min(off + len, x * EXT + EXT);
      if (!this.dirty.has(x) && !this.ext.has(x)) {
        // untouched: straight from the real file
        const lim = Math.min(b, this.baseLimit);
        if (this.base && lim > a) out.set(await this.base.read(a, lim - a), a - off);
        continue;
      }
      out.set((await this.readExt(x)).subarray(a - x * EXT, b - x * EXT), a - off);
    }
    return out;
  }
  write(off, data) {
    return queued(this, () => this.writeNow(off, data));
  }
  async writeNow(off, data) {
    const end = off + data.length;
    for (let x = Math.floor(off / EXT); x * EXT < end; x++) {
      const a = Math.max(off, x * EXT),
        b = Math.min(end, x * EXT + EXT);
      let u = this.dirty.get(x);
      if (!u) {
        u = b - a < EXT ? new Uint8Array(await this.readExt(x)) : new Uint8Array(EXT);
        this.dirty.set(x, u);
      }
      u.set(data.subarray(a - off, b - off), a - x * EXT);
    }
    this.size = Math.max(this.size, end);
    this.mtimeMs = now();
    this.changed = true;
    if (this.dirty.size * EXT >= DIRTY_MAX) await this.flushNow();
    return data.length;
  }
  truncate(size) {
    return queued(this, () => this.truncateNow(size));
  }
  async truncateNow(size) {
    for (const x of [...this.dirty.keys()]) if (x * EXT >= size) this.dirty.delete(x);
    for (const x of [...this.ext]) if (x * EXT >= size) this.ext.delete(x);
    if (size < this.size && size % EXT) {
      // the cut extent: bytes past the new end must read as zeros if the file grows again
      const x = Math.floor(size / EXT),
        u = new Uint8Array(await this.readExt(x));
      u.fill(0, size - x * EXT);
      this.dirty.set(x, u);
    }
    this.baseLimit = Math.min(this.baseLimit, size);
    this.size = size;
    this.mtimeMs = now();
    this.changed = true;
  }
  /** What the kernel gets for an open file. */
  handle() {
    return {
      read: guard((off, len) => this.read(off, len)),
      write: guard((off, data) => this.write(off, data)),
      getattr: () => this.attr(),
      setattr: guard(async (a) => {
        if (a.size !== undefined) await this.truncate(a.size);
        if (a.mtimeMs) this.mtimeMs = a.mtimeMs;
      }),
      fsync: guard(() => this.flush()),
      close: guard(() => this.flush()),
    };
  }
}

const norm = (p) => '/' + split(p).join('/');
const parentPath = (p) => p.slice(0, p.lastIndexOf('/')) || '/';

/** The picked files with the changes of Linux over them. Paths in here are always normal ones ("/a/b"). */
class Overlay {
  constructor(files) {
    this.base = filesFs(files);
    this.store = new ExtentStore();
    this.started = now();
    this.entries = new Map(); // path -> OverlayFile, or { type: 'dir', mtimeMs } for a new folder
    this.gone = new Set(); // paths of the real folder that were deleted or renamed away
  }

  // ---- what is there ----

  hidden(p) {
    for (let q = p; q && q !== '/'; q = parentPath(q)) if (this.gone.has(q)) return true;
    return false;
  }
  baseAttr(p) {
    if (this.hidden(p)) throw err('ENOENT');
    return this.base.getattr(p);
  }
  /** 'file' or 'dir' in the real folder, or nothing. */
  baseType(p) {
    try {
      return this.baseAttr(p).type;
    } catch (e) {
      return undefined;
    }
  }
  /** 'file' or 'dir' as Linux sees it; fails with ENOENT. */
  typeOf(p) {
    const type = this.findType(p);
    if (!type) throw err('ENOENT');
    return type;
  }
  findType(p) {
    if (p === '/') return 'dir';
    const e = this.entries.get(p);
    return e ? e.type : this.baseType(p);
  }
  parentOk(p) {
    if (this.typeOf(parentPath(p)) !== 'dir') throw err('ENOTDIR');
  }
  mustBeFree(p) {
    if (this.findType(p)) throw err('EEXIST');
    this.parentOk(p);
  }
  /** Entries of the overlay directly under p: name -> type. */
  newIn(p) {
    const out = new Map(),
      pre = p === '/' ? '/' : p + '/';
    for (const [q, e] of this.entries)
      if (q.startsWith(pre) && !q.slice(pre.length).includes('/')) out.set(q.slice(pre.length), e.type);
    return out;
  }
  /** The entry of a file that is about to change: made here, with no data copied, if the file is a real one. */
  promote(p) {
    const known = this.entries.get(p);
    if (known) return known;
    const a = this.baseAttr(p);
    if (a.type === 'dir') throw err('EISDIR');
    const real = { base: this.base.open(p), size: a.size, mtimeMs: a.mtimeMs || this.started };
    const e = new OverlayFile(this.store, real);
    this.entries.set(p, e);
    return e;
  }

  // ---- what the kernel asks ----

  getattr(p) {
    if (p === '/') return { type: 'dir', mode: 0o755, mtimeMs: this.started, nlink: 2 };
    const e = this.entries.get(p);
    if (e) return e.type === 'dir' ? { type: 'dir', mode: 0o755, mtimeMs: e.mtimeMs, nlink: 2 } : e.attr();
    const a = this.baseAttr(p);
    return a.type === 'dir' ? { ...a, mode: 0o755 } : { ...a, mode: 0o644 };
  }
  readdir(p) {
    if (this.typeOf(p) !== 'dir') throw err('ENOTDIR');
    const out = new Map();
    if (this.baseType(p) === 'dir')
      for (const k of this.base.readdir(p))
        if (!this.gone.has((p === '/' ? '' : p) + '/' + k.name)) out.set(k.name, k.type);
    for (const [n, t] of this.newIn(p)) out.set(n, t);
    return [...out].map(([name, type]) => ({ name, type }));
  }
  async open(p, flags = {}) {
    if (this.typeOf(p) === 'dir') throw err('EISDIR');
    const e = flags.write || flags.truncate ? this.promote(p) : this.entries.get(p);
    if (!e) return this.base.open(p, flags);
    if (flags.truncate) await e.truncate(0);
    return e.handle();
  }
  create(p) {
    this.mustBeFree(p);
    const e = new OverlayFile(this.store);
    this.entries.set(p, e);
    return e.handle();
  }
  mkdir(p) {
    this.mustBeFree(p);
    this.entries.set(p, { type: 'dir', mtimeMs: now() });
  }
  async remove(p, dir) {
    const isDir = this.typeOf(p) === 'dir';
    if (dir && !isDir) throw err('ENOTDIR');
    if (!dir && isDir) throw err('EISDIR');
    if (dir && this.readdir(p).length) throw err('ENOTEMPTY');
    const e = this.entries.get(p);
    if (e) {
      this.entries.delete(p);
      if (e.type === 'file') await this.store.drop(e.id);
    }
    if (this.baseType(p)) this.gone.add(p);
  }
  async rename(a, b) {
    const type = this.typeOf(a);
    if (a === b) return;
    if (type === 'dir') throw err('EXDEV', 'folders cannot be renamed here');
    this.parentOk(b);
    if (this.findType(b)) await this.remove(b, false);
    const inBase = !!this.baseType(a),
      e = this.promote(a);
    this.entries.delete(a);
    this.entries.set(b, e);
    e.changed = true;
    if (inBase) {
      this.gone.add(a);
      e.moved = true;
    }
  }
  async setattr(p, a) {
    const type = this.typeOf(p);
    if (a.size === undefined) return;
    if (type === 'dir') throw err('EISDIR');
    await this.promote(p).truncate(a.size);
  }
  async close() {
    for (const e of this.entries.values()) if (e.type === 'file') await e.flush();
  }

  // ---- for Save changes (B3) ----

  /** [{ path, kind: 'new' | 'modified' | 'deleted', size }] (folders alone are not listed unless empty) */
  changes() {
    const out = [];
    for (const [p, e] of this.entries) {
      if (e.type === 'dir') {
        if (!this.newIn(p).size) out.push({ path: p, kind: 'new', size: 0, dir: true });
      } else if (e.changed) out.push({ path: p, kind: e.real && !e.moved ? 'modified' : 'new', size: e.size });
    }
    for (const g of this.gone) if (!this.entries.has(g)) out.push({ path: g, kind: 'deleted', size: 0 });
    return out.sort((x, y) => (x.path < y.path ? -1 : 1));
  }
  /** The file as it is now, from the overlay and the real file. */
  async blobOf(p) {
    const e = this.entries.get(p);
    if (!e || e.type !== 'file') throw err('ENOENT');
    await e.flush();
    const h = e.handle(),
      parts = [];
    for (let a = 0; a < e.size; a += PIECE) parts.push(await h.read(a, Math.min(PIECE, e.size - a)));
    return new Blob(parts, { type: 'application/octet-stream' });
  }
}

export function overlayFs(files) {
  const o = new Overlay(files);
  return {
    readOnly: false,
    overlay: true,
    storage: () => o.store.kind(),
    retry: (force) => o.store.retry(force), // SEC-PERSIST: the page tries again while changes are only in RAM
    forget: () => o.store.forget(), // Erase: see ExtentStore
    getattr: guard((path) => o.getattr(norm(path))),
    readdir: guard((path) => o.readdir(norm(path))),
    open: guard((path, flags) => o.open(norm(path), flags)),
    create: guard((path) => o.create(norm(path))),
    mkdir: guard((path) => o.mkdir(norm(path))),
    remove: guard((path, dir) => o.remove(norm(path), dir)),
    rename: guard((from, to) => o.rename(norm(from), norm(to))),
    setattr: guard((path, a) => o.setattr(norm(path), a)),
    statfs: () => ({ bsize: 4096, blocks: 1 << 22, bfree: 1 << 21, files: 1 << 20, ffree: 1 << 19 }),
    close: () => o.close(),
    changes: () => o.changes(),
    blobOf: (path) => o.blobOf(norm(path)),
  };
}
