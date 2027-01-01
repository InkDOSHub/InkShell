// What: a folder handle of the browser that Linux reads and writes.
// Never: write a whole file again for a small change: only the changed parts go to the folder.
// mnt-folder.js — a folder handle of the browser (showDirectoryPicker, OPFS) that Linux reads and writes.
// MIT (InkShell). Called by hostMount (mnt-fs.js). Writes go to 64 KB dirty extents and reach the folder as positioned
// writes of only those extents (createWritable({ keepExistingData: true }) + write({ position }), item 24), or through
// createSyncAccessHandle when it exists (OPFS in a worker).
import {
  DIRTY_MAX,
  err,
  EXT,
  forget,
  guard,
  nextId,
  now,
  PIECE,
  queued,
  Reader,
  split,
  stats,
  wrap,
} from './mnt-common.js?v=3';

async function listDir(d) {
  const out = [];
  if (d.entries) {
    for await (const [name, h] of d.entries()) out.push([name, h]);
  } else if (d.values) {
    for await (const h of d.values()) out.push([h.name, h]);
  }
  return out;
}

// An open file of handleFs: cached reads of a File snapshot + 64 KB dirty extents.
class HandleFile {
  constructor(fh, file, key, sync) {
    this.fh = fh;
    this.key = key;
    this.sync = sync;
    this.snap = file;
    this.size = file.size;
    this.mtimeMs = file.lastModified || now();
    this.r = new Reader(file, key);
    this.dirty = new Map();
    this.trunc = false;
    this.users = 0;
  }
  async base(off, len) {
    // the folder's bytes (snapshot size), without dirty data
    if (this.sync) {
      const n = Math.max(0, Math.min(len, this.size - off)); // written straight to the file: the snapshot is older
      const b = new Uint8Array(n);
      if (n) this.sync.read(b, { at: off });
      return b;
    }
    return this.r.read(off, len, this.snap.size);
  }
  async read(off, len) {
    if (off >= this.size || len <= 0) return new Uint8Array(0);
    len = Math.min(len, this.size - off);
    const out = new Uint8Array(len);
    out.set(await this.base(off, len));
    if (this.dirty.size) {
      for (let e = Math.floor(off / EXT); e * EXT < off + len; e++) {
        const x = this.dirty.get(e);
        if (!x) continue;
        const a = Math.max(off, e * EXT),
          b = Math.min(off + len, e * EXT + EXT);
        out.set(x.subarray(a - e * EXT, b - e * EXT), a - off);
      }
    }
    return out;
  }
  write(off, data) {
    return queued(this, () => this.writeNow(off, data));
  }
  truncate(size) {
    return queued(this, () => this.truncateNow(size));
  }
  flush() {
    return queued(this, () => (this.gone ? undefined : this.flushNow()));
  } // gone: deleted or replaced while open, nothing to save
  async moved(fh) {
    // inside the queue, after a flush: the file has a new name, so the old handle finds nothing
    this.fh = fh;
    forget(this.r.key);
    this.snap = await fh.getFile();
    fh._size = this.snap.size;
    this.r = new Reader(this.snap, this.key + 'm' + nextId());
  }
  async writeNow(off, data) {
    if (this.sync) {
      // OPFS in a worker: straight to the file, no copy
      const n = this.sync.write(data, { at: off });
      this.size = Math.max(this.size, off + n);
      this.mtimeMs = now();
      stats.flushed += n;
      return n;
    }
    const end = off + data.length;
    for (let e = Math.floor(off / EXT); e * EXT < end; e++) {
      let x = this.dirty.get(e);
      const a = Math.max(off, e * EXT),
        b = Math.min(end, e * EXT + EXT);
      if (!x) {
        // copy on write: only an extent written in part needs its old bytes
        x = new Uint8Array(EXT);
        if (b - a < EXT && e * EXT < this.snap.size) x.set(await this.base(e * EXT, EXT));
        this.dirty.set(e, x);
      }
      x.set(data.subarray(a - off, b - off), a - e * EXT);
    }
    this.size = Math.max(this.size, end);
    this.mtimeMs = now();
    if (this.dirty.size * EXT >= DIRTY_MAX) await this.flushNow();
    return data.length;
  }
  async truncateNow(size) {
    if (this.sync) {
      this.sync.truncate(size);
      this.size = size;
      this.mtimeMs = now();
      return;
    }
    for (const [e, x] of this.dirty) {
      if (e * EXT >= size) this.dirty.delete(e);
      else if (e * EXT + EXT > size) x.fill(0, size - e * EXT);
    }
    if (size < this.snap.size) {
      // bytes past the new end must read back as zeros if it grows again
      this.trunc = true;
      const e = Math.floor(size / EXT);
      if (size % EXT && !this.dirty.has(e)) {
        const x = new Uint8Array(EXT);
        x.set((await this.base(e * EXT, EXT)).subarray(0, size % EXT));
        this.dirty.set(e, x);
      }
      this.snap = this.snap.slice(0, size);
      this.r = new Reader(this.snap, this.key + 't' + nextId());
    }
    this.size = size;
    this.mtimeMs = now();
  }
  async flushNow() {
    if (this.sync) {
      this.sync.flush();
      return;
    }
    if (!this.dirty.size && !this.trunc && this.size === this.fh._size) return;
    const w = await this.fh.createWritable({ keepExistingData: true });
    try {
      // cut to the shortest size it had first: a file cut and then grown must have zeros there, not its old bytes
      if (this.trunc) await w.write({ type: 'truncate', size: this.snap.size });
      if (this.size !== this.snap.size) await w.write({ type: 'truncate', size: this.size });
      for (const e of [...this.dirty.keys()].sort((a, b) => a - b)) {
        const n = Math.min(EXT, this.size - e * EXT);
        if (n <= 0) continue;
        await w.write({ type: 'write', position: e * EXT, data: this.dirty.get(e).subarray(0, n) });
        stats.flushed += n;
      }
      await w.close();
    } catch (e) {
      try {
        await w.abort();
      } catch (e2) {} // e is the error that counts: thrown below, the dirty extents stay
      throw e;
    }
    stats.flushes++;
    this.dirty.clear();
    this.trunc = false;
    forget(this.key);
    this.snap = await this.fh.getFile();
    this.r = new Reader(this.snap, this.key);
    this.fh._size = this.size;
  }
  async close() {
    if (--this.users > 0) return;
    const n = (this.closes = (this.closes || 0) + 1);
    await queued(this, async () => {
      if (!this.gone) await this.flushNow();
      if (this.users > 0 || n !== this.closes || this.closed) return; // opened again meanwhile: the last close ends it, after the writes queued before it
      if (this.sync) {
        this.sync.close();
        this.sync = null;
      }
      this.closed = true;
    });
  }
  attr() {
    return { type: 'file', mode: 0o644, size: this.size, mtimeMs: this.mtimeMs };
  }
}

/** The tree below a folder handle, and the files of it that Linux has open. */
class Folder {
  constructor(root, useSync) {
    this.root = root;
    this.useSync = useSync;
    this.started = now();
    this.files = new Map(); // path -> HandleFile (one per path, shared by guest opens)
    this.opening = new Map(); // path -> Promise: opens at the same time share one HandleFile (two kept separate dirty data: MNT-RACE)
  }

  // ---- names ----

  async folderOf(parts) {
    let d = this.root;
    for (const name of parts) d = await d.getDirectoryHandle(name);
    return d;
  }
  /** -> { kind, h, parent, name } */
  async lookup(path) {
    const p = split(path);
    if (!p.length) return { kind: 'directory', h: this.root };
    const { parent, name } = await this.parentOf(path);
    try {
      return { kind: 'file', h: await parent.getFileHandle(name), parent, name };
    } catch (e) {
      if (!e || e.name !== 'TypeMismatchError') throw e;
    }
    return { kind: 'directory', h: await parent.getDirectoryHandle(name), parent, name };
  }
  async lookupFile(path) {
    const e = await this.lookup(path);
    if (e.kind === 'directory') throw err('EISDIR');
    return e;
  }
  async parentOf(path) {
    const p = split(path);
    return { parent: await this.folderOf(p.slice(0, -1)), name: p[p.length - 1] };
  }
  /** Fails with EEXIST unless nothing has this name. */
  async mustBeFree(path) {
    try {
      await this.lookup(path);
    } catch (e) {
      if (wrap(e).code === 'ENOENT') return;
      throw e;
    }
    throw err('EEXIST');
  }

  // ---- open files ----

  async openFile(path, fh) {
    for (;;) {
      const f = this.files.get(path);
      if (f && !f.closed) {
        f.users++;
        return f;
      }
      let p = this.opening.get(path);
      if (!p) {
        p = this.openNew(path, fh).finally(() => this.opening.delete(path));
        this.opening.set(path, p);
      }
      await p;
    }
  }
  async openNew(path, fh) {
    let sync = null;
    if (this.useSync && fh.createSyncAccessHandle) {
      try {
        sync = await fh.createSyncAccessHandle();
      } catch (e) {
        sync = null; // a probe: the createWritable path writes instead
      }
    }
    const file = await fh.getFile();
    fh._size = file.size;
    const f = new HandleFile(fh, file, 'h' + nextId(), sync);
    f.path = path;
    this.files.set(path, f);
  }
  async shut(f) {
    await f.close();
    if (f.closed) this.dropName(f);
  }
  /** Its name now means another file, or none. */
  detach(f) {
    this.dropName(f);
    f.gone = true;
  }
  dropName(f) {
    if (this.files.get(f.path) === f) this.files.delete(f.path);
  }
  /** What the kernel gets for an open file. */
  handle(f) {
    return {
      read: guard((off, len) => f.read(off, len)),
      write: guard((off, data) => f.write(off, data)),
      getattr: () => f.attr(),
      setattr: guard(async (a) => {
        if (a.size !== undefined) await f.truncate(a.size);
        if (a.mtimeMs) f.mtimeMs = a.mtimeMs;
      }),
      fsync: guard(() => f.flush()),
      close: guard(() => this.shut(f)),
    };
  }

  // ---- what the kernel asks by name ----

  async getattr(path) {
    const f = this.files.get(path);
    if (f && !f.closed) return f.attr();
    const e = await this.lookup(path);
    if (e.kind === 'directory') return { type: 'dir', mode: 0o755, mtimeMs: this.started, nlink: 2 };
    const file = await e.h.getFile();
    return { type: 'file', mode: 0o644, size: file.size, mtimeMs: file.lastModified || this.started };
  }
  async readdir(path) {
    const e = await this.lookup(path);
    if (e.kind !== 'directory') throw err('ENOTDIR');
    return (await listDir(e.h)).map(([name, h]) => ({ name, type: h.kind === 'directory' ? 'dir' : 'file' }));
  }
  async open(path, flags = {}) {
    const f = await this.openFile(path, (await this.lookupFile(path)).h);
    if (flags.truncate) await f.truncate(0);
    return this.handle(f);
  }
  async create(path) {
    await this.mustBeFree(path);
    const { parent, name } = await this.parentOf(path);
    const fh = await parent.getFileHandle(name, { create: true });
    return this.handle(await this.openFile(path, fh));
  }
  async mkdir(path) {
    await this.mustBeFree(path);
    const { parent, name } = await this.parentOf(path);
    await parent.getDirectoryHandle(name, { create: true });
  }
  async remove(path, dir) {
    const e = await this.lookup(path);
    if (dir && e.kind !== 'directory') throw err('ENOTDIR');
    if (!dir && e.kind === 'directory') throw err('EISDIR');
    if (dir && (await listDir(e.h)).length) throw err('ENOTEMPTY');
    await e.parent.removeEntry(e.name);
    const f = this.files.get(path);
    if (f) this.detach(f);
  }
  async rename(from, to) {
    const e = await this.lookup(from);
    const target = await this.parentOf(to);
    const f = this.files.get(from);
    const live = f && !f.closed;
    const go = async () => {
      if (live) await f.flushNow();
      const fh = await moveEntry(e, target);
      const over = this.files.get(to);
      if (over && over !== f) this.detach(over);
      if (!live) return;
      this.files.delete(from);
      this.files.set(to, f);
      f.path = to;
      await f.moved(fh);
    };
    await (live ? queued(f, go) : go()); // no write of the open file in the middle of the move
  }
  async setattr(path, a) {
    if (a.size === undefined) return;
    const f = await this.openFile(path, (await this.lookupFile(path)).h);
    await f.truncate(a.size);
    await this.shut(f);
  }
  async close() {
    const lost = [];
    for (const f of this.files.values()) {
      try {
        f.users = 1;
        await f.close();
      } catch (e) {
        const w = wrap(e);
        lost.push(
          f.path.replace(/^\//, '') + ' (' + w.code + (e && e.name && e.name !== 'Error' ? ' ' + e.name : '') + ')',
        );
      }
    }
    // DATA-WRITE-ERRORS: a file whose last write failed stays here with its changes: a later close() or open of it
    // writes them; the folder keeps its old bytes (the writable was aborted)
    for (const [path, f] of this.files) if (f.closed || f.gone) this.files.delete(path);
    if (lost.length && this.warn)
      this.warn(
        'the last changes to ' +
          lost.join(', ') +
          ' could not be written to the folder. They are kept in memory and tried again when the file is opened' +
          ' or the folder closed again; until then the folder has the older version.',
      );
  }
}

/** Gives a file or folder another name, and returns the handle that works from then on. */
async function moveEntry(e, { parent, name }) {
  if (e.h.move) {
    await e.h.move(parent, name);
    return e.h;
  }
  if (e.kind !== 'file') throw err('EXDEV', 'this browser cannot rename a folder');
  // copy in pieces, then drop the old name
  const src = await e.h.getFile();
  const fh = await parent.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  for (let a = 0; a < src.size; a += PIECE) await w.write(new Uint8Array(await src.slice(a, a + PIECE).arrayBuffer()));
  await w.close();
  await e.parent.removeEntry(e.name);
  return fh;
}

async function freeSpace() {
  let blocks = 1 << 24,
    bfree = 1 << 23;
  try {
    const q = await navigator.storage.estimate();
    blocks = Math.floor(q.quota / 4096);
    bfree = Math.floor((q.quota - q.usage) / 4096);
  } catch (e) {} // df only: the numbers above stay
  return { bsize: 4096, blocks, bfree, files: 1 << 20, ffree: 1 << 19 };
}

export function handleFs(dirHandle, opts = {}) {
  const inWorker = typeof self !== 'undefined' && typeof self.WorkerGlobalScope !== 'undefined';
  const folder = new Folder(dirHandle, opts.sync !== false && inWorker);
  folder.warn = opts.warn; // (text) => shown to the user (uk-files.js: a yellow terminal line)
  return {
    readOnly: false,
    getattr: guard((path) => folder.getattr(path)),
    readdir: guard((path) => folder.readdir(path)),
    open: guard((path, flags) => folder.open(path, flags)),
    create: guard((path) => folder.create(path)),
    mkdir: guard((path) => folder.mkdir(path)),
    remove: guard((path, dir) => folder.remove(path, dir)),
    rename: guard((from, to) => folder.rename(from, to)),
    setattr: guard((path, a) => folder.setattr(path, a)),
    statfs: freeSpace,
    close: () => folder.close(),
  };
}
