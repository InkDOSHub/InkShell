// What: WASI calls on an open file: read, write, close, seek.
// Never: leave a kept stat in place after a write to the file.
// The WASI calls of a WebAssembly program (wasi.js) on an open descriptor: read, write, close, seek, its flags.
import {
  NR,
  clearStats,
  closeLater,
  dv,
  encoder,
  errno,
  flushWrites,
  forgetLinuxFd,
  ftype,
  gatherWrite,
  holdsFolder,
  joined,
  kind,
  letGo,
  linuxFd,
  readNext,
  sys,
  takeWriteError,
  u8,
  users,
} from './wasi-linux.js?v=5';
import { channelRead, channelWrite } from './wasi-spawn.js?v=5';

/** The program's list of `n` buffers at `p`: [[address, length]]. */
function bufferList(run, p, n) {
  const d = dv(run),
    v = [];
  for (let i = 0; i < n; i++) v.push([d.getUint32(p + 8 * i, true), d.getUint32(p + 8 * i + 4, true)]);
  return v;
}

// ---- write ----

function writeChannel(run, channel, list) {
  let t = 0;
  for (const [p, l] of list) {
    channelWrite(run, channel, u8(run).slice(p, p + l));
    t += l;
  }
  return [0, t];
}

/** One Linux call for the bytes c, at the place `off` (null: where the file stands); its result. */
function writePart(run, fd, lfd, c, off) {
  if (run.tcp.has(fd)) return sys(run, NR.sendto, [lfd, run.base, c.length, 0x4000, 0, 0], c).r; // MSG_NOSIGNAL
  if (off == null) return sys(run, NR.write, [lfd, run.base, c.length], c).r;
  return sys(run, NR.pwrite, [lfd, run.base, c.length, off], c).r;
}

/** fd_write, fd_pwrite (off): [WASI error, bytes written]. */
function write(run, fd, iov, n, off) {
  if (run.channels.has(fd)) return writeChannel(run, run.channels.get(fd), bufferList(run, iov, n));
  const lfd = linuxFd(run, fd);
  if (lfd == null) return [8, 0];
  if (run.stats.size && kind(run, lfd).reg) clearStats(run); // a stat of that file must see this write
  const v = bufferList(run, iov, n),
    tot = v.reduce((t, [, l]) => t + l, 0);
  if (off == null && !run.tcp.has(fd)) {
    const file = kind(run, lfd);
    // DEVNULL-FAST (owner iPhone 10/12: awk > /dev/null 3.26 s, 300k lines): writes to /dev/null end here, no Linux round trip per 1 KB
    if (file.nul) return [0, tot];
    // a small write to a file or pipe waits for more (pipeMax 0: no pipe gather)
    const cap = file.reg ? run.gatherMax : file.pipe ? run.pipeMax : 0;
    if (tot && tot < cap && !run.dirs.has(fd)) return gatherWrite(run, lfd, file, v, tot, cap);
  }
  const e = takeWriteError(run);
  if (e) return [errno(e), 0];
  const all = joined(run, v, tot);
  let total = 0;
  while (total < tot) {
    const c = all.subarray(total, Math.min(tot, total + run.size)),
      r = writePart(run, fd, lfd, c, off == null ? null : off + total);
    if (r < 0 && !total) return [errno(r), 0];
    if (r <= 0) break;
    total += r;
  }
  return [0, total];
}

// ---- read ----

function readChannel(run, channel, list) {
  let t = 0;
  for (const [p, l] of list) {
    const part = channelRead(channel, l);
    u8(run).set(part, p);
    t += part.length;
    if (part.length < l) break;
  }
  return [0, t];
}

/** Waits up to `ms` for a socket to have something to read; false: nothing came. */
function hasInput(run, lfd, ms) {
  const pf = new Uint8Array(8),
    pv = new DataView(pf.buffer);
  pv.setInt32(0, lfd, true);
  pv.setInt16(4, 1, true); // POLLIN
  return sys(run, NR.poll, [run.base, 1, ms], pf).r !== 0;
}

/** fd_read, fd_pread (off): [WASI error, bytes read]. */
function read(run, fd, iov, n, off) {
  if (run.channels.has(fd)) return readChannel(run, run.channels.get(fd), bufferList(run, iov, n));
  const lfd = linuxFd(run, fd);
  if (lfd == null) return [8, 0];
  let total = 0;
  const tmo = run.tcp.has(fd) ? run.tcp.get(fd) : -1; // a /dev/tcp socket with an idle timeout
  for (const [p, l] of bufferList(run, iov, n)) {
    let got = 0;
    while (got < l) {
      const want = Math.min(run.size, l - got);
      if (tmo >= 0 && !hasInput(run, lfd, tmo)) return total ? [0, total] : [73, 0];
      const { r, out } =
        off != null
          ? sys(run, NR.pread, [lfd, run.base, want, off + total], null, want)
          : tmo < 0
            ? readNext(run, lfd, want)
            : sys(run, NR.read, [lfd, run.base, want], null, want);
      if (r < 0) return total ? [0, total] : [errno(r), 0];
      if (r === 0) return [0, total];
      u8(run).set(out.subarray(0, r), p + got);
      got += r;
      total += r;
      if (r < want) return [0, total]; // a short read (terminal line, pipe): give what came
    }
  }
  return [0, total];
}

// BRIDGE-IO: WASI-level counters of fd_read/fd_write (calls, bytes, ms) when the host asks (prof.io); one test when off
function timed(run, k, np, f) {
  if (!(run.prof && run.prof.io)) return f();
  const t = performance.now(),
    e = f();
  run.prof.io(k, e ? 0 : dv(run).getUint32(np, true), performance.now() - t);
  return e;
}
function done(run, [err, n], np) {
  if (!err) dv(run).setUint32(np, n, true);
  return err;
}

// ---- close ----

const onlyUser = (run, lfd) => users(run, lfd) === 1;
function forgetFd(run, fd) {
  run.fds.delete(fd);
  run.dirs.delete(fd);
  run.opened.delete(fd);
  run.tcp.delete(fd);
  run.adopt.delete(fd);
}

/** SH-SIG: the shell's file on a preopen's number goes; the folder never closes. */
function closeOnPreopen(run, fd, lfd) {
  const folder = run.preFolders.get(fd);
  if (lfd === folder) return 8;
  const last = onlyUser(run, lfd);
  run.fds.set(fd, folder);
  run.tcp.delete(fd);
  if (last && run.dupOn) letGo(run, lfd);
  else if (last) {
    forgetLinuxFd(run, lfd);
    sys(run, NR.close, [lfd]);
  }
  return 0;
}

function fdClose(run, fd) {
  if (run.channels.delete(fd)) return 0;
  const lfd = linuxFd(run, fd);
  if (lfd == null) return 8;
  if (run.preopens.has(fd)) return closeOnPreopen(run, fd, lfd);
  // DUP-HERE: another number keeps the file open, or the file on number 0-2 moves to its place
  if (run.dupOn && (!onlyUser(run, lfd) || (lfd <= 2 && fd !== lfd))) {
    if (run.wlen && run.wfd === lfd) flushWrites(run);
    forgetFd(run, fd);
    letGo(run, lfd);
    const e = takeWriteError(run);
    return e ? errno(e) : 0;
  }
  // CLOSE-LAZY (wasi-linux.js): a file opened read-only; or 1 and 2, as gnulib's close_stdout does at exit
  const readOnly = fd > 2 && run.readOnly.has(lfd) && !run.noAhead.has(lfd),
    output = (fd === 1 || fd === 2) && lfd === fd;
  if (run.lazyOn && (readOnly || output) && onlyUser(run, lfd)) {
    if (output) {
      if (run.wlen) flushWrites(run);
      const e = takeWriteError(run); // pending write errors are still answered
      if (e) return errno(e);
    }
    forgetLinuxFd(run, lfd);
    forgetFd(run, fd);
    closeLater(run, lfd);
    return 0;
  }
  const { r } = sys(run, NR.close, [lfd]);
  forgetFd(run, fd);
  const e = takeWriteError(run);
  return r < 0 ? errno(r) : e ? errno(e) : 0;
}

// ---- The other calls ----

function fdSeek(run, fd, off, wh, p) {
  run.seekFd = fd;
  const lfd = linuxFd(run, fd);
  if (lfd == null) return 8;
  const { r } = sys(run, NR.lseek, [lfd, Number(off), wh]);
  if (r < 0) return errno(r);
  dv(run).setBigUint64(p, BigInt(r), true);
  return 0;
}
function fdSync(run) {
  flushWrites(run);
  const e = takeWriteError(run);
  return e ? errno(e) : 0;
}

function putFdstat(run, p, type, flags, canSeek, inheriting) {
  const d = dv(run);
  d.setUint8(p, type);
  d.setUint8(p + 1, 0);
  d.setUint16(p + 2, flags, true);
  d.setUint32(p + 4, 0, true);
  d.setBigUint64(p + 8, canSeek ? 0x1fffffffn : 0x1fffffffn & ~0x24n, true); // all rights, or without seek and tell
  d.setBigUint64(p + 16, inheriting, true);
  return 0;
}

/** F_GETFL of lfd, from what is known already when that is sure. */
function statusFlags(run, lfd, k) {
  if (k.fl == null && run.openFlags.has(lfd)) k.fl = run.openFlags.get(lfd);
  if (lfd >= 3) return k.fl != null ? k.fl : (k.fl = sys(run, NR.fcntl, [lfd, 3]).r);
  // HELLO-PREFETCH: the prefetched F_GETFL answers once; 0-2 are shared, later asks go to Linux
  const first = k.pfl;
  k.pfl = null;
  return first != null ? first : sys(run, NR.fcntl, [lfd, 3]).r;
}

function fdFdstatGet(run, fd, p) {
  if (run.channels.has(fd)) return putFdstat(run, p, 2, 0, false, 0n);
  const lfd = linuxFd(run, fd);
  if (lfd == null) return 8;
  // FILE-RT: type, flags and "is a terminal" are kept with kind() (dropped on close, dup2, F_SETFL like it): stdio asks per FILE,
  // awk asked 2x fstat + 2x fcntl per file it wrote (9 Linux round trips per file, now 5)
  const k = kind(run, lfd);
  if (k.err || k.mode == null) {
    run.kinds.delete(lfd);
    return errno(k.err || -9);
  }
  const fl = statusFlags(run, lfd, k),
    flags = (fl > 0 && fl & 0x400 ? 1 : 0) | (fl > 0 && fl & 0x800 ? 4 : 0),
    type = ftype(k.mode);
  // a terminal (TCGETS works) has no seek/tell rights: that is how wasi-libc's isatty() tells (Python's prompt)
  if (k.tty == null) k.tty = type === 2 && sys(run, NR.ioctl, [lfd, 0x5401, run.base], null, 64).r === 0;
  return putFdstat(run, p, type, flags, !k.tty, 0x1fffffffn);
}
function fdFdstatSetFlags(run, fd, f) {
  const lfd = linuxFd(run, fd);
  if (lfd == null) return 8;
  sys(run, NR.fcntl, [lfd, 4, (f & 1 ? 0x400 : 0) | (f & 4 ? 0x800 : 0)]);
  return 0;
}
function fdFilestatSetSize(run, fd, n) {
  const lfd = linuxFd(run, fd);
  if (lfd == null) return 8;
  const { r } = sys(run, NR.ftruncate, [lfd, Number(n)]);
  return r < 0 ? errno(r) : 0;
}
function fdPrestatGet(run, fd, p) {
  if (!run.preopens.has(fd)) return 8;
  dv(run).setUint32(p, 0, true);
  dv(run).setUint32(p + 4, encoder.encode(run.preopens.get(fd)).length, true);
  return 0;
}
function fdPrestatDirName(run, fd, p, n) {
  if (!run.preopens.has(fd)) return 8;
  u8(run).set(encoder.encode(run.preopens.get(fd)).subarray(0, n), p);
  return 0;
}
function fdRenumber(run, a, b) {
  const la = linuxFd(run, a),
    lb = linuxFd(run, b);
  if (la == null || lb == null) return 8;
  if (run.dupOn && a !== b && !holdsFolder(run, a) && !holdsFolder(run, b)) {
    run.fds.set(b, la);
    run.fds.delete(a);
    if (la !== lb) letGo(run, lb);
  } else {
    const { r } = sys(run, NR.dup2, [la, lb]);
    if (r < 0) return errno(r);
    sys(run, NR.close, [la]);
    run.fds.delete(a);
  }
  run.opened.delete(a);
  run.opened.delete(b);
  if (run.tcp.has(a)) run.tcp.set(b, run.tcp.get(a));
  else run.tcp.delete(b);
  run.tcp.delete(a);
  return 0;
}

/** The WASI calls of this file, for the program `run`. */
export const fileCalls = (run) => ({
  fd_write: (fd, iov, n, np) => timed(run, 1, np, () => done(run, write(run, fd, iov, n), np)),
  fd_pwrite: (fd, iov, n, off, np) => timed(run, 1, np, () => done(run, write(run, fd, iov, n, Number(off)), np)),
  fd_read: (fd, iov, n, np) => timed(run, 0, np, () => done(run, read(run, fd, iov, n), np)),
  fd_pread: (fd, iov, n, off, np) => timed(run, 0, np, () => done(run, read(run, fd, iov, n, Number(off)), np)),
  fd_close: (fd) => fdClose(run, fd),
  fd_seek: (fd, off, wh, p) => fdSeek(run, fd, off, wh, p),
  fd_tell: (fd, p) => fdSeek(run, fd, 0n, 1, p),
  fd_sync: () => fdSync(run),
  fd_datasync: () => fdSync(run),
  fd_advise: () => 0,
  fd_allocate: () => 0,
  fd_fdstat_get: (fd, p) => fdFdstatGet(run, fd, p),
  fd_fdstat_set_flags: (fd, f) => fdFdstatSetFlags(run, fd, f),
  fd_fdstat_set_rights: () => 0,
  fd_filestat_set_size: (fd, n) => fdFilestatSetSize(run, fd, n),
  fd_filestat_set_times: () => 0,
  fd_prestat_get: (fd, p) => fdPrestatGet(run, fd, p),
  fd_prestat_dir_name: (fd, p, n) => fdPrestatDirName(run, fd, p, n),
  fd_renumber: (a, b) => fdRenumber(run, a, b),
});
