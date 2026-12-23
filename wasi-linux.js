// What: the state of a WebAssembly program, and its calls to Linux.
// Never: let a call pass writes that still wait: they are sent first.
// The Linux side of a WebAssembly program (wasi.js): its state, and the calls it makes of its stub process.
// `run` is the state of one program: made once by createRun(), passed first to every function of the wasi-*.js files.
// Linux calls go through sys(). It keeps three kinds of saving right, so that a program makes few calls (each is a trip to
// the kernel's thread): small writes gathered, files read ahead, and closes that wait. See the notes at each of them.

const decoder = new TextDecoder();
export const encoder = new TextEncoder();
export const decode = (bytes) => decoder.decode(bytes);
/** A string as C has it: UTF-8 with a 0 at the end. */
export const cstr = (s) => {
  const b = encoder.encode(s),
    o = new Uint8Array(b.length + 1);
  o.set(b);
  return o;
};

/** The numbers of the Linux calls (x86-64, the stub's table). From 1000 on: several calls in one, made by the stub itself. */
export const NR = Object.freeze({
  read: 0,
  write: 1,
  close: 3,
  fstat: 5,
  poll: 7,
  lseek: 8,
  ioctl: 16,
  pread: 17,
  pwrite: 18,
  writev: 20,
  dup: 32,
  dup2: 33,
  nanosleep: 35,
  socket: 41,
  connect: 42,
  sendto: 44,
  fork: 57,
  execve: 59,
  wait4: 61,
  kill: 62,
  fcntl: 72,
  ftruncate: 77,
  getcwd: 79,
  chdir: 80,
  fchmod: 91,
  fchown: 93,
  umask: 95,
  geteuid: 107,
  getegid: 108,
  getdents: 217,
  exitGroup: 231,
  openat: 257,
  mkdirat: 258,
  fchownat: 260,
  fstatat: 262,
  unlinkat: 263,
  renameat: 264,
  linkat: 265,
  symlinkat: 266,
  readlinkat: 267,
  fchmodat: 268,
  utimensat: 280,
  dup3: 292,
  pipe2: 293,
  statMany: 1000,
  spawn: 1001,
  hello: 1002,
  openRead: 1003,
  closeMany: 1004,
});
export const NO_CALL = -38; // ENOSYS: this stub does not have the call

// Linux error number -> WASI error number
const E = {
  101: 40,
  103: 13,
  104: 15,
  107: 53,
  110: 73,
  111: 14,
  113: 23,
  1: 63,
  2: 44,
  4: 27,
  5: 29,
  9: 8,
  11: 6,
  12: 48,
  13: 2,
  17: 20,
  18: 75,
  20: 54,
  21: 31,
  22: 28,
  24: 33,
  28: 51,
  29: 70,
  30: 69,
  32: 64,
  36: 37,
  38: 52,
  39: 55,
  40: 32,
  95: 58,
};
export const errno = (v) => E[-v] ?? 29;
/** The WASI file type of a Linux mode. */
export const ftype = (mode) =>
  ({ 0o040000: 3, 0o100000: 4, 0o020000: 2, 0o060000: 1, 0o120000: 7, 0o140000: 6 })[mode & 0o170000] ?? 0;

/** Thrown to end the program: from its own exit, or because its process is gone. */
export class Exit {
  constructor(code) {
    this.code = code;
  }
}

/** ms that an answer fetched early (a stat, the end of a file) is used for. */
export const FRESH_MS = 50;
const PAGE_MS = 8; // ms that a write to a pipe may wait for more
const LAZY_MAX = 32; // closes that wait, at most

/** The state of one program. All fields are made here, in this order: it keeps the reads of them fast. */
export function createRun({ self, pid, args, envs, base, size, callStub, sendClose, spawn, prof }) {
  const smallGather = envs.includes('INK_SMALLGATHER=1'); // the INK_ variables here are the tests' "before"
  const ownWorker = spawn === 2; // the stub has the calls from 1000 on
  return {
    self, // the program's file
    pid,
    args,
    envs,
    base, // where the stub's buffer for a call's data lies, and its size
    size,
    callStub,
    sendClose: envs.includes('INK_NOCALLLESS=1') ? null : sendClose, // CALL-LESS (sys below)
    spawn, // 0: cannot start programs, 1: only x86 ones (inline), 2: all
    prof,
    mem: undefined, // the program's memory

    // gathered writes and files read ahead (BRIDGE-IO-FIX, below)
    gatherMax: smallGather ? 256 << 10 : size,
    pipeMax: envs.includes('INK_NOPIPEGATHER=1') ? 0 : smallGather ? 64 << 10 : size,
    openFlags: new Map(), // FILE-RT: linux fd opened by path_open -> its O_APPEND|O_NONBLOCK bits
    kinds: new Map(), // linux fd -> what kindOf() says
    ahead: new Map(), // linux fd -> { key, n: reads so far, buf: bytes fetched ahead, pos: how many the program has taken }
    noAhead: new Set(), // linux fds whose offset may be shared (dup'd) or that are written: no read-ahead
    wbuf: null, // the gathered bytes, their number, the linux fd they are for, its file, an error to tell, the time of the first
    wlen: 0,
    wfd: -1,
    wkey: '',
    werr: 0,
    wsince: 0,
    stdinEnd: 0, // STDIN-EOF: when fd 0 was found at its end

    // stats fetched in batches (STAT-MANY-FIX, wasi-stats.js)
    stats: new Map(), // linux fd -> Map(path -> { t, st: 144 bytes, ln: is a link }): stats keyed by the fd and path the program used
    missing: null, // STAT-GONE: the last path that was not there { fd, path, noFollow, t }, until any other Linux call
    listed: new Map(), // linux fd -> Map(folder path -> { names, idx: name -> index, bs: batch size }): what fd_readdir saw
    unlisted: new Map(), // linux fd -> Map(folder path -> stats asked without a listing)
    statsOn: ownWorker && !envs.includes('INK_NOSTATCACHE=1'),
    batchOn: true,

    openReadOn: ownWorker && !envs.includes('INK_NOOPENREAD=1'), // OPEN-READ (wasi-paths.js)
    lazyOn: ownWorker && !envs.includes('INK_NOLAZYCLOSE=1'), // CLOSE-LAZY (below)
    // CALL-TRIM: HELLO-STAT, preopen flags, STDIN-EOF (calls a program need not make)
    trimOn: ownWorker && !envs.includes('INK_NOCALLTRIM=1'),
    fastSpawn: !envs.includes('INK_NOFASTSPAWN=1'), // SPAWN-FAST (wasi-spawn.js)
    dupOn: ownWorker && !envs.includes('INK_NODUPHERE=1'), // DUP-HERE (below)
    home: new Set([0, 1, 2]), // DUP-HERE: Linux 0-2 that a child inherits (not closed, not taken by a file of this program)
    // CALL-LESS: what this host makes is known without asking (knownKind); pipeEnds: Linux fds of its pipes, closed without waiting
    knownOn: !envs.includes('INK_NOCALLLESS=1'),
    pipeEnds: new Set(),
    closing: [], // linux fds that wait to close
    mask: -1, // LOST-MODES: the program's umask once it set one, and the one its Linux process has (makes, below)
    linuxMask: -1,
    readOnly: new Set(), // linux fds opened read-only: the ones that may wait

    // WASI fd -> Linux fd; 3... = the preopens (see "Folders" in wasi.js)
    fds: new Map([
      [0, 0],
      [1, 1],
      [2, 2],
    ]),
    preopens: new Map(), // fd -> its name
    // SH-SIG: a preopen's folder for path calls, kept apart from fds: a shell may put its own file on the preopen's number
    // (dash: exec 3>f) and paths on that number must still reach the folder; closing that file gives the number back to it
    preFolders: new Map(),
    nextFd: 3,
    ctlNext: 1000, // SH-SIG: host channels far above the 3-9 a shell script uses
    dirs: new Map(), // fd -> entries read by fd_readdir
    opened: new Map(), // fd of a folder opened by path_open -> [linux fd it was opened from, its normalized path] (STAT-MANY-FIX)
    tcp: new Map(), // fd of a "/dev/tcp/IP/PORT" socket -> idle read timeout in ms (-1: none)
    channels: new Map(), // fd of "/dev/inksoc" (the host channel, wasi-spawn.js) -> { inb: text written, out: answer bytes }
    // pipe ends that spawn handed out: a program whose fds are its own table (VMware python3's wasi-vfs) knows
    // them only after opening "/dev/inksoc/fd/N" (path_open answers N itself, once); others use N directly
    adopt: new Set(),
    seekFd: -1, // PY-PROC: the descriptor of the last fd_seek: how such a program learns this host's number of one of its files

    // the folder the program starts in (wasi-paths.js)
    preRoot: -1,
    preCwd: null,
    folderGiven: false, // wasi-libc's folder in the program's memory was set (environ_get)
    startCwd: '', // the folder this program was started in; it stays the Linux one of its process
    slot: null, // where wasi-libc keeps its folder (cwdSlot in wasi-module.js)
    vroot: -1, // the "/" preopen that stands for two folders, and these two
    cwdFd: -1,
    rootFd: -1,
    hints: [], // { h: path without the leading "/" or "./", abs: it began with "/" }
    shellCwd: '/', // what ashell_getcwd answers (a-Shell builds, item AS1)
    cwdChanged: false,
  };
}

// ---- The program's memory and descriptors ----

export const dv = (run) => new DataView(run.mem.buffer);
export const u8 = (run) => new Uint8Array(run.mem.buffer);
export const textAt = (run, p, n) => decoder.decode(u8(run).slice(p, p + n));
export const linuxFd = (run, fd) => run.fds.get(fd);
/** SH-SIG: the Linux fd for a path call on fd. */
export const folderFd = (run, fd) => (run.preFolders.has(fd) ? run.preFolders.get(fd) : run.fds.get(fd));
/** A preopen number still holding its folder. */
export const holdsFolder = (run, fd) => run.preopens.has(fd) && run.fds.get(fd) === run.preFolders.get(fd);

// FD-REUSE (compat --install hung 3 of 3): a new descriptor is the lowest free number, as Linux gives it. Counting up for
// ever reached 1000 after ~500 pipes in one long dash script ($(...) in a loop) and met the host channels: "Pipe call failed",
// then a $(...) whose output went to the terminal and a read that never ended.
export function newFd(run) {
  let n = 3;
  while (run.fds.has(n) || run.preopens.has(n) || run.channels.has(n)) n++;
  if (n >= run.nextFd) run.nextFd = n + 1;
  return n;
}

// ---- What a Linux descriptor is ----

/** From an fstat answer; fl = F_GETFL already known (HELLO-PREFETCH) or undefined (asked here for a pipe). */
export function kindOf(run, lfd, r, out, fl) {
  const k = { reg: false, pipe: false, key: '', size: 0, err: r < 0 ? r : 0 };
  if (r >= 0 && out) {
    const v = new DataView(out.buffer, out.byteOffset);
    const m = v.getUint32(24, true) & 0o170000;
    k.mode = v.getUint32(24, true);
    k.reg = m === 0o100000;
    k.nul = m === 0o020000 && v.getUint32(40, true) === 0x103; /* DEVNULL-FAST: /dev/null (char 1:3) */
    if (m === 0o010000) k.pipe = !((fl ?? run.callStub(NR.fcntl, [lfd, 3]).r) & 0o4000);
    k.key = v.getBigUint64(0, true) + ':' + v.getBigUint64(8, true);
    k.size = Number(v.getBigUint64(48, true));
  }
  return k;
}
export function kind(run, lfd) {
  let k = run.kinds.get(lfd);
  if (k) return k;
  const { r, out } = run.callStub(NR.fstat, [lfd, run.base], null, 144);
  k = kindOf(run, lfd, r, out);
  run.kinds.set(lfd, k);
  return k;
}

/** CALL-LESS: what kindOf() would say of a descriptor that this host made as a pipe or a folder; fl: its F_GETFL. */
export function knownKind(mode, fl) {
  return { reg: false, pipe: ftype(mode) !== 3, nul: false, mode, key: '', size: 0, err: 0, fl };
}
/** CALL-LESS: the two ends of a new pipe: no fstat and no F_GETFL to learn what they are. */
export function knowPipe(run, reads, writes) {
  if (!run.knownOn) return;
  run.kinds.set(reads, knownKind(0o010600, 0));
  run.kinds.set(writes, knownKind(0o010600, 1));
  run.pipeEnds.add(reads).add(writes);
}

// ---- Gathered writes, files read ahead ----

// BRIDGE-IO-FIX: fewer bridge calls. (1) small writes to a regular file are gathered into one gatherMax buffer and sent as one call;
// (2) sequential reads of a regular file (opened here, not 0-2) fetch run.size bytes at once and serve the program from them.
// Correctness by construction: any other Linux call flushes the pending writes first (so every observer, a child, a stat, a read
// of the same file, sees them in order), and the calls that touch a read-ahead file's offset give the unread bytes back first.
// A failed flush (ENOSPC...) is kept in run.werr and surfaces on the next write / close / sync, or as exit code 1 at the end.
// PIPE-WRITE: the same gather for a PIPE (not a tty/socket, not O_NONBLOCK), up to pipeMax, because a reader may be waiting: any other
// call flushes first (so a read/poll/close/dup/fork never sits behind buffered bytes), and a write finding the oldest byte older
// than PAGE_MS flushes too (a slow producer still streams). A write to another fd flushes first (stdout/stderr order kept).
// EPIPE shows at the flush: the program sees it on its next write (or at exit, silent as SIGPIPE would be).
// WRITE-GATHER (20/12): both gathers go up to run.size (1 MiB, the most one call carries; was 256 KiB / 64 KiB): a WASM program writing
// 64 KiB at a time (uutils cat) makes 4x / 16x fewer bridge calls [Node: cat > file 106 -> 155 MB/s, cat | pipe 91 -> 153 MB/s].
// INK_SMALLGATHER=1 = the test's "before".

/** Forgets the bytes read ahead of lfd; the kernel's offset goes back to what the program has read. */
export function dropAhead(run, lfd) {
  const g = run.ahead.get(lfd);
  if (!g) return;
  run.ahead.delete(lfd);
  const un = g.buf ? g.buf.length - g.pos : 0;
  if (un > 0) run.callStub(NR.lseek, [lfd, -un, 1]);
}
export function flushWrites(run) {
  if (!run.wlen) return;
  const n = run.wlen,
    l = run.wfd;
  run.wlen = 0;
  dropAhead(run, l);
  // a file written here is not served from an older read-ahead
  for (const [o, g] of [...run.ahead]) if (g.key === run.wkey) dropAhead(run, o);
  for (let t = 0; t < n; ) {
    const c = run.wbuf.subarray(t, Math.min(n, t + run.size)),
      { r } = run.callStub(NR.write, [l, run.base, c.length], c);
    if (r <= 0) {
      run.werr = run.werr || (r < 0 ? r : -28);
      return;
    }
    t += r;
  }
}
export function takeWriteError(run) {
  const e = run.werr;
  run.werr = 0;
  return e;
}

/** Copies buffers [address, length] of the program's memory to `to`, from `at` on; the place after them. */
function copyFrom(run, buffers, to, at) {
  for (const [p, l] of buffers) {
    to.set(u8(run).subarray(p, p + l), at);
    at += l;
  }
  return at;
}

/** Adds a write of `total` bytes to the gathered ones (cap: the most that wait). [WASI error, bytes] */
export function gatherWrite(run, lfd, file, buffers, total, cap) {
  if (file.reg) {
    dropAhead(run, lfd);
    run.noAhead.add(lfd);
  }
  if (run.wlen && (run.wfd !== lfd || run.wlen + total > cap)) flushWrites(run);
  let e = takeWriteError(run);
  if (e) return [errno(e), 0];
  if (!run.wbuf) run.wbuf = new Uint8Array(run.gatherMax);
  if (!run.wlen) {
    run.wfd = lfd;
    run.wkey = file.key;
    run.wsince = file.pipe ? performance.now() : 0;
  }
  run.wlen = copyFrom(run, buffers, run.wbuf, run.wlen);
  if (run.wlen >= cap || (file.pipe && performance.now() - run.wsince > PAGE_MS)) {
    flushWrites(run);
    e = takeWriteError(run);
    if (e) return [errno(e), 0];
  }
  return [0, total];
}
/** The program's buffers as one piece. */
export function joined(run, buffers, total) {
  const all = new Uint8Array(total);
  copyFrom(run, buffers, all, 0);
  return all;
}

/** Reads `want` bytes where the file of lfd stands, through the read-ahead when the file is regular and read in sequence:
 *  { r: number of bytes or error, out: the bytes }. */
export function readNext(run, lfd, want) {
  // STDIN-EOF: see readPlain()
  if (lfd === 0 && run.stdinEnd && performance.now() - run.stdinEnd < FRESH_MS) return { r: 0, out: null };
  if (lfd < 3 || run.noAhead.has(lfd)) return readPlain(run, lfd, want);
  // OPEN-READ: a big read (hashsum: 1 MiB) takes the prefetched bytes first
  if (want >= run.size && !run.ahead.get(lfd)?.eofT) return readPlain(run, lfd, want);
  let g = run.ahead.get(lfd);
  if (!g) {
    const k = kind(run, lfd);
    if (!k.reg || k.size <= want) {
      run.noAhead.add(lfd);
      return sys(run, NR.read, [lfd, run.base, want], null, want);
    }
    run.ahead.set(lfd, (g = { key: k.key, n: 0, buf: null, pos: 0 }));
  }
  if (run.wlen && run.wkey === g.key) {
    flushWrites(run);
    if (!run.ahead.has(lfd)) return sys(run, NR.read, [lfd, run.base, want], null, want);
  }
  if (++g.n < 2) return sys(run, NR.read, [lfd, run.base, want], null, want); // the first read goes plain: a program that reads once pays nothing
  let part = null;
  if (g.buf && g.pos < g.buf.length) {
    const n = Math.min(want, g.buf.length - g.pos);
    part = g.buf.subarray(g.pos, g.pos + n);
    g.pos += n;
    if (n === want) return { r: n, out: part };
  }
  if (g.eofT && performance.now() - g.eofT < FRESH_MS) return { r: part ? part.length : 0, out: part }; // OPEN-READ: the stub read to the end
  return readAhead(run, lfd, g, want, part);
}

/** Reads past the read-ahead. */
function readPlain(run, lfd, want) {
  dropAhead(run, lfd);
  const q = sys(run, NR.read, [lfd, run.base, want], null, want);
  // STDIN-EOF: "prog < file" read less than asked from a regular file = its end; the read that only finds 0 is answered by
  // readNext() for FRESH_MS (any other call on fd 0, a seek or a dup2 onto it, forgets it)
  if (lfd === 0) {
    const k = run.kinds.get(0);
    run.stdinEnd = run.trimOn && q.r >= 0 && q.r < want && k && k.reg ? performance.now() : 0;
  }
  return q;
}

/** Fills the read-ahead g and answers a read of `want` bytes, of which `part` (or null) was still there. */
function readAhead(run, lfd, g, want, part) {
  const { r, out } = sys(run, NR.read, [lfd, run.base, run.size], null, run.size);
  if (r < 0) return part ? { r: part.length, out: part } : { r, out };
  g.buf = r > 0 ? out.subarray(0, r) : null; // `out` may be longer than r
  g.pos = Math.min(part ? want - part.length : want, r);
  const more = g.pos ? out.subarray(0, g.pos) : null;
  if (!part) return { r: g.pos, out: more };
  const all = new Uint8Array(part.length + g.pos);
  all.set(part);
  if (more) all.set(more, part.length);
  return { r: all.length, out: all };
}

// ---- Closes that wait ----

// CLOSE-LAZY: closing a file opened read-only (a regular file or a folder) changes nothing anyone else can see, so those
// closes wait and go LAZY_MAX at a time in one stub call (nr 1004; exit_group closes the rest). The fd is gone for the program
// at once (its caches dropped; no lseek back of read-ahead bytes). A stub without 1004 answers ENOSYS once: plain closes.
// Not for 0-2, a dup'd fd (noAhead), a pipe/tty/socket/device. INK_NOLAZYCLOSE=1 = the test's "before".
export function flushCloses(run) {
  if (!run.closing.length) return;
  const n = run.closing.length,
    b = new Uint8Array(4 * n),
    v = new DataView(b.buffer);
  for (let i = 0; i < n; i++) v.setInt32(4 * i, run.closing[i], true);
  run.closing.length = 0;
  if (run.callStub(NR.closeMany, [n], b).r === NO_CALL) {
    run.lazyOn = false;
    for (let i = 0; i < n; i++) run.callStub(NR.close, [v.getInt32(4 * i, true)]);
  }
}
/** Lets lfd wait to be closed with others. */
export function closeLater(run, lfd) {
  run.closing.push(lfd);
  if (run.closing.length >= LAZY_MAX) flushCloses(run);
}
/** Drops what is known of lfd, as it is closed. */
export function forgetLinuxFd(run, lfd) {
  run.home.delete(lfd);
  run.kinds.delete(lfd);
  run.ahead.delete(lfd);
  run.openFlags.delete(lfd);
  run.stats.delete(lfd);
  run.listed.delete(lfd);
  run.readOnly.delete(lfd);
}

// ---- Copies of a descriptor ----

// DUP-HERE: a copy (dup, dup2) shares everything with its source under Linux: the open file, its place, its flags. So here it is
// only a second number in run.fds for the same Linux fd, and no Linux call. A shell copies, moves and gives back its 0-2 around every
// redirect of a builtin (": < file" was 8 calls in dash). The Linux fd closes with its last number.
// Linux 0-2 stay open while a number names them; when the last one goes, the file that this number holds now moves there (a real dup2),
// so that Linux 0-2 are never free for the next file. A child gets the files on its 0-2 from spawn (wasi-spawn.js).
// INK_NODUPHERE=1 = the test's "before".

export function users(run, lfd) {
  let c = 0;
  for (const x of run.fds.values()) if (x === lfd) c++;
  return c;
}
/** Puts the file of number i (0-2) on the Linux fd i, which no number names any more. */
function bringHome(run, i) {
  const from = run.fds.get(i);
  if (sys(run, NR.dup2, [from, i]).r < 0) return;
  run.fds.set(i, i);
  letGo(run, from);
}
/** Closes lfd when no number names it any more; the Linux result. */
export function letGo(run, lfd) {
  if (users(run, lfd)) return 0;
  if (lfd <= 2 && run.fds.has(lfd)) {
    bringHome(run, lfd);
    return 0;
  }
  if (run.lazyOn && run.readOnly.has(lfd) && !run.noAhead.has(lfd)) {
    forgetLinuxFd(run, lfd);
    closeLater(run, lfd);
    return 0;
  }
  return sys(run, NR.close, [lfd]).r;
}
/** Makes Linux 0-2 what the program's 0-2 are, for a path that names them (/dev/stdout, /proc/self/fd/1). */
function settle(run) {
  for (let i = 0; i < 3; i++) {
    const now = run.fds.get(i);
    if (now == null || now === i || run.preopens.has(i)) continue;
    if (users(run, i)) {
      const { r } = sys(run, NR.fcntl, [i, 1030, 0]); // F_DUPFD_CLOEXEC
      if (r < 0) continue;
      for (const [fd, l] of run.fds) if (l === i) run.fds.set(fd, r);
    }
    bringHome(run, i);
  }
}
const OWN_FD = /^\.?\/?(dev\/(std(in|out|err)|fd\/)|proc\/(self|thread-self|\d+)\/fd)/;
/** Before a call on `path`. */
export function settleFor(run, path) {
  if (!run.dupOn || !OWN_FD.test(path)) return;
  settle(run);
}

// ---- The Linux call ----

// calls that change no stat (close: only that fd's entries go; openat: only when it opens to write); 4 stat, 6 lstat, 21 access,
// 269 faccessat and 332 statx are not made here today
const SAFE = new Set([
  0, 3, 4, 5, 6, 7, 8, 16, 17, 21, 35, 72, 79, 95, 107, 108, 217, 257, 262, 1000, 1002, 1003, 267, 269, 332,
]);
export function clearStats(run) {
  if (run.stats.size) run.stats.clear();
}
/** STAT-MANY-FIX: drops the fetched stats that call `nr` may change. */
function updateStats(run, nr, a, to) {
  if (run.stats.size && !SAFE.has(nr)) {
    if ((nr === NR.write || nr === NR.pwrite || nr === NR.writev || nr === NR.sendto) && a && to === undefined) {
      if (kind(run, a[0]).reg) clearStats(run);
    } else clearStats(run);
  } else if (nr === NR.close && a && to === undefined) {
    run.stats.delete(a[0]);
    run.listed.delete(a[0]);
  } else if (nr === NR.openat && run.stats.size && a && a[2] & 0x243) clearStats(run);
}

/** Drops what is known of the descriptors that call `nr` closes, replaces, shares or moves. */
function updateDescriptors(run, nr, a) {
  const f = a[0];
  if (nr === NR.close) {
    run.home.delete(f);
    dropAhead(run, f);
    run.noAhead.delete(f);
    run.kinds.delete(f);
    run.openFlags.delete(f);
    run.readOnly.delete(f);
  } else if (nr === NR.write || nr === NR.pwrite || nr === NR.writev || nr === NR.ftruncate || nr === NR.lseek) {
    dropAhead(run, f);
  } else if (nr === NR.fcntl && a[1] === 4) {
    // F_SETFL: O_NONBLOCK may have changed
    run.kinds.delete(f);
    run.openFlags.delete(f);
  } else if (nr === NR.dup || nr === NR.dup2 || nr === NR.dup3 || (nr === NR.fcntl && (a[1] === 0 || a[1] === 1030))) {
    dropAhead(run, f);
    run.noAhead.add(f);
    if (nr === NR.dup || nr === NR.fcntl) return;
    const onto = a[1];
    if (onto <= 2) run.home.add(onto);
    dropAhead(run, onto);
    run.kinds.delete(onto);
    run.openFlags.delete(onto);
    run.readOnly.delete(onto);
    run.pipeEnds.delete(onto);
    // CLOSE-LAZY: dup2 onto a number still waiting to close (dash: close 1, dup2 file to 1) closes the old file itself
    const waiting = run.closing.indexOf(onto);
    if (waiting >= 0) run.closing.splice(waiting, 1);
  }
}

// LOST-MODES: a new umask reaches Linux only before a call that uses it: one that may make a file or folder, or start a process.
// (unzip sets 077 and back around every open: two calls per file that nothing would see.)
const makes = (nr, a) =>
  (nr === NR.openat && (a[2] & 0x40) !== 0) || nr === NR.mkdirat || nr === NR.spawn || nr === NR.fork;

/** One Linux call of the program's process, or of a child `to` that it forked: { r: result, out: bytes that came back }.
 *  a: the arguments, d: bytes put at run.base first, o: how many bytes to bring back. */
export function sys(run, nr, a, d, o, to) {
  updateStats(run, nr, a, to);
  if (run.wlen) flushWrites(run);
  if (run.stdinEnd && a && (a[0] === 0 || ((nr === NR.dup2 || nr === NR.dup3) && a[1] === 0)) && nr !== NR.read)
    run.stdinEnd = 0;
  if (to === undefined && a) updateDescriptors(run, nr, a);
  if (nr !== NR.fstatat) run.missing = null;
  if (run.mask !== run.linuxMask && to === undefined && makes(nr, a)) {
    run.linuxMask = run.mask;
    run.callStub(NR.umask, [run.mask]);
  }
  // CALL-LESS: the page gets this close at once and in order, so the other end sees it as soon as before
  if (nr === NR.close && to === undefined && run.pipeEnds.delete(a[0]) && run.sendClose) {
    run.sendClose(a[0]);
    return { r: 0, out: null };
  }
  return run.callStub(nr, a, d, o, to);
}
