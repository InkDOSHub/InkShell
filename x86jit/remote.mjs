// X86-M3: x86jit's "remote" syscall backend (MIT, own code). File, pipe, tty and process calls of the x86 program
// are made by InkShell's guest stub (tools/inkwasi/inkwasi.c) as calls of its own process, over the inkwasi bridge:
// the program's files, cwd, terminal and pipes are then the guest Linux's. Memory, brk/mmap, FS base, clocks and
// exit stay in x86jit (x86.mjs). Wire rules (inkwasi.c header): x86-64 call numbers, a[6] numbers, input data copied
// to the stub's buffer at `base` first, the answer's first outLen bytes copied back from `base`. So an output area
// is put at base + 0 and inputs after it; pointer arguments become base + offset. Big reads/writes are cut to `size`
// (a short read/write is legal; libc loops).
//   m.remote = remoteBackend(sys, base, size, host)   with sys(nr, a, data, outLen) -> { r, out } (inkwasi-worker's sys1)
//   host (X86-M5, optional): { forkOk() -> bool, fork(snapshot, pid) -> 0 or -errno } runs a forked child elsewhere
import { lin, forkSnapshot } from './x86.mjs?v=32';
import { infoOf, queue, sigConfig, th, UNBLOCKABLE, chldInfo, deliver } from './os/signals.mjs?v=12';
import { blockOn } from './os/threads.mjs?v=22';
import { shmExit, shGet, shPut, shmFlushFd } from './os/shm.mjs?v=3';

const AT_FDCWD = -100,
  AGAIN = -1000, // the stub's "would block, ask again" (inkwasi.c), never an errno
  ENOSYS = -38,
  ENOTTY = -25,
  ENODEV = -19;
const enc = new TextEncoder();
const sx = (v) => Number(BigInt.asIntN(64, v)); // a register as a signed number
const sx32 = (v) => Number(BigInt.asIntN(32, v & 0xffffffffn));

// poll(2) through the stub for parked calls: fds [[fd, events]], ms (0 = do not wait). The revents of each, or null
// (an error; EINTR: a signal for the stub, which the page tells the program as for any call)
function stubPoll(call, base, fds, ms) {
  const n = fds.length,
    b = new Uint8Array(n * 8),
    v = new DataView(b.buffer);
  for (let i = 0; i < n; i++) {
    v.setInt32(i * 8, fds[i][0], true);
    v.setInt16(i * 8 + 4, fds[i][1], true);
  }
  const rep = call(7, [base, n, Math.max(0, Math.floor(ms))], b, n * 8);
  if (rep.r < 0 || !rep.out) return null;
  const o = new DataView(rep.out.buffer, rep.out.byteOffset, n * 8),
    out = [];
  for (let i = 0; i < n; i++) out.push(o.getInt16(i * 8 + 6, true));
  return out;
}

// X86-WINE-GARBAGE2: a parked call names its fd and poll events (fd < 0: none known). It is not tried again at every
// thread switch nor every PARK_MS: os/threads.mjs asks the stub once for all parked fds (remote.pollFds): a poll that
// waits when no thread can run (one call until one is ready, a timeout or a signal: EINTR), and one that does not wait
// at most every PARK_MS while other threads run. The call is tried again when its fd is ready, and every RECHECK_MS anyway.
const RECHECK_MS = 1000,
  PARK_MS = 5;
function parkCall(m, attempt, fd, ev, say) {
  if (!m.threads || m.threads.all.length < 2) return attempt(0);
  const r = attempt(1);
  if (r !== AGAIN) return r;
  const th = m.threads.cur,
    gap = fd >= 0 ? RECHECK_MS : PARK_MS;
  return blockOn(
    m,
    (late) => {
      const w = th.wait;
      if (!late && !(w && w.ready)) return undefined;
      if (w) w.ready = false;
      const v = attempt(1);
      if (v !== AGAIN) return v;
      if (th.wait) th.wait.until = performance.timeOrigin + performance.now() + gap; // not yet: look again later
      return undefined;
    },
    gap,
    say,
    fd >= 0 ? { pfd: fd, pev: ev } : undefined,
  );
}

// X86-WINE-NEXT: in Wine mode, open of an x86-64 loader by its absolute name (wine-preloader loads it itself) opens the
// sysroot's ($X86_ROOT, as PT_INTERP): the guest's /lib is aarch64. Only these exact names; other paths are the guest's.
const X86_LOADERS = new Set(['/lib/ld-musl-x86_64.so.1', '/lib64/ld-linux-x86-64.so.2']);
function openName(b, m, wine) {
  const s = wine && m.x86Root ? new TextDecoder().decode(b.subarray(0, -1)) : '';
  return X86_LOADERS.has(s) ? new TextEncoder().encode(`${m.x86Root}${s}\0`) : b;
}
export function remoteBackend(sys, base, size, host = {}) {
  const CH = Math.min(size, 1 << 20) - 4096; // room left for nothing else in a read/write call
  // X86-BRIDGE-SHM: bytes in a shared map (Wine mode, os/shm.mjs) are the pool's
  const bytesAt = (m, p, n) => {
    if (!n) return new Uint8Array(0);
    const sb = m.shm && shGet(m, p, n);
    if (sb) return sb;
    const l = lin(p);
    lin(p + BigInt(n - 1));
    return m.u8.slice(l, l + n);
  };
  const putAt = (m, p, b) => {
    if (!b || !b.length) return;
    if (m.shm && shPut(m, p, b)) return;
    const l = lin(p);
    lin(p + BigInt(b.length - 1));
    m.u8.set(b, l);
  };
  const cstr = (m, p) => {
    let l = lin(p),
      e = l;
    while (m.u8[e]) e++;
    const b = new Uint8Array(e - l + 1);
    b.set(m.u8.subarray(l, e));
    return b;
  };
  // inputs after an output area of outLen bytes; returns the data and each input's pointer in the stub's buffer
  const pack = (outLen, ...ins) => {
    let off = (outLen + 15) & ~15;
    const at = [],
      parts = [];
    for (const b of ins) {
      at.push(base + off);
      parts.push([off, b]);
      off = (off + b.length + 15) & ~15;
    }
    const d = new Uint8Array(off);
    for (const [o, b] of parts) d.set(b, o);
    return { d, at };
  };
  // X86-BRIDGE-SIG: remote.intr = a stub call gave EINTR (a caught signal cut it): os/syscalls.mjs then applies Linux's rules
  const call = (nr, a, d = null, outLen = 0, once = false) => {
    const rep = sys(nr, a, d, outLen, once);
    if (rep.r === -4) remote.intr = true;
    return rep;
  };
  // this process's pid in the guest (readlink /proc/self), asked once, for isOwnExe
  let ownPid = null;
  const isOwnExe = (name) => {
    const k = /^\/proc\/(self|thread-self|\d+)\/exe$/.exec(name);
    if (!k) return false;
    if (k[1] === 'self' || k[1] === 'thread-self') return true;
    if (ownPid === null) {
      const { d, at } = pack(32, new TextEncoder().encode('/proc/self\0')),
        rep = call(267, [AT_FDCWD, at[0], base, 32], d, 32);
      ownPid = rep.r > 0 && rep.out ? new TextDecoder().decode(rep.out.subarray(0, rep.r)) : '';
    }
    return k[1] === ownPid;
  };
  // a call with no pointers
  const plain = (nr, a) => call(nr, a).r;
  // one path in, nothing out: build the a[] with fn(pathPtr)
  const path1 = (m, p, nr, fn) => {
    const { d, at } = pack(0, cstr(m, p));
    return call(nr, fn(at[0]), d).r;
  };
  const statAt = (m, dirfd, p, st, flags) => {
    const { d, at } = pack(144, cstr(m, p)),
      rep = call(262, [dirfd, at[0], base, flags], d, 144);
    if (rep.r === 0 && rep.out) putAt(m, st, rep.out.subarray(0, 144));
    return rep.r;
  };
  const readInto = (m, nr, fd, buf, n, off) => {
    // X86-WINE-NEXT: read with two or more green threads only tries (once: AGAIN instead of waiting in the Worker) and
    // the thread is parked as for sockets (waitCall), so the others go on (Wine: a thread waits on its server pipe)
    const c = Math.min(n, CH),
      a = nr === 17 ? [fd, base, c, off] : [fd, base, c],
      once = (t) => {
        const rep = call(nr, a, null, c, !!t);
        if (rep.r > 0 && rep.out) putAt(m, buf, rep.out.subarray(0, rep.r));
        return rep.r;
      };
    return nr === 0 ? waitCall(m, once, fd, 1) : once(0);
  };
  const writeFrom = (m, nr, fd, buf, n, off) => {
    const c = Math.min(n, CH),
      { d } = pack(0, bytesAt(m, buf, c));
    return call(nr, nr === 18 ? [fd, base, c, off] : [fd, base, c], d).r;
  };
  const iov = (m, p, cnt) => {
    const v = [];
    for (let i = 0; i < cnt; i++) {
      const e = lin(p + BigInt(i * 16));
      v.push([m.dv.getBigUint64(e, true), Number(m.dv.getBigUint64(e + 8, true))]);
    }
    return v;
  };

  // X86-M4b: clone(CLONE_VM|CLONE_VFORK) / vfork, as posix_spawn and system() use them. The child runs in place
  // (the parent waits anyway): its registers are saved, its dup2/close/chdir are recorded instead of done, and its
  // execve becomes one SPAWN-FAST call (nr 1001: fork + dup2 + chdir + execve in the stub). Then the parent goes on
  // with the child's pid. A real fork (copy of the memory): forkCall below (X86-M5).
  const XMM = 256,
    NOPID = 0x7ffffff0;
  const restore = (m, v) => {
    m.q.set(v.q);
    m.u8.set(v.xmm, XMM);
    m.vfork = null;
  };
  const strs = (m, p) => {
    const o = [];
    for (let i = 0; p; i++) {
      const e = m.dv.getBigUint64(lin(p + BigInt(i * 8)), true);
      if (!e) break;
      o.push(cstr(m, e));
    }
    return o;
  };
  // X86-GLIBC: the environment a program passes to execve, with what x86-worker.js added for this x86 program put back as the
  // shell had it (remote.envSwap: added "NAME=value" -> the shell's "NAME=value" or null). gcompat's loader preloads libgcompat
  // for its own program only; an aarch64 child (system()'s /bin/sh) must not get an x86-64 library to preload.
  const envOf = (m, p) => {
    const ev = strs(m, p),
      sw = remote.envSwap;
    if (!sw) return ev;
    const dec = new TextDecoder();
    return ev.flatMap((b) => {
      const k = dec.decode(b.subarray(0, -1));
      if (!sw.has(k)) return [b];
      const o = sw.get(k);
      return o == null ? [] : [enc.encode(o + '\0')];
    });
  };
  // X86-WINE-PAGE step 4: in Wine mode (x86-worker.js X86_MEM=wine) an execve of an x86-64 ELF stays on x86jit, in the
  // same mode: it becomes an execve of the guest stub on that file, as `x86run` does (`inkwasi FILE ARGV0 ARGS...`), with
  // X86_MEM=wine kept in the environment. Otherwise the kernel's binfmt_misc would give it to qemu-x86_64. Any other file
  // (a script, an aarch64 program) and every execve outside Wine mode go to the kernel unchanged.
  const STUB = enc.encode('/usr/lib/inksoc/inkwasi\0'),
    WINE_ENV = enc.encode('X86_MEM=wine\0');
  const isX86Elf = (path) => {
    const { d, at } = pack(64, path),
      fd = call(257, [AT_FDCWD, at[0], 0x80000, 0], d).r; // O_RDONLY|O_CLOEXEC
    if (fd < 0) return false;
    const rep = call(17, [fd, base, 64, 0], null, 64);
    plain(3, [fd]);
    const h = rep.r >= 20 && rep.out;
    // \x7fELF, 64-bit, little-endian, e_machine 62 (x86-64)
    return !!h && h[0] === 0x7f && h[1] === 0x45 && h[2] === 0x4c && h[3] === 0x46 && h[4] === 2 && h[18] === 62;
  };
  const wineExec = (path, av, ev, cwd) => {
    if (!remote.wine) return null;
    let p = new TextDecoder().decode(path.subarray(0, -1));
    if (!p.startsWith('/')) p = `${cwd || remote.cwd() || ''}/${p}`;
    const abs = enc.encode(p + '\0');
    if (!isX86Elf(abs)) return null;
    const dec = new TextDecoder(),
      env = ev.filter((b) => !dec.decode(b).startsWith('X86_MEM='));
    return [STUB, [STUB, abs, ...(av.length ? av : [path])], [...env, WINE_ENV]];
  };
  const inChild = (m, nr, A) => {
    const v = m.vfork,
      a = A.map(sx);
    const res = (fd) => (fd >= 0 && fd <= 2 && v.fd[fd] !== -1 ? v.fd[fd] : fd);
    switch (nr) {
      case 33:
      case 292: {
        const o = sx32(A[0]),
          n = sx32(A[1]);
        if (n >= 0 && n <= 2) v.fd[n] = res(o);
        return n;
      } // dup2/dup3: recorded for 0..2
      case 3:
        return 0; // close: the parent's descriptors stay open
      case 80:
        v.cwd = cstr(m, A[0]);
        return 0;
      case 81:
        return 0; // fchdir: not carried over
      case 59: {
        // execve: the whole spawn in the stub
        let path = cstr(m, A[0]),
          av = strs(m, A[1]),
          ev = envOf(m, A[2]);
        if (!av.length) av.push(path);
        const wx = wineExec(path, av, ev, v.cwd && new TextDecoder().decode(v.cwd.subarray(0, -1)));
        if (wx) [path, av, ev] = wx;
        const head = new Uint8Array(12),
          hv = new DataView(head.buffer);
        for (let i = 0; i < 3; i++) hv.setInt32(i * 4, v.fd[i], true);
        const all = [head, v.cwd || new Uint8Array(1), path, ...av, ...ev],
          d = new Uint8Array(all.reduce((n, b) => n + b.length, 0));
        let o = 0;
        for (const b of all) {
          d.set(b, o);
          o += b.length;
        }
        if (d.length > CH) return -7; // E2BIG
        const r = call(1001, [1, av.length, ev.length], d).r;
        if (r < 0) return r; // the child goes on to its error path
        restore(m, v);
        return r; // the parent, with the pid
      }
      case 60:
      case 231: {
        // the child ended without exec. X86-BRIDGE-SIG: the parent's wait4 gets it first (a process the child forked meanwhile,
        // e.g. busybox timeout's watcher, is the stub's child here: wait4(-1) must not wait for it), with its SIGCHLD
        const st = (Number(A[0]) & 0xff) << 8;
        restore(m, v);
        (m.vforkDone ||= []).push([NOPID, st]);
        queue(m, 17, infoOf(17, 1, NOPID, st >> 8));
        return NOPID;
      }
      default:
        return undefined;
    }
  };
  // X86-M5: a real fork. The stub forks the guest process first (nr 57: the child stub connects again and waits for
  // calls); then the used memory and the CPU state go to the host, which runs the child's machine (restoreFork) with
  // that pid. Past the host's cap of live children: EAGAIN, before any guest process is made.
  const forkCall = (m, flags, A) => {
    if (!host.fork) return ENOSYS;
    if (host.forkOk && !host.forkOk()) return -11;
    const pid = call(57, []).r;
    if (pid <= 0) return pid || ENOSYS;
    const t0 = performance.now(),
      s = forkSnapshot(m);
    s.snapMs = performance.now() - t0; // X86-FORK-POOL: the copy's cost, for the page's fork counters
    s.child = {
      stack: flags && A[1] ? A[1] : 0n,
      tls: flags & 0x80000 ? A[4] : 0n,
      ctid: flags & 0x1000000 ? A[3] : 0n,
      pid,
    };
    if (flags & 0x100000 && A[2]) m.dv.setInt32(lin(A[2]), pid, true); // CLONE_PARENT_SETTID
    const r = host.fork(s, pid);
    if (r < 0) {
      plain(62, [pid, 9]); // the host could not run it: the child stub must not wait forever
      plain(61, [pid, 0, 0, 0]);
      return r;
    }
    return pid;
  };
  // clone/vfork, fork, wait4 and execve of the program (X86-M4b)
  const spawnCall = (m, nr, A) => {
    const a = A.map(sx);
    switch (nr) {
      case 56:
      case 58: {
        // clone, vfork
        const flags = nr === 58 ? 0x4100 : a[0];
        if (!(flags & 0x10100)) return forkCall(m, flags, A); // no CLONE_VM, no CLONE_THREAD: a fork (glibc's fork is a clone)
        if ((flags & 0x4100) !== 0x4100 || flags & 0x10000 || m.vfork) return ENOSYS; // only CLONE_VM|CLONE_VFORK, not threads, not nested
        m.vfork = { q: m.q.slice(), xmm: m.u8.slice(XMM, XMM + 256), fd: [-1, -1, -1], cwd: null };
        if (nr === 56 && A[1]) m.q[4] = A[1]; // the child's stack
        return 0;
      }
      case 57:
        return forkCall(m, 0, A);
      case 61: {
        // wait4(pid, status, options, rusage): no rusage; a vfork child that ended without exec first (inChild)
        const k = (m.vforkDone || []).findIndex(([p]) => a[0] === -1 || a[0] === p);
        if (k >= 0) {
          const [p, st] = m.vforkDone.splice(k, 1)[0];
          if (A[1]) m.dv.setInt32(lin(A[1]), st, true);
          return p;
        }
        const rep = call(61, [a[0], base, a[2], 0], null, 4);
        if (rep.r > 0 && A[1] && rep.out) putAt(m, A[1], rep.out.subarray(0, 4));
        return rep.r;
      }
      case 59: {
        // execve of the whole program: the stub becomes the new program; x86jit ends here
        let path = cstr(m, A[0]),
          av = strs(m, A[1]),
          ev = envOf(m, A[2]);
        const wx = wineExec(path, av, ev);
        if (wx) [path, av, ev] = wx;
        const { d, at } = pack(0, path, ...av, ...ev),
          ptr = new Uint8Array((av.length + ev.length + 2) * 8),
          pv = new DataView(ptr.buffer);
        av.forEach((_, i) => pv.setBigUint64(i * 8, BigInt(at[1 + i]), true));
        ev.forEach((_, i) => pv.setBigUint64((av.length + 1 + i) * 8, BigInt(at[1 + av.length + i]), true));
        const all = new Uint8Array(d.length + ptr.length);
        all.set(d);
        all.set(ptr, d.length);
        if (all.length > CH) return -7;
        if (m.shm) shmExit(m); // X86-BRIDGE-SHM: written back while the kept descriptors exist (the maps go with the exec)
        const pa = base + d.length,
          r = call(59, [at[0], pa, pa + (av.length + 1) * 8], all).r;
        if (r === -5 || r === 0) {
          m.exited = 0;
          return 0;
        } // the stub is gone: the new program runs in its place
        return r;
      }
      default:
        return undefined;
    }
  };

  function remoteB(m, nr, A) {
    const a = A.map(sx),
      fd = sx32(A[0]);
    switch (nr) {
      case 16: {
        // ioctl: only the terminal ones a program asks at start
        const req = a[1] >>> 0;
        if (req === 0x5413 || req === 0x5401) {
          // TIOCGWINSZ (8 bytes), TCGETS (struct termios, 36 bytes on both)
          const n = req === 0x5413 ? 8 : 36,
            rep = call(16, [fd, req, base], null, n);
          if (rep.r === 0 && rep.out) putAt(m, A[2], rep.out.subarray(0, n));
          return rep.r;
        }
        if (req >= 0x5402 && req <= 0x5404) return call(16, [fd, req, base], bytesAt(m, A[2], 36)).r; // TCSETS*
        if (req === 0x540f || req === 0x5410) return ENOTTY; // TIOCGPGRP / TIOCSPGRP: no job control yet
        return ENOTTY;
      }
      case 35: {
        // nanosleep(req, rem): rem is written when a signal cut it (EINTR, X86-BRIDGE-SIG)
        const rep = call(35, [base, A[1] ? base + 16 : 0], bytesAt(m, A[0], 16), A[1] ? 32 : 0);
        if (rep.r === -4 && A[1] && rep.out) putAt(m, A[1], rep.out.subarray(16, 32));
        return rep.r;
      }
      case 32:
        return plain(72, [fd, 0, 0]); // dup = fcntl F_DUPFD 0
      case 33:
        remote.forget(a[1]);
        return plain(33, [fd, a[1]]);
      case 292:
        remote.forget(a[1]);
        return a[2] ? ENOSYS : plain(33, [fd, a[1]]); // dup3 without O_CLOEXEC
      case 22:
      case 293: {
        // pipe, pipe2
        const rep = call(293, [base, nr === 22 ? 0 : a[1]], null, 8);
        if (rep.r === 0 && rep.out) putAt(m, A[0], rep.out.subarray(0, 8));
        return rep.r;
      }
      case 72:
        return a[1] <= 4 || a[1] === 1030 ? plain(72, [fd, a[1], a[2]]) : 0; // fcntl: F_DUPFD..F_SETFL, F_DUPFD_CLOEXEC; locks = 0
      case 77:
        return plain(77, [fd, a[1]]);
      case 79: {
        // getcwd
        const rep = call(79, [base, a[1]], null, a[1]);
        if (rep.r > 0 && rep.out) putAt(m, A[0], rep.out.subarray(0, rep.r));
        return rep.r;
      }
      case 80:
        return path1(m, A[0], 80, (p) => [p]);
      case 81: {
        // X86-WINE-PAGE step 4, Wine mode only: fchdir(fd), which the stub does not make, as chdir to the directory the
        // guest names in /proc/self/fd/N (wineserver: fchdir(config_dir_fd)). Outside Wine mode: x86jit's ENOSYS, as before.
        if (!remote.wine) return undefined;
        const { d, at } = pack(4096, enc.encode(`/proc/self/fd/${fd}\0`)),
          rep = call(267, [AT_FDCWD, at[0], base, 4096], d, 4096);
        if (rep.r < 0) return rep.r === -2 ? -9 : rep.r; // no such fd: EBADF
        if (!rep.out || rep.out[0] !== 0x2f) return -20; // not a directory (a pipe, a socket): ENOTDIR
        const dir = new Uint8Array(rep.r + 1);
        dir.set(rep.out.subarray(0, rep.r));
        const p = pack(0, dir);
        return call(80, [p.at[0]], p.d).r;
      }
      case 87:
        return path1(m, A[0], 263, (p) => [AT_FDCWD, p, 0]);
      case 84:
        return path1(m, A[0], 263, (p) => [AT_FDCWD, p, 0x200]);
      case 263:
        return path1(m, A[1], 263, (p) => [fd, p, a[2]]);
      case 83:
        return path1(m, A[0], 258, (p) => [AT_FDCWD, p, a[1]]);
      case 258:
        return path1(m, A[1], 258, (p) => [fd, p, a[2]]);
      case 90:
        return path1(m, A[0], 268, (p) => [AT_FDCWD, p, a[1]]);
      case 268:
        return path1(m, A[1], 268, (p) => [fd, p, a[2]]);
      case 91:
        return plain(91, [fd, a[1]]);
      case 82:
      case 264:
      case 316: {
        // rename, renameat, renameat2 (no flags)
        if (nr === 316 && a[4]) return ENOSYS;
        const two = nr === 82,
          { d, at } = pack(0, cstr(m, two ? A[0] : A[1]), cstr(m, two ? A[1] : A[3]));
        return call(264, [two ? AT_FDCWD : fd, at[0], two ? AT_FDCWD : sx32(A[2]), at[1]], d).r;
      }
      default:
        return remoteC(m, nr, A);
    }
  }

  function remoteC(m, nr, A) {
    const a = A.map(sx),
      fd = sx32(A[0]);
    switch (nr) {
      case 88:
      case 266: {
        // X86-WINE-NEXT: symlink, symlinkat (Wine makes its prefix's dosdevices/c: -> ../drive_c with it); was ENOSYS
        const { d, at } = pack(0, cstr(m, A[0]), cstr(m, nr === 88 ? A[1] : A[2]));
        return call(266, [at[0], nr === 88 ? AT_FDCWD : fd, at[1]], d).r;
      }
      case 89:
      case 267: {
        // readlink(at): /proc/self/exe stays x86jit's (the program, not the stub)
        const p = nr === 89 ? A[0] : A[1],
          s = cstr(m, p),
          buf = nr === 89 ? A[1] : A[2],
          n = nr === 89 ? a[2] : a[3];
        const name = new TextDecoder().decode(s.subarray(0, -1));
        // PROTON-P1: musl's realpath reads one component at a time: /proc/self -> "123", then /proc/123/exe, which the guest
        // answers with the stub (/usr/lib/inksoc/inkwasi); Wine then looks for ntdll.so beside the stub. Every name of this
        // process's own exe stays x86jit's: self, thread-self and its pid as the guest gives it.
        if (isOwnExe(name)) return undefined;
        // X86-GLIBC-EXE: libgcompat's readlink("/proc/self/exe") first does realpath(LINKER), LINKER = /lib/ld-musl-x86_64.so.1
        // (musl's realpath only calls readlink per component). x86-worker.js runs that loader from the sysroot, so here the
        // guest's (aarch64) /lib has none: ENOENT, and libgcompat gave -1 (exe empty). Only this exact path, only readlink and
        // readlinkat, and only when x86-worker.js chose gcompat (remote.linker = <root>/lib/ld-musl-x86_64.so.1) is asked of the
        // sysroot's file instead: a regular file, EINVAL, as on an x86-64 Alpine; then the real readlink gives the program's path.
        const p2 =
          name === '/lib/ld-musl-x86_64.so.1' && remote.linker ? new TextEncoder().encode(remote.linker + '\0') : s;
        const { d, at } = pack(n, p2),
          rep = call(267, [nr === 89 ? AT_FDCWD : fd, at[0], base, n], d, n);
        if (rep.r > 0 && rep.out) putAt(m, buf, rep.out.subarray(0, rep.r));
        return rep.r;
      }
      case 217: {
        // getdents64 (x86-64 and aarch64 share struct linux_dirent64)
        const c = Math.min(a[2], CH),
          rep = call(217, [fd, base, c], null, c);
        if (rep.r > 0 && rep.out) putAt(m, A[1], rep.out.subarray(0, rep.r));
        return rep.r;
      }
      case 280: {
        // utimensat(dirfd, path or NULL, times or NULL, flags)
        const ins = [],
          ptr = [];
        let k = 0;
        if (A[1]) {
          ins.push(cstr(m, A[1]));
          ptr.push(k++);
        } else ptr.push(-1);
        if (A[2]) {
          ins.push(bytesAt(m, A[2], 32));
          ptr.push(k++);
        } else ptr.push(-1);
        const { d, at } = pack(0, ...ins);
        return call(280, [fd, ptr[0] < 0 ? 0 : at[ptr[0]], ptr[1] < 0 ? 0 : at[ptr[1]], a[3]], d).r;
      }
      case 62:
        return plain(62, [a[0], a[1]]); // kill: the kernel routes it (this program's own pid is the stub's)
      // X86-BRIDGE-SIG: the kernel's answers and timers; a signal to another process's thread (own threads: os/sigsys.mjs)
      case 110: // getppid; a vfork child (run in place, X86-M4b) is this program's child: its parent is this process
        return m.vfork && m.pid ? m.pid : plain(110, []);
      case 200:
        return plain(200, [a[0], a[1]]);
      case 234:
        return plain(234, [a[0], a[1], a[2]]);
      case 37:
        return plain(37, [a[0] >>> 0]); // alarm: the stub's ITIMER_REAL, so SIGALRM comes from the kernel
      case 36: {
        const rep = call(36, [a[0], base], null, 32);
        if (rep.r === 0 && rep.out) putAt(m, A[1], rep.out.subarray(0, 32));
        return rep.r;
      }
      case 38: {
        // setitimer(which, new, old): struct itimerval is the same on both
        const rep = call(38, [a[0], base, A[2] ? base + 32 : 0], bytesAt(m, A[1], 32), A[2] ? 64 : 0);
        if (rep.r === 0 && A[2] && rep.out) putAt(m, A[2], rep.out.subarray(32, 64));
        return rep.r;
      }
      case 95:
        return plain(95, [a[0]]);
      default:
        return remoteS(m, nr, A);
    }
  }

  // X86-BRIDGE-UNIX: sockets (AF_UNIX and the rest the guest kernel has) are the stub's, as files are. Every struct
  // (sockaddr, msghdr, iovec, cmsghdr, ucred, int options) has the same layout on x86-64 and aarch64, so it is copied
  // into the stub's buffer with its pointers turned into buffer addresses. Descriptors in SCM_RIGHTS are the stub's
  // descriptors, which are the program's: nothing to translate. A call that may wait (accept, recvmsg, sendmsg) blocks
  // in the stub; with two or more green threads it only tries (a[5] = 1: AGAIN if it would block) and the thread is
  // parked (os/threads.mjs blockOn) and tried again every PARK_MS, so the program's other threads go on.
  const u64At = (m, p) => m.dv.getBigUint64(lin(p), true);
  const say = (t) => call(1, [2, base, t.length], enc.encode(t));
  const waitCall = (m, attempt, fd = -1, ev = 1) => parkCall(m, attempt, fd, ev, say);
  // sendmsg/recvmsg in the stub's buffer: [msghdr 56][iovec 16][name][control][data], one iovec for all the data.
  // h = { nameP, nameN, vec: [[ptr, len]...], ctlP, ctlN }; done(out view) writes a recvmsg's lengths and flags back.
  const msgCall = (m, nr, fd, h, flags, done) => {
    const nl = h.nameP ? Math.min(h.nameN, 128) : 0,
      cl = h.ctlP ? Math.min(h.ctlN, 65536) : 0,
      head = 72 + ((nl + 7) & ~7),
      dOff = head + ((cl + 7) & ~7),
      tot = h.vec.reduce((s, x) => s + x[1], 0),
      dl = Math.max(0, Math.min(tot, CH - dOff));
    const send = nr === 46,
      b = new Uint8Array(send ? dOff + dl : dOff),
      v = new DataView(b.buffer);
    v.setBigUint64(0, nl ? BigInt(base + 72) : 0n, true);
    v.setUint32(8, nl, true);
    v.setBigUint64(16, BigInt(base + 56), true);
    v.setBigUint64(24, 1n, true);
    v.setBigUint64(32, cl ? BigInt(base + head) : 0n, true);
    v.setBigUint64(40, BigInt(cl), true);
    v.setBigUint64(56, BigInt(base + dOff), true);
    v.setBigUint64(64, BigInt(dl), true);
    if (send) {
      if (nl) b.set(bytesAt(m, h.nameP, nl), 72);
      if (cl) b.set(bytesAt(m, h.ctlP, cl), head);
      let o = dOff;
      for (const [p, l] of h.vec) {
        const k = Math.min(l, dOff + dl - o);
        if (k <= 0) break;
        b.set(bytesAt(m, p, k), o);
        o += k;
      }
      return waitCall(m, (w) => call(46, [fd, base, flags, 0, 0, w], b).r, fd, 4);
    }
    const recv = (w) => {
      const rep = call(47, [fd, base, flags, 0, 0, w], b, dOff + dl);
      if (rep.r < 0 || !rep.out) return rep.r;
      const o = rep.out,
        ov = new DataView(o.buffer, o.byteOffset, o.length),
        gotN = ov.getUint32(8, true),
        gotC = Number(ov.getBigUint64(40, true));
      if (nl) putAt(m, h.nameP, o.subarray(72, 72 + Math.min(gotN, nl)));
      if (cl && gotC) putAt(m, h.ctlP, o.subarray(head, head + Math.min(gotC, cl)));
      const got = Math.min(rep.r, dl); // more with MSG_TRUNC: the rest was not received
      let k = 0;
      for (const [p, l] of h.vec) {
        if (k >= got) break;
        const n = Math.min(l, got - k);
        putAt(m, p, o.subarray(dOff + k, dOff + k + n));
        k += n;
      }
      done(gotN, gotC, ov.getInt32(48, true));
      return rep.r;
    };
    return waitCall(m, recv, fd, 1);
  };
  // the program's struct msghdr (56 bytes, the same on both)
  const msgOf = (m, M) => ({
    nameP: u64At(m, M),
    nameN: m.dv.getUint32(lin(M + 8n), true),
    vec: iov(m, u64At(m, M + 16n), Number(u64At(m, M + 24n))),
    ctlP: u64At(m, M + 32n),
    ctlN: Number(u64At(m, M + 40n)),
  });
  // accept4, getsockname, getpeername: an address out, its length in and out; the buffer: [address 128][u32 length]
  const addrOut = (m, nr, A, extra) => {
    const fd = sx32(A[0]),
      n = A[1] && A[2] ? Math.min(m.dv.getUint32(lin(A[2]), true), 128) : 0,
      d = new Uint8Array(132);
    new DataView(d.buffer).setUint32(128, n, true);
    const go = (w) => {
      const rep = call(nr, [fd, n ? base : 0, n ? base + 128 : 0, ...extra, w], d, 132);
      if (rep.r >= 0 && n && rep.out) {
        const got = new DataView(rep.out.buffer, rep.out.byteOffset + 128, 4).getUint32(0, true);
        putAt(m, A[1], rep.out.subarray(0, Math.min(got, n)));
        m.dv.setUint32(lin(A[2]), got, true);
      }
      return rep.r;
    };
    return nr === 288 ? waitCall(m, go, fd, 1) : go(0);
  };
  function remoteS(m, nr, A) {
    const a = A.map(sx),
      fd = sx32(A[0]);
    switch (nr) {
      case 319: {
        // X86-BRIDGE-SHM, Wine mode only: memfd_create(name, flags) in the stub, a real kernel memfd (SCM_RIGHTS stays real)
        if (!remote.wine) return undefined;
        const { d, at } = pack(0, cstr(m, A[0]));
        return call(319, [at[0], a[1]], d).r;
      }
      case 41: // socket(domain, type, protocol): SOCK_NONBLOCK and SOCK_CLOEXEC are the same numbers on both
        return plain(41, [a[0], a[1], a[2]]);
      case 53: {
        // socketpair
        const rep = call(53, [a[0], a[1], a[2], base], null, 8);
        if (rep.r === 0 && rep.out) putAt(m, A[3], rep.out.subarray(0, 8));
        return rep.r;
      }
      case 42: // connect, bind
      case 49: {
        const n = Math.min(a[2] >>> 0, 128);
        return call(nr, [fd, base, n], bytesAt(m, A[1], n)).r;
      }
      case 50:
        return plain(50, [fd, a[1]]);
      case 48:
        return plain(48, [fd, a[1]]);
      case 43: // accept = accept4 with no flags
        return addrOut(m, 288, A, [0, 0]);
      case 288:
        return addrOut(m, 288, A, [a[3], 0]);
      case 51:
      case 52:
        return addrOut(m, nr, A, []);
      case 54: {
        // setsockopt(fd, level, name, value, len)
        const n = Math.min(a[4] >>> 0, 4096),
          { d, at } = pack(0, bytesAt(m, A[3], n));
        return call(54, [fd, a[1], a[2], n ? at[0] : 0, n], d).r;
      }
      case 55: {
        // getsockopt(fd, level, name, value, *len)
        const n = A[4] ? Math.min(m.dv.getUint32(lin(A[4]), true), 4096) : 0,
          d = new Uint8Array(4100);
        new DataView(d.buffer).setUint32(4096, n, true);
        const rep = call(55, [fd, a[1], a[2], base, base + 4096], d, 4100);
        if (rep.r === 0 && rep.out && A[4]) {
          const got = new DataView(rep.out.buffer, rep.out.byteOffset + 4096, 4).getUint32(0, true);
          putAt(m, A[3], rep.out.subarray(0, Math.min(got, n)));
          m.dv.setUint32(lin(A[4]), got, true);
        }
        return rep.r;
      }
      case 46:
      case 47: {
        // sendmsg, recvmsg
        const M = A[1];
        return msgCall(m, nr, fd, msgOf(m, M), a[2], (gotN, gotC, fl) => {
          if (m.dv.getBigUint64(lin(M), true)) m.dv.setUint32(lin(M + 8n), gotN, true);
          if (m.dv.getBigUint64(lin(M + 32n), true)) m.dv.setBigUint64(lin(M + 40n), BigInt(gotC), true);
          m.dv.setInt32(lin(M + 48n), fl, true);
        });
      }
      case 44: // sendto(fd, buf, n, flags, addr, addrlen) = sendmsg with one iovec
        return msgCall(m, 46, fd, { nameP: A[4], nameN: a[4] ? a[5] >>> 0 : 0, vec: [[A[1], a[2]]], ctlP: 0n }, a[3]);
      case 45: {
        // recvfrom(fd, buf, n, flags, addr, *addrlen) = recvmsg with one iovec
        const lenP = A[4] ? A[5] : 0n,
          nameN = lenP ? m.dv.getUint32(lin(lenP), true) : 0;
        return msgCall(m, 47, fd, { nameP: lenP ? A[4] : 0n, nameN, vec: [[A[1], a[2]]], ctlP: 0n }, a[3], (gotN) => {
          if (lenP) m.dv.setUint32(lin(lenP), gotN, true);
        });
      }
      default:
        return undefined; // x86jit's own (memory, clocks, exit, ...)
    }
  }

  // X86-BRIDGE-SIG: dispositions and masks changed since the last call: the stub catches/ignores in step first (not for a
  // fork or spawn, which musl makes with every signal blocked for a moment: that would cost two calls each time)
  const NOSYNC = new Set([56, 57, 58, 59]);
  const before = (m, nr, fd) => {
    if (m.sigDirty && !m.vfork && !NOSYNC.has(nr)) remote.sigSync(m);
    if (m.shm && (nr === 0 || nr === 17 || nr === 19)) shmFlushFd(m, fd); // X86-BRIDGE-SHM: the kernel answers what the maps hold
  };
  const remote = function remote(m, nr, A) {
    const a = A.map(sx),
      fd = sx32(A[0]);
    before(m, nr, fd);
    if (m.vfork) {
      const r = inChild(m, nr, A);
      if (r !== undefined) return r;
    }
    const r4 = spawnCall(m, nr, A);
    if (r4 !== undefined) return r4;
    switch (nr) {
      case 0:
        return readInto(m, 0, fd, A[1], a[2], 0);
      case 17:
        return readInto(m, 17, fd, A[1], a[2], a[3]);
      case 1:
        return writeFrom(m, 1, fd, A[1], a[2], 0);
      case 18:
        return writeFrom(m, 18, fd, A[1], a[2], a[3]);
      case 19: {
        // readv: one read, then spread over the vectors
        const v = iov(m, A[1], a[2]),
          tot = v.reduce((s, x) => s + x[1], 0),
          c = Math.min(tot, CH);
        const rep = call(0, [fd, base, c], null, c);
        if (rep.r <= 0 || !rep.out) return rep.r;
        let o = 0;
        for (const [p, l] of v) {
          if (o >= rep.r) break;
          const k = Math.min(l, rep.r - o);
          putAt(m, p, rep.out.subarray(o, o + k));
          o += k;
        }
        return rep.r;
      }
      case 20: {
        // writev: one write of the joined vectors (an empty vector is skipped: musl's flush sends [empty buffer, data])
        const v = iov(m, A[1], a[2]),
          parts = [];
        let tot = 0;
        for (const [p, l] of v) {
          if (tot >= CH) break;
          const k = Math.min(l, CH - tot);
          if (k <= 0) continue;
          parts.push(bytesAt(m, p, k));
          tot += k;
        }
        const j = new Uint8Array(tot);
        let o = 0;
        for (const b of parts) {
          j.set(b, o);
          o += b.length;
        }
        return call(1, [fd, base, tot], j).r;
      }
      case 2: {
        const { d, at } = pack(0, openName(cstr(m, A[0]), m, remote.wine));
        return call(257, [AT_FDCWD, at[0], a[1], a[2]], d).r;
      } // open
      case 257: {
        const { d, at } = pack(0, openName(cstr(m, A[1]), m, remote.wine));
        return call(257, [fd, at[0], a[2], a[3]], d).r;
      } // openat
      case 3:
        return (remote.forget(fd), plain(3, [fd]));
      case 8:
        return plain(8, [fd, a[1], a[2]]);
      case 5: {
        const rep = call(5, [fd, base], null, 144);
        if (rep.r === 0 && rep.out) putAt(m, A[1], rep.out.subarray(0, 144));
        return rep.r;
      }
      case 4:
        return statAt(m, AT_FDCWD, A[0], A[1], 0);
      case 6:
        return statAt(m, AT_FDCWD, A[0], A[1], 0x100);
      case 262: {
        if (a[3] & 0x1000) {
          const p = lin(A[1]);
          if (m.u8[p] === 0) return remote(m, 5, [A[0], A[2]]);
        } // AT_EMPTY_PATH = fstat
        return statAt(m, fd, A[1], A[2], a[3]);
      }
      case 21:
      case 269: {
        // access/faccessat: the stub has no access; exists = stat answers 0 (the program runs as root)
        const { d, at } = pack(144, cstr(m, nr === 21 ? A[0] : A[1]));
        return call(262, [nr === 21 ? AT_FDCWD : fd, at[0], base, 0], d, 144).r;
      }
      case 7: {
        // poll(fds, n, ms): the fds are read and written
        const n = a[1] * 8,
          rep = call(7, [base, a[1], a[2]], bytesAt(m, A[0], n), n);
        if (rep.r >= 0 && rep.out) putAt(m, A[0], rep.out.subarray(0, n));
        return rep.r;
      }
      default:
        return remoteB(m, nr, A);
    }
  };
  remote.pollFds = (fds, ms) => stubPoll(call, base, fds, ms);
  // X86-M4: mmap of a file = x86jit's zeroed pages filled by pread through the stub (a private copy).
  // A shared writable mapping cannot stay in step with the file from here: ENODEV.
  remote.mmapFile = (m, fd, off, n, at, prot, flags) => {
    if ((flags & 3) === 1 && prot & 2) return ENODEV;
    for (let done = 0; done < n; ) {
      const r = readInto(m, 17, fd, at + BigInt(done), n - done, off + done);
      if (r < 0) return done ? 0 : r;
      if (r === 0) break; // past the end of the file: the rest stays zero
      done += r;
    }
    return 0;
  };
  // X86-BRIDGE-SHM (os/shm.mjs): the file calls of shared maps. keep = a descriptor of its own (close-on-exec, 512 or
  // above, out of the program's usual range) so the object can be written back after the program closed its own.
  // fstat(fd, cached): the answer kept per descriptor until it is closed (reads of other files ask once each).
  const stCache = new Map();
  remote.io = {
    fstat(fd, cached = false) {
      if (cached && stCache.has(fd)) return stCache.get(fd);
      const rep = call(5, [fd, base], null, 144);
      const o = { r: rep.r };
      if (rep.r === 0 && rep.out) {
        const v = new DataView(rep.out.buffer, rep.out.byteOffset, 144);
        Object.assign(o, {
          dev: v.getBigUint64(0, true),
          ino: v.getBigUint64(8, true),
          mode: v.getUint32(24, true),
          size: Number(v.getBigInt64(48, true)),
        });
      }
      if (cached) stCache.set(fd, o);
      return o;
    },
    pread(fd, off, n) {
      const c = Math.min(n, CH),
        rep = call(17, [fd, base, c, off], null, c);
      return rep.r > 0 && rep.out ? rep.out.slice(0, rep.r) : rep.r;
    },
    pwrite: (fd, off, b) => call(18, [fd, base, b.length, off], b).r,
    keep: (fd) => plain(72, [fd, 1030, 512]),
    close: (fd) => plain(3, [fd]),
  };
  remote.forget = (fd) => stCache.delete(fd);
  sigCalls(remote, call, base);
  // the guest's current directory (the program's), or null
  remote.cwd = () => {
    const rep = call(79, [base, 4096], null, 4096);
    return rep.r > 1 && rep.out ? new TextDecoder().decode(rep.out.subarray(0, rep.r - 1)) : null;
  };
  // the whole of a guest file (the interpreter of a dynamic ELF), or a negative errno
  remote.readFile = (path) => {
    const { d, at } = pack(0, enc.encode(path + '\0')),
      fd = call(257, [AT_FDCWD, at[0], 0x80000, 0], d).r; // O_RDONLY|O_CLOEXEC
    if (fd < 0) return fd;
    const parts = [];
    let size = 0,
      err = 0;
    for (;;) {
      const rep = call(17, [fd, base, CH, size], null, CH);
      if (rep.r < 0) {
        err = rep.r;
        break;
      }
      if (rep.r === 0 || !rep.out) break;
      parts.push(rep.out.slice(0, rep.r));
      size += rep.r;
      if (size > 64 << 20) {
        err = -27;
        break;
      } // EFBIG
    }
    plain(3, [fd]);
    if (err) return err;
    const b = new Uint8Array(size);
    let o = 0;
    for (const p of parts) {
      b.set(p, o);
      o += p.length;
    }
    return b;
  };
  return remote;
}

// X86-BRIDGE-SIG: the stub's signal calls (inkwasi.c sigset, sigtake, sigdie). sigInit once per program, at its first signal
// call: from then on the stub catches what the program handles; signals ignored when it started (`nohup`, `&`) stay ignored.
function sigCalls(remote, call, base) {
  remote.sigInit = (m) => {
    if (m.sigUp) return;
    const rep = call(1005, [0, 0, 1, base], null, 16);
    m.sigUp = rep.r === 0 ? 1 : -1; // -1: an older stub (ENOSYS), signals stay as they were
    if (m.sigUp < 0 || !rep.out) return;
    const v = new DataView(rep.out.buffer, rep.out.byteOffset, 16),
      ign = v.getBigUint64(0, true);
    m.sigact = m.sigact || {};
    for (let s = 1; s <= 64; s++)
      if (ign & (1n << BigInt(s - 1)) && !(m.sigact[s] && m.sigact[s][0])) m.sigact[s] = [1n, 0n, 0n, 0n];
    const t = th(m);
    t.sigmask = (t.sigmask || 0n) | (v.getBigUint64(8, true) & ~UNBLOCKABLE);
    m.sigCfg = [0n, ign];
    m.sigDirty = true;
  };
  remote.sigSync = (m) => {
    m.sigDirty = false;
    if (m.sigUp !== 1) return;
    const [c, i] = sigConfig(m);
    if (m.sigCfg && m.sigCfg[0] === c && m.sigCfg[1] === i) return;
    m.sigCfg = [c, i];
    const d = new Uint8Array(16),
      v = new DataView(d.buffer);
    v.setBigUint64(0, c, true);
    v.setBigUint64(8, i, true);
    call(1005, [base, 0, 0], d);
  };
  remote.sigTake = () => {
    const rep = call(1006, [base, 16], null, 16 * 128),
      out = [];
    for (let i = 0; i < rep.r && rep.out; i++) {
      const info = rep.out.slice(i * 128, i * 128 + 128);
      out.push({ sig: new DataView(info.buffer).getInt32(0, true), info });
    }
    return out;
  };
  remote.sigDie = (sig) => call(1007, [sig]);
  // sleep until the page raises the flag (the stub told it of a signal) or ms pass
  remote.sigWait = (m, ms) => {
    if (m.sigF.buffer instanceof SharedArrayBuffer) Atomics.wait(m.sigF, 0, 0, Math.max(0, ms));
    else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms));
  };
}
