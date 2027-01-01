// What: what the three kinds of mounted folder share: sizes, error codes, work in order on a file, reading in pieces.
// Never: read a whole file at once: the memory of the page is small.
// mnt-common.js — what the three kinds of mounted folder share (mnt-list.js, mnt-overlay.js, mnt-folder.js): sizes, Linux
// error codes, one-after-the-other work on a file, and reading a file of the device in pieces.
// MIT (InkShell). It must never read a whole file: the memory of the page is small (item 65).

export const PIECE = 1 << 20; // bytes per File.slice
const CACHE_MAX = 16 << 20; // all cached pieces, every file
const AHEAD = 4; // pieces read ahead on a sequential read
export const EXT = 64 << 10; // dirty extent
export const DIRTY_MAX = 8 << 20; // flush once this much is dirty

export const err = (code, msg) => Object.assign(new Error(msg || code), { code });
export const now = () => Date.now();
export const split = (p) => p.split('/').filter(Boolean);
let lastId = 0;
export const nextId = () => ++lastId;
// MNT-RACE: the guest sends several writes, truncates and flushes of one file at once; each reads old bytes, waits, then
// stores, so two at a time lost data. They run one after the other per file; reads do not wait.
export const queued = (o, fn) => {
  const p = (o.queue || Promise.resolve()).then(fn);
  o.queue = p.catch(() => {}); // the caller gets the error from p; the queue only must not stop
  return p;
};

// ---- errors: the browser's names become Linux codes ----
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
export const wrap = (e) =>
  e && typeof e.code === 'string' && /^E[A-Z]+$/.test(e.code) ? e : err(ERRNO[e && e.name] || 'EIO', e && e.message);
export const guard =
  (fn) =>
  async (...a) => {
    try {
      return await fn(...a);
    } catch (e) {
      throw wrap(e);
    }
  };

// ---- piece cache (shared by every file of every mount) ----
const cache = new Map(); // key -> { p: Promise<Uint8Array>, n }
let cached = 0;
export const stats = { slices: 0, sliced: 0, peakCache: 0, hits: 0, flushes: 0, flushed: 0 };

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
export function forget(key) {
  for (const [k, e] of cache)
    if (k.startsWith(key + ':')) {
      cache.delete(k);
      cached -= e.n;
    }
}

// Reads [off, off+len) of a Blob-like (size + slice) through the cache, with read-ahead.
export class Reader {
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
      for (let i = i1 + 1; i <= Math.min(last, i1 + AHEAD); i++) piece(this.blob, this.key, i, size).catch(() => {}); // read-ahead only: a real read asks again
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
