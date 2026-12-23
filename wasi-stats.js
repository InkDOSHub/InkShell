// What: stat and folder lists for WebAssembly programs, fetched many at a time.
// Never: give an old answer after a call that could change it.
// The stats and folder lists a WebAssembly program (wasi.js) asks for: fstat, stat and readdir, and the stats fetched in batches.
//
// STAT-MANY-FIX: the stat of a folder's entries is fetched in batches (one Linux call, statMany of the stub) after the program listed
// the folder, and answers its next path_filestat_get calls for FRESH_MS. Only entries the batch fetched are kept, always as lstat (a
// link is never answered to a following stat). Any call that could change a stat (write to a regular file, open for writing/creating,
// unlink, rename, mkdir, link, truncate, dup2, spawn, wait...) clears everything first: sys() in wasi-linux.js does that.
// A stub without statMany answers ENOSYS once and the batch is off. INK_NOSTATCACHE=1 is the test's "before".
import {
  FRESH_MS,
  NO_CALL,
  NR,
  cstr,
  decode,
  dv,
  errno,
  folderFd,
  ftype,
  linuxFd,
  settleFor,
  sys,
  textAt,
  u8,
} from './wasi-linux.js?v=6';
import { normalPath, pathCall } from './wasi-paths.js?v=6';

const BATCH = 256; // stats in one call, at most
const dtype = { 1: 0, 2: 2, 4: 3, 6: 1, 8: 4, 10: 7, 12: 6 }; // Linux directory entry type -> WASI file type

/** Writes a Linux struct stat (144 bytes) as a WASI filestat at `ptr`. LOST-MODES: WASI has no permissions and no owner; they go in
 *  the 7 bytes that its filestat leaves unused: 1 (= they are there), then mode, uid, gid (16 bits each). Programs built with
 *  tools/wasm-tools/compat/modes.c read them; others do not look. */
function putStat(run, b, ptr) {
  const s = new DataView(b.buffer, b.byteOffset),
    d = dv(run);
  const ns = (o) => BigInt(s.getUint32(o, true)) * 1000000000n + BigInt(s.getUint32(o + 8, true));
  d.setBigUint64(ptr, s.getBigUint64(0, true), true);
  d.setBigUint64(ptr + 8, s.getBigUint64(8, true), true);
  d.setUint8(ptr + 16, ftype(s.getUint32(24, true)));
  d.setUint8(ptr + 17, 1);
  d.setUint16(ptr + 18, s.getUint32(24, true) & 0o7777, true);
  for (const k of [0, 4]) d.setUint16(ptr + 20 + k / 2, Math.min(s.getUint32(28 + k, true), 65534), true);
  d.setBigUint64(ptr + 24, s.getBigUint64(16, true), true);
  d.setBigUint64(ptr + 32, s.getBigUint64(48, true), true);
  d.setBigUint64(ptr + 40, ns(72), true);
  d.setBigUint64(ptr + 48, ns(88), true);
  d.setBigUint64(ptr + 56, ns(104), true);
}

/** The entries of a getdents answer of `length` bytes: [{ ino, type, name: bytes }]. */
function entriesOf(out, length) {
  const s = new DataView(out.buffer, out.byteOffset),
    list = [];
  for (let o = 0; o < length; ) {
    const size = s.getUint16(o + 16, true);
    let e = o + 19;
    while (e < o + size && out[e]) e++;
    list.push({ ino: s.getBigUint64(o, true), type: dtype[s.getUint8(o + 18)] ?? 0, name: out.slice(o + 19, e) });
    o += size;
  }
  return list;
}

/** Adds the names of `entries` to a list { names, idx } that batches of stats are taken from. */
function addNames({ names, idx }, entries) {
  for (const { name } of entries) {
    const nm = decode(name);
    if (nm === '.' || nm === '..' || nm.includes('\ufffd')) continue;
    idx.set(nm, names.length);
    names.push(nm);
  }
}

/** Keeps the list of folder `dp` (a path on linux fd lfd), 64 of each at most. */
function keepList(run, lfd, dp, { names, idx }) {
  let m = run.listed.get(lfd);
  if (!m) {
    if (run.listed.size > 64) run.listed.delete(run.listed.keys().next().value);
    run.listed.set(lfd, (m = new Map()));
  }
  if (m.size > 64) m.delete(m.keys().next().value);
  const list = { names, idx, bs: 32 };
  m.set(dp, list);
  return list;
}

/** Lists a folder the program did not list (open, getdents, close: 3+ calls once). */
function listFolder(run, lfd, dp) {
  const o = sys(run, NR.openat, [lfd, run.base, 0x10000 | 0x80000, 0], cstr(dp || '.')).r;
  if (o < 0) return null;
  const list = { names: [], idx: new Map() };
  let bad = false;
  for (;;) {
    const { r, out } = sys(run, NR.getdents, [o, run.base, 65536], null, 65536);
    if (r <= 0) {
      bad = r < 0;
      break;
    }
    addNames(list, entriesOf(out, r));
    if (list.names.length > 20000) {
      bad = true;
      break;
    }
  }
  sys(run, NR.close, [o]);
  return bad ? null : keepList(run, lfd, dp, list);
}

/** The list of folder dp: the program's own, or, from its 3rd stat there on (an index refresh stats in path order
 *  before any folder is read), one made here. null: none. */
function listOf(run, lfd, dp) {
  const list = run.listed.get(lfd)?.get(dp);
  if (list) return list;
  if (!run.batchOn) return null;
  let asked = run.unlisted.get(lfd);
  if (!asked) {
    if (run.unlisted.size > 64) run.unlisted.clear();
    run.unlisted.set(lfd, (asked = new Map()));
  }
  const c = (asked.get(dp) || 0) + 1;
  asked.set(dp, c);
  return c === 3 ? listFolder(run, lfd, dp) : null;
}

/** Fetches the stats of the entries of `list` from number `first` on, as many as fit a batch. False: the stub cannot. */
function fetchStats(run, lfd, dp, list, first) {
  const { names } = list,
    now = performance.now(),
    parts = [],
    keys = [];
  let kept = run.stats.get(lfd),
    len = 0;
  for (
    let c = 0, j = first;
    c < names.length && keys.length < list.bs && len < 32768;
    c++, j = (j + 1) % names.length
  ) {
    const path = dp ? dp + '/' + names[j] : names[j],
      had = kept && kept.get(path);
    if (c && had && now - had.t <= FRESH_MS) continue;
    const b = cstr(path);
    parts.push(b);
    keys.push(path);
    len += b.length;
  }
  const off = (len + 7) & ~7,
    d = new Uint8Array(len);
  let at = 0;
  for (const b of parts) {
    d.set(b, at);
    at += b.length;
  }
  const size = off + 152 * keys.length,
    { r, out } = sys(run, NR.statMany, [lfd, run.base + off, keys.length, 0x100], d, size);
  if (r !== keys.length || !out) {
    if (r === NO_CALL) run.batchOn = false;
    return false;
  }
  list.bs = Math.min(BATCH, list.bs * 2);
  if (!kept) run.stats.set(lfd, (kept = new Map()));
  if (kept.size > 2 * BATCH) for (const [path, had] of kept) if (now - had.t > FRESH_MS) kept.delete(path);
  const t = performance.now(),
    v = new DataView(out.buffer, out.byteOffset);
  keys.forEach((path, i) => {
    const o = off + 152 * i;
    if (v.getInt32(o, true) !== 0) return;
    const ln = (v.getUint32(o + 8 + 24, true) & 0o170000) === 0o120000;
    kept.set(path, { t, st: out.slice(o + 8, o + 152), ln });
  });
  return true;
}

/** The cached lstat (144 bytes) of path q on linux fd lfd, fetching a batch of the entries of its folder when that is listed;
 *  null = ask Linux the normal way. noFollow: the program does not follow a last link. */
function statCached(run, lfd, q, noFollow) {
  const path = normalPath(q);
  if (!path) return null;
  const i = path.lastIndexOf('/'),
    dp = i < 0 ? '' : path.slice(0, i),
    list = listOf(run, lfd, dp);
  if (!list) return null;
  const at = list.idx.get(path.slice(i + 1));
  if (at === undefined) return null;
  let had = run.stats.get(lfd)?.get(path);
  if (!had || performance.now() - had.t > FRESH_MS) {
    if (!run.batchOn || !fetchStats(run, lfd, dp, list, at)) return null;
    had = run.stats.get(lfd).get(path);
  }
  return had && (noFollow || !had.ln) ? had.st : null; // the program follows a last link: ask for real
}

// ---- The WASI calls ----

function fdFilestatGet(run, fd, p) {
  const lfd = linuxFd(run, fd);
  if (lfd == null) return 8;
  {
    const k = run.kinds.get(lfd);
    if (k && k.st && performance.now() - k.stT < FRESH_MS) {
      putStat(run, k.st, p);
      return 0;
    }
  } // OPEN-READ
  const { r, out } = sys(run, NR.fstat, [lfd, run.base], null, 144);
  if (r < 0) return errno(r);
  putStat(run, out, p);
  return 0;
}

function pathFilestatGet(run, fd, lookup, p, n, sp) {
  if (run.statsOn && run.vroot < 0 && !run.cwdChanged) {
    // STAT-MANY-FIX
    const q = textAt(run, p, n),
      lfd = folderFd(run, fd),
      fl = lookup & 1 ? 0 : 0x100;
    settleFor(run, q);
    if (lfd != null && lfd >= 0) {
      const st = statCached(run, lfd, q, fl);
      if (st) {
        putStat(run, st, sp);
        return 0;
      }
    }
  }
  // STAT-GONE: unzip and others ask up to four times in a row whether a new file is there. Not there as a link (lstat) = not there.
  const noFollow = !(lookup & 1),
    path = run.statsOn ? textAt(run, p, n) : '',
    m = run.missing;
  if (path && m && m.path === path && m.fd === fd && (m.noFollow || !noFollow) && performance.now() - m.t < FRESH_MS)
    return 44;
  const { r, out } = pathCall(run, NR.fstatat, fd, p, n, [run.base + 4096, noFollow ? 0x100 : 0], 4096 + 144);
  if (r === -2 && path) run.missing = { fd, path, noFollow, t: performance.now() };
  if (r < 0) return errno(r);
  putStat(run, out.subarray(4096), sp);
  return 0;
}

/** Reads the whole folder; its entries, or a WASI error number. */
function readFolder(run, fd, lfd) {
  const list = [];
  sys(run, NR.lseek, [lfd, 0, 0]);
  for (;;) {
    const { r, out } = sys(run, NR.getdents, [lfd, run.base, 65536], null, 65536);
    if (r < 0) return errno(r);
    if (r === 0) break;
    for (const entry of entriesOf(out, r)) list.push(entry);
  }
  run.dirs.set(fd, list);
  const from = run.statsOn && run.vroot < 0 && run.opened.get(fd);
  if (from && list.length && list.length <= 200000) {
    // let the next path_filestat_get of these names fetch their stats in batches
    const names = { names: [], idx: new Map() };
    addNames(names, list);
    keepList(run, from[0], from[1], names); // by the folder's path from where it was opened,
    keepList(run, lfd, '', names); // and by its own fd (a path relative to it)
  }
  return list;
}

function fdReaddir(run, fd, buf, len, cookie, np) {
  const lfd = linuxFd(run, fd);
  if (lfd == null) return 8;
  let list = run.dirs.get(fd);
  if (!list || cookie === 0n) {
    list = readFolder(run, fd, lfd);
    if (typeof list === 'number') return list;
  }
  let used = 0;
  for (let i = Number(cookie); i < list.length && used < len; i++) {
    const e = list[i],
      h = new Uint8Array(24 + e.name.length),
      hv = new DataView(h.buffer);
    hv.setBigUint64(0, BigInt(i + 1), true);
    hv.setBigUint64(8, e.ino, true);
    hv.setUint32(16, e.name.length, true);
    hv.setUint8(20, e.type);
    h.set(e.name, 24);
    const c = h.subarray(0, Math.min(h.length, len - used));
    u8(run).set(c, buf + used);
    used += c.length;
  }
  dv(run).setUint32(np, used, true);
  return 0;
}

/** The WASI calls of this file, for the program `run`. */
export const statCalls = (run) => ({
  fd_filestat_get: (fd, p) => fdFilestatGet(run, fd, p),
  path_filestat_get: (fd, lookup, p, n, sp) => pathFilestatGet(run, fd, lookup, p, n, sp),
  fd_readdir: (fd, buf, len, cookie, np) => fdReaddir(run, fd, buf, len, cookie, np),
});
