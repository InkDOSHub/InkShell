// What: WASI calls that take a path: open, rename, remove, links.
// Never: answer path_filestat_get (wasi-stats.js does), or call a change done that Linux refused.
// The WASI calls of a WebAssembly program (wasi.js) that take a path: open, rename, remove, links; and which folder a path
// starts from ("Folders" at the top of wasi.js). path_filestat_get is in wasi-stats.js.
import {
  knownKind,
  NO_CALL,
  NR,
  cstr,
  decode,
  dv,
  encoder,
  errno,
  flushCloses,
  folderFd,
  ftype,
  kindOf,
  linuxFd,
  newFd,
  settleFor,
  sys,
  textAt,
  u8,
} from './wasi-linux.js?v=6';

const FILE_MAX = 65536; // OPEN-READ: the longest file that comes with its open

// ---- The folders a program starts with ----

/** HELLO-PREFETCH: what every program asks first (folder, "/" opened, fstat + F_GETFL + is-a-terminal of 0-2) in ONE call of the
 *  stub (hello) instead of ~5; a stub without it answers ENOSYS. INK_NOPREFETCH=1 = the test's "before". */
export function askFirstAnswers(run, first = null) {
  if (run.spawn !== 2 || run.envs.includes('INK_NOPREFETCH=1')) {
    // SHORT-GREP: the stub opened "/" for its answer; not used, so it is closed
    if (first && first.out && first.out.length >= 8) {
      const fd = Number(new DataView(first.out.buffer, first.out.byteOffset).getBigInt64(0, true));
      if (fd >= 0) sys(run, NR.close, [fd]);
    }
    return;
  }
  // SHORT-GREP: the answer came with the start (the stub's FIRST frame): no call
  const { r, out } =
    first && first.out && first.out.length >= 512 ? first : sys(run, NR.hello, [run.base], null, 512 + 4096);
  if (r === NO_CALL || !out || out.length < 512) return;
  const v = new DataView(out.buffer, out.byteOffset);
  run.preRoot = Number(v.getBigInt64(0, true));
  for (let i = 0; i < 3; i++) {
    const b = 8 + 168 * i,
      sr = Number(v.getBigInt64(b, true)),
      fl = Number(v.getBigInt64(b + 152, true));
    if (sr === -9) continue; // not open: asked again if the program asks
    const k = kindOf(run, i, sr, out.slice(b + 8, b + 152), fl);
    if (sr >= 0) {
      k.pfl = fl;
      if (ftype(k.mode) === 2) k.tty = v.getBigInt64(b + 160, true) === 1n;
      if (run.trimOn) {
        k.st = out.slice(b + 8, b + 152); // HELLO-STAT: stdio's fstat at start answered from it (FRESH_MS)
        k.stT = performance.now();
      }
    }
    run.kinds.set(i, k);
  }
  if (r > 1) run.preCwd = decode(out.subarray(512, 512 + r - 1));
}

function openFolder(run, p) {
  if (p === '/' && run.preRoot >= 0) {
    const f = run.preRoot;
    run.preRoot = -1;
    return f;
  }
  return sys(run, NR.openat, [-100, run.base, 0x10000 | 0x80000], cstr(p)).r;
}
function preopen(run, lfd, name) {
  if (lfd < 0) return;
  run.fds.set(run.nextFd, lfd);
  run.preFolders.set(run.nextFd, lfd);
  run.preopens.set(run.nextFd++, name);
  // opened O_DIRECTORY here: no O_APPEND/O_NONBLOCK, wasi-libc's fdstat per open needs no fcntl
  if (run.trimOn) run.openFlags.set(lfd, 0);
  if (run.knownOn) run.kinds.set(lfd, knownKind(0o040000, 0)); // CALL-LESS: nor an fstat to learn that it is a folder
}
/** The path without "/" and "./" before it and "/" after it. */
function strip(x) {
  for (;;) {
    if (x[0] === '/') x = x.slice(1);
    else if (x.startsWith('./')) x = x.slice(2);
    else if (x === '.') x = '';
    else break;
  }
  return x.replace(/\/+$/, '');
}
/** STAT-MANY-FIX: normalized path without "." and empty parts; null when it has ".." or starts with "/" (not cached) */
export function normalPath(q) {
  if (!q || q[0] === '/') return null;
  const o = [];
  for (const c of q.split('/')) {
    if (c === '' || c === '.') continue;
    if (c === '..') return null;
    o.push(c);
  }
  return o.join('/');
}
function hasEntry(run, lfd, name) {
  return sys(run, NR.fstatat, [lfd, run.base, run.base + 4096, 0x100], cstr(name), 4096 + 144).r === 0;
}
/** Without chdir in the module wasi-libc sends "x" and "/x" alike, as "x" on the "/" preopen: true when the
 *  real root is meant. The longest argument path that contains it says which; else the one of the shell's
 *  folder and the real root that has its first name; else an argument "/" or "." (alone); else the folder. */
function meansRoot(run, p) {
  const q = strip(p);
  let best = 0,
    kinds = new Set(),
    zero = new Set();
  for (const { h, abs } of run.hints) {
    if (!h) {
      zero.add(abs);
      continue;
    }
    if (q !== h && !q.startsWith(h + '/')) continue;
    if (h.length > best) {
      best = h.length;
      kinds = new Set([abs]);
    } else if (h.length === best) kinds.add(abs);
  }
  if (kinds.size === 1) return [...kinds][0];
  const first = q.split('/')[0];
  if (first && first !== '..') {
    const r = hasEntry(run, run.rootFd, first);
    if (r !== hasEntry(run, run.cwdFd, first)) return r;
  }
  return zero.size === 1 && [...zero][0];
}

/** The path that argument `a` names ("--out=x" too), as a hint for meansRoot(); null: none. */
function hintOf(run, a) {
  if (!a || a.length > 1024) return null;
  const e = a.indexOf('=');
  if (a[0] === '-' && e < 0) return null;
  if (e > 0 && /^-*[A-Za-z_][\w.-]*=/.test(a)) a = a.slice(e + 1); // "--out=x", awk -v "D=/x" (FILE-RT)
  const abs = a[0] === '/',
    h = strip(a),
    first = h.split('/')[0];
  return !h || first === '..' || hasEntry(run, abs ? run.rootFd : run.cwdFd, first) ? { h, abs } : null;
}

/** Opens "/" for the program and sets its folder. findSlot(): where wasi-libc keeps its folder (null: it keeps none). */
export function openStartFolders(run, findSlot) {
  let cwd = run.preCwd;
  if (cwd == null) {
    const { r, out } = sys(run, NR.getcwd, [run.base, 4096], null, 4096);
    cwd = r > 1 ? decode(out.subarray(0, r - 1)) : '/';
  }
  run.shellCwd = run.startCwd = cwd;
  run.slot = cwd !== '/' ? findSlot() : null;
  if (run.slot) {
    // real root at "/", the shell's folder becomes wasi-libc's cwd (see environGet in wasi-system.js)
    run.envs = [...run.envs.filter((e) => !e.startsWith('PWD=')), 'PWD=' + cwd];
    run.slot.at = run.envs.slice(0, -1).reduce((n, e) => n + encoder.encode(e).length + 1, 4);
    run.slot.cwd = cwd;
  }
  if (cwd !== '/' && !run.slot) {
    // one "/" preopen for both: each path goes to the shell's folder or the real root (meansRoot)
    run.cwdFd = openFolder(run, cwd);
    run.rootFd = openFolder(run, '/');
    if (run.cwdFd >= 0 && run.rootFd >= 0) {
      run.vroot = run.nextFd;
      for (const a of run.args.slice(1)) {
        const hint = hintOf(run, a);
        if (hint) run.hints.push(hint);
      }
    }
  }
  const c = run.slot ? -1 : run.vroot >= 0 ? run.cwdFd : openFolder(run, cwd);
  preopen(run, c >= 0 ? c : openFolder(run, '/'), '/');
  if (run.preRoot >= 0) {
    // HELLO-PREFETCH: "/" not needed after all (CLOSE-LAZY: closed with the next batch or at exit)
    if (run.lazyOn) run.closing.push(run.preRoot);
    else sys(run, NR.close, [run.preRoot]);
    run.preRoot = -1;
  }
}

// ---- A path of the program -> a path for Linux ----

/** The Linux fd for a path on fd. a-Shell's wasi-libc (no preopen of the folder) calls path_open & co with dirfd = AT_FDCWD
 *  (-2 in wasi-libc, -100 in musl headers): the process's own folder, as Linux openat. */
function pathFd(run, fd, p) {
  return fd === -2 || fd === -100
    ? -100
    : fd === run.vroot
      ? meansRoot(run, p)
        ? run.rootFd
        : run.cwdFd
      : folderFd(run, fd);
}
/** A Linux call whose first arguments are a folder and a path. */
export function pathCall(run, nr, fd, p, n, extra = [], outLen = 0) {
  let s = textAt(run, p, n);
  settleFor(run, s);
  const lfd = pathFd(run, fd, s);
  if (lfd == null) return { r: -9 };
  if ((fd === -2 || fd === -100) && run.cwdChanged && s[0] !== '/') s = run.shellCwd + '/' + s; // after ashell_chdir
  return sys(run, nr, [lfd, run.base, ...extra], cstr(s), outLen);
}
/** Two paths as the data of one call: the first at 0, the second at 4096. */
function twoPaths(s1, s2) {
  const d = new Uint8Array(4096 + s2.length);
  d.set(s1);
  d.set(s2, 4096);
  return d;
}
const result = (r) => (r < 0 ? errno(r) : 0);

// ---- open ----

/** "/dev/tcp/IP/PORT[?t=MS]" on a preopen: a connected TCP socket (see the top of wasi.js). */
function openTcp(run, m, fdp) {
  const ip = m[1] === 'localhost' ? [127, 0, 0, 1] : m[1].split('.').map(Number),
    port = +m[2];
  if (port < 1 || port > 65535 || ip.some((v) => v > 255)) return 28;
  const { r: s } = sys(run, NR.socket, [2, 1 | 0x80000, 0]);
  if (s < 0) return errno(s);
  const a = new Uint8Array(16);
  a[0] = 2;
  a[2] = port >> 8;
  a[3] = port & 255;
  a.set(ip, 4);
  const { r } = sys(run, NR.connect, [s, run.base, 16], a);
  if (r < 0) {
    sys(run, NR.close, [s]);
    return errno(r);
  }
  const nfd = newFd(run);
  run.fds.set(nfd, s);
  run.tcp.set(nfd, m[3] ? +m[3] : -1);
  dv(run).setUint32(fdp, nfd, true);
  return 0;
}

const TCP = /^\/?dev\/tcp\/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|localhost)\/(\d{1,5})(?:\?t=(\d{1,9}))?$/;
/** Opens a name that this host makes itself: a socket or the host channel (wasi-spawn.js). undefined: an ordinary path. */
function openSpecial(run, path, n, fdp) {
  const socket = n < 64 && TCP.exec(path);
  if (socket) return openTcp(run, socket, fdp);
  const handedOut = n < 32 && /^\/?dev\/inksoc\/fd\/(\d{1,9})$/.exec(path);
  if (handedOut) {
    const k = +handedOut[1];
    if (!run.adopt.delete(k)) return 8;
    dv(run).setUint32(fdp, k, true);
    return 0;
  }
  if (n >= 16 || !/^\/?dev\/inksoc$/.test(path)) return undefined;
  const nfd = run.ctlNext++;
  run.channels.set(nfd, { inb: '', out: new Uint8Array(0), dec: new TextDecoder() });
  dv(run).setUint32(fdp, nfd, true);
  return 0;
}

/** The flags of Linux openat for those of path_open. */
function openFlags(lookup, oflags, reads, writes, fdflags) {
  let fl = oflags & 2 ? 0x10000 : writes ? (reads ? 2 : 1) : 0;
  if (oflags & 1) fl |= 0x40;
  if (oflags & 4) fl |= 0x80;
  if (oflags & 8) fl |= 0x200;
  if (fdflags & 1) fl |= 0x400;
  if (fdflags & 4) fl |= 0x800;
  if (!(lookup & 1)) fl |= 0x20000;
  return fl | 0x80000; // O_CLOEXEC: the module's files are not for programs the stub would start
}

/** Keeps what openRead brought with file r: its stat, and its bytes as if read ahead. */
function keepOpened(run, r, out, fl, mayWait) {
  const v = new DataView(out.buffer, out.byteOffset + 4096);
  if (Number(v.getBigInt64(0, true)) !== 0) return; // its fstat failed
  const st = out.slice(4096 + 8, 4096 + 152),
    length = Number(v.getBigInt64(152, true)),
    k = kindOf(run, r, 0, st, fl),
    now = performance.now();
  k.fl = fl & 0xc00;
  k.st = st;
  k.stT = now;
  run.kinds.set(r, k);
  if (!k.reg) return;
  if (mayWait) run.readOnly.add(r);
  if (length < 0) return;
  const buf = length ? out.slice(4096 + 160, 4096 + 160 + length) : null;
  run.ahead.set(r, { key: k.key, n: 2, buf, pos: 0, eofT: length < FILE_MAX ? now : 0 });
}

function pathOpen(run, fd, lookup, p, n, oflags, rights, fdflags, fdp) {
  if (n < 64 && run.preopens.has(fd)) {
    const special = openSpecial(run, textAt(run, p, n), n, fdp);
    if (special !== undefined) return special;
  }
  const writes = (rights & 0x40n) !== 0n || (fdflags & 1) !== 0,
    asFolder = (oflags & 2) !== 0,
    fl = openFlags(lookup, oflags, (rights & 2n) !== 0n, writes, fdflags);
  let r, opened;
  // OPEN-READ: a read-only open asks the stub for openat + fstat + the whole file when it is regular and 1..FILE_MAX bytes, in one
  // call: the fstat answers fd_fdstat_get/fd_filestat_get, the bytes are the read-ahead and the end of file is answered here for
  // FRESH_MS. diff -r, sha256sum, grep -r on many small files: ~7 guest round trips per file -> 2 (open, close). A stub without it
  // answers ENOSYS once and plain openat is used. INK_NOOPENREAD=1 is the test's "before".
  if (run.openReadOn && !writes && !(oflags & 0xf)) {
    opened = pathCall(run, NR.openRead, fd, p, n, [fl, 0o666, run.base + 4096, FILE_MAX], 4096 + 160 + FILE_MAX);
    if (opened.r === NO_CALL) run.openReadOn = false;
    else r = opened.r;
  }
  if (r === undefined) r = pathCall(run, NR.openat, fd, p, n, [fl, 0o666]).r;
  const isFolder = asFolder || r === -21; // EISDIR
  if (r === -21 && !asFolder) r = pathCall(run, NR.openat, fd, p, n, [0x10000 | 0x80000, 0]).r; // a folder opened to read it
  if (r < 0) return errno(r);
  const nfd = newFd(run);
  run.fds.set(nfd, r);
  dv(run).setUint32(fdp, nfd, true);
  const mayWait = run.lazyOn && !writes && !(oflags & 0xd); // CLOSE-LAZY
  if (mayWait && isFolder) run.readOnly.add(r);
  if (opened && opened.r >= 0) keepOpened(run, r, opened.out, fl, mayWait);
  if (!run.kinds.get(r)) run.openFlags.set(r, fl & 0xc00); // FILE-RT: its O_APPEND/O_NONBLOCK, for fd_fdstat_get without fcntl
  if (run.statsOn && run.vroot < 0 && isFolder) {
    const from = folderFd(run, fd),
      path = normalPath(textAt(run, p, n));
    if (from != null && from >= 0 && path != null) run.opened.set(nfd, [from, path]);
  }
  return 0;
}

// ---- rename, links ----

// rename across disks, as mv does: copy a regular file (read/write in pieces of run.size through the host channel), keep its mode,
// then remove the source; a folder or another kind of file keeps EXDEV (the program then copies itself or reports it)
function moveAcross(run, a, s1, b, s2) {
  const st = sys(run, NR.fstatat, [a, run.base, run.base + 4096, 0x100], s1, 4096 + 144); // newfstatat, no follow
  if (st.r < 0) return errno(st.r);
  const mode = new DataView(st.out.buffer, st.out.byteOffset + 4096).getUint32(24, true);
  if ((mode & 0o170000) !== 0o100000) return errno(-18);
  const src = sys(run, NR.openat, [a, run.base, 0x80000, 0], s1).r;
  if (src < 0) return errno(src);
  const dst = sys(run, NR.openat, [b, run.base, 1 | 0x40 | 0x200 | 0x80000, mode & 0o7777], s2).r; // O_WRONLY|O_CREAT|O_TRUNC|O_CLOEXEC
  if (dst < 0) {
    sys(run, NR.close, [src]);
    return errno(dst);
  }
  let r;
  for (;;) {
    const g = sys(run, NR.read, [src, run.base, run.size], null, run.size);
    r = g.r;
    if (r <= 0) break;
    const w = sys(run, NR.write, [dst, run.base, r], g.out.subarray(0, r));
    if (w.r !== r) {
      r = w.r < 0 ? w.r : -5;
      break;
    }
  }
  sys(run, NR.close, [src]);
  const c = sys(run, NR.close, [dst]).r;
  if (r < 0 || c < 0) {
    sys(run, NR.unlinkat, [b, run.base, 0], s2);
    return errno(r < 0 ? r : c);
  } // a half copy is removed, the source stays
  sys(run, NR.unlinkat, [a, run.base, 0], s1);
  return 0;
}

/** The folders and paths of a call that takes two; null: a bad descriptor. */
function fromAndTo(run, fd, p, n, fd2, p2, n2) {
  const a = pathFd(run, fd, textAt(run, p, n)),
    b = pathFd(run, fd2, textAt(run, p2, n2));
  return a == null || b == null ? null : { a, s1: cstr(textAt(run, p, n)), b, s2: cstr(textAt(run, p2, n2)) };
}
function pathRename(run, ...from) {
  const both = fromAndTo(run, ...from);
  if (!both) return 8;
  const { a, s1, b, s2 } = both,
    { r } = sys(run, NR.renameat, [a, run.base, b, run.base + 4096], twoPaths(s1, s2));
  // EXDEV: /tmp and ~ are different disks (AS3a: sd -i writes its temp file in TMPDIR)
  return r === -18 ? moveAcross(run, a, s1, b, s2) : result(r);
}
/** Hard link (cp -l, ln without -s). */
function pathLink(run, flags, ...from) {
  const both = fromAndTo(run, ...from);
  if (!both) return 8;
  const { a, s1, b, s2 } = both,
    args = [a, run.base, b, run.base + 4096, flags & 1 ? 0x400 : 0];
  return result(sys(run, NR.linkat, args, twoPaths(s1, s2)).r);
}
function pathSymlink(run, p, n, fd, p2, n2) {
  const b = pathFd(run, fd, textAt(run, p2, n2));
  if (b == null) return 8;
  const both = twoPaths(cstr(textAt(run, p, n)), cstr(textAt(run, p2, n2)));
  return result(sys(run, NR.symlinkat, [run.base, b, run.base + 4096], both).r);
}
function pathReadlink(run, fd, p, n, buf, len, np) {
  const { r, out } = pathCall(run, NR.readlinkat, fd, p, n, [run.base + 4096, len], 4096 + len);
  if (r < 0) return errno(r);
  u8(run).set(out.subarray(4096, 4096 + r), buf);
  dv(run).setUint32(np, r, true);
  return 0;
}
function remove(run, fd, p, n, flags) {
  flushCloses(run);
  return result(pathCall(run, NR.unlinkat, fd, p, n, [flags]).r);
}

// ---- Permissions, owner and times ----

// LOST-MODES: these answered "done" and did nothing. The program's own process makes the call, so Linux decides who may and its error
// goes back. `at` = { fd } an open file, or { fd, path } a path on a folder. A stub without the call answers ENOSYS (NO_CALL).
function change(run, at, nrFd, nrPath, args, end = [], more = new Uint8Array(0)) {
  for (const k of run.kinds.values()) k.st = undefined; // the fstat answers kept with open files
  if (at.path === undefined) {
    const lfd = linuxFd(run, at.fd);
    return lfd == null ? -9 : sys(run, nrFd, [lfd, ...args], more).r;
  }
  const lfd = pathFd(run, at.fd, at.path);
  return lfd == null ? -9 : sys(run, nrPath, [lfd, run.base, ...args, ...end], twoPaths(cstr(at.path), more)).r;
}
/** chmod: the Linux result. */
export const setMode = (run, at, mode) => change(run, at, NR.fchmod, NR.fchmodat, [mode & 0o7777]);
/** chown, lchown (noFollow): the Linux result; -1 = leave that one. */
export const setOwner = (run, at, uid, gid, noFollow) =>
  change(run, at, NR.fchown, NR.fchownat, [uid, gid], [noFollow ? 0x100 : 0]);

/** The two struct timespec of a WASI set_times call: 1, 4 = this time (access, change); 2, 8 = now; none = leave it. */
function timesOf(atime, mtime, flags) {
  const b = new Uint8Array(32),
    v = new DataView(b.buffer);
  for (const [at, ns, f] of [
    [0, atime, flags & 3],
    [16, mtime, (flags >> 2) & 3],
  ]) {
    v.setBigInt64(at, f === 1 ? BigInt.asIntN(64, ns) / 1000000000n : 0n, true);
    v.setBigInt64(at + 8, f === 1 ? BigInt.asIntN(64, ns) % 1000000000n : f ? 0x3fffffffn : 0x3ffffffen, true);
  }
  return b;
}
const done = (r) => (r === NO_CALL ? 0 : result(r)); // an older stub: as before
function fdSetTimes(run, fd, atime, mtime, flags) {
  const lfd = linuxFd(run, fd);
  if (lfd == null) return run.channels.has(fd) ? 0 : 8;
  for (const k of run.kinds.values()) k.st = undefined;
  return done(sys(run, NR.utimensat, [lfd, 0, run.base, 0], timesOf(atime, mtime, flags)).r); // no path: the open file
}
function pathSetTimes(run, fd, lookup, p, n, ...times) {
  const at = { fd, path: textAt(run, p, n) };
  const r = change(run, at, 0, NR.utimensat, [run.base + 4096], [lookup & 1 ? 0 : 0x100], timesOf(...times));
  return done(r);
}

// ---- a-Shell's own folder calls (see systemCalls in wasi-system.js) ----

// a-Shell's wasi-libc (holzschu/wasi-libc, programs of github.com/holzschu/a-Shell-commands) replaces getcwd/chdir/fchdir/system
// with imports in the wasi_snapshot_preview1 module itself (item AS1; shared by the catalog's a-Shell programs):
//   ashell_getcwd(buf, len, &used): the shell's folder; ashell_chdir(path, len): checked, then only what getcwd answers
//   (relative paths of fd calls still follow the folder the program started in); ashell_fchdir: not supported;
//   ashell_system(cmd, len): /bin/sh -c cmd through the host channel (spawnCall), waits; 0 = it ran (a-Shell gives no status)
function ashellGetcwd(run, buf, len, usedp) {
  const b = encoder.encode(run.shellCwd);
  if (b.length + 1 > len) return 68;
  u8(run).set(b, buf);
  dv(run).setUint32(usedp, b.length, true);
  return 0;
}
function ashellChdir(run, p, n) {
  const t = decode(u8(run).slice(p, p + n)),
    parts = [];
  for (const s of ((t[0] === '/' ? '' : run.shellCwd + '/') + t).split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') parts.pop();
    else parts.push(s);
  }
  const abs = '/' + parts.join('/'),
    fd = openFolder(run, abs);
  if (fd < 0) return errno(fd);
  sys(run, NR.close, [fd]);
  run.shellCwd = abs;
  run.cwdChanged = true;
  return 0;
}

/** The WASI calls of this file, for the program `run`. */
export const pathCalls = (run) => ({
  path_open: (fd, lookup, p, n, oflags, rights, _inheriting, fdflags, fdp) =>
    pathOpen(run, fd, lookup, p, n, oflags, rights, fdflags, fdp),
  path_filestat_set_times: (fd, lookup, p, n, at, mt, flags) => pathSetTimes(run, fd, lookup, p, n, at, mt, flags),
  fd_filestat_set_times: (fd, at, mt, flags) => fdSetTimes(run, fd, at, mt, flags),
  path_create_directory: (fd, p, n) => result(pathCall(run, NR.mkdirat, fd, p, n, [0o777]).r),
  path_unlink_file: (fd, p, n) => remove(run, fd, p, n, 0),
  path_remove_directory: (fd, p, n) => remove(run, fd, p, n, 0x200),
  path_rename: (fd, p, n, fd2, p2, n2) => pathRename(run, fd, p, n, fd2, p2, n2),
  path_link: (fd, flags, p, n, fd2, p2, n2) => pathLink(run, flags, fd, p, n, fd2, p2, n2),
  path_symlink: (p, n, fd, p2, n2) => pathSymlink(run, p, n, fd, p2, n2),
  path_readlink: (fd, p, n, buf, len, np) => pathReadlink(run, fd, p, n, buf, len, np),
  ashell_getcwd: (buf, len, usedp) => ashellGetcwd(run, buf, len, usedp),
  ashell_chdir: (p, n) => ashellChdir(run, p, n),
  ashell_fchdir: () => 52,
});
