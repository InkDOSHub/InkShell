// What: X86-BRIDGE-SHM, memory shared between x86 processes (each its own Worker and wasm memory) in Wine mode only:
// MAP_SHARED maps of a kernel file (memfd, /dev/shm, a file) and MAP_SHARED|MAP_ANONYMOUS across fork. Every shared
// object lives once in a page-wide pool (a shared WebAssembly.Memory the page hands to every Wine-mode x86 Worker);
// a guest range mapped MAP_SHARED is routed to it: the JIT sends accesses outside its fast windows to shAcc (below),
// the interpreter and the bridge's buffer copies ask shGet/shPut. Design and limits: docs/briefs/X86-BRIDGE-SHM.md.
// Next: os/syscalls.mjs mmap/munmap call shmMap/shmUnmap; os/fork.mjs carries the maps to a child; remote.mjs gives
// the file calls (remote.io); x86-worker.js attaches the pool and lets go of it at the end.
// MIT, own code; written from the Linux man pages mmap(2), memfd_create(2), shm_open(3).
//
// Pool layout (Int32 slots): [0] lock, [1] MAGIC, [2] next anonymous id, [3] live objects, [4] top (bytes)
//   table at byte 64: NOBJ entries of 64 bytes: state (0 free, 1 live, 2 hole = a freed block), refs (processes),
//   off, cap (bytes, the block), size (bytes the file has; written back), dirty, kind (1 file, 2 anonymous), pad,
//   dev lo/hi, ino lo/hi (kind 1) or the anonymous id (kind 2)
//   data from DATA, blocks in 64 KB units; the memory grows when the top passes its end (all Workers see it)
import { BASE, WIN } from '../cpu/consts.mjs?v=3';
import { lin } from '../cpu/machine.mjs?v=5';

const MAGIC = 0x53484d31,
  NOBJ = 1000,
  ENT = 16, // Int32 slots per entry
  TAB = 16, // Int32 slot of entry 0 (byte 64)
  DATA = 1 << 16,
  UNIT = 1 << 16,
  L_END = 0x80000000n;

/** A new pool (the page makes one, at the first Wine-mode x86 program): 1 MB, up to 256 MB. */
export function shmNewPool() {
  const mem = new WebAssembly.Memory({ initial: 16, maximum: 4096, shared: true });
  new Int32Array(mem.buffer)[1] = MAGIC;
  return mem;
}

// views of the pool, made again when another Worker grew it
function views(p) {
  const b = p.mem.buffer;
  if (p.len !== b.byteLength) {
    p.len = b.byteLength;
    p.i32 = new Int32Array(b);
    p.u8 = new Uint8Array(b);
    p.dv = new DataView(b);
    p.b64 = new BigInt64Array(b);
  }
  return p;
}
const lock = (p) => {
  const a = views(p).i32;
  while (Atomics.compareExchange(a, 0, 0, 1) !== 0) Atomics.wait(a, 0, 1, 1);
};
const unlock = (p) => {
  Atomics.store(p.i32, 0, 0);
  Atomics.notify(p.i32, 0, 1);
};
const E = (id) => TAB + id * ENT;

/** This machine uses the pool (x86-worker.js, Wine mode only). */
export function shmAttach(m, mem) {
  if (!mem || !m.mem2) return;
  const p = views({ mem, len: -1 });
  if (p.i32[1] !== MAGIC) return;
  // objs: id -> { n: maps of it here, fd: kept descriptor or -1 }; ops: this file's calls, for the modules that never
  // import it (cpu/interp, jit/region, os/syscalls, os/fork, remote): a machine without the pool never loads it
  m.shm = { p, maps: [], objs: new Map(), gen: 0, ops: OPS };
  // scratch: the page after area H (the Wine layout has one), for the JIT's slow path
  m.mem2.scr = m.mem2.hDelta + WIN + Number(m.mem2.hSize);
}

// a block of at least n bytes: a hole that fits, else the top (growing the memory); under the lock
function alloc(p, n) {
  n = Math.ceil(n / UNIT) * UNIT;
  for (let id = 0; id < NOBJ; id++)
    if (p.i32[E(id)] === 2 && p.i32[E(id) + 3] >= n) {
      p.i32[E(id)] = 0;
      return [p.i32[E(id) + 2], p.i32[E(id) + 3]];
    }
  const top = p.i32[4] || DATA;
  if (top + n > p.len) {
    try {
      p.mem.grow(Math.ceil((top + n - p.len) / 65536));
    } catch {
      return null;
    }
    views(p);
  }
  p.i32[4] = top + n;
  return [top, n];
}
const freeEntry = (p) => {
  for (let id = 0; id < NOBJ; id++) if (p.i32[E(id)] === 0) return id;
  return -1;
};

// the object for a file (dev, ino) or a new anonymous one; refs + 1 for this process. Under the lock.
function findOrMake(p, kind, k1, k2, k3, k4, need, fill) {
  for (let id = 0; id < NOBJ; id++) {
    const e = E(id);
    if (
      p.i32[e] === 1 &&
      p.i32[e + 6] === kind &&
      p.i32[e + 8] === k1 &&
      p.i32[e + 9] === k2 &&
      p.i32[e + 10] === k3 &&
      p.i32[e + 11] === k4
    ) {
      if (!grow(p, id, need)) return -12;
      p.i32[e + 1]++;
      return id;
    }
  }
  const id = freeEntry(p),
    b = id >= 0 && alloc(p, need);
  if (!b) return -12;
  const e = E(id);
  p.i32.fill(0, e, e + ENT);
  p.u8.fill(0, b[0], b[0] + b[1]);
  p.i32[e + 2] = b[0];
  p.i32[e + 3] = b[1];
  p.i32[e + 6] = kind;
  p.i32[e + 8] = k1;
  p.i32[e + 9] = k2;
  p.i32[e + 10] = k3;
  p.i32[e + 11] = k4;
  p.i32[e + 1] = 1;
  p.i32[e] = 1;
  p.i32[3]++;
  if (fill) fill(p.u8, b[0], b[1]);
  return id;
}
// make an object's block hold at least need bytes (moved to a bigger block: a write another Worker makes during the
// copy can be lost; only a map past what the object had moves it)
function grow(p, id, need) {
  const e = E(id);
  if (p.i32[e + 3] >= need) return true;
  const h = freeEntry(p),
    b = h >= 0 && alloc(p, need);
  if (!b) return false;
  const [o, c] = [p.i32[e + 2], p.i32[e + 3]];
  p.u8.fill(0, b[0], b[0] + b[1]);
  p.u8.copyWithin(b[0], o, o + c);
  Atomics.store(p.i32, e + 2, b[0]);
  p.i32[e + 3] = b[1];
  p.i32.fill(0, E(h), E(h) + ENT);
  p.i32[E(h) + 2] = o;
  p.i32[E(h) + 3] = c;
  p.i32[E(h)] = 2;
  return true;
}

const pg = (x) => (x + 4095n) & ~4095n;

/**
 * mmap(MAP_SHARED) in Wine mode, at [at, at + len) already chosen and recorded by the caller. fd < 0 or MAP_ANONYMOUS:
 * a new anonymous object. A file: its object (dev, ino), made from the file's bytes the first time. Returns 0 or -errno.
 * Read-only maps of a file nobody maps shared yet are not routed (null: the caller makes its private copy, as before).
 */
export function shmMap(m, at, len, prot, flags, fd, off) {
  const s = m.shm,
    p = s.p,
    io = m.remote && m.remote.io,
    cow = (flags & 3) === 2;
  let n = Number(pg(len)),
    id;
  // X86-WINE-NEXT2: MAP_PRIVATE of a file: Linux gives the file's pages until the process writes one (then that page is
  // its own copy), so a private map sees what other processes write to a shared map of the file. Wine relies on it: its
  // read-only views are MAP_PRIVATE (ntdll map_file_into_view), e.g. every client's view of wineserver's session memory.
  // Routed to the object while one exists (another process maps the file shared); a write copies the page (cowPages).
  if (cow && (flags & 0x20 || !io || !Atomics.load(p.i32, 3))) return null;
  if (flags & 0x20) {
    lock(p);
    const k = ++p.i32[2];
    id = findOrMake(p, 2, k, 0, 0, 0, n, null);
    unlock(p);
  } else {
    if (!io) return null; // no kernel file calls (run-node): the private copy, as before
    const st = io.fstat(fd);
    if (st.r < 0) return st.r;
    if ((st.mode & 0o170000) !== 0o100000) return -19; // a shared map of a device or pipe: ENODEV, as before
    const k = [
      Number(st.dev & 0xffffffffn) | 0,
      Number(st.dev >> 32n) | 0,
      Number(st.ino & 0xffffffffn) | 0,
      Number(st.ino >> 32n) | 0,
    ];
    if ((cow || !(prot & 2)) && !has(p, k)) return null;
    if (cow && st.size <= off) return null;
    if (cow) n = Math.min(n, Number(pg(BigInt(st.size - off)))); // past the file's end: zero pages of its own
    let fresh = false;
    lock(p);
    id = findOrMake(p, 1, ...k, Math.max(off + n, st.size), (u8, o, c) => {
      fresh = true;
      for (let d = 0; d < Math.min(c, st.size); ) {
        const b = io.pread(fd, d, Math.min(c, st.size) - d);
        if (!(b instanceof Uint8Array) || !b.length) break;
        u8.set(b, o + d);
        d += b.length;
      }
    });
    if (id >= 0) {
      const e = E(id);
      // the file grew since the object was made (ftruncate before this map): its new part is read now
      if (!fresh && st.size > p.i32[e + 4]) {
        const o = p.i32[e + 2];
        for (let d = p.i32[e + 4]; d < st.size; ) {
          const b = io.pread(fd, d, st.size - d);
          if (!(b instanceof Uint8Array) || !b.length) break;
          p.u8.set(b, o + d);
          d += b.length;
        }
      }
      p.i32[e + 4] = Math.max(p.i32[e + 4], st.size);
    }
    unlock(p);
  }
  if (id < 0) return id;
  shmUnmap(m, at, at + pg(len), true); // what was mapped there goes first
  // this process: one reference per object (refs counts processes); a writable map of a file keeps a descriptor of
  // its own, so the object can be written back to the file when this process lets go of it
  let o = s.objs.get(id);
  if (o) {
    lock(p);
    p.i32[E(id) + 1]--; // findOrMake counted this process again
    unlock(p);
  } else s.objs.set(id, (o = { fd: -1 }));
  if (prot & 2 && !(flags & 0x20) && !cow && o.fd < 0 && io) o.fd = io.keep(fd);
  s.maps.push({ lo: at, hi: at + BigInt(n), id, off: BigInt(off), ...(cow ? { cow } : {}) });
  s.maps.sort((x, y) => (x.lo < y.lo ? -1 : 1));
  windows(m);
  return 0;
}
const has = (p, k) => {
  for (let id = 0; id < NOBJ; id++) {
    const e = E(id);
    if (
      p.i32[e] === 1 &&
      p.i32[e + 6] === 1 &&
      p.i32[e + 8] === k[0] &&
      p.i32[e + 9] === k[1] &&
      p.i32[e + 10] === k[2] &&
      p.i32[e + 11] === k[3]
    )
      return true;
  }
  return false;
};

// the JIT's fast windows: area L up to the lowest shared map in it, area H from the highest shared map in it; an
// access outside them is checked against each shared map (constants in the compiled code). Any change of the maps
// drops the compiled regions (core.mjs run() sees m.shm.gen).
function windows(m) {
  const w = m.mem2,
    s = m.shm;
  let fl = L_END,
    fh = w.hBase;
  for (const r of s.maps) {
    if (r.lo < L_END && r.lo < fl) fl = r.lo;
    if (r.lo >= w.hBase && r.hi > fh) fh = r.hi;
  }
  w.fastL = fl;
  w.fastH = fh;
  s.gen++;
}

/** munmap (or a new map over it): the shared maps in [lo, hi) go; an object no map here uses any more is let go. */
export function shmUnmap(m, lo, hi, keepWindows = false) {
  const s = m.shm;
  if (!s || !s.maps.length) return;
  const out = [],
    hit = new Set();
  for (const r of s.maps) {
    if (r.hi <= lo || r.lo >= hi) {
      out.push(r);
      continue;
    }
    hit.add(r.id);
    if (r.lo < lo) out.push({ ...r, hi: lo });
    if (r.hi > hi) out.push({ ...r, lo: hi, off: r.off + (hi - r.lo) });
  }
  s.maps = out.sort((x, y) => (x.lo < y.lo ? -1 : 1));
  for (const id of hit) if (!out.some((r) => r.id === id)) detach(m, id, s.objs.get(id));
  if (hit.size && !keepWindows) windows(m);
}
// this process lets go of an object: written back to its file when it changed (through the kept descriptor), refs - 1,
// freed at 0 (its bytes are in the file, or it was anonymous)
function detach(m, id, o) {
  const s = m.shm,
    p = s.p,
    io = m.remote && m.remote.io;
  s.objs.delete(id);
  lock(p);
  const e = E(id);
  if (o.fd >= 0 && io && p.i32[e + 5]) {
    p.i32[e + 5] = 0;
    writeBack(p, id, io, o.fd);
  }
  if (o.fd >= 0 && io) io.close(o.fd);
  if (--p.i32[e + 1] <= 0) {
    p.i32[e] = 2; // its block is a hole now
    p.i32[3]--;
  }
  unlock(p);
}
function writeBack(p, id, io, fd) {
  const e = E(id),
    o = p.i32[e + 2],
    n = Math.min(p.i32[e + 4], p.i32[e + 3]);
  for (let d = 0; d < n; ) {
    const r = io.pwrite(fd, d, p.u8.slice(o + d, o + Math.min(n, d + (256 << 10))));
    if (r <= 0) break;
    d += r;
  }
}

/** The end of the process (or its execve): every object let go, written back first. */
export function shmExit(m) {
  const s = m.shm;
  if (!s) return;
  for (const [id, o] of [...s.objs]) detach(m, id, o);
  s.maps = [];
}

/**
 * read/pread through the kernel of a file that has a shared object with unwritten changes: written back first, so the
 * kernel answers what the maps hold (the descriptor read is used: memfd and /dev/shm descriptors are read/write).
 */
export function shmFlushFd(m, fd) {
  const s = m.shm,
    io = m.remote && m.remote.io;
  if (!s || !io || !Atomics.load(views(s.p).i32, 3)) return;
  const st = io.fstat(fd, true);
  if (st.r < 0 || (st.mode & 0o170000) !== 0o100000) return;
  const p = s.p,
    k = [
      Number(st.dev & 0xffffffffn) | 0,
      Number(st.dev >> 32n) | 0,
      Number(st.ino & 0xffffffffn) | 0,
      Number(st.ino >> 32n) | 0,
    ];
  lock(p);
  for (let id = 0; id < NOBJ; id++) {
    const e = E(id);
    if (
      p.i32[e] === 1 &&
      p.i32[e + 6] === 1 &&
      p.i32[e + 5] &&
      p.i32[e + 8] === k[0] &&
      p.i32[e + 9] === k[1] &&
      p.i32[e + 10] === k[2] &&
      p.i32[e + 11] === k[3]
    ) {
      p.i32[e + 5] = 0;
      writeBack(p, id, io, fd);
    }
  }
  unlock(p);
}

/** fork: the child's copy of the maps; the parent takes a reference per object for it (the child may start late). */
export function shmFork(m) {
  const s = m.shm;
  if (!s || !s.maps.length) return null;
  lock(s.p);
  for (const id of s.objs.keys()) s.p.i32[E(id) + 1]++;
  unlock(s.p);
  return { maps: s.maps.map((r) => ({ ...r })), objs: [...s.objs].map(([id, o]) => [id, { ...o }]) };
}
export function shmRestore(m, mem, d) {
  shmAttach(m, mem);
  if (!m.shm || !d) return;
  m.shm.maps = d.maps;
  m.shm.objs = new Map(d.objs);
  windows(m);
}

// ---------------------------------------------------------------- access
// the map holding guest address a, or null
function at(m, a) {
  for (const r of m.shm.maps) if (a >= r.lo && a < r.hi) return r;
  return null;
}
// pool byte offset of guest a in map r
const poolAt = (s, r, a) => Atomics.load(s.p.i32, E(r.id) + 2) + Number(r.off + (a - r.lo));
const dirty = (s, r) => {
  if (!s.p.i32[E(r.id) + 5]) Atomics.store(s.p.i32, E(r.id) + 5, 1);
};

// a write to a private map (r.cow) at [lo, hi): its pages get the object's bytes as they are now, in this process's
// own memory, and leave the map (the JIT's windows change: compiled regions go at the next block)
function cowPages(m, r, lo, hi) {
  const s = m.shm,
    a = (lo & ~4095n) > r.lo ? lo & ~4095n : r.lo,
    b = pg(hi) < r.hi ? pg(hi) : r.hi;
  views(s.p);
  for (let g = a; g < b; g += 4096n) m.u8.set(s.p.u8.subarray(poolAt(s, r, g), poolAt(s, r, g) + 4096), lin(g));
  const keep = s.maps.filter((x) => x !== r);
  if (r.lo < a) keep.push({ ...r, hi: a });
  if (r.hi > b) keep.push({ ...r, lo: b, off: r.off + (b - r.lo) });
  s.maps = keep.sort((x, y) => (x.lo < y.lo ? -1 : 1));
  if (!keep.some((x) => x.id === r.id)) detach(m, r.id, s.objs.get(r.id));
  windows(m);
}
/** n bytes at guest a, from the pool where shared (null when no byte of them is shared: the caller reads its memory). */
export function shGet(m, a, n) {
  const s = m.shm;
  if (!s || !s.maps.length || !overlaps(s, a, n)) return null;
  views(s.p);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; ) {
    const g = a + BigInt(i),
      r = at(m, g);
    if (r) {
      const k = Math.min(n - i, Number(r.hi - g));
      out.set(s.p.u8.subarray(poolAt(s, r, g), poolAt(s, r, g) + k), i);
      i += k;
    } else out[i++] = m.u8[lin(g)];
  }
  return out;
}
/** write bytes at guest a, to the pool where shared; false when no byte is shared (the caller writes its memory). */
export function shPut(m, a, b) {
  const s = m.shm,
    n = b.length;
  if (!s || !s.maps.length || !overlaps(s, a, n)) return false;
  views(s.p);
  for (let i = 0; i < n; ) {
    const g = a + BigInt(i),
      r = at(m, g);
    if (r && r.cow) cowPages(m, r, g, g + 1n);
    else if (r) {
      const k = Math.min(n - i, Number(r.hi - g));
      s.p.u8.set(b.subarray(i, i + k), poolAt(s, r, g));
      dirty(s, r);
      i += k;
    } else m.u8[lin(g)] = b[i++];
  }
  return true;
}
const overlaps = (s, a, n) => {
  const e = a + BigInt(n);
  for (const r of s.maps) if (a < r.hi && e > r.lo) return true;
  return false;
};

/**
 * The JIT's slow path (jit/region.mjs, Wine mode with a shared map): an access outside the fast windows. The region
 * put w | store << 8 at scratch + 24 and, for a store, the value at the scratch. Shared: a load is copied from the
 * pool to the scratch, a store from the scratch to the pool (aligned 4/8 bytes as one atomic access); the scratch is
 * returned. Not shared: the guest address's own linear address (a bad one faults, as lin does). Returns linear - WIN.
 */
export function shAcc(m, a) {
  const w = m.mem2,
    scr = w.scr,
    d = m.dv.getInt32(scr + 24, true),
    n = d & 255,
    st = d >> 8;
  a = BigInt.asUintN(64, a);
  const s = m.shm,
    r = s && s.maps.length ? at(m, a) : null;
  if (!r || a + BigInt(n) > r.hi) {
    if (!r && !overlaps(s, a, n)) {
      const l = lin(a);
      lin(a + BigInt(n - 1));
      return l - WIN;
    }
    // across a map's edge: byte by byte
    if (st) shPut(m, a, m.u8.slice(scr, scr + n));
    else m.u8.set(shGet(m, a, n), scr);
    return scr - WIN;
  }
  if (st && r.cow) {
    cowPages(m, r, a, a + BigInt(n)); // the page is this process's own now
    const l = lin(a);
    m.u8.set(m.u8.subarray(scr, scr + n), l);
    return scr - WIN;
  }
  const p = views(s.p),
    o = poolAt(s, r, a);
  if (n === 4 && !(o & 3)) {
    if (st) Atomics.store(p.i32, o >> 2, m.dv.getInt32(scr, true));
    else m.dv.setInt32(scr, Atomics.load(p.i32, o >> 2), true);
  } else if (n === 8 && !(o & 7)) {
    if (st) Atomics.store(p.b64, o >> 3, m.dv.getBigInt64(scr, true));
    else m.dv.setBigInt64(scr, Atomics.load(p.b64, o >> 3), true);
  } else if (st) p.u8.set(m.u8.subarray(scr, scr + n), o);
  else m.u8.set(p.u8.subarray(o, o + n), scr);
  if (st) dirty(s, r);
  return scr - WIN;
}
/** Wine mode: is guest a in this process's own memory (true) or in a shared map (false)? For BASE-relative callers. */
export const shOwn = (m, a) => !m.shm || !m.shm.maps.length || !at(m, a);
export { BASE };

// X86-BRIDGE-SHM: what the other modules call through m.shm.ops (shmAttach)
const OPS = {
  get: shGet,
  put: shPut,
  acc: shAcc,
  map: shmMap,
  unmap: shmUnmap,
  fork: shmFork,
  exit: shmExit,
  flushFd: shmFlushFd,
};
