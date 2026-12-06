/* InkTools core (item INKTOOLS1): runs one WASI (preview1) command-line program, such as qpdf, ImageMagick or 7-Zip,
   on files held in memory. No Linux and no terminal: the program sees a small file system with your files in "/" and
   a "/tmp" folder. It returns its exit code, what it printed, and the files it created or changed.
   A classic script: in a Worker (inktools-worker.js) or in node (tests/inktools.mjs) it sets self.InkWasi.run.
   MIT, part of InkShell (github.com/InkDOSHub/InkShell). No code of the programs themselves is here. */
'use strict';
(function (G) {
  const E = { OK: 0, BADF: 8, EXIST: 20, INVAL: 28, ISDIR: 31, NOENT: 44, NOSYS: 52, NOTDIR: 54, NOTEMPTY: 55, NOTSUP: 58, SPIPE: 70 };
  const FT = { CHR: 2, DIR: 3, REG: 4 };
  const ALL = 0x1fffffffn, TTY = ALL & ~((1n << 2n) | (1n << 5n)); // stdio: no seek/tell (isatty = yes)
  class Exit { constructor(code) { this.code = code; } }
  const enc = new TextEncoder(), dec = new TextDecoder();

  function norm(p) {
    const out = [];
    for (const s of p.split('/')) { if (!s || s === '.') continue; if (s === '..') out.pop(); else out.push(s); }
    return '/' + out.join('/');
  }
  const parent = (p) => (p === '/' ? '/' : p.slice(0, p.lastIndexOf('/')) || '/');
  const base = (p) => p.slice(p.lastIndexOf('/') + 1);

  // opts: { args: [argv0, ...], files: {path: Uint8Array}, stdin: Uint8Array, env: {K: V} }
  function run(module, opts) {
    const fs = new Map(); // absolute path -> { dir: true } | { buf: Uint8Array, size }
    const changed = new Set();
    const now = BigInt(Date.now()) * 1000000n;
    fs.set('/', { dir: true }); fs.set('/tmp', { dir: true });
    // /dev/urandom and /dev/random: qpdf --encrypt (AES-256) reads them for its keys (crypto.getRandomValues)
    fs.set('/dev', { dir: true }); for (const d of ['/dev/urandom', '/dev/random']) fs.set(d, { rand: true, buf: new Uint8Array(0), size: 0 });
    const mkdirs = (p) => { if (fs.has(p)) return; mkdirs(parent(p)); fs.set(p, { dir: true }); };
    for (const [name, data] of Object.entries(opts.files || {})) {
      const p = norm(name), u = data instanceof Uint8Array ? data : new Uint8Array(data);
      mkdirs(parent(p)); fs.set(p, { buf: u, size: u.length });
    }
    const args = (opts.args || ['prog']).map(String);
    const env = Object.entries(Object.assign({ HOME: '/', PWD: '/', TMPDIR: '/tmp', LANG: 'C.UTF-8', TERM: 'dumb' }, opts.env || {})).map(([k, v]) => k + '=' + v);
    const stdin = opts.stdin ? new Uint8Array(opts.stdin) : new Uint8Array(0);
    let stdinPos = 0;
    const out = [[], []]; const outLen = [0, 0];
    const LIMIT = opts.outputLimit || 16 << 20;
    const fds = new Map([[0, { std: 0 }], [1, { std: 1 }], [2, { std: 2 }], [3, { path: '/', dir: true, pre: true }]]);
    let nextFd = 4, mem;
    const dv = () => new DataView(mem.buffer);
    const u8 = () => new Uint8Array(mem.buffer);
    const str = (ptr, len) => dec.decode(u8().subarray(ptr, ptr + len));

    function grow(n, size) { // room for size bytes
      if (size <= n.buf.length) return;
      let cap = Math.max(size, n.buf.length * 2, 4096);
      const b = new Uint8Array(cap); b.set(n.buf.subarray(0, n.size)); n.buf = b;
    }
    function writeAt(n, path, pos, src) {
      const end = pos + src.length;
      grow(n, end); n.buf.set(src, pos); if (end > n.size) n.size = end; changed.add(path);
    }
    function resolve(dirfd, ptr, len) {
      const d = fds.get(dirfd);
      if (!d || !d.dir) return null;
      return norm(d.path + '/' + str(ptr, len));
    }
    function iovs(ptr, n) { const v = dv(), r = []; for (let i = 0; i < n; i++) r.push([v.getUint32(ptr + i * 8, true), v.getUint32(ptr + i * 8 + 4, true)]); return r; }
    function filestat(ptr, n, ino) {
      const v = dv();
      v.setBigUint64(ptr, 1n, true); v.setBigUint64(ptr + 8, BigInt(ino || 1), true);
      v.setUint8(ptr + 16, !n ? FT.CHR : n.dir ? FT.DIR : FT.REG); v.setBigUint64(ptr + 24, 1n, true);
      v.setBigUint64(ptr + 32, BigInt(n && !n.dir ? n.size : 0), true);
      v.setBigUint64(ptr + 40, now, true); v.setBigUint64(ptr + 48, now, true); v.setBigUint64(ptr + 56, now, true);
    }
    const inoOf = (p) => { let h = 7; for (let i = 0; i < p.length; i++) h = (h * 31 + p.charCodeAt(i)) >>> 0; return h || 1; };

    const W = {
      args_sizes_get(cPtr, sPtr) { const v = dv(); v.setUint32(cPtr, args.length, true); v.setUint32(sPtr, args.reduce((a, s) => a + enc.encode(s).length + 1, 0), true); return 0; },
      args_get(aPtr, bPtr) { const v = dv(), m = u8(); for (const s of args) { v.setUint32(aPtr, bPtr, true); aPtr += 4; const b = enc.encode(s); m.set(b, bPtr); m[bPtr + b.length] = 0; bPtr += b.length + 1; } return 0; },
      environ_sizes_get(cPtr, sPtr) { const v = dv(); v.setUint32(cPtr, env.length, true); v.setUint32(sPtr, env.reduce((a, s) => a + enc.encode(s).length + 1, 0), true); return 0; },
      environ_get(aPtr, bPtr) { const v = dv(), m = u8(); for (const s of env) { v.setUint32(aPtr, bPtr, true); aPtr += 4; const b = enc.encode(s); m.set(b, bPtr); m[bPtr + b.length] = 0; bPtr += b.length + 1; } return 0; },
      clock_res_get(id, ptr) { dv().setBigUint64(ptr, 1000n, true); return 0; },
      clock_time_get(id, prec, ptr) {
        const t = id === 0 ? BigInt(Date.now()) * 1000000n : BigInt(Math.round(performance.now() * 1e6));
        dv().setBigUint64(ptr, t, true); return 0;
      },
      random_get(ptr, len) { for (let o = 0; o < len; o += 65536) crypto.getRandomValues(u8().subarray(ptr + o, ptr + Math.min(len, o + 65536))); return 0; },
      proc_exit(code) { throw new Exit(code); },
      sched_yield() { return 0; },
      poll_oneoff(inPtr, outPtr, n, nPtr) {
        const v = dv();
        for (let i = 0; i < n; i++) {
          const s = inPtr + i * 48, e = outPtr + i * 32;
          v.setBigUint64(e, v.getBigUint64(s, true), true); v.setUint16(e + 8, 0, true); v.setUint8(e + 10, v.getUint8(s + 8));
          for (let k = 11; k < 32; k++) v.setUint8(e + k, 0);
        }
        v.setUint32(nPtr, n, true); return 0;
      },
      fd_write(fd, ptr, n, nPtr) {
        const f = fds.get(fd); if (!f || f.dir) return E.BADF;
        let total = 0;
        for (const [p, l] of iovs(ptr, n)) {
          const b = u8().slice(p, p + l);
          if (f.std !== undefined) { const k = f.std === 2 ? 1 : 0; if (outLen[k] < LIMIT) { out[k].push(b); outLen[k] += l; } }
          else { const node = fs.get(f.path); if (!node) return E.BADF; if (f.append) f.pos = node.size; writeAt(node, f.path, f.pos, b); f.pos += l; }
          total += l;
        }
        dv().setUint32(nPtr, total, true); return 0;
      },
      fd_pwrite(fd, ptr, n, off, nPtr) {
        const f = fds.get(fd); if (!f || f.dir || f.std !== undefined) return E.BADF;
        const node = fs.get(f.path); let pos = Number(off), total = 0;
        for (const [p, l] of iovs(ptr, n)) { writeAt(node, f.path, pos, u8().slice(p, p + l)); pos += l; total += l; }
        dv().setUint32(nPtr, total, true); return 0;
      },
      fd_read(fd, ptr, n, nPtr) {
        const f = fds.get(fd); if (!f || f.dir) return E.BADF;
        let total = 0;
        for (const [p, l] of iovs(ptr, n)) {
          let src;
          if (f.std === 0) { src = stdin.subarray(stdinPos, stdinPos + l); stdinPos += src.length; }
          else if (f.std !== undefined) return E.BADF;
          else { const node = fs.get(f.path);
            if (node.rand) { src = new Uint8Array(l); for (let o = 0; o < l; o += 65536) crypto.getRandomValues(src.subarray(o, Math.min(l, o + 65536))); }
            else { src = node.buf.subarray(f.pos, Math.min(node.size, f.pos + l)); f.pos += src.length; } }
          u8().set(src, p); total += src.length; if (src.length < l) break;
        }
        dv().setUint32(nPtr, total, true); return 0;
      },
      fd_pread(fd, ptr, n, off, nPtr) {
        const f = fds.get(fd); if (!f || f.dir || f.std !== undefined) return E.BADF;
        const node = fs.get(f.path); let pos = Number(off), total = 0;
        for (const [p, l] of iovs(ptr, n)) { const src = node.buf.subarray(pos, Math.min(node.size, pos + l)); u8().set(src, p); pos += src.length; total += src.length; if (src.length < l) break; }
        dv().setUint32(nPtr, total, true); return 0;
      },
      fd_seek(fd, off, whence, ptr) {
        const f = fds.get(fd); if (!f) return E.BADF; if (f.std !== undefined) return E.SPIPE; if (f.dir) return E.ISDIR;
        const node = fs.get(f.path); const o = Number(off);
        const p = whence === 0 ? o : whence === 1 ? f.pos + o : node.size + o;
        if (p < 0) return E.INVAL;
        f.pos = p; dv().setBigUint64(ptr, BigInt(p), true); return 0;
      },
      fd_tell(fd, ptr) { const f = fds.get(fd); if (!f) return E.BADF; if (f.std !== undefined) return E.SPIPE; dv().setBigUint64(ptr, BigInt(f.pos || 0), true); return 0; },
      fd_close(fd) { if (!fds.has(fd)) return E.BADF; if (fd > 3) fds.delete(fd); return 0; },
      fd_sync() { return 0; }, fd_datasync() { return 0; }, fd_advise() { return 0; }, fd_fdstat_set_flags() { return 0; },
      fd_fdstat_get(fd, ptr) {
        const f = fds.get(fd); if (!f) return E.BADF;
        const v = dv();
        v.setUint8(ptr, f.std !== undefined ? FT.CHR : f.dir ? FT.DIR : FT.REG); v.setUint8(ptr + 1, 0);
        v.setUint16(ptr + 2, f.append ? 1 : 0, true); v.setUint32(ptr + 4, 0, true);
        v.setBigUint64(ptr + 8, f.std !== undefined ? TTY : ALL, true); v.setBigUint64(ptr + 16, ALL, true); return 0;
      },
      fd_filestat_get(fd, ptr) { const f = fds.get(fd); if (!f) return E.BADF; filestat(ptr, f.std !== undefined ? null : fs.get(f.path), f.path ? inoOf(f.path) : fd + 1); return 0; },
      fd_filestat_set_size(fd, size) {
        const f = fds.get(fd); if (!f || f.dir || f.std !== undefined) return E.BADF;
        const node = fs.get(f.path), s = Number(size); grow(node, s); if (s > node.size) node.buf.fill(0, node.size, s); node.size = s; changed.add(f.path); return 0;
      },
      fd_allocate(fd, off, len) {
        const f = fds.get(fd); if (!f || f.dir || f.std !== undefined) return E.BADF;
        const node = fs.get(f.path), s = Number(off) + Number(len); if (s > node.size) { grow(node, s); node.buf.fill(0, node.size, s); node.size = s; changed.add(f.path); } return 0;
      },
      fd_filestat_set_times() { return 0; },
      fd_prestat_get(fd, ptr) { const f = fds.get(fd); if (!f || !f.pre) return E.BADF; const v = dv(); v.setUint8(ptr, 0); v.setUint32(ptr + 4, 1, true); return 0; },
      fd_prestat_dir_name(fd, ptr, len) { const f = fds.get(fd); if (!f || !f.pre) return E.BADF; if (len >= 1) u8()[ptr] = 47; return 0; },
      fd_readdir(fd, buf, len, cookie, usedPtr) {
        const f = fds.get(fd); if (!f || !f.dir) return E.BADF;
        const pre = f.path === '/' ? '/' : f.path + '/';
        const names = ['.', '..'];
        for (const k of fs.keys()) if (k !== f.path && k.startsWith(pre) && !k.slice(pre.length).includes('/')) names.push(k.slice(pre.length));
        const v = dv(), m = u8(); let used = 0;
        for (let i = Number(cookie); i < names.length; i++) {
          const nb = enc.encode(names[i]), full = names[i] === '.' || names[i] === '..' ? f.path : pre + names[i];
          const node = fs.get(full) || { dir: true };
          const head = new Uint8Array(24), hv = new DataView(head.buffer);
          hv.setBigUint64(0, BigInt(i + 1), true); hv.setBigUint64(8, BigInt(inoOf(full)), true); hv.setUint32(16, nb.length, true); hv.setUint8(20, node.dir ? FT.DIR : FT.REG);
          const ent = new Uint8Array(24 + nb.length); ent.set(head); ent.set(nb, 24);
          const room = len - used; if (room <= 0) break;
          m.set(ent.subarray(0, Math.min(room, ent.length)), buf + used); used += Math.min(room, ent.length);
          if (ent.length > room) break;
        }
        v.setUint32(usedPtr, used, true); return 0;
      },
      path_open(dirfd, dirflags, ptr, len, oflags, rb, ri, fdflags, fdPtr) {
        const p = resolve(dirfd, ptr, len); if (!p) return E.BADF;
        let node = fs.get(p);
        if (node && (oflags & 4) && (oflags & 1)) return E.EXIST;
        if (!node) {
          if (!(oflags & 1)) return E.NOENT;
          const pa = fs.get(parent(p)); if (!pa) return E.NOENT; if (!pa.dir) return E.NOTDIR;
          node = { buf: new Uint8Array(0), size: 0 }; fs.set(p, node); changed.add(p);
        }
        if ((oflags & 2) && !node.dir) return E.NOTDIR;
        if (node.dir) { fds.set(nextFd, { path: p, dir: true }); dv().setUint32(fdPtr, nextFd++, true); return 0; }
        if (oflags & 8) { node.size = 0; changed.add(p); }
        fds.set(nextFd, { path: p, pos: 0, append: !!(fdflags & 1) }); dv().setUint32(fdPtr, nextFd++, true); return 0;
      },
      path_filestat_get(fd, flags, ptr, len, out) { const p = resolve(fd, ptr, len); if (!p) return E.BADF; const n = fs.get(p); if (!n) return E.NOENT; filestat(out, n, inoOf(p)); return 0; },
      path_filestat_set_times() { return 0; },
      path_create_directory(fd, ptr, len) { const p = resolve(fd, ptr, len); if (!p) return E.BADF; if (fs.has(p)) return E.EXIST; const pa = fs.get(parent(p)); if (!pa) return E.NOENT; if (!pa.dir) return E.NOTDIR; fs.set(p, { dir: true }); return 0; },
      path_remove_directory(fd, ptr, len) {
        const p = resolve(fd, ptr, len); if (!p) return E.BADF; const n = fs.get(p); if (!n) return E.NOENT; if (!n.dir) return E.NOTDIR;
        for (const k of fs.keys()) if (k.startsWith(p + '/')) return E.NOTEMPTY;
        fs.delete(p); return 0;
      },
      path_unlink_file(fd, ptr, len) { const p = resolve(fd, ptr, len); if (!p) return E.BADF; const n = fs.get(p); if (!n) return E.NOENT; if (n.dir) return E.ISDIR; fs.delete(p); changed.delete(p); return 0; },
      path_rename(fd, ptr, len, fd2, ptr2, len2) {
        const a = resolve(fd, ptr, len), b = resolve(fd2, ptr2, len2); if (!a || !b) return E.BADF;
        const n = fs.get(a); if (!n) return E.NOENT; if (!fs.get(parent(b))) return E.NOENT;
        const t = fs.get(b); if (t && t.dir && !n.dir) return E.ISDIR;
        const moves = [[a, n]]; if (n.dir) for (const [k, v] of fs) if (k.startsWith(a + '/')) moves.push([k, v]);
        for (const [k] of moves) { fs.delete(k); changed.delete(k); }
        for (const [k, v] of moves) { const nk = b + k.slice(a.length); fs.set(nk, v); if (!v.dir) changed.add(nk); }
        return 0;
      },
      path_readlink() { return E.INVAL; },
      path_symlink() { return E.NOTSUP; },
      path_link() { return E.NOTSUP; },
    };
    const imports = { wasi_snapshot_preview1: new Proxy(W, { get: (t, k) => t[k] || (() => E.NOSYS) }) };
    const inst = new WebAssembly.Instance(module, imports);
    mem = inst.exports.memory;
    let code = 0;
    try { inst.exports._start(); }
    catch (e) {
      if (e instanceof Exit) code = e.code;
      else { code = 134; const m = enc.encode('\n[InkTools: the program stopped: ' + (e && e.message || e) + ']\n'); out[1].push(m); }
    }
    const cat = (a) => { const n = a.reduce((s, b) => s + b.length, 0), r = new Uint8Array(n); let o = 0; for (const b of a) { r.set(b, o); o += b.length; } return r; };
    const files = {};
    for (const p of changed) { const n = fs.get(p); if (n && !n.dir) files[p.slice(1)] = n.buf.slice(0, n.size); }
    return { code, stdout: cat(out[0]), stderr: cat(out[1]), files };
  }
  G.InkWasi = { run };
})(typeof self !== 'undefined' ? self : globalThis);
