// mnt-fs.js — host folders as an unkernel `Fs` (served over 9p on vsock), read in slices.
// MIT (InkShell). No unkernel code here: only its public `Fs` shape (getattr/readdir/open by path).
//
//   filesFs(files)      <input webkitdirectory> / drag-drop File list (iPad Safari): read-only
//   handleFs(dirHandle) FileSystemDirectoryHandle (showDirectoryPicker, OPFS): read + write
//   overlayFs(files)    a file list + a writable overlay in private storage (IndexedDB), changes()/blobOf() to save out
//   hostMount(src)      either of the above -> { fs, readOnly } for createKernel({ mounts }) / vm.mount()
//
// A file is never read whole: each guest read asks File.slice(a, b).arrayBuffer() for 1 MB pieces,
// kept in one small LRU (<= 16 MB for all files) with sequential read-ahead (pieces <= 2 MB keep the
// WebKit web process bounded, item 65). Writes (handleFs) go to 64 KB dirty extents and reach the
// folder as positioned writes of only those extents (createWritable({ keepExistingData: true }) +
// write({ position }), item 24), or through createSyncAccessHandle when it exists (OPFS in a worker).

const PIECE = 1 << 20; // bytes per File.slice
const CACHE_MAX = 16 << 20; // all cached pieces, every file
const AHEAD = 4; // pieces read ahead on a sequential read
const EXT = 64 << 10; // dirty extent
const DIRTY_MAX = 8 << 20; // flush once this much is dirty

const err = (code, msg) => Object.assign(new Error(msg || code), { code });
const now = () => Date.now();
const split = (p) => p.split('/').filter(Boolean);
// MNT-RACE: the guest sends several writes, truncates and flushes of one file at once; each reads old bytes, waits, then
// stores, so two at a time lost data. They run one after the other per file; reads do not wait.
const queued = (o, fn) => {
  const p = (o.queue || Promise.resolve()).then(fn);
  o.queue = p.catch(() => {});
  return p;
};

// ---- piece cache (shared by every file of every mount) ----
const cache = new Map(); // key -> { p: Promise<Uint8Array>, n }
let cached = 0;
export const stats = { slices: 0, sliced: 0, peakCache: 0, hits: 0, flushes: 0, flushed: 0 };
let nextId = 1;

function evict() {
  for (const [k, e] of cache) {
    if (cached <= CACHE_MAX) break;
    cache.delete(k);
    cached -= e.n;
  }
}
function piece(blob, key, i, size) {
  const k = key + ':' + i;
  const e = cache.get(k);
  if (e) {
    cache.delete(k);
    cache.set(k, e);
    stats.hits++;
    return e.p;
  }
  const a = i * PIECE,
    b = Math.min(size, a + PIECE),
    n = b - a;
  stats.slices++;
  stats.sliced += n;
  const p = Promise.resolve(blob.slice(a, b).arrayBuffer()).then((buf) => new Uint8Array(buf));
  const ent = { p, n };
  p.catch(() => {
    if (cache.get(k) === ent) {
      cache.delete(k);
      cached -= n;
    }
  });
  cache.set(k, ent);
  cached += n;
  if (cached > stats.peakCache) stats.peakCache = cached;
  evict();
  return p;
}
function forget(key) {
  for (const [k, e] of cache)
    if (k.startsWith(key + ':')) {
      cache.delete(k);
      cached -= e.n;
    }
}

// Reads [off, off+len) of a Blob-like (size + slice) through the cache, with read-ahead.
class Reader {
  constructor(blob, key) {
    this.blob = blob;
    this.key = key;
    this.end = -1;
  }
  async read(off, len, size = this.blob.size) {
    if (off >= size || len <= 0) return new Uint8Array(0);
    len = Math.min(len, size - off);
    const i0 = Math.floor(off / PIECE),
      i1 = Math.floor((off + len - 1) / PIECE);
    if (off === this.end) {
      // sequential: start the next pieces now
      const last = Math.floor((size - 1) / PIECE);
      for (let i = i1 + 1; i <= Math.min(last, i1 + AHEAD); i++) piece(this.blob, this.key, i, size).catch(() => {});
    }
    this.end = off + len;
    const out = new Uint8Array(len);
    for (let i = i0; i <= i1; i++) {
      const buf = await piece(this.blob, this.key, i, size);
      const a = Math.max(off, i * PIECE),
        b = Math.min(off + len, i * PIECE + buf.length);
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
      key: 'f' + nextId++,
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

// ---- writable overlay on a read-only file list (WebKit: no showDirectoryPicker, B2) ----
// The picked files stay read lazily (filesFs). Writes, new files, deletes and renames go to an overlay kept in
// private storage (IndexedDB, 64 KB extents; RAM when IndexedDB is missing), never the whole file at once.
// Reads: overlay extent first, else the real file (lazy). Nothing goes back to the real folder:
// changes() lists what differs and blobOf(path) hands a file out (Save changes, B3).
const LOCK = 'inkshell-mnt-'; // + session: a Web Lock held while its tab is open
function extentStore() {
  const mem = new Map();
  const session = String(Date.now()).padStart(13, '0') + ':' + Math.random().toString(36).slice(2, 8);
  const old = (d) => {
    // sessions older than a day go away, unless their tab is still open (it holds the session's lock)
    const lk = navigator.locks;
    if (!lk || !lk.query) return; // cannot tell an open tab from a closed one: keep
    lk.query()
      .then(async (q) => {
        const live = new Set((q.held || []).map((l) => l.name)),
          seen = new Set();
        const st = () => d.transaction('ext', 'readwrite').objectStore('ext');
        for (const key of await req(
          st().getAllKeys(IDBKeyRange.upperBound(String(Date.now() - 864e5).padStart(13, '0') + '~')),
        ))
          seen.add(key.split(':').slice(0, 2).join(':'));
        for (const s of seen) if (!live.has(LOCK + s)) await req(st().delete(IDBKeyRange.bound(s + ':', s + ':~')));
      })
      .catch(() => {});
  };
  let dbp = null,
    first = true;
  const db = () =>
    dbp ||
    (dbp = new Promise((res) => {
      try {
        if (typeof indexedDB === 'undefined') return res(null);
        if (first && typeof navigator !== 'undefined' && navigator.locks)
          navigator.locks.request(LOCK + session, () => new Promise(() => {})).catch(() => {}); // held until the tab ends
        const rq = indexedDB.open('inkshell-mnt-overlay', 1);
        rq.onupgradeneeded = () => rq.result.createObjectStore('ext');
        rq.onsuccess = () => {
          if (first) {
            first = false;
            try {
              old(rq.result);
            } catch (e) {}
          }
          res(rq.result);
        };
        rq.onerror = () => res(null);
        rq.onblocked = () => res(null);
      } catch (e) {
        res(null);
      }
    }));
  const k = (id, e) => session + ':' + id + ':' + e;
  const req = (r) =>
    new Promise((res, rej) => {
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  const run = async (mode, fn) => {
    // one step; a lost connection (iOS drops it in the background) is opened again once
    for (let again = false; ; again = true) {
      const p = db(),
        d = await p;
      if (!d || gone) throw err('EIO', 'no IndexedDB');
      let t = null;
      try {
        t = d.transaction('ext', mode);
        const end =
          mode === 'readwrite' &&
          new Promise((res, rej) => {
            t.oncomplete = res;
            t.onabort = () => rej(t.error || err('EIO'));
          });
        if (end) end.catch(() => {});
        const v = await req(fn(t.objectStore('ext')));
        if (end) await end; // a full storage can fail only here, at the commit
        return v;
      } catch (e) {
        if (again || [e, t && t.error].some((x) => x && x.name === 'QuotaExceededError')) throw e; // full: some browsers say so only on the transaction
        if (dbp === p) dbp = null;
      }
    }
  };
  let gone = false; // Erase (app.js): this page writes nothing more, not even a flush that is still running
  let dead = false; // a write to IndexedDB failed: new writes stay in RAM (what it already holds is still read from it)
  return {
    kind: () => (dead || typeof indexedDB === 'undefined' ? 'memory' : 'indexeddb'),
    async get(id, e) {
      return mem.get(k(id, e)) || run('readonly', (s) => s.get(k(id, e)));
    }, // RAM first: it is newer
    async put(id, e, u8) {
      if (!dead && (await db())) {
        try {
          await run('readwrite', (s) => s.put(u8, k(id, e)));
          mem.delete(k(id, e));
          return;
        } catch (er) {
          dead = true;
        }
      }
      if (!gone) mem.set(k(id, e), u8);
    },
    forget() {
      gone = true;
      mem.clear();
    },
    async drop(id) {
      // every extent of one file
      for (const key of [...mem.keys()]) if (key.startsWith(session + ':' + id + ':')) mem.delete(key);
      if (await db()) {
        try {
          await run('readwrite', (s) =>
            s.delete(IDBKeyRange.bound(session + ':' + id + ':', session + ':' + id + ':~')),
          );
        } catch (er) {}
      }
    },
  };
}

export function overlayFs(files) {
  const base = filesFs(files);
  const store = extentStore();
  const t0 = now();
  const ent = new Map(); // path -> { type, id, size, mtimeMs, base, baseLimit, ext:Set, dirty:Map }
  const gone = new Set(); // paths of the real folder that were deleted or renamed away
  const norm = (p) => '/' + split(p).join('/');
  const parentPath = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
  const hidden = (p) => {
    for (let q = p; q && q !== '/'; q = parentPath(q)) if (gone.has(q)) return true;
    return false;
  };
  const baseAttr = (p) => {
    if (hidden(p)) throw err('ENOENT');
    return base.getattr(p);
  };
  const baseHas = (p) => {
    try {
      baseAttr(p);
      return true;
    } catch (e) {
      return false;
    }
  };
  const exists = (p) => p === '/' || ent.has(p) || baseHas(p);
  const isDir = (p) =>
    p === '/' ? true : ent.has(p) ? ent.get(p).type === 'dir' : baseHas(p) && base.getattr(p).type === 'dir';
  const need = (p) => {
    if (!exists(p)) throw err('ENOENT');
  };
  const newId = () => 'o' + nextId++;
  const attrOf = (e) =>
    e.type === 'dir'
      ? { type: 'dir', mode: 0o755, mtimeMs: e.mtimeMs, nlink: 2 }
      : { type: 'file', mode: 0o644, size: e.size, mtimeMs: e.mtimeMs };
  const parentOk = (p) => {
    const q = parentPath(p);
    need(q);
    if (!isDir(q)) throw err('ENOTDIR');
  };
  const flushNow = async (e) => {
    // inside the file's queue; an extent stays readable in dirty until it is stored
    for (const [x, u] of [...e.dirty]) {
      await store.put(e.id, x, u);
      e.ext.add(x);
      e.dirty.delete(x);
    }
  };
  const flushEnt = (e) => queued(e, () => flushNow(e));
  const readExt = async (e, x) => {
    // one 64 KB extent of the file as it is now (zeros past the end)
    const hit = e.dirty.get(x);
    if (hit) return hit;
    if (e.ext.has(x)) {
      const u = await store.get(e.id, x);
      if (u) return u;
      throw err('EIO', 'a saved change is gone from this browser');
    } // never old bytes in its place
    const out = new Uint8Array(EXT);
    const a = x * EXT,
      b = Math.min(a + EXT, e.baseLimit);
    if (e.base && b > a) out.set(await e.base.read(a, b - a));
    return out;
  };
  const promote = (p) => {
    // a real file is about to change: an entry with no data copied
    let e = ent.get(p);
    if (e) return e;
    const a = base.getattr(p);
    if (hidden(p)) throw err('ENOENT');
    if (a.type === 'dir') throw err('EISDIR');
    const h = base.open(p);
    e = {
      type: 'file',
      id: newId(),
      size: a.size,
      mtimeMs: a.mtimeMs || t0,
      base: h,
      baseLimit: a.size,
      baseSize: a.size,
      real: true,
      ext: new Set(),
      dirty: new Map(),
    };
    ent.set(p, e);
    return e;
  };
  const handle = (e) => ({
    read: guard(async (off, len) => {
      if (off >= e.size || len <= 0) return new Uint8Array(0);
      len = Math.min(len, e.size - off);
      const out = new Uint8Array(len);
      for (let x = Math.floor(off / EXT); x * EXT < off + len; x++) {
        const a = Math.max(off, x * EXT),
          b = Math.min(off + len, x * EXT + EXT);
        if (!e.dirty.has(x) && !e.ext.has(x)) {
          // untouched: straight from the real file
          const lim = Math.min(b, e.baseLimit);
          if (e.base && lim > a) out.set(await e.base.read(a, lim - a), a - off);
          continue;
        }
        out.set((await readExt(e, x)).subarray(a - x * EXT, b - x * EXT), a - off);
      }
      return out;
    }),
    write: guard((off, data) =>
      queued(e, async () => {
        const end = off + data.length;
        for (let x = Math.floor(off / EXT); x * EXT < end; x++) {
          const a = Math.max(off, x * EXT),
            b = Math.min(end, x * EXT + EXT);
          let u = e.dirty.get(x);
          if (!u) {
            u = b - a < EXT ? new Uint8Array(await readExt(e, x)) : new Uint8Array(EXT);
            e.dirty.set(x, u);
          }
          u.set(data.subarray(a - off, b - off), a - x * EXT);
        }
        e.size = Math.max(e.size, end);
        e.mtimeMs = now();
        e.changed = true;
        if (e.dirty.size * EXT >= DIRTY_MAX) await flushNow(e);
        return data.length;
      }),
    ),
    getattr: () => attrOf(e),
    setattr: guard(async (a) => {
      if (a.size !== undefined) await truncate(e, a.size);
      if (a.mtimeMs) e.mtimeMs = a.mtimeMs;
    }),
    fsync: guard(() => flushEnt(e)),
    close: guard(() => flushEnt(e)),
  });
  const truncate = (e, size) => queued(e, () => truncateNow(e, size));
  async function truncateNow(e, size) {
    for (const x of [...e.dirty.keys()]) if (x * EXT >= size) e.dirty.delete(x);
    for (const x of [...e.ext]) if (x * EXT >= size) e.ext.delete(x);
    if (size < e.size && size % EXT) {
      // the cut extent: bytes past the new end must read as zeros if the file grows again
      const x = Math.floor(size / EXT),
        u = new Uint8Array(await readExt(e, x));
      u.fill(0, size - x * EXT);
      e.dirty.set(x, u);
    }
    e.baseLimit = Math.min(e.baseLimit, size);
    e.size = size;
    e.mtimeMs = now();
    e.changed = true;
  }
  const kids = (p) => {
    // entries of the overlay directly under p
    const out = new Map(),
      pre = p === '/' ? '/' : p + '/';
    for (const [q, e] of ent)
      if (q.startsWith(pre) && !q.slice(pre.length).includes('/')) out.set(q.slice(pre.length), e.type);
    return out;
  };
  const fsx = {
    readOnly: false,
    overlay: true,
    storage: () => store.kind(),
    forget: () => store.forget(), // Erase: see extentStore
    getattr: guard(async (path) => {
      const p = norm(path);
      if (p === '/') return { type: 'dir', mode: 0o755, mtimeMs: t0, nlink: 2 };
      const e = ent.get(p);
      if (e) return attrOf(e);
      const a = baseAttr(p);
      return a.type === 'dir' ? { ...a, mode: 0o755 } : { ...a, mode: 0o644 };
    }),
    readdir: guard(async (path) => {
      const p = norm(path);
      need(p);
      if (!isDir(p)) throw err('ENOTDIR');
      const out = new Map();
      if (baseHas(p) && base.getattr(p).type === 'dir') {
        try {
          for (const k of base.readdir(p)) if (!gone.has((p === '/' ? '' : p) + '/' + k.name)) out.set(k.name, k.type);
        } catch (e) {}
      }
      for (const [n, t] of kids(p)) out.set(n, t);
      return [...out].map(([name, type]) => ({ name, type }));
    }),
    open: guard(async (path, flags = {}) => {
      const p = norm(path);
      need(p);
      if (isDir(p)) throw err('EISDIR');
      let e = ent.get(p);
      if (!e && (flags.write || flags.truncate)) e = promote(p);
      if (e) {
        if (flags.truncate) await truncate(e, 0);
        return handle(e);
      }
      const r = base.open(p, flags);
      return r;
    }),
    create: guard(async (path) => {
      const p = norm(path);
      if (exists(p)) throw err('EEXIST');
      parentOk(p);
      const e = {
        type: 'file',
        id: newId(),
        size: 0,
        mtimeMs: now(),
        base: null,
        baseLimit: 0,
        ext: new Set(),
        dirty: new Map(),
        changed: true,
      };
      ent.set(p, e);
      return handle(e);
    }),
    mkdir: guard(async (path) => {
      const p = norm(path);
      if (exists(p)) throw err('EEXIST');
      parentOk(p);
      ent.set(p, { type: 'dir', mtimeMs: now(), changed: true });
    }),
    remove: guard(async (path, dir) => {
      const p = norm(path);
      need(p);
      const d = isDir(p);
      if (dir && !d) throw err('ENOTDIR');
      if (!dir && d) throw err('EISDIR');
      if (dir) {
        const l = await fsx.readdir(p);
        if (l.length) throw err('ENOTEMPTY');
      }
      const e = ent.get(p);
      if (e) {
        ent.delete(p);
        if (e.type === 'file') await store.drop(e.id);
      }
      if (baseHas(p)) gone.add(p);
    }),
    rename: guard(async (from, to) => {
      const a = norm(from),
        b = norm(to);
      need(a);
      if (a === b) return;
      if (isDir(a)) throw err('EXDEV', 'folders cannot be renamed here');
      parentOk(b);
      if (exists(b)) {
        if (isDir(b)) throw err('EISDIR');
        await fsx.remove(b, false);
      }
      const inBase = baseHas(a),
        e = promote(a);
      ent.delete(a);
      ent.set(b, e);
      e.changed = true;
      if (inBase) {
        gone.add(a);
        e.moved = true;
      }
    }),
    setattr: guard(async (path, a) => {
      const p = norm(path);
      need(p);
      if (a.size === undefined) return;
      if (isDir(p)) throw err('EISDIR');
      await truncate(promote(p), a.size);
    }),
    statfs: () => ({ bsize: 4096, blocks: 1 << 22, bfree: 1 << 21, files: 1 << 20, ffree: 1 << 19 }),
    async close() {
      for (const e of ent.values()) if (e.dirty) await flushEnt(e);
    },
    // ---- for Save changes (B3) ----
    changes() {
      // [{ path, kind: 'new' | 'modified' | 'deleted', size }] (folders alone are not listed unless empty)
      const out = [];
      for (const [p, e] of ent) {
        if (e.type === 'dir') {
          if (!kids(p).size && e.changed) out.push({ path: p, kind: 'new', size: 0, dir: true });
          continue;
        }
        if (!e.changed) continue;
        out.push({ path: p, kind: e.real && !e.moved ? 'modified' : 'new', size: e.size });
      }
      for (const g of gone) if (!ent.has(g)) out.push({ path: g, kind: 'deleted', size: 0 });
      return out.sort((x, y) => (x.path < y.path ? -1 : 1));
    },
    async blobOf(path) {
      // the file as it is now, from the overlay and the real file
      const p = norm(path),
        e = ent.get(p);
      if (!e || e.type !== 'file') throw err('ENOENT');
      await flushEnt(e);
      const h = handle(e),
        parts = [];
      for (let a = 0; a < e.size; a += PIECE) parts.push(await h.read(a, Math.min(PIECE, e.size - a)));
      return new Blob(parts, { type: 'application/octet-stream' });
    },
  };
  return fsx;
}

// ---- read + write: FileSystemDirectoryHandle ----
const ERRNO = {
  NotFoundError: 'ENOENT',
  TypeMismatchError: 'ENOTDIR',
  InvalidModificationError: 'ENOTEMPTY',
  NoModificationAllowedError: 'EBUSY',
  NotAllowedError: 'EACCES',
  SecurityError: 'EACCES',
  QuotaExceededError: 'ENOSPC',
  InvalidStateError: 'EIO',
  TypeError: 'EINVAL',
};
const wrap = (e) =>
  e && typeof e.code === 'string' && /^E[A-Z]+$/.test(e.code) ? e : err(ERRNO[e && e.name] || 'EIO', e && e.message);
const guard =
  (fn) =>
  async (...a) => {
    try {
      return await fn(...a);
    } catch (e) {
      throw wrap(e);
    }
  };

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
    this.r = new Reader(this.snap, this.key + 'm' + nextId++);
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
      this.r = new Reader(this.snap, this.key + 't' + nextId++);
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
      } catch (e2) {}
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

export function handleFs(dirHandle, opts = {}) {
  const t0 = now();
  const useSync = opts.sync !== false && typeof self !== 'undefined' && typeof self.WorkerGlobalScope !== 'undefined';
  const open = new Map(); // path -> HandleFile (one per path, shared by guest opens)
  const dirOf = async (parts) => {
    let d = dirHandle;
    for (const name of parts) d = await d.getDirectoryHandle(name);
    return d;
  };
  const lookup = async (path) => {
    // -> { kind, h, parent, name }
    const p = split(path);
    if (!p.length) return { kind: 'directory', h: dirHandle };
    const parent = await dirOf(p.slice(0, -1)),
      name = p[p.length - 1];
    try {
      return { kind: 'file', h: await parent.getFileHandle(name), parent, name };
    } catch (e) {
      if (!e || e.name !== 'TypeMismatchError') throw e;
    }
    return { kind: 'directory', h: await parent.getDirectoryHandle(name), parent, name };
  };
  const absent = async (path) => {
    // EEXIST unless nothing has this name
    try {
      await lookup(path);
    } catch (e) {
      if (wrap(e).code === 'ENOENT') return;
      throw e;
    }
    throw err('EEXIST');
  };
  const parentOf = async (path) => {
    const p = split(path);
    return { d: await dirOf(p.slice(0, -1)), name: p[p.length - 1] };
  };
  const opening = new Map(); // path -> Promise: opens at the same time share one HandleFile (two kept separate dirty data: MNT-RACE)
  const openFile = async (path, fh) => {
    for (;;) {
      const f = open.get(path);
      if (f && !f.closed) {
        f.users++;
        return f;
      }
      let p = opening.get(path);
      if (!p) {
        p = openNew(path, fh).finally(() => opening.delete(path));
        opening.set(path, p);
      }
      await p;
    }
  };
  const openNew = async (path, fh) => {
    let sync = null;
    if (useSync && fh.createSyncAccessHandle) {
      try {
        sync = await fh.createSyncAccessHandle();
      } catch (e) {
        sync = null;
      }
    }
    const file = await fh.getFile();
    fh._size = file.size;
    const f = new HandleFile(fh, file, 'h' + nextId++, sync);
    f.path = path;
    open.set(path, f);
  };
  const shut = async (f) => {
    await f.close();
    if (f.closed && open.get(f.path) === f) open.delete(f.path);
  };
  const detach = (f) => {
    if (open.get(f.path) === f) open.delete(f.path);
    f.gone = true;
  }; // its name now means another file, or none
  const handle = (f) => ({
    read: guard((off, len) => f.read(off, len)),
    write: guard((off, data) => f.write(off, data)),
    getattr: () => f.attr(),
    setattr: guard(async (a) => {
      if (a.size !== undefined) await f.truncate(a.size);
      if (a.mtimeMs) f.mtimeMs = a.mtimeMs;
    }),
    fsync: guard(() => f.flush()),
    close: guard(() => shut(f)),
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
      return handle(f);
    }),
    create: guard(async (path) => {
      await absent(path);
      const { d, name } = await parentOf(path);
      const fh = await d.getFileHandle(name, { create: true });
      return handle(await openFile(path, fh));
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
      const f = open.get(path);
      if (f) detach(f);
    }),
    rename: guard(async (from, to) => {
      const e = await lookup(from);
      const { d, name } = await parentOf(to);
      const f = open.get(from),
        live = f && !f.closed;
      const go = async () => {
        if (live) await f.flushNow();
        let fh = e.h;
        if (e.h.move) await e.h.move(d, name);
        else if (e.kind === 'file') {
          // copy in pieces, then drop the old name
          const src = await e.h.getFile();
          fh = await d.getFileHandle(name, { create: true });
          const w = await fh.createWritable();
          for (let a = 0; a < src.size; a += PIECE)
            await w.write(new Uint8Array(await src.slice(a, a + PIECE).arrayBuffer()));
          await w.close();
          await e.parent.removeEntry(e.name);
        } else throw err('EXDEV', 'this browser cannot rename a folder');
        const over = open.get(to);
        if (over && over !== f) detach(over);
        if (!live) return;
        open.delete(from);
        open.set(to, f);
        f.path = to;
        await f.moved(fh);
      };
      await (live ? queued(f, go) : go()); // no write of the open file in the middle of the move
    }),
    setattr: guard(async (path, a) => {
      if (a.size === undefined) return;
      const e = await lookup(path);
      if (e.kind === 'directory') throw err('EISDIR');
      const f = await openFile(path, e.h);
      await f.truncate(a.size);
      await shut(f);
    }),
    async statfs() {
      let blocks = 1 << 24,
        bfree = 1 << 23;
      try {
        const q = await navigator.storage.estimate();
        blocks = Math.floor(q.quota / 4096);
        bfree = Math.floor((q.quota - q.usage) / 4096);
      } catch (e) {}
      return { bsize: 4096, blocks, bfree, files: 1 << 20, ffree: 1 << 19 };
    },
    async close() {
      for (const f of open.values()) {
        try {
          f.users = 1;
          await f.close();
        } catch (e) {}
      }
      open.clear();
    },
  };
}

// For the page (after M2): a picked folder -> a mount spec for createKernel({ mounts }) or vm.mount(path, fs, opts).
export function hostMount(src, opts = {}) {
  const fs =
    src && typeof src.getDirectoryHandle === 'function' ? handleFs(src) : opts.overlay ? overlayFs(src) : filesFs(src);
  return { fs, readOnly: fs.readOnly };
}
