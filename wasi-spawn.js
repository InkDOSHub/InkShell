// What: starts and ends other programs for a WebAssembly program (/dev/inksoc).
// Never: let a child inherit a file that the program already closed.
// Processes for WebAssembly programs (wasi.js): WASI has none, so "/dev/inksoc" is the host channel (item 78). A program opens it,
// writes one JSON line per request and reads one JSON line back. Who uses it: see "Processes" at the top of wasi.js.
//
// Requests:
//   {"op":"spawn","argv":[...],"path":"/bin/x","cwd":"/x","env":["K=V"...],"stdin"|"stdout"|"stderr":"inherit"|"pipe"|"null"|FD|"stdout"}
//     -> {"pid":N,"stdin":FD,...} (pipe ends: use FD, or open "/dev/inksoc/fd/FD" once to get it through a wasi-vfs)
//   {"op":"wait","pid":N,"nohang":true} -> {"pid":N or 0,"status":wait status}
//   {"op":"kill","pid":N,"sig":15} -> {"r":0}
//   {"op":"pid"} -> {"pid":N} (this program's guest process)
//   {"op":"seekfd"} -> {"fd":FD} (the one of the last seek, told once)
//   {"op":"dup","fd":N,"min":M} / {"op":"dup2","from":A,"to":B} -> {"fd":N}
//   {"op":"pipe"} -> {"r":FD,"w":FD}
//   {"op":"chmod","fd":FD,"path":"x","mode":493} -> {"r":0} (path = on the folder FD, as path_open; without it: the file FD)
//   {"op":"chown","fd":FD,"path":"x","uid":U,"gid":G,"nofollow":true} -> {"r":0}
//   {"op":"ids"} -> {"uid":U,"gid":G} / {"op":"umask","mask":18} -> {"mask":the one before} (without "mask": only told)
//   errors: {"error":WASI errno,"msg":"..."}
// A new request goes in REQUESTS below.
import {
  NO_CALL,
  NR,
  cstr,
  dropAhead,
  encoder,
  errno,
  flushCloses,
  holdsFolder,
  knowPipe,
  letGo,
  linuxFd,
  newFd,
  sys,
  textAt,
} from './wasi-linux.js?v=6';
import { setMode, setOwner } from './wasi-paths.js?v=6';

const failed = (r, msg) => ({ error: errno(r), msg });
const O_CLOEXEC = 0x80000;

// ---- spawn ----

/** The folder a child starts in when the request names none ("" = the one this program was started in). dash, bash and make name
 *  none after "cd /" (SH-CWD): then wasi-libc's folder, in the program's memory, is "/". */
function folderOf(run, q) {
  if (q.cwd) return String(q.cwd);
  if (!run.folderGiven) return '';
  const v = new DataView(run.mem.buffer),
    at = v.getUint32(run.slot.ptr, true);
  return at + 1 < v.byteLength && v.getUint16(at, true) === 0x2f ? '/' : '';
}
/** This program's own start folder could not be entered again (SH-CWD: another user's /root after su): the child inherits it, as
 *  under Linux. */
const mayInherit = (run, cwd, r) => cwd !== '' && cwd === run.startCwd && (r === -2 || r === -13);

/** Where the program file of `argv` may be, in the order to try. */
function programPaths(run, q, argv, env) {
  if (q.path) return [String(q.path)]; // "path": the program file (Popen's executable), argv[0] stays
  if (argv[0].includes('/')) return [argv[0]];
  // SUB-SELF: a dash sub-shell (ink_forkshell asks for "dash" with INK_DASH_STATE) runs the very file of this dash, not
  // the first "dash" on PATH: an older catalog dash in /usr/local/bin lacked the direct $(...) paths, and no PATH search
  const subShell = argv[0] === 'dash' && env.some((e) => e.startsWith('INK_DASH_STATE='));
  if (subShell && run.self && run.self[0] === '/' && !run.envs.includes('INK_NOSUBSELF=1')) return [run.self];
  const path =
    env.find((e) => e.startsWith('PATH=')) || 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
  return path
    .slice(5)
    .split(':')
    .map((d) => (d || '.') + '/' + argv[0]);
}

const closeAll = (run, list) => {
  for (const f of list) sys(run, NR.close, [f]);
};
const closePipes = (run, { mine }) =>
  closeAll(
    run,
    mine.map(([, f]) => f),
  );
/** Closes what the child's stdio opened, when there will be no child. */
const undo = (run, io) => closeAll(run, [...io.shut, ...io.mine.map(([, f]) => f)]);

function makePipe(run) {
  const { r, out } = sys(run, NR.pipe2, [run.base, O_CLOEXEC], null, 8);
  if (r < 0) return { r };
  const v = new DataView(out.buffer, out.byteOffset);
  const reads = v.getInt32(0, true),
    writes = v.getInt32(4, true);
  knowPipe(run, reads, writes);
  return { r, reads, writes };
}

/** Makes descriptor i of the child what the request says; an error answer, or undefined. */
function childDescriptor(run, io, i, name, what) {
  const give = (fd) => {
    io.theirs[i] = fd;
    io.shut.push(fd);
  };
  if (what === 'pipe') {
    const { r, reads, writes } = makePipe(run);
    if (r < 0) return failed(r, 'pipe');
    give(i === 0 ? reads : writes);
    io.mine.push([name, i === 0 ? writes : reads]);
  } else if (what === 'null') {
    const { r } = sys(run, NR.openat, [-100, run.base, (i ? 1 : 0) | O_CLOEXEC, 0], cstr('/dev/null'));
    if (r < 0) return failed(r, '/dev/null');
    give(r);
  } else if (what === 'stdout' && i === 2) io.theirs[2] = io.theirs[1];
  else if (typeof what === 'number') {
    const l = linuxFd(run, what);
    if (l == null) return { error: 8, msg: name + ': bad descriptor' };
    io.theirs[i] = l;
  }
  return undefined;
}

/** The first file of `paths` that is there is a WebAssembly program (asked for spawn 1 only). */
function isWebAssembly(run, { paths, cwd }) {
  for (const path of paths) {
    const file = cwd && path[0] !== '/' ? cwd + '/' + path : path,
      { r: o } = sys(run, NR.openat, [-100, run.base, O_CLOEXEC, 0], cstr(file));
    if (o < 0) continue;
    const { r, out } = sys(run, NR.read, [o, run.base, 4], null, 4);
    sys(run, NR.close, [o]);
    return r === 4 && out[0] === 0 && out[1] === 0x61 && out[2] === 0x73 && out[3] === 0x6d;
  }
  return false;
}

/** The answer for a child that runs: its number and the program's ends of its pipes. */
function started(run, pid, { mine }) {
  const answer = { pid };
  for (const [name, l] of mine) {
    const nfd = newFd(run);
    run.fds.set(nfd, l);
    run.adopt.add(nfd);
    answer[name] = nfd;
  }
  return answer;
}

/** SPAWN-FAST: the whole spawn (fork, dup2, chdir, execve over the PATH list) as one call of the stub. null: it cannot (then
 *  spawnInSteps is used; INK_NOFASTSPAWN=1 = the test's "before"). */
function spawnInOneCall(run, job, io) {
  if (!run.fastSpawn) return null;
  const { cwd, paths, argv, env } = job,
    strs = [cwd, ...paths, ...argv, ...env].map(cstr),
    len = strs.reduce((t, b) => t + b.length, 12);
  if (len > run.size) return null;
  const b = new Uint8Array(len),
    bv = new DataView(b.buffer);
  for (let i = 0; i < 3; i++) bv.setInt32(4 * i, io.theirs[i] === i ? -1 : io.theirs[i], true);
  let o = 12;
  for (const x of strs) {
    b.set(x, o);
    o += x.length;
  }
  const { r } = sys(run, NR.spawn, [paths.length, argv.length, env.length], b);
  if (r === NO_CALL) {
    run.fastSpawn = false;
    return null;
  }
  if (mayInherit(run, cwd, r)) return spawnInOneCall(run, { ...job, cwd: '' }, io);
  closeAll(run, io.shut);
  if (r >= 0) return started(run, r, io);
  closePipes(run, io);
  return failed(r, argv[0] + ': ' + (r === -2 ? 'not found' : 'cannot run'));
}

/** The data of execve(path, argv, env): two lists of pointers, then the strings, all in the child's buffer. null: too long. */
function execData(run, path, argv, env) {
  const strs = [path, ...argv, ...env].map(cstr),
    envAt = (argv.length + 1) * 8,
    stringsAt = envAt + (env.length + 1) * 8,
    len = strs.reduce((t, b) => t + b.length, stringsAt);
  if (len > run.size) return null;
  const b = new Uint8Array(len),
    bv = new DataView(b.buffer);
  let o = stringsAt;
  const at = strs.map((x) => {
    b.set(x, o);
    const v = o;
    o += x.length;
    return v;
  });
  argv.forEach((_, j) => bv.setBigUint64(8 * j, BigInt(run.base + at[1 + j]), true));
  env.forEach((_, j) => bv.setBigUint64(envAt + 8 * j, BigInt(run.base + at[1 + argv.length + j]), true));
  return { b, args: [run.base + at[0], run.base, run.base + envAt] };
}

/** Prepares the forked child `kid` and makes it run the program; 0, or the Linux error. */
function driveChild(run, kid, { cwd, paths, argv, env }, { theirs }) {
  const child = (nr, a, d) => sys(run, nr, a, d, 0, kid);
  for (let i = 0; i < 3; i++) {
    if (theirs[i] === i) continue;
    const { r } = child(NR.dup2, [theirs[i], i]);
    if (r < 0) return r;
  }
  if (cwd) {
    const { r } = child(NR.chdir, [run.base], cstr(cwd));
    if (r < 0 && !mayInherit(run, cwd, r)) return r;
  }
  let err = -2;
  for (const path of paths) {
    const data = execData(run, path, argv, env);
    if (!data) return -7;
    const { r } = child(NR.execve, data.args, data.b);
    if (r === 0 || r === -3) return 0; // -3: ended at once (killed): wait tells
    if (err === -2 || r !== -2) err = r;
    if (r !== -2 && r !== -13 && r !== -20) break;
  }
  return err;
}

/** DUP-HERE: the child's 0-2 are set in turn, so one that an earlier turn replaces (3>&1 1>&2 2>&3) is copied first; the child
 *  goes on where this program has read to, and moves the place of the files that it shares. */
function shareWithChild(run, io) {
  const { theirs } = io;
  for (let i = 0; i < 3; i++) {
    const l = theirs[i];
    dropAhead(run, l);
    run.noAhead.add(l);
    if (l >= i || theirs[l] === l) continue;
    const { r } = sys(run, NR.fcntl, [l, 1030, 0]); // F_DUPFD_CLOEXEC
    if (r < 0) continue;
    theirs[i] = r;
    io.shut.push(r);
  }
}

function spawnInSteps(run, job, io) {
  const { r: kid } = sys(run, NR.fork);
  if (kid < 0) {
    undo(run, io);
    return failed(kid, 'fork');
  }
  const err = driveChild(run, kid, job, io);
  closeAll(run, io.shut);
  if (!err) return started(run, kid, io);
  sys(run, NR.exitGroup, [127], undefined, 0, kid);
  sys(run, NR.wait4, [kid, 0, 0, 0]);
  closePipes(run, io);
  return failed(err, job.argv[0] + ': ' + (err === -2 ? 'not found' : 'cannot run'));
}

/** Starts argv as a child process (item 78): the stub forks; this host drives the child (dup2, chdir,
 *  execve through PATH). A .wasm runs as WebAssembly in its own Worker, anything else as x86 Linux. */
function spawnCall(run, q) {
  if (!run.spawn) return { error: 52, msg: 'this engine cannot start processes from WebAssembly' };
  flushCloses(run); // CLOSE-LAZY: a child must not inherit fds the program already closed
  run.stdinEnd = 0; // STDIN-EOF: a child shares fd 0's offset (it may seek back)
  const argv = Array.isArray(q.argv) ? q.argv.map(String) : [];
  if (!argv.length || !argv[0]) return { error: 28, msg: 'argv is empty' };
  const env = Array.isArray(q.env) ? q.env.map(String) : run.envs,
    job = { argv, env, cwd: folderOf(run, q), paths: programPaths(run, q, argv, env) };
  // theirs: the Linux fds of the child's 0-2; shut: the ones to close here once it runs; mine: [name, fd] of this program's pipe ends
  const io = { theirs: [0, 1, 2].map((i) => linuxFd(run, i) ?? i), shut: [], mine: [] };
  for (const [i, name] of ['stdin', 'stdout', 'stderr'].entries()) {
    const error = childDescriptor(run, io, i, name, q[name] ?? 'inherit');
    if (error) {
      undo(run, io);
      return error;
    }
  }
  // inline (spawn 1): a WebAssembly child cannot run while this program waits in the same thread
  if (run.spawn === 1 && isWebAssembly(run, job)) {
    undo(run, io);
    const msg = argv[0] + ': a WebAssembly program cannot start another one here (no service worker)';
    return { error: 52, msg };
  }
  if (run.dupOn) shareWithChild(run, io);
  return spawnInOneCall(run, job, io) || spawnInSteps(run, job, io);
}

/** ashell_system(cmd, len): /bin/sh -c cmd, waits; 0 = it ran (a-Shell gives no status). */
export function ashellSystem(run, p, n) {
  const a = spawnCall(run, { argv: ['/bin/sh', '-c', textAt(run, p, n)], cwd: run.shellCwd });
  if (a.error) return a.error;
  while (sys(run, NR.wait4, [a.pid, run.base, 0, 0], null, 4).r === -4); // EINTR: again
  return 0;
}

// ---- The other requests ----

function wait(run, q) {
  const { r, out } = sys(run, NR.wait4, [q.pid | 0, run.base, q.nohang ? 1 : 0, 0], null, 4);
  if (r < 0) return failed(r, 'wait');
  return { pid: r, status: r ? new DataView(out.buffer, out.byteOffset).getInt32(0, true) : 0 };
}
function lastSeek(run) {
  const fd = run.seekFd;
  run.seekFd = -1;
  return fd < 0 || linuxFd(run, fd) == null ? { error: 8, msg: 'no host file' } : { fd };
}
function kill(run, q) {
  const { r } = sys(run, NR.kill, [q.pid | 0, q.sig == null ? 15 : q.sig | 0]);
  return r < 0 ? failed(r, 'kill') : { r: 0 };
}

// item SH-WASM2 (dash): descriptors that WASI has no call for. "dup" = a copy >= min; "dup2" = a copy at `to` (the guest
// number `to` itself when no other descriptor uses it, so 0/1/2 stay 0/1/2 for children; only for 0-2); "pipe" = both ends. Copies are
// close-on-exec in the guest: a child gets only what spawn puts on its 0/1/2.
/** The Linux fd of descriptor `a` when it can be copied: a preopen's folder is not the shell's file. */
const copyable = (run, a) => (holdsFolder(run, a) || run.channels.has(a) ? null : linuxFd(run, a));
const copy = (run, lfd) => sys(run, NR.fcntl, [lfd, 1030, 0]).r; // F_DUPFD_CLOEXEC

function dup(run, q) {
  const a = q.fd | 0,
    from = copyable(run, a);
  if (from == null) return { error: 8, msg: 'dup' };
  const r = run.dupOn ? from : copy(run, from); // DUP-HERE (wasi-linux.js)
  if (r < 0) return failed(r, 'dup');
  let n = Math.max(3, q.min | 0);
  while (run.fds.has(n) || run.channels.has(n)) n++;
  run.fds.set(n, r);
  if (n >= run.nextFd) run.nextFd = n + 1;
  if (run.tcp.has(a)) run.tcp.set(n, run.tcp.get(a));
  return { fd: n };
}

function dup2(run, q) {
  const a = q.from | 0,
    b = q.to | 0,
    from = copyable(run, a);
  if (from == null || b < 0 || run.channels.has(b)) return { error: 8, msg: 'dup2' };
  if (a === b) return { fd: b };
  run.dirs.delete(b);
  const old = holdsFolder(run, b) ? null : linuxFd(run, b); // on a preopen's number: a new descriptor, the folder stays for path calls
  if (run.dupOn && (from !== b || run.home.has(b))) {
    // DUP-HERE; not for a file of this program that Linux put on a free 0-2: it closes in a child
    run.fds.set(b, from);
    if (b >= run.nextFd) run.nextFd = b + 1;
    if (old != null && old !== from) letGo(run, old);
  } else if (old != null) {
    const { r } = sys(run, NR.dup2, [from, old]);
    if (r < 0) return failed(r, 'dup2');
  } else {
    // only 0-2 keep their number: other guest numbers may be the stub's own (its vsock)
    let g = b <= 2 && ![...run.fds.values()].includes(b) ? sys(run, NR.dup2, [from, b]).r : -1;
    if (g >= 0) g = b;
    else g = copy(run, from);
    if (g < 0) return failed(g, 'dup2');
    run.fds.set(b, g);
    if (b >= run.nextFd) run.nextFd = b + 1;
  }
  if (run.tcp.has(a)) run.tcp.set(b, run.tcp.get(a));
  else run.tcp.delete(b);
  return { fd: b };
}

function pipe(run) {
  const { r, reads, writes } = makePipe(run);
  if (r < 0) return failed(r, 'pipe');
  const rd = newFd(run);
  run.fds.set(rd, reads);
  const wr = newFd(run);
  run.fds.set(wr, writes);
  return { r: rd, w: wr };
}

// LOST-MODES: permissions and owner, which WASI has no calls for. ENOSYS (52) = an older stub: the program does without
const fileOf = (q) => ({ fd: q.fd | 0, path: q.path === undefined ? undefined : String(q.path) });
const changed = (r, name) => (r < 0 ? failed(r, name) : { r: 0 });
const chmod = (run, q) => changed(setMode(run, fileOf(q), q.mode | 0), 'chmod');
const chown = (run, q) => changed(setOwner(run, fileOf(q), q.uid | 0, q.gid | 0, q.nofollow === true), 'chown');
function ids(run) {
  const { r } = sys(run, NR.geteuid, [0]);
  return r < 0 ? failed(r, 'ids') : { uid: r, gid: sys(run, NR.getegid, [0]).r };
}
/** Answers the mask before; a new one reaches Linux when it matters (makes in wasi-linux.js). */
function umask(run, q) {
  if (run.mask < 0) {
    const { r } = sys(run, NR.umask, [q.mask === undefined ? 0o77 : q.mask & 0o777]);
    if (r < 0) return failed(r, 'umask');
    run.mask = r;
    run.linuxMask = q.mask === undefined ? 0o77 : q.mask & 0o777;
  }
  const before = run.mask;
  if (q.mask !== undefined) run.mask = q.mask & 0o777;
  return { mask: before };
}

const REQUESTS = new Map([
  ['spawn', spawnCall],
  ['wait', wait],
  ['seekfd', lastSeek], // PY-PROC
  ['pid', (run) => (run.pid ? { pid: run.pid } : { error: 52, msg: 'pid unknown' })], // BASH-WASM: $$ = the guest process of this program
  ['kill', kill],
  ['dup', dup],
  ['dup2', dup2],
  ['pipe', pipe],
  ['chmod', chmod],
  ['chown', chown],
  ['ids', ids],
  ['umask', umask],
]);

function answerRequest(run, line) {
  let q;
  try {
    q = JSON.parse(line);
  } catch {
    return { error: 28, msg: 'not JSON' };
  }
  const request = REQUESTS.get(q.op);
  return request ? request(run, q) : { error: 28, msg: 'unknown op ' + q.op };
}

// ---- The channel ----

/** The program writes to channel c: each whole line is a request, answered at once. */
export function channelWrite(run, c, bytes) {
  c.inb += c.dec.decode(bytes, { stream: true });
  for (let k; (k = c.inb.indexOf('\n')) >= 0; ) {
    const line = c.inb.slice(0, k);
    c.inb = c.inb.slice(k + 1);
    const a = encoder.encode(JSON.stringify(answerRequest(run, line)) + '\n'),
      o = new Uint8Array(c.out.length + a.length);
    o.set(c.out);
    o.set(a, c.out.length);
    c.out = o;
  }
}
/** The program reads its answers: up to `room` bytes of them. */
export function channelRead(c, room) {
  const part = c.out.subarray(0, room);
  c.out = c.out.slice(part.length);
  return part;
}
