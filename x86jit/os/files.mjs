// What: the in-memory file system: paths, stat, writable nodes over read-only host files, errno numbers (E).
// Next: os/syscalls.mjs uses it for open/read/write/stat/getdents; exportFiles hands the written files back to the host.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { lin } from '../cpu/machine.mjs?v=5';

// ---------------------------------------------------------------- Linux syscalls
// File access goes through m.host (Node: read-only host files). Unknown calls return -ENOSYS and are logged.
export const E = {
  ENOENT: 2,
  EBADF: 9,
  ENOMEM: 12,
  EACCES: 13,
  EFAULT: 14,
  EINVAL: 22,
  ENOTTY: 25,
  ENOSYS: 38,
  ENOTDIR: 20,
};
export const cstr = (m, a) => {
  let l = lin(a),
    e = l;
  while (m.u8[e]) e++;
  return new TextDecoder().decode(m.u8.subarray(l, e));
};
export function writeStat(m, a, st) {
  const l = lin(a);
  lin(a + 143n);
  m.u8.fill(0, l, l + 144);
  const dv = m.dv,
    ns = BigInt(st.mtimeNs || 0n);
  dv.setBigUint64(l + 8, BigInt(st.ino || 1), true);
  dv.setBigUint64(l + 16, BigInt(st.nlink || 1), true);
  dv.setUint32(l + 24, st.mode, true);
  dv.setUint32(l + 28, st.uid || 0, true);
  dv.setUint32(l + 32, st.gid || 0, true);
  dv.setBigUint64(l + 40, BigInt(st.rdev || 0), true);
  dv.setBigUint64(l + 48, BigInt(st.size || 0), true);
  dv.setBigUint64(l + 56, 4096n, true);
  dv.setBigUint64(l + 64, BigInt(st.blocks ?? Math.ceil((st.size || 0) / 512)), true); // a host file's own count
  const at = st.atimeNs !== undefined ? BigInt(st.atimeNs) : ns,
    ct = st.ctimeNs !== undefined ? BigInt(st.ctimeNs) : ns;
  for (const [off, t] of [
    [72, at],
    [88, ns],
    [104, ct],
  ]) {
    dv.setBigUint64(l + off, t / 1000000000n, true);
    dv.setBigUint64(l + off + 8, t % 1000000000n, true);
  }
}
export const STDIO_STAT = { mode: 0o20666, rdev: 0x103 }; // like /dev/null

// ---- file system: host files (read-only, through m.host) overlaid by an in-memory layer (m.files: path -> node).
// node = { dir, data, size, entries (host dirs), st: {mode, ino, mtimeNs, ...} }. A null entry marks a deleted path.
const S_IFREG = 0o100000,
  S_IFDIR = 0o40000;
let inoNext = 1n << 40n;
export function resolvePath(m, path, dirfd = -100) {
  let base = m.cwd || '/';
  if (dirfd !== -100 && !path.startsWith('/')) {
    const f = m.fds.get(dirfd);
    if (f) base = f.path;
  }
  const parts = (path.startsWith('/') ? path : base + '/' + path).split('/'),
    out = [];
  for (const x of parts) {
    if (!x || x === '.') continue;
    if (x === '..') out.pop();
    else out.push(x);
  }
  return '/' + out.join('/');
}
export function lookup(m, abs) {
  if (m.files.has(abs)) return m.files.get(abs);
  const h = m.host.open ? m.host.open(abs) : null;
  if (!h) return null;
  const node = h.dir
    ? { dir: true, entries: h.entries, st: h.stat }
    : h.dev
      ? { dev: h.dev, data: new Uint8Array(0), size: 0, st: h.stat } // X86-DEVFILES
      : { data: h.data, size: h.data.length, st: h.stat };
  m.files.set(abs, node);
  return node;
}
export function nodeStat(n) {
  const st = { ...n.st, size: n.dir ? 4096 : n.size };
  if (n.written) delete st.blocks; // the host's block count is for the host's bytes
  return st;
}
export function newNode(m, dir, mode) {
  const t = BigInt(Date.now()) * 1000000n;
  return dir
    ? { dir: true, entries: [], st: { mode: S_IFDIR | (mode & 0o7777), ino: inoNext++, mtimeNs: t } }
    : {
        data: new Uint8Array(4096),
        size: 0,
        st: { mode: S_IFREG | (mode & 0o7777 & ~Number(m.umask)), ino: inoNext++, mtimeNs: t },
      };
}
export function dirEntries(m, abs, n) {
  const seen = new Map((n.entries || []).map((e) => [e[0], e]));
  const pre = abs === '/' ? '/' : abs + '/';
  for (const [k, v] of m.files) {
    if (!k.startsWith(pre) || k.length === pre.length || k.slice(pre.length).includes('/')) continue;
    const name = k.slice(pre.length);
    if (v === null) seen.delete(name);
    else seen.set(name, [name, v.dir ? 4 : 8]);
  }
  if (!seen.has('.')) seen.set('.', ['.', 4]);
  if (!seen.has('..')) seen.set('..', ['..', 4]);
  return [...seen.values()];
}
export function fileWrite(n, pos, bytes) {
  const end = pos + bytes.length;
  if (end > n.data.length) {
    const d = new Uint8Array(Math.max(end, n.data.length * 2));
    d.set(n.data.subarray(0, n.size));
    n.data = d;
  }
  if (pos > n.size) n.data.fill(0, n.size, pos);
  n.data.set(bytes, pos);
  if (end > n.size) n.size = end;
  n.st = { ...n.st, mtimeNs: BigInt(Date.now()) * 1000000n };
}
export function truncate(n, len) {
  if (len > n.data.length) {
    const d = new Uint8Array(len);
    d.set(n.data.subarray(0, n.size));
    n.data = d;
  } else if (len > n.size) n.data.fill(0, n.size, len);
  n.size = len;
}
export const parentOk = (m, abs) => {
  const p = abs.slice(0, abs.lastIndexOf('/')) || '/';
  const n = lookup(m, p);
  return n && n.dir;
};
export function exportFiles(m) {
  // files written by the guest: path -> bytes
  const o = {};
  for (const [k, v] of m.files) if (v && !v.dir && v.written) o[k] = v.data.slice(0, v.size);
  return o;
}

// X86-DEVFILES: read from a device node: null is empty, zero gives zeros, random/urandom give fresh random bytes
export function devRead(n, out) {
  if (n.dev === 'null') return 0;
  if (n.dev === 'zero') out.fill(0);
  else for (let i = 0; i < out.length; i += 65536) crypto.getRandomValues(out.subarray(i, i + 65536));
  return out.length;
}
