// What: pipes, eventfds and epoll sets as fds in m.fds, for a program run without a host Linux (run-node).
// Next: os/syscalls.mjs calls fdSys first (when there is no m.remote); os/threads.mjs blockOn() parks a thread that waits.
// In the page (m.remote) the guest Linux owns the fds: pipe goes there, epoll/eventfd stay ENOSYS (docs/LIMITS.md).
// MIT, clean room: written from the Linux man pages pipe(2), pipe(7), eventfd(2), epoll(7), epoll_ctl(2), epoll_wait(2).

import { lin } from '../cpu/machine.mjs?v=5';
import { writeStat } from './files.mjs?v=7';
import { blockOn } from './threads.mjs?v=21';

const EBADF = -9,
  EAGAIN = -11,
  EEXIST = -17,
  EINVAL = -22,
  EPERM = -1,
  ENOENT = -2,
  ESPIPE = -29,
  EPIPE = -32;
const O_NONBLOCK = 0o4000,
  O_CLOEXEC = 0o2000000,
  O_DIRECT = 0o40000;
const IN = 0x1,
  OUT = 0x4,
  ERR = 0x8,
  HUP = 0x10,
  ET = 1 << 31,
  ONESHOT = 1 << 30;
const PIPE_CAP = 65536; // Linux's default pipe buffer
const EFD_MAX = 0xfffffffffffffffen;

// a free fd number (lowest, as Linux gives) for a new entry
function newFd(m, entry) {
  let k = 3;
  while (m.fds.has(k)) k++;
  m.fds.set(k, entry);
  return k;
}
const put32 = (m, a, v) => m.dv.setInt32(lin(a), v, true);
const nonblock = (f) => (f.flags & O_NONBLOCK) !== 0;
// a change on a pipe or eventfd: edge-triggered watchers see it as a new event
const touch = (o) => o.gen++;
// guest iovecs as [address, length] pairs
function iov(m, a, n) {
  const v = [];
  for (let i = 0n; i < n; i++)
    v.push([m.dv.getBigUint64(lin(a + i * 16n), true), Number(m.dv.getBigUint64(lin(a + i * 16n + 8n), true))]);
  return v;
}

// ---------------------------------------------------------------- pipe
// one byte queue shared by both ends; f.end is 'r' or 'w'. EOF when no write end is open, EPIPE when no read end
// is (no SIGPIPE: run-node has no signal delivery for it yet).
function makePipe(m, a, flags) {
  if (flags & ~(O_NONBLOCK | O_CLOEXEC | O_DIRECT)) return EINVAL;
  const p = { q: [], size: 0, readers: 1, writers: 1, gen: 0 };
  const fl = flags & O_NONBLOCK,
    cx = (flags & O_CLOEXEC) !== 0;
  const r = newFd(m, { kind: 'pipe', pipe: p, end: 'r', flags: fl, cloexec: cx }),
    w = newFd(m, { kind: 'pipe', pipe: p, end: 'w', flags: fl | 1, cloexec: cx });
  put32(m, a, r);
  put32(m, a + 4n, w);
  return 0;
}
// copy up to the room in the guest buffers out of the queue; undefined = would block
function pipeRead(m, f, bufs) {
  const p = f.pipe;
  if (!p.size) return p.writers ? (nonblock(f) ? EAGAIN : undefined) : 0;
  let n = 0;
  for (const [a, len] of bufs) {
    let off = 0;
    while (off < len && p.q.length) {
      const c = p.q[0],
        k = Math.min(len - off, c.length);
      m.u8.set(c.subarray(0, k), lin(a + BigInt(off)));
      off += k;
      if (k === c.length) p.q.shift();
      else p.q[0] = c.subarray(k);
    }
    n += off;
    if (!p.q.length) break;
  }
  p.size -= n;
  touch(p);
  return n;
}
// as much as fits in the buffer (a full pipe blocks, or EAGAIN when nonblocking)
function pipeWrite(m, f, bufs) {
  const p = f.pipe;
  if (!p.readers) return EPIPE;
  const room = PIPE_CAP - p.size;
  if (!room) return nonblock(f) ? EAGAIN : undefined;
  let n = 0;
  for (const [a, len] of bufs) {
    const k = Math.min(len, room - n);
    if (k > 0) {
      lin(a + BigInt(k - 1));
      p.q.push(m.u8.slice(lin(a), lin(a) + k));
    }
    n += k;
    if (n === room) break;
  }
  p.size += n;
  touch(p);
  return n;
}
function pipeReady(f) {
  const p = f.pipe;
  if (f.end === 'r') return (p.size ? IN : 0) | (p.writers ? 0 : HUP);
  return (p.size < PIPE_CAP ? OUT : 0) | (p.readers ? 0 : ERR);
}

// ---------------------------------------------------------------- eventfd
// an 8-byte counter: read takes it all (or 1 with EFD_SEMAPHORE), write adds; both block at its limits
function makeEventfd(m, init, flags) {
  if (flags & ~(O_NONBLOCK | O_CLOEXEC | 1)) return EINVAL;
  const e = { count: BigInt(init), sem: (flags & 1) !== 0, gen: 0 };
  return newFd(m, { kind: 'efd', efd: e, flags: (flags & O_NONBLOCK) | 2, cloexec: (flags & O_CLOEXEC) !== 0 });
}
function efdRead(m, f, a, len) {
  const e = f.efd;
  if (len < 8) return EINVAL;
  if (!e.count) return nonblock(f) ? EAGAIN : undefined;
  const v = e.sem ? 1n : e.count;
  e.count -= v;
  m.dv.setBigUint64(lin(a), v, true);
  touch(e);
  return 8;
}
function efdWrite(m, f, a, len) {
  const e = f.efd;
  if (len < 8) return EINVAL;
  const v = m.dv.getBigUint64(lin(a), true);
  if (v > EFD_MAX) return EINVAL;
  if (e.count + v > EFD_MAX) return nonblock(f) ? EAGAIN : undefined;
  e.count += v;
  touch(e);
  return 8;
}
const efdReady = (f) => (f.efd.count ? IN : 0) | (f.efd.count < EFD_MAX ? OUT : 0);

// ---------------------------------------------------------------- epoll
// f.ep: fd -> { f (the entry when added), events, data, gen (of the object at the last report, -1 = report), armed }.
// Level-triggered by default; EPOLLET reports again only after a change (gen); EPOLLONESHOT disarms after a report.
const EV = 12; // struct epoll_event is packed on x86-64: u32 events, u64 data
function ready(f) {
  if (f.kind === 'pipe') return pipeReady(f);
  if (f.kind === 'efd') return efdReady(f);
  if (f.kind === 'ep') return collect(f, 1, false).length ? IN : 0;
  return 0;
}
const obj = (f) => f.pipe || f.efd || f.epset;
// the ready items, at most max; take = this is a real report (advance ET state, disarm ONESHOT)
function collect(f, max, take) {
  const out = [];
  for (const it of f.ep.values()) {
    if (out.length >= max) break;
    if (!it.armed) continue;
    const ev = ready(it.f) & (it.events | ERR | HUP);
    if (!ev) continue;
    const o = obj(it.f);
    if (it.events & ET && it.gen === o.gen) continue;
    out.push([ev, it.data]);
    if (!take) continue;
    it.gen = o.gen;
    if (it.events & ONESHOT) it.armed = false;
  }
  return out;
}
function epCtl(m, epfd, op, fd, a) {
  const f = m.fds.get(epfd),
    t = m.fds.get(fd);
  if (!f) return EBADF;
  if (!t) return fd >= 0 && fd <= 2 ? EPERM : EBADF; // stdio is not in m.fds: not pollable here yet
  if (!t.kind) return EPERM; // a regular file: always ready, epoll refuses it
  if (f === t || f.kind !== 'ep') return EINVAL;
  const it = f.ep.get(fd);
  if (op === 2) {
    if (!it) return ENOENT;
    f.ep.delete(fd);
    return 0;
  }
  if (op !== 1 && op !== 3) return EINVAL;
  const events = m.dv.getUint32(lin(a), true),
    data = m.dv.getBigUint64(lin(a + 4n), true);
  if (op === 1 && it) return EEXIST;
  if (op === 3 && !it) return ENOENT;
  f.ep.set(fd, { f: t, events, data, gen: -1, armed: true });
  return 0;
}
// write the ready events; undefined = none yet (the caller blocks until the timeout)
function epWait(m, f, a, max, timedOut) {
  const got = collect(f, max, true);
  if (!got.length) return timedOut ? 0 : undefined;
  got.forEach(([ev, data], i) => {
    const l = lin(a + BigInt(i * EV));
    lin(a + BigInt(i * EV + EV - 1));
    m.dv.setUint32(l, ev, true);
    m.dv.setBigUint64(l + 4, data, true);
  });
  return got.length;
}
// a closed fd leaves every set (Linux drops it when the last reference goes; x86jit has no dup of these yet)
function forget(m, fd, f) {
  for (const e of m.fds.values()) if (e.kind === 'ep' && e.ep.get(fd)?.f === f) e.ep.delete(fd);
}

// close: the last reader or writer of a pipe ends it for the other side
function closeFd(m, fd, f) {
  m.fds.delete(fd);
  if (!f.kind) return 0;
  forget(m, fd, f);
  if (f.kind === 'pipe') {
    f.pipe[f.end === 'r' ? 'readers' : 'writers']--;
    touch(f.pipe);
  }
  return 0;
}
// a second fd on the same open file (offset and flags shared, as on Linux): the lowest free number >= min, or exactly
// to (closing what was there). A copy of stdio 0..2 (x86jit's own streams, no entry) is {std: n}; copied back onto n
// it leaves no entry, so n is the stream again (bash saves and restores fd 0 this way around `< file`).
function dupFd(m, fd, min, to) {
  const f = m.fds.get(fd) || (fd >= 0 && fd <= 2 ? { std: fd } : null);
  if (!f) return EBADF;
  if (to === fd) return to;
  if (f.std === to) {
    if (m.fds.has(to)) closeFd(m, to, m.fds.get(to));
    return to;
  }
  if (to < 0) {
    to = Math.max(min, 3);
    while (m.fds.has(to)) to++;
  } else if (m.fds.has(to)) closeFd(m, to, m.fds.get(to));
  if (f.kind === 'pipe') f.pipe[f.end === 'r' ? 'readers' : 'writers']++;
  m.fds.set(to, f);
  return to;
}

// ---------------------------------------------------------------- calls
// syscall nr with args A on the fds above: a result, 'ok'/'exit' from a thread switch, or undefined (not ours)
export function fdSys(m, nr, A, say) {
  const fd = Number(BigInt.asIntN(32, A[0] & 0xffffffffn));
  switch (nr) {
    case 22: // pipe
      return makePipe(m, A[0], 0);
    case 293: // pipe2
      return makePipe(m, A[0], Number(A[1]));
    case 284: // eventfd
      return makeEventfd(m, Number(A[0] & 0xffffffffn), 0);
    case 290: // eventfd2
      return makeEventfd(m, Number(A[0] & 0xffffffffn), Number(A[1]));
    case 213: // epoll_create
      if (Number(BigInt.asIntN(32, A[0] & 0xffffffffn)) <= 0) return EINVAL;
      return newFd(m, { kind: 'ep', ep: new Map(), epset: { gen: 0 }, flags: 2, cloexec: false });
    case 291: // epoll_create1
      if (Number(A[0]) & ~O_CLOEXEC) return EINVAL;
      return newFd(m, { kind: 'ep', ep: new Map(), epset: { gen: 0 }, flags: 2, cloexec: Number(A[0]) !== 0 });
    case 233: // epoll_ctl
      return epCtl(m, fd, Number(A[1]), Number(BigInt.asIntN(32, A[2] & 0xffffffffn)), A[3]);
    case 232: // epoll_wait
    case 281: {
      // epoll_pwait (the signal mask changes nothing here: no signal arrives while it waits)
      const max = Number(BigInt.asIntN(32, A[2] & 0xffffffffn)),
        ms = Number(BigInt.asIntN(32, A[3] & 0xffffffffn));
      if (max <= 0) return EINVAL;
      const f = m.fds.get(fd);
      if (!f) return EBADF;
      if (f.kind !== 'ep') return EINVAL;
      return wait(m, (out) => epWait(m, f, A[1], max, out), ms < 0 ? undefined : ms, say);
    }
  }
  // X86-SWEEP: dup, dup2, dup3, fcntl F_DUPFD / F_DUPFD_CLOEXEC on any entry (files too)
  if (nr === 32) return dupFd(m, fd, 3, -1);
  if (nr === 33 || nr === 292) {
    const to = Number(BigInt.asIntN(32, A[1] & 0xffffffffn));
    if (nr === 292 && to === fd) return EINVAL;
    return to < 0 ? EBADF : dupFd(m, fd, 0, to);
  }
  if (nr === 72 && (A[1] === 0n || A[1] === 1030n))
    return dupFd(m, fd, Number(BigInt.asIntN(32, A[2] & 0xffffffffn)), -1);
  const f = m.fds.get(fd); // 0..2 only when dup2 put an entry there
  if (!f || !f.kind) return undefined; // stdio and files: os/syscalls.mjs
  const rd = f.kind === 'pipe' ? f.end === 'r' : f.kind === 'efd',
    wr = f.kind === 'pipe' ? f.end === 'w' : f.kind === 'efd';
  switch (nr) {
    case 0: // read
    case 19: {
      // readv
      if (!rd) return EBADF;
      if (f.kind === 'efd') return nr === 0 ? wait(m, () => efdRead(m, f, A[1], Number(A[2])), undefined, say) : EINVAL;
      const bufs = nr === 0 ? [[A[1], Number(A[2])]] : iov(m, A[1], A[2]);
      return wait(m, () => pipeRead(m, f, bufs), undefined, say);
    }
    case 1: // write
    case 20: {
      // writev
      if (!wr) return EBADF;
      if (f.kind === 'efd')
        return nr === 1 ? wait(m, () => efdWrite(m, f, A[1], Number(A[2])), undefined, say) : EINVAL;
      const bufs = nr === 1 ? [[A[1], Number(A[2])]] : iov(m, A[1], A[2]);
      return wait(m, () => pipeWrite(m, f, bufs), undefined, say);
    }
    case 3:
      return closeFd(m, fd, f);
    case 72: {
      // fcntl: F_GETFD/F_SETFD (close-on-exec), F_GETFL/F_SETFL (only O_NONBLOCK changes)
      const cmd = Number(A[1]);
      if (cmd === 1) return f.cloexec ? 1 : 0;
      if (cmd === 2) return ((f.cloexec = (Number(A[2]) & 1) !== 0), 0);
      if (cmd === 3) return f.flags;
      if (cmd === 4) return ((f.flags = (f.flags & ~O_NONBLOCK) | (Number(A[2]) & O_NONBLOCK)), 0);
      return EINVAL;
    }
    case 5: // fstat: a FIFO for pipes, an anonymous inode for the rest
      writeStat(m, A[1], { mode: f.kind === 'pipe' ? 0o10600 : 0o600, ino: 1 });
      return 0;
    case 8: // lseek, pread64, pwrite64
    case 17:
    case 18:
      return ESPIPE;
    case 16: // ioctl
      return -25; // ENOTTY
    default:
      return EINVAL; // getdents, ftruncate and the rest: not on these fds
  }
}
// run op now; if it would block, park the thread until it can (or until ms pass: op(true) then gives the timeout result)
function wait(m, op, ms, say) {
  const r = op(false);
  if (r !== undefined) return r;
  if (ms === 0) return op(true);
  return blockOn(m, op, ms, say);
}
