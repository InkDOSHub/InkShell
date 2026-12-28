// What: X86-WINE-PROC step 2a, processes for the Wine layout in run-node only (X86_MEM=wine, off by default): fork,
// clone(CLONE_VM|CLONE_VFORK) / vfork as posix_spawn uses them, execve, wait4, kill and signals between processes,
// pipes shared between processes, dup/dup2/fcntl, and symbolic links in the in-memory file system.
// Next: run-node.mjs calls procInit for the first process; os/syscalls.mjs gives each call to m.procSys first; a child
// runs in os/proc2-worker.mjs (one Worker thread per process, each with its own 4 GB wasm memory and JIT).
// Design (docs/briefs/X86-MEM-DESIGN.md "Step 2a result"): one shared process table (a SharedArrayBuffer: pids,
// parents, exit status, pending signals, an event counter every waiter sleeps on with Atomics.wait); a pipe is its own
// SharedArrayBuffer ring. fork copies only the touched parts of the two areas (cpu/mem2.mjs clean/lazy lists). A vfork
// child runs in place on the parent's memory with its own fd table, as Linux's shared-memory vfork does, until it calls
// execve (a new Worker) or _exit. The page (x86-worker.js) never loads this file.
// MIT, clean room: written from the Linux man pages fork(2), clone(2), vfork(2), execve(2), wait4(2), kill(2),
// signal(7), pipe(7), dup(2), fcntl(2), symlink(2), readlink(2), lstat(2) and posix_spawn(3).

import { readSync, writeSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { elfInterp, loadElf } from '../cpu/elf.mjs?v=17';
import { resetCaches } from '../cpu/interp.mjs?v=17';
import { lin, makeMachine } from '../cpu/machine.mjs?v=3';
import { WINE } from '../cpu/mem2.mjs?v=1';
import { cstr, fileWrite, lookup, newNode, nodeStat, parentOk, resolvePath, writeStat } from './files.mjs?v=5';
import { fdSys } from './fdio.mjs?v=5';
import { chldInfo, deliver } from './signals.mjs?v=8';
import { sayErr } from './syscalls.mjs?v=17';
import { blockOn } from './threads.mjs?v=16';

const ENOENT = -2,
  ESRCH = -3,
  EINTR = -4,
  ENOEXEC = -8,
  EBADF = -9,
  ECHILD = -10,
  EAGAIN = -11,
  EACCES = -13,
  EEXIST = -17,
  ENOTDIR = -20,
  EINVAL = -22,
  ENOTTY = -25,
  ESPIPE = -29,
  EPIPE = -32,
  ENOSYS = -38,
  ELOOP = -40;
const O_NONBLOCK = 0o4000,
  O_CLOEXEC = 0o2000000;

// ---------------------------------------------------------------- the process table (shared by every process)
// Int32: [0] event counter (bumped and notified on every change a waiter may want), [1] next pid, then NSLOT slots.
const SLOT0 = 16,
  SLOT = 8,
  NSLOT = 1024;
const PID = 0,
  PPID = 1,
  STATE = 2,
  STATUS = 3,
  SIGLO = 4,
  SIGHI = 5,
  PGID = 6;
const FREE = 0,
  RUN = 1,
  ZOMBIE = 2,
  CLAIM = 3;
const at = (i) => SLOT0 + i * SLOT;
const bump = (T) => {
  Atomics.add(T, 0, 1);
  Atomics.notify(T, 0);
};
function findSlot(T, pid) {
  for (let i = 0; i < NSLOT; i++) {
    const s = Atomics.load(T, at(i) + STATE);
    if ((s === RUN || s === ZOMBIE) && T[at(i) + PID] === pid) return i;
  }
  return -1;
}
function newSlot(T, ppid, pgid) {
  for (let i = 0; i < NSLOT; i++) {
    const b = at(i);
    if (Atomics.compareExchange(T, b + STATE, FREE, CLAIM) !== FREE) continue;
    const pid = Atomics.add(T, 1, 1);
    T[b + PID] = pid;
    T[b + PPID] = ppid;
    T[b + STATUS] = 0;
    T[b + SIGLO] = 0;
    T[b + SIGHI] = 0;
    T[b + PGID] = pgid;
    Atomics.store(T, b + STATE, RUN);
    return [i, pid];
  }
  return null;
}
function raise(T, i, sig) {
  const b = at(i);
  if (sig <= 32) Atomics.or(T, b + SIGLO, 1 << (sig - 1));
  else Atomics.or(T, b + SIGHI, 1 << (sig - 33));
  bump(T);
}
const sigBit = (sig) => 1n << BigInt(sig - 1);

// ---------------------------------------------------------------- setup
/** The first process (run-node.mjs, X86_MEM=wine): pid 1000 (as getpid answered before), stdio as the host's fds. */
export function procInit(m) {
  const T = new Int32Array(new SharedArrayBuffer((SLOT0 + NSLOT * SLOT) * 4));
  T[1] = 1001;
  T[at(0) + PID] = 1000;
  T[at(0) + PPID] = 1;
  T[at(0) + PGID] = 1000;
  T[at(0) + STATE] = RUN;
  attach(m, { T, slot: 0, first: true }, 1000, 1000);
  for (const k of [0, 1, 2]) m.fds.set(k, { kind: 'host', hfd: k, flags: k ? 1 : 0, cloexec: false });
}
/** A child process's machine (os/proc2-worker.mjs): its calls come here first. */
export function attachChild(m) {
  m.procSys = procSys;
  m.sigmask = m.sigmask || 0n;
}
function attach(m, proc, pid, pgid) {
  m.proc = proc;
  m.pid = pid;
  m.pgid = pgid;
  m.sigmask = m.sigmask || 0n;
  m.procSys = procSys;
}
// the Worker that starts the other processes: made at the first fork/spawn; every process asks it (os/proc2-worker.mjs)
let superW = null;
function post(m, msg, transfer) {
  if (m.proc.port) return m.proc.port.postMessage(msg, transfer);
  if (!superW)
    superW = new Worker(new URL('./proc2-worker.mjs', import.meta.url), {
      workerData: { role: 'super', T: m.proc.T },
      execArgv: [],
    });
  superW.postMessage(msg, transfer);
}

// ---------------------------------------------------------------- signals
// what a signal does to this process now: 'handler', 'ignore' or 'kill'
function action(m, sig) {
  if (sig === 9) return 'kill';
  const h = m.sigact && m.sigact[sig] ? m.sigact[sig][0] : 0n;
  if (h === 1n) return 'ignore';
  if (h > 1n) return 'handler';
  return [17, 18, 19, 20, 21, 22, 23, 28].includes(sig) ? 'ignore' : 'kill'; // SIGCHLD, SIGCONT, stops, SIGURG, SIGWINCH
}
// the lowest pending signal not blocked by the mask, taken off the pending set; ignored ones are dropped on the way
function take(m) {
  const T = m.proc.T,
    b = at(m.proc.slot);
  for (;;) {
    const lo = Atomics.load(T, b + SIGLO) >>> 0,
      hi = Atomics.load(T, b + SIGHI) >>> 0;
    if (!lo && !hi) return 0;
    const pend = (BigInt(hi) << 32n) | BigInt(lo),
      ok = pend & ~(m.sigmask & ~(sigBit(9) | sigBit(19)));
    if (!ok) return 0;
    let sig = 1;
    while (!(ok & sigBit(sig))) sig++;
    if (sig <= 32) Atomics.and(T, b + SIGLO, ~(1 << (sig - 1)));
    else Atomics.and(T, b + SIGHI, ~(1 << (sig - 33)));
    if (action(m, sig) !== 'ignore') return sig;
  }
}
/**
 * Act on a pending signal at a syscall. how: 'entry' (the call has not run: a handler runs first and the call starts
 * again after it), 'intr' (a waiting call: EINTR after the handler, or a restart with SA_RESTART), 'eintr' (pause,
 * sigsuspend, nanosleep: EINTR even with SA_RESTART, as signal(7) lists them), or a number (the
 * call is done and returns it after the handler). undefined = nothing to do.
 */
function sigNow(m, nr, how) {
  const sig = take(m);
  if (!sig) return undefined;
  if (action(m, sig) === 'kill') return die(m, sig);
  const a = m.sigact[sig],
    restart = how === 'entry' || (how === 'intr' && (a[1] & 0x10000000n) !== 0n); // SA_RESTART
  if (restart) m.q[16] -= 2n; // back onto the syscall instruction (0f 05), rax = nr again after the handler
  const rax = restart ? nr : how === 'intr' || how === 'eintr' ? EINTR : how;
  const old = m.sigmask;
  if (!deliver(m, sig, sig === 17 ? chldOf(m) : { code: 0, pid: 0, status: 0 }, rax)) {
    if (restart) m.q[16] += 2n;
    return undefined; // no restorer: nothing can run it
  }
  (m.maskStack = m.maskStack || []).push(m.suspendOld ?? old);
  m.suspendOld = undefined;
  m.sigmask = old | a[3] | (a[1] & 0x40000000n ? 0n : sigBit(sig)); // sa_mask, and the signal itself unless SA_NODEFER
  return 'ok';
}
// SIGCHLD's siginfo: a child that has ended and is not reaped yet (CLD_EXITED / CLD_KILLED, its pid and status)
function chldOf(m) {
  const T = m.proc.T;
  for (let i = 0; i < NSLOT; i++) {
    const b = at(i);
    if (Atomics.load(T, b + STATE) === ZOMBIE && T[b + PPID] === m.pid) return chldInfo(T[b + PID], T[b + STATUS]);
  }
  return { code: 0, pid: 0, status: 0 };
}
function die(m, sig) {
  m.killedBy = sig;
  m.exited = 128 + sig;
  return 'exit';
}
/** run()'s watch (run-node, X86_MEM=wine): a pending signal that ends the process ends it between blocks too. */
export function procWatch(getM, inner) {
  let n = 0;
  return (rip) => {
    if (inner && inner(rip) === 'exit') return 'exit';
    if (++n & 127) return undefined;
    const m = getM(),
      T = m.proc.T,
      b = at(m.proc.slot);
    if (!Atomics.load(T, b + SIGLO) && !Atomics.load(T, b + SIGHI)) return undefined;
    for (let sig = 1; sig <= 64; sig++) {
      const word = sig <= 32 ? b + SIGLO : b + SIGHI,
        bit = 1 << ((sig - 1) & 31);
      if (!(Atomics.load(T, word) & bit) || (m.sigmask & sigBit(sig) && sig !== 9)) continue;
      if (action(m, sig) !== 'kill') continue; // handlers run at the next syscall
      Atomics.and(T, word, ~bit);
      return die(m, sig);
    }
    return undefined;
  };
}
// wait until try_(timedOut) gives a result; any change in any process wakes the waiter, a signal interrupts it
function block(m, nr, try_, until) {
  // more threads: os/threads.mjs parks this one and runs the others, polling try_ (a busy wait while all of them wait
  // on other processes: a limitation); signals are not looked at on this path
  if (m.threads && m.threads.all.length > 1)
    return blockOn(
      m,
      (out) => try_(out || (until !== undefined && performance.now() >= until)),
      0,
      (t) => sayErr(m, t),
    );
  const T = m.proc.T,
    how = nr === 34 || nr === 130 || nr === 35 || nr === 230 ? 'eintr' : 'intr';
  for (;;) {
    const ev = Atomics.load(T, 0),
      timedOut = until !== undefined && performance.now() >= until;
    const r = try_(timedOut);
    if (r !== undefined) return r;
    const s = sigNow(m, nr, how);
    if (s !== undefined) return s;
    Atomics.wait(T, 0, ev, until === undefined ? 1000 : Math.max(0, Math.min(1000, until - performance.now())));
  }
}

// ---------------------------------------------------------------- pipes between processes
// one SharedArrayBuffer per pipe: Int32 [0] lock, [1] bytes read, [2] bytes written (both wrap), [3] readers, [4] writers
const PCAP = 65536,
  PHEAD = 64;
function pipeEnd(sab, end, flags, cloexec) {
  const h = new Int32Array(sab, 0, 16),
    avail = () => (Atomics.load(h, 2) - Atomics.load(h, 1)) >>> 0;
  // kind 'pipe' with a live view in f.pipe, so os/fdio.mjs's epoll sees it as one of its pipes (ready, edge counter);
  // reads, writes and close never reach fdio: procSys answers them first (f.shared)
  const pipe = {
    get size() {
      return avail();
    },
    get readers() {
      return Atomics.load(h, 3);
    },
    get writers() {
      return Atomics.load(h, 4);
    },
    get gen() {
      return Atomics.load(h, 1) + Atomics.load(h, 2) + Atomics.load(h, 3) * 7 + Atomics.load(h, 4) * 13;
    },
  };
  return { kind: 'pipe', shared: true, sab, h, d: new Uint8Array(sab, PHEAD), pipe, end, flags, cloexec };
}
const lock = (h) => {
  while (Atomics.compareExchange(h, 0, 0, 1) !== 0);
};
const unlock = (h) => Atomics.store(h, 0, 0);
function ref(f, k) {
  if (f.shared) Atomics.add(f.h, f.end === 'r' ? 3 : 4, k);
  else if (f.kind === 'pipe') f.pipe[f.end === 'r' ? 'readers' : 'writers'] += k;
}
// guest buffers [address, length] -> linear [offset, length]
const linBufs = (bufs) => bufs.filter(([, n]) => n > 0).map(([a, n]) => (lin(a + BigInt(n - 1)), [lin(a), n]));
function pipeRead(m, f, bufs, nr) {
  const h = f.h,
    want = bufs.reduce((s, b) => s + b[1], 0);
  if (!want) return 0;
  return block(m, nr, () => {
    lock(h);
    const avail = (h[2] - h[1]) >>> 0;
    if (avail) {
      let n = 0;
      for (const [l, len] of linBufs(bufs)) {
        for (let k = 0; k < len && n < avail; ) {
          const pos = (h[1] + n) & (PCAP - 1),
            c = Math.min(len - k, avail - n, PCAP - pos);
          m.u8.set(f.d.subarray(pos, pos + c), l + k);
          k += c;
          n += c;
        }
        if (n === avail) break;
      }
      h[1] = (h[1] + n) | 0;
      unlock(h);
      bump(m.proc.T);
      return n;
    }
    unlock(h);
    if (!Atomics.load(h, 4)) return 0; // no writer left: end of file
    return f.flags & O_NONBLOCK ? EAGAIN : undefined;
  });
}
function pipeWrite(m, f, bufs, nr) {
  const h = f.h,
    src = linBufs(bufs).map(([l, n]) => m.u8.subarray(l, l + n)),
    total = src.reduce((s, b) => s + b.length, 0);
  let done = 0;
  const r = block(m, nr, () => {
    for (;;) {
      if (!Atomics.load(h, 3)) return done || EPIPE;
      lock(h);
      const room = PCAP - ((h[2] - h[1]) >>> 0),
        left = total - done;
      // up to PIPE_BUF (4096) bytes go in at once or not at all, as Linux keeps them whole
      if (!room || (left <= 4096 && room < left)) {
        unlock(h);
        if (f.flags & O_NONBLOCK) return done || EAGAIN;
        return undefined;
      }
      let k = Math.min(room, left),
        put = 0,
        skip = done;
      for (const b of src) {
        if (skip >= b.length) {
          skip -= b.length;
          continue;
        }
        const c = Math.min(b.length - skip, k - put);
        for (let o = 0; o < c; ) {
          const pos = (h[2] + put) & (PCAP - 1),
            n = Math.min(c - o, PCAP - pos);
          f.d.set(b.subarray(skip + o, skip + o + n), pos);
          o += n;
          put += n;
        }
        skip = 0;
        if (put === k) break;
      }
      h[2] = (h[2] + put) | 0;
      unlock(h);
      done += put;
      bump(m.proc.T);
      if (done === total) return done;
    }
  });
  if (r === EPIPE) {
    // no reader: SIGPIPE, which ends the writer unless it is ignored or handled
    raise(m.proc.T, m.proc.slot, 13);
    const s = sigNow(m, nr, EPIPE);
    return s === undefined ? EPIPE : s;
  }
  return r;
}

// ---------------------------------------------------------------- fds
const isProc = (f) => f && (f.shared || f.kind === 'host');
const cloexecOf = (f) => (f.cloexec !== undefined ? f.cloexec : !!(f.flags & O_CLOEXEC));
function lowestFd(m, min = 0) {
  let k = min;
  while (m.fds.has(k)) k++;
  return k;
}
function closeEntry(f) {
  ref(f, -1);
}
function closeFd(m, fd) {
  const f = m.fds.get(fd);
  if (!f) return;
  m.fds.delete(fd);
  closeEntry(f);
  for (const e of m.fds.values()) if (e.kind === 'ep' && e.ep.get(fd)?.f === f) e.ep.delete(fd); // as os/fdio.mjs
  if (f.kind === 'pipe') bump(m.proc.T);
}
// a new fd for the same open file (offsets of regular files are not shared yet: limitation)
function dupEntry(f, cloexec) {
  const g = { ...f, cloexec };
  ref(g, 1);
  return g;
}
function closeAll(m) {
  for (const fd of [...m.fds.keys()]) closeFd(m, fd);
}
// fds as plain data for another Worker. inc: the new process holds its own references (fork); otherwise the
// references move with it (a vfork child's table at execve)
function serFds(fds, inc) {
  const out = [];
  for (const [fd, f] of fds) {
    if (inc) ref(f, 1);
    const { h, d, pipe, ...rest } = f;
    out.push([fd, rest]);
  }
  return out;
}
export function deserFds(list) {
  const fds = new Map();
  for (const [fd, f] of list) fds.set(fd, f.shared ? pipeEnd(f.sab, f.end, f.flags, f.cloexec) : f);
  return fds;
}
// files the guest made or deleted (host files read on the way are read again by the child; links kept)
function serFiles(m) {
  const out = [];
  for (const [k, v] of m.files)
    if (v === null || v.written || v.link || (v.st && BigInt(v.st.ino || 0) >= 1n << 40n)) out.push([k, v]);
  return out;
}

// ---------------------------------------------------------------- symbolic links (in the in-memory file system)
// abs with every link made by the guest followed (final: the last part too); null = too many links (ELOOP)
function follow(m, abs, final) {
  let parts = abs.split('/').filter(Boolean),
    out = [],
    hops = 0;
  for (let i = 0; i < parts.length; i++) {
    const x = parts[i];
    if (x === '.') continue;
    if (x === '..') {
      out.pop();
      continue;
    }
    const p = '/' + [...out, x].join('/'),
      n = m.files.get(p);
    if (n && n.link && (final || i < parts.length - 1)) {
      if (++hops > 40) return null;
      const t = n.link.startsWith('/') ? n.link : '/' + out.join('/') + '/' + n.link;
      parts = [...t.split('/').filter(Boolean), ...parts.slice(i + 1)];
      out = [];
      i = -1;
      continue;
    }
    out.push(x);
  }
  return '/' + out.join('/');
}
const useLinks = (m) => {
  m.links = (abs) => follow(m, abs, true);
};
let linkIno = 3n << 40n;
function symlink(m, target, dirfd, path) {
  if (!target || !path) return ENOENT;
  const abs = follow(m, resolvePath(m, path, dirfd), false);
  if (abs === null) return ELOOP;
  const cur = m.files.get(abs);
  if (cur || (cur === undefined && m.host.lstat && m.host.lstat(abs))) return EEXIST;
  if (!parentOk(m, abs)) return ENOENT;
  const t = BigInt(Date.now()) * 1000000n;
  m.files.set(abs, {
    link: target,
    data: new Uint8Array(0),
    size: new TextEncoder().encode(target).length,
    st: { mode: 0o120777, ino: linkIno++, mtimeNs: t },
  });
  useLinks(m);
  return 0;
}

// ---------------------------------------------------------------- memory of a forked child
// touched parts of both areas: everything that is neither clean (never accessible) nor lazy (PROT_NONE, to be zeroed)
function touched(s) {
  const skip = [...s.clean, ...s.lazy].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)),
    out = [];
  for (const [lo, hi] of [
    [0x10000n, s.lEnd],
    [s.hBase, s.end],
  ]) {
    let p = lo;
    for (const [a, b] of skip) {
      if (b <= p || a >= hi) continue;
      if (a > p) out.push([p, a]);
      if (b > p) p = b;
    }
    if (p < hi) out.push([p, hi]);
  }
  return out;
}
// the non-zero pages of [l, l + n) as runs (the child's memory starts zeroed, so zero pages need no copy)
function nonZero(m, l, n, out) {
  const w = new BigUint64Array(m.memory.buffer);
  const end = l + n;
  let run0 = -1;
  for (let p = l; p < end; p += 4096) {
    let z = true;
    for (let i = p / 8, e = Math.min(p + 4096, end) / 8; i < e; i++)
      if (w[i]) {
        z = false;
        break;
      }
    if (!z && run0 < 0) run0 = p;
    if (z && run0 >= 0) {
      out.push({ at: run0, bytes: m.u8.slice(run0, p) });
      run0 = -1;
    }
  }
  if (run0 >= 0) out.push({ at: run0, bytes: m.u8.slice(run0, end) });
}
function snapshot(m) {
  const parts = [];
  for (const [a, b] of touched(m.mem2)) nonZero(m, lin(a), Number(b - a), parts);
  return {
    cpu: m.u8.slice(0, 65536),
    parts,
    lo: m.lo,
    brk: m.brk,
    brk0: m.brk0,
    mmapTop: m.mmapTop,
    maps: m.maps,
    clean: m.mem2.clean,
    lazy: m.mem2.lazy,
    sayBuf: m.sayBuf,
    tidAddr: m.tidAddr,
  };
}
/** The child's machine from a fork snapshot (os/proc2-worker.mjs). */
export function restoreSnap(m, s, child) {
  m.u8.set(s.cpu, 0);
  for (const p of s.parts) m.u8.set(p.bytes, p.at);
  Object.assign(m, { lo: s.lo, brk: s.brk, brk0: s.brk0, mmapTop: s.mmapTop, maps: s.maps, sayBuf: s.sayBuf });
  m.mem2.clean = s.clean;
  m.mem2.lazy = s.lazy;
  m.tidAddr = s.tidAddr;
  m.q[0] = 0n; // fork returns 0 in the child
  if (child.stack) m.q[4] = child.stack;
  if (child.flags & 0x80000) m.q[22] = child.tls; // CLONE_SETTLS
  if (child.flags & 0x1000000 && child.ctid) m.dv.setInt32(lin(child.ctid), m.pid, true); // CLONE_CHILD_SETTID
  if (child.flags & 0x200000) m.tidAddr = child.ctid; // CLONE_CHILD_CLEARTID
}
// the state every new process takes from its parent
function common(m, pid, slot) {
  return {
    pid,
    slot,
    pgid: m.pgid,
    cwd: m.cwd,
    umask: m.umask,
    exe: m.exe,
    sigact: m.sigact,
    sigmask: m.sigmask,
    files: serFiles(m),
  };
}

// ---------------------------------------------------------------- fork, vfork, execve
function fork(m, flags, A) {
  const T = m.proc.T,
    got = newSlot(T, m.pid, m.pgid);
  if (!got) return EAGAIN;
  const [slot, pid] = got;
  if (flags & 0x100000 && A[2]) m.dv.setInt32(lin(A[2]), pid, true); // CLONE_PARENT_SETTID, in both copies
  const t0 = performance.now(),
    snap = snapshot(m),
    init = { kind: 'fork', ...common(m, pid, slot), fds: serFds(m.fds, true), snap },
    bytes = snap.parts.reduce((s, p) => s + p.bytes.length, 0);
  init.child = { stack: A[1], tls: A[4], ctid: A[3], flags };
  m.forkStats = m.forkStats || { n: 0, bytes: 0, ms: 0 };
  m.forkStats.n++;
  m.forkStats.bytes += bytes;
  m.forkStats.ms += performance.now() - t0;
  post(m, { type: 'start', init }, [snap.cpu.buffer, ...snap.parts.map((p) => p.bytes.buffer)]);
  return pid;
}
const CPU_BYTES = 664; // q[0..31], xmm0..15, x87 state (cpu/consts.mjs, cpu/x87.mjs): what a vfork child may change
function vforkStart(m, flags, A) {
  if (m.vchild) return EAGAIN; // a vfork inside a vfork child: not offered
  const T = m.proc.T,
    got = newSlot(T, m.pid, m.pgid);
  if (!got) return EAGAIN;
  const [slot, pid] = got;
  m.vchild = {
    cpu: m.u8.slice(0, CPU_BYTES),
    fds: m.fds,
    cwd: m.cwd,
    sigact: m.sigact,
    sigmask: m.sigmask,
    maskStack: m.maskStack,
    sigSaved: m.sigSaved,
    pid: m.pid,
    slot: m.proc.slot,
    umask: m.umask,
    child: pid,
    childSlot: slot,
  };
  const fds = new Map();
  for (const [fd, f] of m.fds) fds.set(fd, dupEntry(f, cloexecOf(f)));
  m.fds = fds;
  m.sigact = m.sigact ? { ...m.sigact } : m.sigact;
  m.maskStack = [];
  m.sigSaved = [];
  m.pid = pid;
  m.proc.slot = slot;
  if (flags & 0x100000 && A[2]) m.dv.setInt32(lin(A[2]), pid, true); // CLONE_PARENT_SETTID
  if (A[1]) m.q[4] = A[1]; // the child's stack (posix_spawn gives one)
  m.vforks = (m.vforks || 0) + 1;
  return 0;
}
// back to the vfork parent, which gets the child's pid
function vforkEnd(m) {
  const v = m.vchild,
    jc = m.q[24];
  m.u8.set(v.cpu, 0);
  m.q[24] = jc; // the JIT's instruction count goes on
  Object.assign(m, {
    fds: v.fds,
    cwd: v.cwd,
    sigact: v.sigact,
    sigmask: v.sigmask,
    maskStack: v.maskStack,
    sigSaved: v.sigSaved,
    pid: v.pid,
    umask: v.umask,
    vchild: null,
  });
  m.proc.slot = v.slot;
  return v.child;
}
// the slot of an ended process: a zombie for its parent's wait4 (SIGCHLD to it), or free when it has no parent
function finish(T, slot, status) {
  const b = at(slot),
    me = T[b + PID];
  for (let i = 0; i < NSLOT; i++) {
    const c = at(i),
      s = Atomics.load(T, c + STATE);
    if ((s !== RUN && s !== ZOMBIE) || T[c + PPID] !== me || i === slot) continue;
    T[c + PPID] = 1; // orphans: init (no process here) is their parent and reaps them
    if (s === ZOMBIE) Atomics.compareExchange(T, c + STATE, ZOMBIE, FREE);
  }
  const pp = T[b + PPID],
    pi = pp > 1 ? findSlot(T, pp) : -1;
  if (pi < 0) Atomics.store(T, b + STATE, FREE);
  else {
    T[b + STATUS] = status;
    Atomics.store(T, b + STATE, ZOMBIE);
    raise(T, pi, 17);
  }
  bump(T);
}
const strs = (m, p) => {
  const o = [];
  for (let i = 0n; p; i++) {
    const e = m.dv.getBigUint64(lin(p + i * 8n), true);
    if (!e) break;
    o.push(cstr(m, e));
  }
  return o;
};
// what execve would run: the program's bytes and interpreter, argv as Linux builds it for a #! script; or -errno
function prepExec(m, path, argv, envp) {
  if (!path) return ENOENT;
  let file = path;
  for (let depth = 0; depth < 5; depth++) {
    const abs = resolvePath(m, file),
      n = lookup(m, abs);
    if (!n) return ENOENT;
    if (n.dir || n.dev || !(n.st.mode & 0o111)) return EACCES;
    const d = n.data.subarray(0, n.size);
    if (d[0] === 0x7f && d[1] === 0x45 && d[2] === 0x4c && d[3] === 0x46) {
      if (d[4] !== 2 || d[18] !== 62) return ENOEXEC; // not ELF64 x86-64
      let ip = null,
        ib = null;
      try {
        ip = elfInterp(d);
      } catch {
        return ENOEXEC;
      }
      if (ip) {
        const i = lookup(m, resolvePath(m, ip));
        if (!i || i.dir) return ENOENT;
        ib = i.data.slice(0, i.size);
      }
      return { path: abs, bytes: d.slice(), interp: ib, argv: argv.length ? argv : [path], envp };
    }
    if (d[0] === 0x23 && d[1] === 0x21) {
      // #!interpreter [one argument]
      let e = 2;
      while (e < d.length && e < 258 && d[e] !== 10) e++;
      const line = new TextDecoder().decode(d.subarray(2, e)).trim(),
        sp = line.search(/[ \t]/),
        ip = sp < 0 ? line : line.slice(0, sp),
        arg = sp < 0 ? '' : line.slice(sp).trim();
      if (!ip) return ENOEXEC;
      argv = [ip, ...(arg ? [arg] : []), file, ...argv.slice(1)];
      file = ip;
      continue;
    }
    return ENOEXEC;
  }
  return ELOOP;
}
function execve(m, A) {
  const path = cstr(m, A[0]),
    x = prepExec(m, path, strs(m, A[1]), strs(m, A[2]));
  if (typeof x === 'number') return x;
  if (m.vchild) {
    // the vfork child becomes the new program in its own Worker; the parent goes on with the child's pid
    for (const [fd, f] of [...m.fds]) if (cloexecOf(f)) closeFd(m, fd);
    const init = { kind: 'exec', ...common(m, m.pid, m.proc.slot), fds: serFds(m.fds, false), exec: x };
    init.sigact = execSigact(m.sigact);
    post(m, { type: 'start', init }, []);
    m.execs = (m.execs || 0) + 1;
    return vforkEnd(m);
  }
  m.execReq = x; // run() ends here; runProc makes the new machine (execInto)
  return 'exit';
}
// execve keeps ignored signals and resets handled ones (signal(7))
const execSigact = (sa) => {
  const o = {};
  for (const [k, v] of Object.entries(sa || {})) if (v[0] === 1n) o[k] = [1n, 0n, 0n, 0n];
  return o;
};
function execInto(m) {
  const x = m.execReq,
    n = makeMachine(m.host, WINE);
  for (const [fd, f] of [...m.fds]) if (cloexecOf(f)) closeFd(m, fd);
  Object.assign(n, {
    proc: m.proc,
    pid: m.pid,
    pgid: m.pgid,
    procSys,
    fds: m.fds,
    files: m.files,
    links: m.files && m.links ? (abs) => follow(n, abs, true) : undefined,
    cwd: m.cwd,
    umask: m.umask,
    sigact: execSigact(m.sigact),
    sigmask: m.sigmask,
    exe: x.path,
    syslog: m.syslog,
    out: m.out,
    err: m.err,
    stats: m.stats,
    forkStats: m.forkStats,
    vforks: m.vforks,
  });
  n.icount = m.icount;
  resetCaches();
  loadElf(n, x.bytes, x.argv, x.envp, x.interp);
  return n;
}
/** run() until the process ends, starting a new machine at each execve. Returns { m (the last machine), st, err }. */
export function runProc(m, run, opts, setM) {
  for (;;) {
    setM(m);
    let st = {},
      err = null;
    try {
      st = run(m, opts);
    } catch (e) {
      err = e;
    }
    if (!err && m.execReq) {
      const s = m.stats;
      m.stats = { ...(s || {}), execs: ((s && s.execs) || 0) + 1 };
      m = execInto(m);
      continue;
    }
    return { m, st, err };
  }
}
/** The process ended (exit, a signal or an x86jit error): close its fds and leave its status for the parent. */
export function procExit(m, err) {
  if (err && !m.killedBy) m.killedBy = 11; // an x86jit fault ends the process as SIGSEGV would
  const status = m.killedBy ? m.killedBy & 0x7f : ((m.exited ?? 0) & 0xff) << 8;
  closeAll(m);
  finish(m.proc.T, m.proc.slot, status);
  if (m.proc.first && superW) superW.postMessage({ type: 'done' });
  return status;
}

// ---------------------------------------------------------------- wait4, kill
function wait4(m, A, nr) {
  const T = m.proc.T,
    want = Number(BigInt.asIntN(32, A[0] & 0xffffffffn)),
    opt = Number(A[2] & 0xffffffffn);
  return block(m, nr, () => {
    let any = false;
    for (let i = 0; i < NSLOT; i++) {
      const b = at(i),
        s = Atomics.load(T, b + STATE);
      if ((s !== RUN && s !== ZOMBIE) || T[b + PPID] !== m.pid) continue;
      const pid = T[b + PID];
      if (want > 0 ? pid !== want : want === 0 ? T[b + PGID] !== m.pgid : want < -1 && T[b + PGID] !== -want) continue;
      any = true;
      if (s !== ZOMBIE) continue;
      const st = T[b + STATUS];
      if (Atomics.compareExchange(T, b + STATE, ZOMBIE, FREE) !== ZOMBIE) continue;
      bump(T);
      if (A[1]) m.dv.setInt32(lin(A[1]), st, true);
      if (A[3]) m.u8.fill(0, lin(A[3]), lin(A[3] + 143n) + 1); // struct rusage: not measured
      return pid;
    }
    if (!any) return ECHILD;
    return opt & 1 ? 0 : undefined; // WNOHANG
  });
}
function kill(m, A, nr) {
  const T = m.proc.T,
    pid = Number(BigInt.asIntN(32, A[0] & 0xffffffffn)),
    sig = Number(A[1] & 0xffffffffn);
  if (sig < 0 || sig > 64) return EINVAL;
  const hit = [];
  if (pid > 0) {
    const i = findSlot(T, pid);
    if (i < 0) return ESRCH;
    if (Atomics.load(T, at(i) + STATE) === RUN) hit.push(i);
    else if (!sig) return 0;
  } else {
    const g = pid === 0 ? m.pgid : -pid;
    for (let i = 0; i < NSLOT; i++) {
      const b = at(i);
      if (Atomics.load(T, b + STATE) !== RUN) continue;
      if (pid === -1 ? T[b + PID] !== m.pid : T[b + PGID] === g) hit.push(i);
    }
    if (!hit.length) return ESRCH;
  }
  if (!sig) return 0;
  for (const i of hit) raise(T, i, sig);
  if (hit.includes(m.proc.slot)) return sigNow(m, nr, 0) ?? 0; // to itself: before the call returns
  return 0;
}

// ---------------------------------------------------------------- the calls
const FD_CALLS = new Set([0, 1, 3, 5, 8, 16, 17, 18, 19, 20, 72, 74, 75, 77, 81, 217]);
function procSys(m, nr, A) {
  if (nr !== 15) {
    const s = sigNow(m, nr, 'entry');
    if (s !== undefined) return s;
  }
  const fd = Number(BigInt.asIntN(32, A[0] & 0xffffffffn));
  if (FD_CALLS.has(nr) || nr === 32 || nr === 33 || nr === 292) {
    const r = fdCall(m, nr, A, fd);
    if (r !== undefined) return r;
  }
  switch (nr) {
    case 56: {
      // clone: threads stay with os/threads.mjs; CLONE_VM|CLONE_VFORK runs in place; without CLONE_VM, a fork
      const f = Number(A[0] & 0xffffffffn);
      if (f & 0x10000) return undefined;
      if (f & 0x100) return (f & 0x4000) === 0x4000 ? vforkStart(m, f, A) : ENOSYS;
      return fork(m, f, A);
    }
    case 57:
      return fork(m, 0, [0n, 0n, 0n, 0n, 0n]);
    case 58:
      return vforkStart(m, 0x4100, [0n, 0n, 0n, 0n, 0n]);
    case 59:
      return execve(m, A);
    case 60:
    case 231:
      if (!m.vchild) return undefined;
      // the vfork child ends without execve: a zombie for the parent, which goes on
      {
        const slot = m.proc.slot;
        closeAll(m);
        const pid = vforkEnd(m);
        finish(m.proc.T, slot, Number(A[0] & 0xffn) << 8);
        return pid;
      }
    case 61:
      return wait4(m, A, nr);
    case 62:
      return kill(m, A, nr);
    case 200:
    case 234: {
      // tkill/tgkill to itself (raise, abort): the same path as kill, so an uncaught signal ends it as WIFSIGNALED
      const tid = nr === 200 ? A[0] : A[1],
        sig = Number((nr === 200 ? A[1] : A[2]) & 0xffffffffn);
      if (m.threads && tid !== BigInt(m.threads.cur.tid)) return undefined;
      if (sig < 0 || sig > 64) return EINVAL;
      if (!sig) return 0;
      raise(m.proc.T, m.proc.slot, sig);
      return sigNow(m, nr, 0) ?? 0;
    }
    case 39:
      return m.pid; // getpid
    case 110:
      return m.vchild ? m.vchild.pid : m.proc.T[at(m.proc.slot) + PPID]; // getppid
    case 186:
      return m.threads ? undefined : m.pid; // gettid
    case 218:
      if (m.threads) return undefined;
      m.tidAddr = A[0];
      return m.pid; // set_tid_address
    case 109: {
      // setpgid(pid, pgid): itself or a child
      const pid = Number(A[0]) || m.pid,
        g = Number(A[1]) || pid,
        i = pid === m.pid ? m.proc.slot : findSlot(m.proc.T, pid);
      if (i < 0) return ESRCH;
      m.proc.T[at(i) + PGID] = g;
      if (i === m.proc.slot) m.pgid = g;
      return 0;
    }
    case 111:
      return m.pgid; // getpgrp
    case 121:
    case 124: {
      // getpgid, getsid (the group stands for the session)
      const pid = Number(A[0]) || m.pid,
        i = pid === m.pid ? m.proc.slot : findSlot(m.proc.T, pid);
      return i < 0 ? ESRCH : m.proc.T[at(i) + PGID];
    }
    case 112:
      m.pgid = m.pid; // setsid
      m.proc.T[at(m.proc.slot) + PGID] = m.pid;
      return m.pid;
    default:
      return procSys2(m, nr, A, fd);
  }
}
// pipes, signal masks and waits, epoll waits
function procSys2(m, nr, A, fd) {
  switch (nr) {
    case 22:
    case 293: {
      // pipe, pipe2: a pipe other processes can share
      const flags = nr === 22 ? 0 : Number(A[1] & 0xffffffffn);
      if (flags & ~(O_NONBLOCK | O_CLOEXEC | 0o40000)) return EINVAL;
      const sab = new SharedArrayBuffer(PHEAD + PCAP),
        cx = (flags & O_CLOEXEC) !== 0,
        r = pipeEnd(sab, 'r', flags & O_NONBLOCK, cx),
        w = pipeEnd(sab, 'w', (flags & O_NONBLOCK) | 1, cx);
      r.h[3] = 1;
      r.h[4] = 1;
      const a = lowestFd(m);
      m.fds.set(a, r);
      const b = lowestFd(m);
      m.fds.set(b, w);
      m.dv.setInt32(lin(A[0]), a, true);
      m.dv.setInt32(lin(A[0] + 4n), b, true);
      return 0;
    }
    case 14: {
      // rt_sigprocmask(how, set, old): the mask decides which pending signals wait
      const old = m.sigmask;
      if (A[1]) {
        const v = m.dv.getBigUint64(lin(A[1]), true),
          how = Number(A[0]);
        if (how === 0) m.sigmask |= v;
        else if (how === 1) m.sigmask &= ~v;
        else if (how === 2) m.sigmask = v;
        else return EINVAL;
        m.sigmask &= ~(sigBit(9) | sigBit(19));
      }
      if (A[2]) m.dv.setBigUint64(lin(A[2]), old, true);
      return sigNow(m, nr, 0) ?? 0;
    }
    case 15:
      // rt_sigreturn: the mask from before the handler (os/signals.mjs puts the registers back)
      if (m.maskStack && m.maskStack.length) m.sigmask = m.maskStack.pop();
      return undefined;
    case 34: // pause
      return block(m, nr, () => undefined);
    case 130: {
      // rt_sigsuspend(mask): wait with this mask until a handler ran; the old mask comes back after it
      const old = m.sigmask;
      m.sigmask = m.dv.getBigUint64(lin(A[0]), true) & ~(sigBit(9) | sigBit(19));
      m.suspendOld = old;
      const r = block(m, nr, () => undefined);
      if (m.suspendOld !== undefined) {
        m.sigmask = old;
        m.suspendOld = undefined;
      }
      return r;
    }
    case 35:
    case 230: {
      // nanosleep, clock_nanosleep (one thread; with more, os/threads.mjs switches threads): a signal interrupts it
      if (m.threads && m.threads.all.length > 1) return undefined;
      const abs = nr === 230 && A[1] & 1n,
        req = nr === 35 ? A[0] : A[2],
        ms = Number(m.dv.getBigInt64(lin(req), true)) * 1000 + Number(m.dv.getBigInt64(lin(req + 8n), true)) / 1e6,
        until = abs ? performance.now() + (ms - Date.now()) : performance.now() + ms;
      return block(m, nr, (out) => (out ? 0 : undefined), until);
    }
    case 232:
    case 281: {
      // epoll_wait/epoll_pwait with one thread: os/fdio.mjs answers without waiting; the wait is here, so a pipe
      // written by another process wakes it (fdio's own wait would end a lone thread as a deadlock)
      if (m.threads && m.threads.all.length > 1) return undefined;
      const ms = Number(BigInt.asIntN(32, A[3] & 0xffffffffn)),
        now = [A[0], A[1], A[2], 0n, A[4], A[5]];
      if (ms === 0) return undefined;
      return block(
        m,
        nr,
        (out) => {
          const r = fdSys(m, nr, now, (t) => sayErr(m, t));
          return r !== 0 || out ? r : undefined;
        },
        ms < 0 ? undefined : performance.now() + ms,
      );
    }
    default:
      return fileSys(m, nr, A, fd);
  }
}
// symlinks and what has to know about them; mkdir with the caller as owner
function fileSys(m, nr, A, fd) {
  switch (nr) {
    case 88:
    case 266: // symlink(target, path), symlinkat(target, dirfd, path)
      return symlink(
        m,
        cstr(m, A[0]),
        nr === 88 ? -100 : Number(BigInt.asIntN(32, A[1] & 0xffffffffn)),
        cstr(m, nr === 88 ? A[1] : A[2]),
      );
    case 89:
    case 267: {
      // readlink(at): a link made by the guest; a path through one is read on the host where it leads
      if (!m.links) return undefined;
      const abs0 = resolvePath(m, cstr(m, nr === 89 ? A[0] : A[1]), nr === 89 ? -100 : fd),
        abs = follow(m, abs0, false);
      if (abs === null) return ELOOP;
      const n = m.files.get(abs);
      let r;
      if (n && n.link) r = n.link;
      else if (abs === abs0) return undefined;
      else if (m.files.has(abs)) return n ? EINVAL : ENOENT;
      else r = m.host.readlink(abs);
      if (typeof r === 'number') return r;
      const b = new TextEncoder().encode(r),
        k = Math.min(b.length, Number(nr === 89 ? A[2] : A[3]));
      m.u8.set(b.subarray(0, k), lin(nr === 89 ? A[1] : A[2]));
      return k;
    }
    case 6:
    case 262: {
      // lstat, newfstatat(AT_SYMLINK_NOFOLLOW): a link itself
      if (nr === 262 && !(A[3] & 0x100n)) return undefined;
      const p = cstr(m, nr === 6 ? A[0] : A[1]);
      if (!p) return undefined;
      const abs = follow(m, resolvePath(m, p, nr === 6 ? -100 : fd), false);
      if (abs === null) return ELOOP;
      const n = m.files.get(abs);
      let st = null;
      if (n && n.link) st = { ...n.st, size: n.size };
      else if (n === undefined && m.host.lstat) {
        const h = m.host.lstat(abs);
        if (h && (h.mode & 0o170000) === 0o120000) st = h;
      }
      if (!st) return undefined;
      writeStat(m, nr === 6 ? A[1] : A[2], st);
      return 0;
    }
    case 83:
    case 258: {
      // mkdir(at): as before, but the new directory belongs to the caller (uid/gid 1000, what getuid answers), as on
      // Linux; wineserver refuses a socket directory it does not own
      const abs = resolvePath(m, cstr(m, nr === 83 ? A[0] : A[1]), nr === 83 ? -100 : fd);
      if (lookup(m, abs) || (m.links && m.files.get(follow(m, abs, false))?.link)) return EEXIST;
      if (!parentOk(m, abs)) return ENOENT;
      const n = newNode(m, true, Number(nr === 83 ? A[1] : A[2]));
      n.st = { ...n.st, mode: n.st.mode & ~Number(m.umask), uid: 1000, gid: 1000 };
      m.files.set(abs, n);
      return 0;
    }
    case 87:
    case 263: {
      // unlink(at) of a link: the link goes, not what it points to
      if (!m.links || (nr === 263 && A[2] & 0x200n)) return undefined;
      const abs = follow(m, resolvePath(m, cstr(m, nr === 87 ? A[0] : A[1]), nr === 87 ? -100 : fd), false);
      const n = abs && m.files.get(abs);
      if (!n || !n.link) return undefined;
      m.files.set(abs, null);
      return 0;
    }
    default:
      return undefined;
  }
}
// calls on fds: the shared pipes and the host's stdio here; dup/fcntl for every kind; the rest goes on as before
function fdCall(m, nr, A, fd) {
  const f = m.fds.get(fd);
  if (nr === 32 || nr === 33 || nr === 292 || (nr === 72 && [0, 1, 2, 1030].includes(Number(A[1])))) {
    if (!f) return EBADF;
    if (nr === 72) {
      const cmd = Number(A[1]);
      if (cmd === 1) return cloexecOf(f) ? 1 : 0;
      if (cmd === 2) {
        f.cloexec = (Number(A[2]) & 1) !== 0;
        return 0;
      }
      const k = lowestFd(m, Number(A[2]));
      m.fds.set(k, dupEntry(f, cmd === 1030));
      return k;
    }
    if (nr === 32) {
      const k = lowestFd(m);
      m.fds.set(k, dupEntry(f, false));
      return k;
    }
    const to = Number(BigInt.asIntN(32, A[1] & 0xffffffffn)),
      fl = nr === 292 ? Number(A[2]) : 0;
    if (to < 0) return EBADF;
    if (to === fd) return nr === 292 ? EINVAL : to;
    if (fl & ~O_CLOEXEC) return EINVAL;
    const g = dupEntry(f, (fl & O_CLOEXEC) !== 0);
    closeFd(m, to);
    m.fds.set(to, g);
    return to;
  }
  if (!f) return fd >= 0 && fd <= 2 && [0, 1, 17, 18, 19, 20].includes(nr) ? EBADF : undefined;
  if (!isProc(f)) {
    if (fd > 2 || !f.node) return undefined;
    if (nr === 1 || nr === 20) return stdioToFile(m, f, nr, A);
    if (nr === 5) return (writeStat(m, A[1], nodeStat(f.node)), 0); // fstat: the file, not the old stdio answer
    return undefined;
  }
  const iov = (p, n) => {
    const v = [];
    for (let i = 0n; i < n; i++)
      v.push([m.dv.getBigUint64(lin(p + i * 16n), true), Number(m.dv.getBigUint64(lin(p + i * 16n + 8n), true))]);
    return v;
  };
  const rd = f.kind === 'host' ? f.hfd === 0 || !(f.flags & 3) : f.end === 'r';
  switch (nr) {
    case 0:
    case 19: {
      const bufs = nr === 0 ? [[A[1], Number(A[2])]] : iov(A[1], A[2]);
      if (!rd) return EBADF;
      if (f.shared) return pipeRead(m, f, bufs, nr);
      return hostRead(m, f, bufs, nr);
    }
    case 1:
    case 20: {
      const bufs = nr === 1 ? [[A[1], Number(A[2])]] : iov(A[1], A[2]);
      if (f.shared) return f.end === 'w' ? pipeWrite(m, f, bufs, nr) : EBADF;
      for (const [l, n] of linBufs(bufs)) hostWrite(f.hfd, m.u8.subarray(l, l + n));
      return bufs.reduce((s, b) => s + b[1], 0);
    }
    case 3:
      closeFd(m, fd);
      return 0;
    case 5:
      writeStat(m, A[1], f.shared ? { mode: 0o10600, ino: 1 } : { mode: 0o20666, rdev: 0x103 });
      return 0;
    case 72: {
      const cmd = Number(A[1]);
      if (cmd === 3) return f.flags;
      if (cmd === 4) {
        f.flags = (f.flags & ~O_NONBLOCK) | (Number(A[2]) & O_NONBLOCK);
        return 0;
      }
      return EINVAL;
    }
    case 8:
    case 17:
    case 18:
      return ESPIPE;
    case 16:
      return ENOTTY;
    case 74:
    case 75:
    case 77:
      return EINVAL;
    case 81:
      return ENOTDIR;
    case 217:
      return ENOTDIR;
    default:
      return undefined;
  }
}
// a write to fd 0-2 after dup2 put a file there (`cmd > /dev/null`, `exec 1>file`): the old path sent every write on
// fds 0-2 to the program's stdout or stderr
function stdioToFile(m, f, nr, A) {
  const bufs =
    nr === 1
      ? [[A[1], Number(A[2])]]
      : Array.from({ length: Number(A[2]) }, (_, i) => [
          m.dv.getBigUint64(lin(A[1] + BigInt(i) * 16n), true),
          Number(m.dv.getBigUint64(lin(A[1] + BigInt(i) * 16n + 8n), true)),
        ]);
  if (!(f.flags & 3) || f.node.dir) return EBADF;
  let n = 0;
  for (const [l, len] of linBufs(bufs)) {
    if (!f.node.dev) {
      const pos = f.flags & 0o2000 ? f.node.size : f.pos;
      fileWrite(f.node, pos, m.u8.slice(l, l + len));
      f.node.written = true;
      f.pos = pos + len;
    }
    n += len;
  }
  return n;
}
function hostWrite(hfd, b) {
  for (let o = 0; o < b.length; ) {
    try {
      o += writeSync(hfd, b, o, b.length - o);
    } catch (e) {
      if (e.code !== 'EAGAIN') return;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
    }
  }
}
function hostRead(m, f, bufs, nr) {
  const [[l, n] = [0, 0]] = linBufs(bufs);
  if (!n) return 0;
  return block(
    m,
    nr,
    () => {
      try {
        return readSync(f.hfd, m.u8, l, n, null);
      } catch (e) {
        if (e.code === 'EAGAIN') return undefined;
        return e.code === 'EBADF' ? EBADF : EINVAL;
      }
    },
    undefined,
  );
}
export { useLinks };
