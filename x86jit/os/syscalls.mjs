// What: Linux syscalls for one program: doSyscall dispatches by number to sysBody..sysBody5 (files, memory, time, signals, ...).
// Next: os/files.mjs for the file system; a host (remote.mjs in the page) can take calls over instead (m.host.syscall).
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { BASE, M64, STACK_SIZE, STACK_TOP, WIN_SIZE } from '../cpu/consts.mjs?v=3';
import { rflags } from '../cpu/flags.mjs?v=3';
import { mget, mset } from '../cpu/interp.mjs?v=23';
import { lin, page } from '../cpu/machine.mjs?v=5';
import { wineAlloc, wineFits, wineProtect, wineReserve, wineZero } from '../cpu/mem2.mjs?v=4';
import { fdSys } from './fdio.mjs?v=11';
import { shmMap, shmUnmap } from './shm.mjs?v=3';
import {
  cstr,
  devRead,
  dirEntries,
  E,
  fileWrite,
  lookup,
  newNode,
  nodeStat,
  parentOk,
  resolvePath,
  STDIO_STAT,
  truncate,
  writeStat,
} from './files.mjs?v=7';
import { sigCheck, sigreturn, sigaction } from './signals.mjs?v=12';
import { sigSys } from './sigsys.mjs?v=4';
import { threadSys } from './threads.mjs?v=22';

// PROTON-P1: the mapped ranges, as Linux keeps them (m.maps: sorted, disjoint [lo, hi) pairs), so MAP_FIXED_NOREPLACE
// fails with EEXIST on a used range instead of zeroing it, and an mmap without an address skips a fixed map. The
// stack and the heap [brk0, brk) are always counted as used. Wine reserves its low area with NOREPLACE: before this it
// got the whole window, wiping the program, its libraries and the stack, and then faulted at 0x0.
export function mapHit(m, lo, hi) {
  const w = m.mem2, // X86-WINE-MEM2: the stack is at the top of area H (cpu/mem2.mjs)
    sLo = (w ? w.stackTop : STACK_TOP) - STACK_SIZE,
    sHi = w ? w.end : BASE + BigInt(WIN_SIZE);
  if (lo < sHi && hi > sLo) return [sLo, sHi];
  if (m.brk0 !== undefined && lo < page(m.brk) && hi > m.brk0) return [m.brk0, page(m.brk)];
  for (const r of m.maps || []) if (lo < r[1] && hi > r[0]) return r;
  return null;
}
export function mapDel(m, lo, hi) {
  if (!m.maps) return;
  const out = [];
  for (const [a, b] of m.maps) {
    if (b <= lo || a >= hi) out.push([a, b]);
    else {
      if (a < lo) out.push([a, lo]);
      if (b > hi) out.push([hi, b]);
    }
  }
  m.maps = out;
}
export function mapAdd(m, lo, hi) {
  mapDel(m, lo, hi);
  const all = [...m.maps, [lo, hi]].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)),
    out = [];
  for (const r of all) {
    const t = out[out.length - 1];
    if (t && r[0] <= t[1]) t[1] = r[1] > t[1] ? r[1] : t[1];
    else out.push([r[0], r[1]]);
  }
  m.maps = out;
}
export function mmapAlloc(m, len) {
  const n = page(len);
  if (m.mem2) {
    // X86-WINE-MEM2: the highest free gap of area H, freed ranges included (cpu/mem2.mjs)
    const at = wineAlloc(m, n);
    if (at === null) return null;
    if (at < m.mmapTop) m.mmapTop = at;
    mapAdd(m, at, at + n);
    return at;
  }
  let at = (m.mmapTop - n) & ~4095n;
  // below the lowest mmap so far, as before (a freed range is not handed out again), skipping fixed maps in the way
  for (let r; at > m.brk && (r = mapHit(m, at, at + n)); ) at = (r[0] - n) & ~4095n;
  if (at <= m.brk) return null; // a failed try uses no address space (glibc tries a 128 MB arena per thread first)
  m.mmapTop = at;
  mapAdd(m, at, at + n);
  return at;
}

// X86-WINE-WEBKIT: an mmap that answers ENOMEM inside the Wine layout (across areas, or area H full), logged with X86_MEMLOG=1
function noMem(m, at, len) {
  m.memlog?.(`mmap ENOMEM at 0x${at.toString(16)} len 0x${len.toString(16)}`);
  return -E.ENOMEM;
}

// one line on the program's stderr from x86jit itself (the threads deadlock message), through the usual write path
export function sayErr(m, text) {
  const b = new TextEncoder().encode(text);
  if (!m.sayBuf && (m.sayBuf = mmapAlloc(m, 4096n)) && m.mem2) wineZero(m, m.sayBuf, m.sayBuf + 4096n);
  if (!m.sayBuf) return;
  m.u8.set(b.subarray(0, 4096), lin(m.sayBuf));
  sysBody(m, 1, 2n, m.sayBuf, BigInt(Math.min(b.length, 4096)), 0n, () => 'ok', 2);
}

// X86_SYSLOG (Wine mode): the path a call names, to read a stop from the log
const PATH0 = new Set([2, 4, 6, 21, 59, 80, 83, 84, 87, 89]),
  PATH1 = new Set([257, 258, 262, 263, 267, 269, 322]);
function logPath(m, nr, a0, a1) {
  const p = PATH0.has(nr) ? a0 : PATH1.has(nr) ? a1 : 0n;
  if (!p) return '';
  try {
    const b = [];
    for (let i = 0; i < 300; i++) {
      const c = m.u8[lin(p + BigInt(i))];
      if (!c) break;
      b.push(c);
    }
    return ' ' + JSON.stringify(String.fromCharCode(...b));
  } catch {
    return '';
  }
}
export function doSyscall(m) {
  const q = m.q,
    nr = Number(q[0]);
  const [a0, a1, a2, a3] = [q[7], q[6], q[2], q[10]];
  q[1] = q[16];
  q[11] = BigInt(rflags(m) | 0x202);
  const ret = (v) => {
    q[0] = BigInt.asUintN(64, BigInt(v));
    return 'ok';
  };
  const fd = Number(BigInt.asIntN(32, a0 & 0xffffffffn));
  m.sys = m.sys || new Map();
  m.sys.set(nr, (m.sys.get(nr) || 0) + 1);
  const c0 = m.threads ? m.threads.cur : null,
    r = sysBody(m, nr, a0, a1, a2, a3, ret, fd);
  if (m.syslog)
    m.syslog(
      `sys ${nr}(${[a0, a1, a2, a3].map((x) => x.toString(16)).join(',')}) = ${BigInt.asIntN(64, q[0])}${logPath(m, nr, a0, a1)}`,
    );
  // X86-BRIDGE-SIG: a call that parked its thread is remembered on it (a signal makes it again, os/signals.mjs). A call of the
  // stub that gave EINTR was cut by a caught signal; then, or when the page raised the flag, signals go out before the
  // program runs on (a handler frame, or the call made again)
  const c1 = m.threads ? m.threads.cur : null;
  if (c0 && c0 !== c1 && c0.wait) c0.wait.nr = nr;
  if (r !== 'ok') return r;
  let intr = -1;
  if (m.remote && m.remote.intr) {
    m.remote.intr = false;
    if (c0 === c1 && q[0] === EINTR_U) intr = nr;
  }
  if ((intr >= 0 || m.sigF[0] || m.sigF[1]) && sigCheck(m, intr) === 'exit') return 'exit';
  return r;
}
const EINTR_U = BigInt.asUintN(64, -4n);
// X86-SWEEP: an fd that dup made of stdio 0..2 (os/fdio.mjs dupFd) acts as that stream, except to close or dup it
function sysBody(m, nr, a0, a1, a2, a3, ret, fd) {
  const sd = m.fds.get(fd)?.std;
  if (sd !== undefined && nr !== 3 && nr !== 32 && nr !== 33 && nr !== 292 && nr !== 72)
    return sysBody1(m, nr, BigInt(sd), a1, a2, a3, ret, sd);
  return sysBody1(m, nr, a0, a1, a2, a3, ret, fd);
}
function sysBody1(m, nr, a0, a1, a2, a3, ret, fd) {
  const q = m.q;
  const tr = threadSys(m, nr, [a0, a1, a2, a3, q[8], q[9]], (t) => sayErr(m, t)); // X86-THREADS
  if (tr !== undefined) return typeof tr === 'number' ? ret(tr) : tr;
  const sr = sigSys(m, nr, [a0, a1, a2, a3, q[8], q[9]], (t) => sayErr(m, t)); // X86-BRIDGE-SIG
  if (sr !== undefined) return typeof sr === 'number' ? ret(sr) : sr;
  if (!m.remote) {
    // X86-EPOLL: pipes, eventfds, epoll (in the page the guest Linux owns fds; epoll/eventfd stay ENOSYS there)
    const r = fdSys(m, nr, [a0, a1, a2, a3, q[8], q[9]], (t) => sayErr(m, t));
    if (r !== undefined) return typeof r === 'number' ? ret(r) : r;
  }
  if (m.remote) {
    const r = m.remote(m, nr, [a0, a1, a2, a3, q[8], q[9]]);
    if (r !== undefined) return typeof r === 'number' ? ret(r) : r; // a string: a parked thread (X86-BRIDGE-UNIX)
  } // X86-M3 (remote.mjs)
  switch (nr) {
    case 0:
    case 17: {
      // read, pread64
      const f = m.fds.get(fd);
      if (!f || f.node.dir) return ret(-E.EBADF);
      if (f.node.dev) {
        lin(a1 + a2);
        return ret(devRead(f.node, m.u8.subarray(lin(a1), lin(a1) + Number(a2)))); // X86-DEVFILES
      }
      const n = f.node,
        pos = nr === 17 ? Number(a3) : f.pos,
        cnt = Math.max(0, Math.min(Number(a2), n.size - pos));
      lin(a1 + a2);
      m.u8.set(n.data.subarray(pos, pos + cnt), lin(a1));
      if (nr === 0) f.pos += cnt;
      return ret(cnt);
    }
    case 1:
    case 18: {
      // write, pwrite64
      const len = Number(a2),
        l = lin(a1);
      lin(a1 + a2);
      if (fd >= 3 || m.fds.has(fd)) {
        // a file (also one dup2 put on 0..2)
        const f = m.fds.get(fd);
        if (!f || f.node.dir || !(f.flags & 3)) return ret(-E.EBADF);
        if (f.node.dev) return ret(len); // a device takes every byte (random: Linux mixes them into its pool)
        const pos = nr === 18 ? Number(a3) : f.flags & 0o2000 ? f.node.size : f.pos;
        fileWrite(f.node, pos, m.u8.slice(l, l + len));
        f.node.written = true;
        if (nr === 1) f.pos = pos + len;
        return ret(len);
      }
      if (m.rawOut && fd === 1) {
        m.rawOut.push(m.u8.slice(l, l + len));
        return ret(len);
      }
      const s = new TextDecoder().decode(m.u8.slice(l, l + len));
      if (fd === 1) m.out.push(s);
      else if (fd === 2) m.err.push(s);
      else return ret(-E.EBADF);
      return ret(len);
    }
    case 20: {
      // writev
      if (!m.remote) return ret(writev(m, a0, a1, a2, fd));
      let n = 0;
      for (let i = 0n; i < a2; i++) {
        const base = mget(m, a1 + i * 16n, 8),
          len = mget(m, a1 + i * 16n + 8n, 8);
        if (!len) continue; // an empty entry may hold a null pointer (musl's flush at exit)
        const s = new TextDecoder().decode(m.u8.slice(lin(base), lin(base) + Number(len)));
        (fd === 2 ? m.err : m.out).push(s);
        n += Number(len);
      }
      return ret(n);
    }
    case 3:
      return ret(m.fds.delete(fd) || fd <= 2 ? 0 : -E.EBADF); // close
    case 8: {
      // lseek
      const f = m.fds.get(fd);
      if (!f) return ret(-E.EBADF);
      const off = Number(BigInt.asIntN(64, a1));
      const p = a2 === 0n ? off : a2 === 1n ? f.pos + off : (f.node.size || 0) + off;
      if (p < 0) return ret(-E.EINVAL);
      f.pos = p;
      return ret(p);
    }
    default:
      return sysBody2(m, nr, a0, a1, a2, a3, ret, fd);
  }
}

// X86-SWEEP: writev in run-node: each entry goes the way write goes (files, pipes, raw stdout bytes); a short write ends it
function writev(m, a0, a1, a2, fd) {
  let n = 0;
  for (let i = 0n; i < a2; i++) {
    const base = mget(m, a1 + i * 16n, 8),
      len = mget(m, a1 + i * 16n + 8n, 8);
    if (!len) continue; // an empty entry may hold a null pointer (musl's flush at exit)
    let r = 0;
    sysBody(m, 1, a0, base, len, 0n, (v) => ((r = Number(BigInt.asIntN(64, BigInt(v)))), 'ok'), fd);
    if (r < 0) return n || r;
    n += r;
    if (r < Number(len)) break;
  }
  return n;
}

// stat, lstat, newfstatat: 0 or -errno
function statPath(m, nr, a0, a1, a2, a3, fd) {
  let st;
  const path = cstr(m, nr === 262 ? a1 : a0);
  if (nr === 262 && path === '' && Number(a3) & 0x1000) {
    const f = m.fds.get(fd);
    st = f ? nodeStat(f.node) : fd <= 2 ? STDIO_STAT : null;
    if (!st) return -E.EBADF;
  } else {
    const abs = resolvePath(m, path, nr === 262 ? fd : -100),
      nofollow = nr === 6 || (nr === 262 && Number(a3) & 0x100), // lstat, AT_SYMLINK_NOFOLLOW
      ls = nofollow && !m.files.has(abs) && m.host.lstat ? m.host.lstat(abs) : null;
    if (ls && (ls.mode & 0o170000) === 0o120000)
      st = ls; // X86-SWEEP: the link itself (ls -l)
    else {
      const n = lookup(m, abs);
      if (!n) return -E.ENOENT;
      st = nodeStat(n);
    }
  }
  writeStat(m, nr === 262 ? a2 : a1, st);
  return 0;
}

function sysBody2(m, nr, a0, a1, a2, a3, ret, fd) {
  const q = m.q;
  switch (nr) {
    case 2:
    case 257: {
      // open, openat
      const path = cstr(m, nr === 2 ? a0 : a1),
        flags = Number(nr === 2 ? a1 : a2),
        mode = Number(nr === 2 ? a2 : a3);
      const abs = resolvePath(m, path, nr === 2 ? -100 : fd);
      let n = lookup(m, abs);
      if (n && (flags & 0o300) === 0o300) return ret(-17); // EEXIST
      if (!n) {
        if (!(flags & 0o100)) return ret(-E.ENOENT);
        if (!parentOk(m, abs)) return ret(-E.ENOENT);
        n = newNode(m, false, mode);
        n.written = true;
        m.files.set(abs, n);
      }
      if (n.dev === 'other') return ret(-6); // ENXIO: a character device x86jit does not serve (X86-DEVFILES)
      if (flags & 0o200000 && !n.dir) return ret(-E.ENOTDIR);
      if (n.dir && flags & 3) return ret(-21); // EISDIR
      if (flags & 0o1000 && flags & 3) {
        truncate(n, 0);
        n.written = true;
      }
      let k = 3;
      while (m.fds.has(k)) k++;
      m.fds.set(k, { node: n, pos: 0, path: abs, flags });
      return ret(k);
    }
    case 4:
    case 6:
    case 262: // stat, lstat, newfstatat
      return ret(statPath(m, nr, a0, a1, a2, a3, fd));
    case 5: {
      const f = m.fds.get(fd);
      const st = f ? nodeStat(f.node) : fd <= 2 ? STDIO_STAT : null;
      if (!st) return ret(-E.EBADF);
      writeStat(m, a1, st);
      return ret(0);
    } // fstat
    case 217: {
      // getdents64
      const f = m.fds.get(fd);
      if (!f || !f.node.dir) return ret(-E.EBADF);
      if (!f.entries) f.entries = dirEntries(m, f.path, f.node);
      let off = 0;
      const cap = Number(a2);
      while (f.pos < f.entries.length) {
        const [name, type] = f.entries[f.pos],
          nb = new TextEncoder().encode(name),
          reclen = (19 + nb.length + 1 + 7) & ~7;
        if (off + reclen > cap) break;
        const l = lin(a1 + BigInt(off));
        m.u8.fill(0, l, l + reclen);
        m.dv.setBigUint64(l, BigInt(f.pos + 1), true);
        m.dv.setBigUint64(l + 8, BigInt(f.pos + 1), true);
        m.dv.setUint16(l + 16, reclen, true);
        m.u8[l + 18] = type;
        m.u8.set(nb, l + 19);
        off += reclen;
        f.pos++;
      }
      return ret(off);
    }
    case 77: {
      const f = m.fds.get(fd);
      if (!f || f.node.dir) return ret(-E.EBADF);
      truncate(f.node, Number(a1));
      f.node.written = true;
      return ret(0);
    } // ftruncate
    case 74:
    case 75:
      return ret(0); // fsync, fdatasync
    case 72:
      if (fd > 2 && !m.fds.has(fd)) return ret(-E.EBADF); // X86-SWEEP: bash asks F_GETFD whether an fd is open
      return ret(a1 === 1n || a1 === 3n ? (a1 === 3n ? (m.fds.get(fd) || {}).flags || 0 : 0) : 0); // fcntl
    default:
      return sysBody3(m, nr, a0, a1, a2, a3, ret, fd);
  }
}

function sysBody3(m, nr, a0, a1, a2, a3, ret, fd) {
  const q = m.q;
  switch (nr) {
    case 82:
    case 264:
    case 316: {
      // rename, renameat, renameat2
      const from = resolvePath(m, cstr(m, nr === 82 ? a0 : a1), nr === 82 ? -100 : fd);
      const to = resolvePath(
        m,
        cstr(m, nr === 82 ? a1 : a3),
        nr === 82 ? -100 : Number(BigInt.asIntN(32, a2 & 0xffffffffn)),
      );
      const n = lookup(m, from);
      if (!n) return ret(-E.ENOENT);
      m.files.set(to, n);
      m.files.set(from, null);
      n.written = true;
      return ret(0);
    }
    case 87:
    case 263:
    case 84: {
      // unlink, unlinkat, rmdir
      const abs = resolvePath(m, cstr(m, nr === 263 ? a1 : a0), nr === 263 ? fd : -100);
      if (!lookup(m, abs)) return ret(-E.ENOENT);
      m.files.set(abs, null);
      return ret(0);
    }
    case 83:
    case 258: {
      // mkdir, mkdirat
      const abs = resolvePath(m, cstr(m, nr === 83 ? a0 : a1), nr === 83 ? -100 : fd);
      if (lookup(m, abs)) return ret(-17);
      if (!parentOk(m, abs)) return ret(-E.ENOENT);
      m.files.set(abs, newNode(m, true, Number(nr === 83 ? a1 : a2)));
      return ret(0);
    }
    case 90:
    case 91:
    case 268: {
      // chmod, fchmod, fchmodat
      const n =
        nr === 91
          ? (m.fds.get(fd) || {}).node
          : lookup(m, resolvePath(m, cstr(m, nr === 90 ? a0 : a1), nr === 90 ? -100 : fd));
      if (!n) return ret(-E.ENOENT);
      const md = Number(nr === 268 ? a2 : a1);
      n.st = { ...n.st, mode: (n.st.mode & ~0o7777) | (md & 0o7777) };
      return ret(0);
    }
    case 280: {
      // utimensat(dirfd, path, times, flags)
      const n = a1 ? lookup(m, resolvePath(m, cstr(m, a1), fd)) : (m.fds.get(fd) || {}).node;
      if (!n) return ret(-E.ENOENT);
      if (a2) {
        const sec = mget(m, a2 + 16n, 8),
          nsec = mget(m, a2 + 24n, 8);
        if (nsec !== 0x3ffffffen)
          n.st = { ...n.st, mtimeNs: nsec === 0x3fffffffn ? BigInt(Date.now()) * 1000000n : sec * 1000000000n + nsec };
      }
      return ret(0);
    }
    case 100: {
      // times: report wall time as user CPU time (one guest thread), 100 ticks/s
      const t = BigInt(Math.floor(performance.now() / 10));
      if (a0) {
        m.u8.fill(0, lin(a0), lin(a0) + 32);
        mset(m, a0, 8, t);
      }
      return ret(t);
    }
    case 99: {
      // sysinfo: 4 GiB RAM
      const l = lin(a0);
      m.u8.fill(0, l, l + 112);
      m.dv.setBigUint64(l + 32, 4n << 30n, true);
      m.dv.setBigUint64(l + 40, 3n << 30n, true);
      m.dv.setUint32(l + 104, 1, true);
      return ret(0);
    }
    default:
      return sysBody4(m, nr, a0, a1, a2, a3, ret, fd);
  }
}

// the link's text, or a negative errno: the program's path for its own exe (self, thread-self, pid 1000 as getpid says)
function readlinkOf(m, path, dirfd) {
  const exe = m.exe || '/prog';
  if (/^\/proc\/(self|thread-self|1000)\/exe$/.test(path)) return exe;
  if (!m.host || !m.host.readlink) return exe; // a host that cannot tell (the page asks the guest in remote.mjs first)
  const abs = resolvePath(m, path, dirfd);
  if (abs === '/proc/self') return '1000'; // not the host's own pid (run-node: node's), so realpath reaches the exe rule
  if (abs === '/proc/thread-self') return '1000/task/1000';
  if (abs === '/proc/1000' || abs === '/proc/1000/task' || abs === '/proc/1000/task/1000') return -22; // directories
  if (m.files.has(abs)) return m.files.get(abs) ? -22 : -2; // in-memory files are never links: EINVAL; deleted: ENOENT
  return m.host.readlink(abs);
}

function sysBody4(m, nr, a0, a1, a2, a3, ret, fd) {
  const q = m.q;
  switch (nr) {
    case 89:
    case 267: {
      // readlink(at). PROTON-P1: it answered the program's own path for ANY path, so musl's realpath could not resolve
      // /usr/bin/wine64 and Wine stopped ("cannot get path to ntdll.so"). Now: the program's path only for its own exe;
      // other paths ask the host (run-node: the real file system), or keep the old answer on a host without readlink.
      const at = nr === 89 ? -100 : fd,
        path = cstr(m, nr === 89 ? a0 : a1),
        buf = nr === 89 ? a1 : a2,
        len = Number(nr === 89 ? a2 : a3);
      const r = readlinkOf(m, path, at);
      if (typeof r === 'number') return ret(r);
      const b = new TextEncoder().encode(r),
        n = Math.min(b.length, len);
      m.u8.set(b.subarray(0, n), lin(buf));
      return ret(n);
    }
    case 12: {
      // brk
      if (a0 === 0n || a0 < m.brk0) return ret(m.brk);
      if (a0 >= m.mmapTop) return ret(m.brk);
      for (const r of m.maps || []) if (page(m.brk) < r[1] && page(a0) > r[0]) return ret(m.brk); // a map in the way
      if (m.mem2 && !wineFits(m, m.brk0, page(a0))) return ret(m.brk); // X86-WINE-MEM2: past the end of its area
      const old = m.brk;
      m.brk = a0;
      if (page(a0) > page(old) && m.mem2) wineZero(m, page(old), page(a0));
      else if (page(a0) > page(old)) {
        const l0 = lin(page(old)),
          l1 = lin(page(a0) - 1n) + 1;
        m.u8.fill(0, l0, l1);
      }
      return ret(m.brk);
    }
    case 9: {
      // mmap(addr, len, prot, flags, fd, off); MAP_FIXED = the address asked, replacing what is there; MAP_FIXED_NOREPLACE
      // = the address asked if nothing is there, else EEXIST; an address outside the window = ENOMEM
      const len = a1,
        flags = Number(a3),
        mfd = Number(BigInt.asIntN(32, q[8] & 0xffffffffn)),
        off = Number(q[9]);
      if (len === 0n) return ret(-E.EINVAL);
      let at;
      if (flags & 0x100010) {
        if (a0 & 4095n) return ret(-E.EINVAL);
        at = a0;
        try {
          lin(at);
          lin(at + len - 1n);
        } catch {
          return ret(-E.ENOMEM);
        }
        if (m.mem2 && !wineFits(m, at, at + page(len))) return ret(noMem(m, at, len)); // from one area into the other
        if (!(flags & 0x10) && mapHit(m, at, at + page(len))) return ret(-17); // EEXIST
        mapAdd(m, at, at + page(len));
        if (m.lo !== undefined && at < m.lo) m.lo = at; // a fixed map below the program: fork must copy it too
      } else {
        at = mmapAlloc(m, len);
        if (!at) return ret(noMem(m, 0n, len));
      }
      const l = lin(at),
        n = Number(len);
      // X86-WINE-MEM2: an anonymous PROT_NONE map (a reserve) writes nothing; others zero only what is not clean
      if (m.mem2 && !a2 && flags & 0x20) wineReserve(m, at, at + page(len));
      else if (m.mem2) wineZero(m, at, at + page(len));
      else m.u8.fill(0, l, l + Number(page(len)));
      // X86-BRIDGE-SHM (Wine mode with the page's pool only): MAP_SHARED goes to the pool (os/shm.mjs), and MAP_PRIVATE of a
      // file that has an object there (X86-WINE-NEXT2); null = the private copy below, as before
      if (m.shm) {
        const r = (flags & 3) === 1 || !(flags & 0x20) ? shmMap(m, at, len, Number(a2), flags, mfd, off) : null;
        if (r === null) shmUnmap(m, at, at + page(len));
        if (typeof r === 'number') {
          if (r < 0) mapDel(m, at, at + page(len));
          return ret(r < 0 ? r : at);
        }
      }
      if (!(flags & 0x20)) {
        if (m.mmapFile) {
          const r = m.mmapFile(m, mfd, off, n, at, Number(a2), flags);
          if (r < 0) return ret(r);
        } else {
          const f = m.fds.get(mfd);
          if (!f || f.node.dir) return ret(-E.EBADF);
          m.u8.set(f.node.data.subarray(off, Math.min(f.node.size, off + n)), l);
        }
      }
      return ret(at);
    }
    default:
      return sysBody4b(m, nr, a0, a1, a2, a3, ret, fd);
  }
}

function sysBody4b(m, nr, a0, a1, a2, a3, ret, fd) {
  const q = m.q;
  switch (nr) {
    case 11:
      // munmap: the range is free again for a fixed map (the memory itself stays; mmapAlloc does not reuse it)
      if (a0 & 4095n || a1 === 0n) return ret(-E.EINVAL);
      mapDel(m, a0, a0 + page(a1));
      if (m.shm) shmUnmap(m, a0, a0 + page(a1)); // X86-BRIDGE-SHM
      return ret(0);
    case 10:
      if (m.mem2 && !(a0 & 4095n)) wineProtect(m, a0, a0 + page(a1), a2); // X86-WINE-MEM2: zero a reserve made accessible
      return ret(0); // mprotect
    case 28:
      return ret(0); // madvise
    case 25:
      return ret(-E.ENOMEM); // mremap
    case 158: {
      // arch_prctl
      if (a0 === 0x1002n) {
        q[22] = a1;
        return ret(0);
      }
      if (a0 === 0x1001n) {
        q[23] = a1;
        return ret(0);
      }
      if (a0 === 0x1003n) {
        mset(m, a1, 8, q[22]);
        return ret(0);
      }
      return ret(-E.EINVAL);
    }
    case 63: {
      // uname
      const l = lin(a0);
      m.u8.fill(0, l, l + 390);
      ['Linux', 'inkshell', '6.1.0', '#1 SMP', 'x86_64', '(none)'].forEach((s, i) =>
        m.u8.set(new TextEncoder().encode(s), l + i * 65),
      );
      return ret(0);
    }
    case 218:
      return ret(m.pid || 1000); // set_tid_address (X86-BRIDGE-SIG: the stub's real pid in the page)
    case 39:
    case 186:
    case 102:
    case 104:
    case 107:
    case 108:
    case 110:
      return ret(1000); // getuid getgid geteuid getegid getppid (getpid, gettid: os/sigsys.mjs; getppid: the stub in the page)
    case 273:
      return ret(0); // set_robust_list
    case 334:
      return ret(-E.ENOSYS); // rseq
    default:
      return sysBody5(m, nr, a0, a1, a2, a3, ret, fd);
  }
}

function sysBody5(m, nr, a0, a1, a2, a3, ret, fd) {
  const q = m.q;
  switch (nr) {
    case 15: {
      const r = sigreturn(m); // rt_sigreturn
      return r === 'ok' ? r : ret(r);
    }
    case 302: {
      // prlimit64(pid, res, new, old)
      if (a3) {
        const lim = { 3: [8n << 20n, M64], 7: [20000n, 20000n] }[Number(a1)] || [M64, M64];
        mset(m, a3, 8, lim[0]);
        mset(m, a3 + 8n, 8, lim[1]);
      }
      return ret(0);
    }
    case 97: {
      const lim = { 3: [8n << 20n, M64], 7: [20000n, 20000n] }[Number(a0)] || [M64, M64];
      mset(m, a1, 8, lim[0]);
      mset(m, a1 + 8n, 8, lim[1]);
      return ret(0);
    } // getrlimit
    case 318: {
      for (let i = 0; i < Number(a1); i++) m.u8[lin(a0) + i] = (i * 151 + 7) & 255;
      return ret(Number(a1));
    } // getrandom
    case 202:
      return ret(0); // futex (single thread)
    case 16:
      return ret(-E.ENOTTY); // ioctl
    case 95: {
      const o = m.umask;
      m.umask = a0 & 0o777n;
      return ret(o);
    } // umask
    case 204: {
      if (a1 >= 8n) {
        mset(m, a2, 8, 0xfn);
        return ret(8);
      }
      return ret(-E.EINVAL);
    } // sched_getaffinity
    case 228: {
      const t = BigInt(Math.floor(Date.now() * 1e6));
      mset(m, a1, 8, t / 1000000000n);
      mset(m, a1 + 8n, 8, t % 1000000000n);
      return ret(0);
    } // clock_gettime
    case 96: {
      const t = Date.now();
      mset(m, a0, 8, BigInt(Math.floor(t / 1000)));
      mset(m, a0 + 8n, 8, BigInt((t % 1000) * 1000));
      return ret(0);
    } // gettimeofday
    case 79: {
      const s = new TextEncoder().encode((m.cwd || '/') + '\0');
      m.u8.set(s, lin(a0));
      return ret(s.length);
    } // getcwd
    case 21:
    case 269:
      return ret(lookup(m, resolvePath(m, cstr(m, nr === 21 ? a0 : a1), nr === 21 ? -100 : fd)) ? 0 : -E.ENOENT); // access, faccessat
    case 60:
    case 231:
      m.exited = Number(a0 & 0xffn);
      return 'exit';
    default:
      return sysBody6(m, nr, a0, a1, a2, a3, ret, fd);
  }
}

// X86-STEAM-SYS1: per-thread state (sigaltstack, thread name) keyed by tid; the main thread is the pid (1000 outside the page)
function perThread(m) {
  const tid = m.threads ? m.threads.cur.tid : m.pid || 1000;
  m.perThr = m.perThr || new Map();
  if (!m.perThr.has(tid)) {
    const exe = (m.exe || 'x86run').split('/').pop();
    m.perThr.set(tid, { ss: [0n, 2n, 0n], name: new TextEncoder().encode(exe).subarray(0, 15) });
  }
  return m.perThr.get(tid);
}

function sysBody6(m, nr, a0, a1, a2, a3, ret, fd) {
  // with m.remote (the page) files and fds are the guest Linux's: remote.mjs takes chdir; these stay unanswered there
  if (m.remote && (nr === 81 || nr === 439 || nr === 73 || nr === 137 || nr === 138)) return ret(-E.ENOSYS);
  switch (nr) {
    case 80:
    case 81: {
      // chdir, fchdir: m.cwd is what getcwd and relative paths use
      const f = nr === 81 ? m.fds.get(fd) : null;
      if (nr === 81 && !f) return ret(-E.EBADF);
      const path = nr === 81 ? f.path : cstr(m, a0);
      if (!path) return ret(-E.ENOENT);
      const abs = nr === 81 ? path : resolvePath(m, path),
        n = nr === 81 ? f.node : lookup(m, abs);
      if (!n) return ret(-E.ENOENT);
      if (!n.dir) return ret(-E.ENOTDIR);
      m.cwd = abs;
      return ret(0);
    }
    case 439: {
      // faccessat2(dirfd, path, mode, flags): AT_SYMLINK_NOFOLLOW, AT_EACCESS, AT_EMPTY_PATH; existence only, as faccessat
      if (a3 & ~0x1300n || a2 & ~7n) return ret(-E.EINVAL);
      const path = cstr(m, a1);
      if (!path && a3 & 0x1000n) return ret(fd === -100 || fd <= 2 || m.fds.has(fd) ? 0 : -E.EBADF);
      return ret(path && lookup(m, resolvePath(m, path, fd)) ? 0 : -E.ENOENT);
    }
    case 201: {
      const t = BigInt(Math.floor(Date.now() / 1000));
      if (a0) mset(m, a0, 8, t);
      return ret(t);
    } // time
    case 73: {
      // flock: one process, so every lock is granted at once
      if (fd > 2 && !m.fds.has(fd)) return ret(-E.EBADF);
      const op = a1 & ~4n;
      return ret(op === 1n || op === 2n || op === 8n ? 0 : -E.EINVAL);
    }
    case 131: {
      // sigaltstack(new, old); stack_t = { sp, flags (int), size }; SS_DISABLE 2, SS_AUTODISARM 1 << 31
      const t = perThread(m);
      m.altStack = (mm) => perThread(mm).ss; // X86-BRIDGE-SIG: SA_ONSTACK handlers (os/signals.mjs deliver)
      if (a1) [0, 8, 16].forEach((o, i) => mset(m, a1 + BigInt(o), 8, t.ss[i]));
      if (a0) {
        const ss = [mget(m, a0, 8), mget(m, a0 + 8n, 4), mget(m, a0 + 16n, 8)];
        if (ss[1] & ~0x80000002n) return ret(-E.EINVAL);
        if (!(ss[1] & 2n) && ss[2] < 2048n) return ret(-E.ENOMEM);
        t.ss = ss[1] & 2n ? [0n, 2n, 0n] : ss;
      }
      return ret(0);
    }
    case 137:
    case 138: {
      // statfs(path, buf), fstatfs(fd, buf) (X86-STATFS): a fixed ext4-like answer, 64 GB with 48 GB free, so programs
      // that check free space (steamcmd wants 250 MB) go on; files written land in memory, not on the host disk
      if (nr === 138 && fd > 2 && !m.fds.has(fd)) return ret(-E.EBADF);
      const path = nr === 137 ? cstr(m, a0) : '.';
      if (!path || (nr === 137 && !lookup(m, resolvePath(m, path)))) return ret(-E.ENOENT);
      const b = lin(a1);
      lin(a1 + 120n);
      m.u8.fill(0, b, b + 120);
      // type, bsize, blocks, bfree, bavail, files, ffree, fsid (2 ints), namelen, frsize, flags (ST_VALID | ST_RELATIME)
      const v = [0xef53n, 4096n, 16n << 20n, 12n << 20n, 12n << 20n, 4n << 20n, 3n << 20n, 0n, 255n, 4096n, 0x420n];
      v.forEach((x, i) => mset(m, a1 + BigInt(i * 8), 8, x));
      return ret(0);
    }
    case 157: {
      // prctl: PR_SET_NAME (15) / PR_GET_NAME (16), 16 bytes with the NUL; the rest is not offered
      const t = perThread(m);
      if (a0 === 15n) {
        const l = lin(a1);
        let e = l;
        while (m.u8[e] && e - l < 15) e++;
        t.name = m.u8.slice(l, e);
        return ret(0);
      }
      if (a0 === 16n) {
        m.u8.fill(0, lin(a1), lin(a1) + 16);
        m.u8.set(t.name, lin(a1));
        return ret(0);
      }
      return ret(-E.EINVAL);
    }
    default:
      m.unknownSys = m.unknownSys || new Map();
      m.unknownSys.set(nr, (m.unknownSys.get(nr) || 0) + 1);
      return ret(-E.ENOSYS);
  }
}
