// WASI (preview1) programs on the InkShell kernel. When a process execs a .wasm file, the kernel
// turns it into a small stub process and lists it in wasi_next(); this file runs the module and
// makes each WASI call a Linux call of that stub (wasi_call / wasi_take), so the program uses the
// process's own files, pipes, terminal and /mnt, and the shell sees a normal process (pid, exit code).
// Calls are synchronous. In node (tests) the module runs in the engine's thread (runWasi); on the
// page it runs in its own Worker (wasi-worker.js) and each call is a synchronous request that the
// service worker (sw.js) passes to the engine's worker, which keeps running meanwhile.
// Folders: wasi-libc keeps its own working directory, always "/" at start (preview1 has no initial one).
// When the module has wasi-libc's chdir/getcwd (its cwd pointer, a word in the data that points at "/"
// and is used by the code, is found by cwdSlot), "/" is preopened as the real root and the pointer is set
// to the shell's folder (the "PWD=..." string that environ_get writes in the program's own memory): relative
// paths follow the shell's folder, absolute paths the real root, os.getcwd() is the shell's folder.
// The catalog tools (tools/wasm-tools/build.sh) are linked with chdir forced in, so they all take this path.
// Otherwise (a third-party module without chdir: wasi-libc then sends "x.txt" and "/x.txt" alike to the "/"
// preopen as "x.txt") each path on the "/" preopen goes to the shell's folder or to the real root (pick):
// the argument it comes from ("/etc" or "etc") says which, else the side that has its first name.
// Limits: getcwd() says "/"; a name in both places that no argument names goes to the folder.
// Processes (item 78): WASI has none, so "/dev/inksoc" is the host channel: a program opens it, writes one JSON
// line per request and reads one JSON line back (ctlCall: spawn, wait, kill). spawn forks the stub and this
// host drives the child (dup2, chdir, execve): a .wasm child runs as WebAssembly (its own Worker, no x86 code),
// anything else as x86 Linux. Users: python3's subprocess/os.system (/etc/inksoc/python/inksoc_proc.py) and
// system()/popen() of tools built with tools/wasm-tools/compat. Inline (runWasi, no service worker): x86 children only.
// Sockets: WASI preview1 has none, so opening "/dev/tcp/IP/PORT" (optionally "?t=MS", an idle read timeout:
// a read that waits longer fails with ETIMEDOUT) connects a TCP socket of the stub instead (127.x is a local
// server, e.g. /usr/local/sbin/inksoc-net; other IPs go through the page's wisp tunnel); reads and writes
// on that fd are the socket's (writes with MSG_NOSIGNAL: a closed peer is EPIPE, not a killed program).
// Python's urllib uses it through /etc/inksoc/python (inksoc_net.py). Remote hosts need the program in
// its own Worker (service worker path): inline runWasi blocks the engine's thread, so its WebSocket too.
import { main as inkvideo } from './inkvideo.js?v=3';
import { main as dl } from './dl.js?v=2';
import { main as js } from './js.js?v=2';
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
const errno = (v) => E[-v] ?? 29;
const ftype = (mode) =>
  ({ 0o040000: 3, 0o100000: 4, 0o020000: 2, 0o060000: 1, 0o120000: 7, 0o140000: 6 })[mode & 0o170000] ?? 0;
const dtype = { 1: 0, 2: 2, 4: 3, 6: 1, 8: 4, 10: 7, 12: 6 };
class NoExnref extends Error {}
let exnrefOk;
/** Does this engine accept exnref (the exceptions the setjmp/longjmp builds of awk, bc, python3 use)? Checked once. */
export function hasExnref() {
  if (globalThis.INKSHELL_NO_EXNREF) return false; // test hook (tests/exnref-fallback.mjs)
  if (exnrefOk === undefined) {
    try {
      exnrefOk = WebAssembly.validate(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 5, 1, 0x60, 0, 1, 0x69]));
    } catch {
      exnrefOk = false;
    }
  }
  return exnrefOk;
}
export class Exit {
  constructor(code) {
    this.code = code;
  }
}

/** The "path\0args\0\0env" description (wasi_info) as { args, envs }. */
export function parseInfo(bytes) {
  const parts = new TextDecoder().decode(bytes).split('\0');
  const sep = parts.indexOf('', 1);
  const envs = parts.slice(sep + 1).filter((s) => s);
  // the catalog's python3 gets http/https and subprocess from /etc/inksoc/python (sitecustomize.py) through PYTHONPATH;
  // a shell that did not read /etc/profile.d (the unkernel login shell, iPhone 6/12: inkmenu "unknown url type: https") still gets it
  const name = String(parts[1] || parts[0] || '')
    .split('/')
    .pop();
  if (/^python3?(\.\d+)?(\.wasm)?$/.test(name) && !envs.some((e) => e.startsWith('PYTHONPATH=')))
    envs.unshift('PYTHONPATH=/etc/inksoc/python');
  // FILES-UI: inkmenu saves its results in ~/Output (the folder the "files" key opens), also without /etc/profile.d
  const home = envs.find((e) => e.startsWith('HOME='));
  if (/^python3?(\.\d+)?(\.wasm)?$/.test(name) && home && !envs.some((e) => e.startsWith('INK_OUT=')))
    envs.unshift('INK_OUT=' + home.slice(5).replace(/\/+$/, '') + '/Output');
  if (/^python3?(\.\d+)?(\.wasm)?$/.test(name) && !envs.some((e) => e.startsWith('PIP_ROOT_USER_ACTION=')))
    envs.unshift('PIP_ROOT_USER_ACTION=ignore'); // root console: no pip warning (BOOT-SAFE)
  // AS3a: TMPDIR=/tmp when the shell has none (Linux default; sd -i and other Rust tools unwrap it: a panic without it)
  if (!envs.some((e) => e.startsWith('TMPDIR='))) envs.push('TMPDIR=/tmp');
  // AS6b: Graphviz (a-Shell build) looks for fonts in iOS folders; the catalog's graphviz-fonts are in /usr/share/fonts/graphviz
  if (
    /^(dot|neato|twopi|circo|fdp|sfdp|osage|patchwork|gvpack|gvmap|edgepaint)(\.wasm)?$/.test(name) &&
    !envs.some((e) => e.startsWith('DOTFONTPATH='))
  )
    envs.unshift('DOTFONTPATH=/usr/share/fonts/graphviz');
  return { path: parts[0], args: parts.slice(1, sep), envs };
}

/** Runs WebAssembly process `pid` (from x.wasi_next()) to its end inside the engine's own thread;
 *  returns its exit code. x = engine exports; opts.wait(n) is called when every process waits;
 *  opts.serve() after each engine slice, to answer what the kernel asks the host meanwhile (pieces of
 *  a device folder's file, linux_mount_fetch): a read of a big /mnt file waits on them. */
export function runWasi(x, pid, opts = {}) {
  const emem = () => new Uint8Array(x.memory.buffer);
  const k = x.wasi_info(pid);
  const { path, args, envs } = parseInfo(emem().slice(x.out_ptr(), x.out_ptr() + k));
  const bytes = (() => {
    const n = x.wasi_module(pid);
    return emem().slice(x.out_ptr(), x.out_ptr() + n);
  })();
  const key = genKey(x, pid, path, bytes.length);
  // one Linux call of the stub: data goes to BASE first, `outLen` bytes come back
  // `to`: another stub (a child this program forked, item 78); its end is r = -3 (ESRCH), not this program's
  function sys(nr, a = [], data, outLen = 0, to = pid) {
    const d = data || new Uint8Array(0);
    const p = x.buffer(d.length);
    emem().set(d, p);
    const q = [...a, 0, 0, 0, 0, 0, 0].slice(0, 6);
    if (x.wasi_call(to, nr, q[0], q[1], q[2], q[3], q[4], q[5], outLen) !== 0) {
      if (to !== pid) return { r: -3, out: null };
      throw new Exit(-1);
    }
    let n,
      idle = 0;
    while ((n = x.wasi_take(to)) === -1) {
      const st = x.run(500000);
      if (opts.serve) opts.serve();
      if (st === 1 || st === 2) throw new Exit(-1);
      if (st === 3 && opts.wait) opts.wait(++idle);
      else idle = 0;
    }
    if (n === -2) {
      if (to !== pid) return { r: -3, out: null };
      throw new Exit(-1);
    } // the process was killed (Ctrl+C, kill)
    const out = n > 0 ? emem().slice(x.out_ptr(), x.out_ptr() + n) : null;
    return { r: x.wasi_ret(), out };
  }
  // spawn 1: children only as x86 programs (a WebAssembly child would wait for this thread, which waits for it)
  return runModule({
    bytes,
    key,
    args,
    envs,
    base: x.wasi_base(),
    size: x.wasi_buf_size(),
    sys,
    inline: true,
    spawn: x.wasi_spawn ? 1 : 0,
  });
}

/** JS programs: a module that is only a custom section "inkshell.js" whose content names the program
 *  (e.g. /usr/local/libexec/inkvideo-webcodecs = "inkvideo"); it runs as JS with the same calls. */
const JS = { inkvideo, dl, js };
export function jsProgram(bytes) {
  if (bytes.length > 64 || bytes[8] !== 0 || bytes[9] !== bytes.length - 10) return null;
  const d = new TextDecoder(),
    n = bytes[10];
  return d.decode(bytes.subarray(11, 11 + n)) === 'inkshell.js' ? JS[d.decode(bytes.subarray(11 + n))] || null : null;
}

/** wasi-libc's working-directory pointer (__wasilibc_cwd, initially the address of a "/" string):
 *  { ptr, lit } when exactly one word of the active data segments points at a "/\0" string and that
 * address is an i32.const in the code (or, when none is, the offset of an "i32.const 0; i32.load"); null otherwise
 * (then the module keeps the fallback folders). */
export function cwdSlot(b) {
  let p = 8,
    code = null;
  const segs = [];
  const leb = () => {
    let r = 0,
      s = 0,
      c;
    do {
      c = b[p++];
      r += (c & 127) * 2 ** s;
      s += 7;
    } while (c & 128);
    return r;
  };
  try {
    while (p < b.length) {
      const id = b[p++],
        len = leb(),
        end = p + len;
      if (id === 10) code = [p, end];
      if (id === 11)
        for (let n = leb(); n > 0; n--) {
          const fl = leb();
          if (fl === 1) {
            p += leb();
            continue;
          }
          if (fl === 2) leb();
          if (b[p++] !== 0x41) return null;
          const off = leb();
          p++;
          const l = leb(); // i32.const (a positive value reads the same as unsigned), end
          segs.push([off, p, l]);
          p += l;
        }
      p = end;
    }
  } catch {
    return null;
  }
  const top = segs.reduce((t, [o, , l]) => Math.max(t, o + l), 0);
  if (!code || top > 1 << 28) return null;
  const m = new Uint8Array(top + 1); // the data as it is in memory at start
  for (const [o, q, l] of segs) m.set(b.subarray(q, q + l), o);
  const at = (a) => (a < top ? m[a] : 0);
  const found = [];
  for (const [o, q, l] of segs) {
    for (let i = (4 - (o % 4)) % 4; i + 4 <= l; i += 4) {
      const v = b[q + i] | (b[q + i + 1] << 8) | (b[q + i + 2] << 16) | (b[q + i + 3] << 24);
      if (v > 0 && at(v) === 47 && at(v + 1) === 0) found.push({ ptr: o + i, lit: v });
      if (found.length > 64) return null;
    }
  }
  const want = new Map(found.map((f) => [f.ptr, f])),
    used = new Set();
  for (let i = code[0]; i < code[1] - 5; i++) {
    // every i32.const that names one of them
    if (b[i] !== 0x41) continue;
    let v = 0,
      k = 0,
      c;
    do {
      c = b[i + 1 + k];
      v += (c & 127) * 2 ** (7 * k);
      k++;
    } while (c & 128 && k < 5);
    if (!(c & 64) && want.has(v)) used.add(want.get(v));
  }
  if (!used.size)
    for (let i = code[0]; i < code[1] - 8; i++) {
      // newer clang: "i32.const 0; i32.load offset=ptr"
      if (b[i] !== 0x41 || b[i + 1] !== 0 || b[i + 2] !== 0x28) continue;
      let j = i + 3,
        v = 0,
        k = 0,
        c;
      while (b[j++] & 128); // alignment
      do {
        c = b[j++];
        v += (c & 127) * 2 ** (7 * k);
        k++;
      } while (c & 128 && k < 5);
      if (want.has(v)) used.add(want.get(v));
    }
  return used.size === 1 ? [...used][0] : null;
}

/** A key for the module's content (length + two 32-bit hashes of all of it; a few ms for python's 26 MB). */
export function moduleKey(b) {
  let h1 = 0x811c9dc5,
    h2 = 0x9e3779b9,
    i = 0;
  if (b.byteOffset % 4 === 0) {
    const w = new Uint32Array(b.buffer, b.byteOffset, b.length >>> 2);
    for (; i < w.length; i++) {
      const v = w[i];
      h1 = Math.imul(h1 ^ v, 0x01000193);
      h1 = (h1 << 13) | (h1 >>> 19);
      h2 = Math.imul((h2 + v) | 0, 0x85ebca6b);
      h2 ^= h2 >>> 15;
    }
    i *= 4;
  }
  for (; i < b.length; i++) {
    h1 = Math.imul(h1 ^ b[i], 0x01000193);
    h2 = Math.imul((h2 + b[i]) | 0, 0x85ebca6b) ^ (h2 >>> 15);
  }
  return b.length + ':' + (h1 >>> 0).toString(16) + ':' + (h2 >>> 0).toString(16);
}
/** A cheap key for the module file of process `pid`: the kernel's version of the file (wasi_module_gen,
 *  new at each change of it) with this engine's id, path and length; null when the file has none (a
 *  small file kept in memory, or an engine without the export): then moduleKey (a hash) is used. */
const engIds = new WeakMap();
export function genKey(x, pid, path, len, id) {
  const g = typeof x.wasi_module_gen === 'function' ? x.wasi_module_gen(pid) : 0;
  if (!g) return null;
  if (id == null) {
    if (!engIds.has(x)) engIds.set(x, Math.random().toString(36).slice(2));
    id = engIds.get(x);
  }
  return id + ':' + g + ':' + len + ':' + path;
}
/** Compiled modules by key (genKey): a program run again is not compiled again (V8/JSC also keep the
 *  functions compiled lazily by the earlier runs). A few only: each holds the module's machine code. */
const modCache = new Map();
const MODS = 4;
export function cacheModule(cache, key, mod) {
  cache.delete(key);
  cache.set(key, mod);
  while (cache.size > MODS) cache.delete(cache.keys().next().value);
}
/** A cheap key (length + FNV of the first and last 4 KB: ~0 ms) for the catalog modules whose cwdSlot is
 *  shipped in KNOWN (tools/wasm-tools/known-slots.mjs computes them from the catalog files). */
export function fastKey(b) {
  let h = 0x811c9dc5;
  for (const [a, e] of [
    [0, Math.min(4096, b.length)],
    [Math.max(0, b.length - 4096), b.length],
  ])
    for (let i = a; i < e; i++) h = Math.imul(h ^ b[i], 0x01000193);
  return b.length + ':' + (h >>> 0).toString(16);
}
/** Shipped cwdSlot of the catalog modules, by fastKey (no search, no hash on the first run). */
export const KNOWN = {};
// null = the module has no wasi-libc cwd (older libc: relative paths follow the preopens); cwdSlot's search
// finds a false "/" pointer in these (item AS3a: bat, sd, numbat of the a-Shell builds), so it is skipped
KNOWN['5691307:85c895cb'] = null; // bat.wasm (a-Shell build, wasm-tools-45)
KNOWN['1550890:93678730'] = null; // sd.wasm (a-Shell build, wasm-tools-45)
KNOWN['1987642:ef01b8fa'] = null; // numbat.wasm (a-Shell build, wasm-tools-45)
KNOWN['31072737:efc0bb55'] = { ptr: 5156632, lit: 795013 }; // python3.wasm (+ _lzma and readline, item PY-EDIT)
KNOWN['24470606:a4a50657'] = { ptr: 20570696, lit: 16866701 }; // ruby.wasm
KNOWN['2115894:7d0408b4'] = { ptr: 8487468, lit: 8416887 }; // 7zip.wasm
KNOWN['6583149:19625083'] = { ptr: 8667268, lit: 8443918 }; // qpdf.wasm
KNOWN['5469573:e8cd6eaa'] = { ptr: 9171104, lit: 8562254 }; // imagemagick.wasm
KNOWN['17376451:e7f4e40a'] = { ptr: 12030692, lit: 8676883 }; // ffmpeg.wasm
KNOWN['17281341:329057e6'] = { ptr: 12010836, lit: 8674218 }; // ffprobe.wasm
KNOWN['2073786:fbfb418b'] = { ptr: 8533592, lit: 8436761 }; // sqlite.wasm
KNOWN['1013105:144787f'] = { ptr: 8464392, lit: 8403573 }; // jq.wasm
KNOWN['719943:9afa8bef'] = { ptr: 8420180, lit: 8395242 }; // lua5.4.wasm
KNOWN['574467:8f66d51c'] = { ptr: 8436172, lit: 8412357 }; // zip.wasm
KNOWN['503577:8ecea3b'] = { ptr: 8426140, lit: 8395007 }; // unzip.wasm
KNOWN['3403081:6d06aeea'] = { ptr: 2222148, lit: 1072918 }; // ripgrep.wasm
KNOWN['321558:454cc1c1'] = { ptr: 72444, lit: 65857 }; // hashtools.wasm
KNOWN['74467624:c4f20cc9'] = { ptr: 17848568, lit: 10422194 }; // clang llvm.wasm (YoWASP 22.1.6, item 77: ~0.8 s search otherwise)
/** cwdSlot results by moduleKey: the search (~135 ms for python3) runs once per module in this thread.
 *  On the page each program has a new Worker, so app.js keeps the results and hands them over (slots, onSlot). */
const slotCache = new Map();
/** Each lookup: { hit, ms } (ms = key + search), for tests and benches. */
export const cwdStats = [];
function slotOf(bytes, slots, onSlot, k) {
  const t = performance.now();
  let s,
    hit = !!k && slots.has(k); // item 93: a known file version needs no look at the bytes (the page may not send them)
  if (hit) s = slots.get(k);
  else {
    const fk = fastKey(bytes),
      known = KNOWN[fk],
      key = k || (known !== undefined ? fk : moduleKey(bytes));
    hit = slots.has(key);
    s = hit ? slots.get(key) : known !== undefined ? known : cwdSlot(bytes);
    if (!hit) {
      slots.set(key, s);
      if (onSlot) onSlot(key, s);
    }
  }
  cwdStats.push({ hit, ms: performance.now() - t });
  if (cwdStats.length > 64) cwdStats.shift();
  return s && { ptr: s.ptr, lit: s.lit };
}

/** Runs a WASI module whose calls go through `sys(nr, args, data, outLen) -> { r, out }`
 *  (a Linux call of the stub process; throws Exit when the process is gone). */
export function runModule({
  bytes,
  key = null,
  module = null,
  self: SELF = '',
  pid: PID = 0,
  args,
  envs,
  base: BASE,
  size: SIZE,
  sys,
  inline = false,
  slots = slotCache,
  onSlot,
  mods = modCache,
  onModule,
  spawn: SPAWN = 0,
  prof = null,
}) {
  prof && prof('rm0'); // item 91: debug timestamps (page ?wasiprof=1), off by default
  const prog = bytes && jsProgram(bytes); // no bytes: the page holds the compiled Module (item 93; never a JS program)
  if (prog) {
    // its exit code (a Promise of it when it works asynchronously, as WebCodecs does)
    const end = (c) => {
      try {
        sys(231, [c]);
      } catch {}
      return c;
    };
    let r;
    try {
      r = prog({ args, envs, sys, base: BASE, size: SIZE, inline });
    } catch {
      return end(1);
    }
    return typeof r === 'number' ? end(r) : r.then(end, () => end(1));
  }
  // BRIDGE-IO-FIX: fewer bridge calls. (1) small writes to a regular file are gathered into one WCAP buffer and sent as one call;
  // (2) sequential reads of a regular file (opened here, not 0-2) fetch SIZE bytes at once and serve the program from them.
  // Correctness by construction: any other Linux call flushes the pending writes first (so every observer, a child, a stat, a read
  // of the same file, sees them in order), and the calls that touch a read-ahead file's offset give the unread bytes back first.
  // A failed flush (ENOSPC...) is kept in `werr` and surfaces on the next write / close / sync, or as exit code 1 at the end.
  // PIPE-WRITE: the same gather for a PIPE (not a tty/socket, not O_NONBLOCK), up to PCAP, because a reader may be waiting: any other
  // call flushes first (so a read/poll/close/dup/fork never sits behind buffered bytes), and a write finding the oldest byte older
  // than PAGE_MS flushes too (a slow producer still streams). A write to another fd flushes first (stdout/stderr order kept).
  // EPIPE shows at the flush: the program sees it on its next write (or at exit, silent as SIGPIPE would be).
  // WRITE-GATHER (20/12): both gathers go up to SIZE (1 MiB, the most one call carries; was 256 KiB / 64 KiB): a WASM program writing
  // 64 KiB at a time (uutils cat) makes 4x / 16x fewer bridge calls [Node: cat > file 106 -> 155 MB/s, cat | pipe 91 -> 153 MB/s].
  // INK_SMALLGATHER=1 = the test's "before".
  const SMALLG = envs.includes('INK_SMALLGATHER=1');
  const WCAP = SMALLG ? 256 << 10 : SIZE,
    PCAP = envs.includes('INK_NOPIPEGATHER=1') ? 0 : SMALLG ? 64 << 10 : SIZE,
    PAGE_MS = 8; // the env vars are the tests' "before"
  const rawSys = sys;
  const openFl = new Map(); // FILE-RT: linux fd opened by path_open -> its O_APPEND|O_NONBLOCK bits
  const kinds = new Map(); // linux fd -> { reg: regular file, key: "dev:ino", size }
  const RA = new Map(); // linux fd -> { key, n: reads so far, buf: bytes fetched ahead, pos: how many the program has taken }
  const noRA = new Set(); // linux fds whose offset may be shared (dup'd) or that are written: no read-ahead
  let wbuf = null,
    wlen = 0,
    wl = -1,
    wkey = '',
    werr = 0,
    wt = 0;
  // STAT-MANY-FIX: the stat of a folder's entries is fetched in batches (one bridge call, nr 1000 of the stub) after the program listed the
  // folder, and answers its next path_filestat_get calls for SC_TTL ms. Only entries the batch fetched are cached, always as lstat (a link
  // is never answered to a following stat). Any call that could change a stat (write to a regular file, open for writing/creating, unlink,
  // rename, mkdir, link, truncate, dup2, spawn, wait...) clears everything first: every call not in SAFE, writes to a pipe/tty/socket excepted.
  // A stub without nr 1000 answers ENOSYS once and the batch is off. INK_NOSTATCACHE=1 is the test's "before".
  const SC_TTL = 50,
    SC_MAX = 256;
  const scs = new Map(); // linux fd -> Map(path -> { t, st: 144 bytes, ln: is a link }): stats keyed by the fd and path the program used
  const listed = new Map(); // linux fd -> Map(folder path -> { names, idx: name -> index, bs: batch size }): what fd_readdir saw
  let scOn = SPAWN === 2 && !envs.includes('INK_NOSTATCACHE=1'),
    scNr = true;
  // OPEN-READ: a read-only open asks the stub (nr 1003) for openat + fstat + the whole file when it is regular and 1..OR_CAP bytes, in one
  // call: the fstat answers fd_fdstat_get/fd_filestat_get, the bytes are the read-ahead and the end of file is answered here for SC_TTL ms.
  // diff -r, sha256sum, grep -r on many small files: ~7 guest round trips per file -> 2 (open, close). A stub without nr 1003 answers
  // ENOSYS once and plain openat is used. INK_NOOPENREAD=1 is the test's "before".
  let orOn = SPAWN === 2 && !envs.includes('INK_NOOPENREAD=1');
  const OR_CAP = 65536;
  // reads (3: only that fd's entries go; 257: only when it opens to write)
  const SAFE = new Set([0, 3, 4, 5, 6, 7, 8, 16, 17, 21, 35, 72, 79, 217, 257, 262, 1000, 1002, 1003, 267, 269, 332]);
  const scClear = () => {
    if (scs.size) scs.clear();
  };
  // kindOf: fstat answer -> kind; fl = F_GETFL already known (HELLO-PREFETCH) or undefined (asked here for a pipe)
  const kindOf = (lfd, r, out, fl) => {
    const k = { reg: false, pipe: false, key: '', size: 0, err: r < 0 ? r : 0 };
    if (r >= 0 && out) {
      const v = new DataView(out.buffer, out.byteOffset);
      const m = v.getUint32(24, true) & 0o170000;
      k.mode = v.getUint32(24, true);
      k.reg = m === 0o100000;
      k.nul = m === 0o020000 && v.getUint32(40, true) === 0x103; /* DEVNULL-FAST: /dev/null (char 1:3) */
      if (m === 0o010000) k.pipe = !((fl ?? rawSys(72, [lfd, 3]).r) & 0o4000);
      k.key = v.getBigUint64(0, true) + ':' + v.getBigUint64(8, true);
      k.size = Number(v.getBigUint64(48, true));
    }
    return k;
  };
  const kind = (lfd) => {
    let k = kinds.get(lfd);
    if (k) return k;
    const { r, out } = rawSys(5, [lfd, BASE], null, 144);
    k = kindOf(lfd, r, out);
    kinds.set(lfd, k);
    return k;
  };
  const raDrop = (lfd) => {
    // forget the read-ahead of lfd; the kernel offset goes back to what the program has read
    const g = RA.get(lfd);
    if (!g) return;
    RA.delete(lfd);
    const un = g.buf ? g.buf.length - g.pos : 0;
    if (un > 0) rawSys(8, [lfd, -un, 1]);
  };
  const flushW = () => {
    if (!wlen) return;
    const n = wlen,
      l = wl;
    wlen = 0;
    raDrop(l);
    for (const [o, g] of [...RA]) if (g.key === wkey) raDrop(o); // a file written here is not served from an older read-ahead
    for (let t = 0; t < n; ) {
      const c = wbuf.subarray(t, Math.min(n, t + SIZE)),
        { r } = rawSys(1, [l, BASE, c.length], c);
      if (r <= 0) {
        werr = werr || (r < 0 ? r : -28);
        return;
      }
      t += r;
    }
  };
  const takeErr = () => {
    const e = werr;
    werr = 0;
    return e;
  };
  // CLOSE-LAZY: closing a file opened read-only (a regular file or a folder) changes nothing anyone else can see, so those
  // closes wait and go LAZY_MAX at a time in one stub call (nr 1004; exit_group closes the rest). The fd is gone for the program
  // at once (its caches dropped; no lseek back of read-ahead bytes). A stub without 1004 answers ENOSYS once: plain closes.
  // Not for 0-2, a dup'd fd (noRA), a pipe/tty/socket/device. INK_NOLAZYCLOSE=1 = the test's "before".
  let lazyOn = SPAWN === 2 && !envs.includes('INK_NOLAZYCLOSE=1');
  // CALL-TRIM: HELLO-STAT, preopen flags, STDIN-EOF below (calls a program need not make); INK_NOCALLTRIM=1 = the test's "before"
  const trimOn = SPAWN === 2 && !envs.includes('INK_NOCALLTRIM=1');
  const lazy = [],
    roL = new Set(),
    LAZY_MAX = 32;
  const flushLazy = () => {
    if (!lazy.length) return;
    const n = lazy.length,
      b = new Uint8Array(4 * n),
      v = new DataView(b.buffer);
    for (let i = 0; i < n; i++) v.setInt32(4 * i, lazy[i], true);
    lazy.length = 0;
    if (rawSys(1004, [n], b).r === -38) {
      lazyOn = false;
      for (let i = 0; i < n; i++) rawSys(3, [v.getInt32(4 * i, true)]);
    }
  };
  // x86 numbers (the stub's table): 1 write, 3 close, 8 lseek, 18 pwrite, 20 writev, 32 dup, 33 dup2, 72 fcntl, 77 ftruncate, 292 dup3
  sys = (nr, a, d, o, to) => {
    if (scs.size && !SAFE.has(nr)) {
      if ((nr === 1 || nr === 18 || nr === 20 || nr === 44) && a && to === undefined) {
        if (kind(a[0]).reg) scClear();
      } else scClear();
    } else if (nr === 3 && a && to === undefined) {
      scs.delete(a[0]);
      listed.delete(a[0]);
    } else if (nr === 257 && scs.size && a && a[2] & 0x243) scClear();
    if (wlen) flushW();
    if (eof0 && a && (a[0] === 0 || ((nr === 33 || nr === 292) && a[1] === 0)) && nr !== 0) eof0 = 0;
    if (to === undefined && a) {
      const f = a[0];
      if (nr === 3) {
        raDrop(f);
        RA.delete(f);
        noRA.delete(f);
        kinds.delete(f);
        openFl.delete(f);
        roL.delete(f);
      } else if (nr === 1 || nr === 18 || nr === 20 || nr === 77 || nr === 8) raDrop(f);
      else if (nr === 72 && a[1] === 4) {
        kinds.delete(f);
        openFl.delete(f);
      } // F_SETFL: O_NONBLOCK may have changed
      else if (nr === 32 || nr === 33 || nr === 292 || (nr === 72 && (a[1] === 0 || a[1] === 1030))) {
        raDrop(f);
        noRA.add(f);
        if (nr !== 32 && nr !== 72) {
          raDrop(a[1]);
          RA.delete(a[1]);
          kinds.delete(a[1]);
          openFl.delete(a[1]);
          roL.delete(a[1]);
          const j = lazy.indexOf(a[1]);
          if (j >= 0) lazy.splice(j, 1);
        }
      } // CLOSE-LAZY: dup2 onto a number still waiting to close (dash: close 1, dup2 file to 1) closes the old file itself
    }
    return rawSys(nr, a, d, o, to);
  };
  /** Reads `want` bytes at the file position of lfd, through the read-ahead when the file is regular and read in sequence. */
  let eof0 = 0;
  const readSeq = (lfd, want) => {
    const g0 = want >= SIZE && lfd >= 3 && !noRA.has(lfd) ? RA.get(lfd) : null; // OPEN-READ: a big read (hashsum: 1 MiB) takes the prefetched bytes first
    if (lfd === 0 && eof0 && performance.now() - eof0 < SC_TTL) return { r: 0, out: null }; // STDIN-EOF: see below
    if (!(g0 && g0.eofT) && (want >= SIZE || lfd < 3 || noRA.has(lfd))) {
      raDrop(lfd);
      const q = sys(0, [lfd, BASE, want], null, want);
      // STDIN-EOF: "prog < file" read less than asked from a regular file = its end; the read that only finds 0 is answered here for
      // SC_TTL ms (any other call on fd 0, a seek or a dup2 onto it, forgets it)
      if (lfd === 0) {
        const k = kinds.get(0);
        eof0 = trimOn && q.r >= 0 && q.r < want && k && k.reg ? performance.now() : 0;
      }
      return q;
    }
    let g = RA.get(lfd);
    if (!g) {
      const k = kind(lfd);
      if (!k.reg || k.size <= want) {
        noRA.add(lfd);
        return sys(0, [lfd, BASE, want], null, want);
      }
      RA.set(lfd, (g = { key: k.key, n: 0, buf: null, pos: 0 }));
    }
    if (wlen && wkey === g.key) {
      flushW();
      if (!RA.has(lfd)) return sys(0, [lfd, BASE, want], null, want);
    }
    if (++g.n < 2) return sys(0, [lfd, BASE, want], null, want); // the first read goes plain: a program that reads once pays nothing
    let part = null;
    if (g.buf && g.pos < g.buf.length) {
      const k = Math.min(want, g.buf.length - g.pos),
        out = g.buf.subarray(g.pos, g.pos + k);
      g.pos += k;
      if (k === want) return { r: k, out };
      part = out;
      want -= k;
    }
    if (g.eofT && performance.now() - g.eofT < SC_TTL)
      return part ? { r: part.length, out: part } : { r: 0, out: null }; // OPEN-READ: the stub read to the end
    const { r, out } = sys(0, [lfd, BASE, SIZE], null, SIZE);
    if (r < 0) return part ? { r: part.length, out: part } : { r, out };
    g.buf = r > 0 ? out.subarray(0, r) : null;
    g.pos = 0; // `out` may be longer than r
    const k = Math.min(want, r);
    g.pos = k;
    if (!part) return { r: k, out: k ? out.subarray(0, k) : null };
    const all = new Uint8Array(part.length + k);
    all.set(part);
    if (k) all.set(out.subarray(0, k), part.length);
    return { r: all.length, out: all };
  };
  const dec = new TextDecoder(),
    enc = new TextEncoder();
  const cstr = (s) => {
    const b = enc.encode(s),
      o = new Uint8Array(b.length + 1);
    o.set(b);
    return o;
  };
  // WASI fd -> Linux fd; 3... = the preopens (see "Folders" above)
  const fds = new Map([
    [0, 0],
    [1, 1],
    [2, 2],
  ]);
  const pre = new Map();
  // SH-SIG: a preopen's folder for path calls, kept apart from fds: a shell may put its own file on the preopen's number
  // (dash: exec 3>f) and paths on that number must still reach the folder; closing that file gives the number back to it
  const preL = new Map();
  let nextFd = 3,
    ctlNext = 1000; // SH-SIG: host channels far above the 3-9 a shell script uses
  // FD-REUSE (compat --install hung 3 of 3): a new descriptor is the lowest free number, as Linux gives it. Counting up for
  // ever reached 1000 after ~500 pipes in one long dash script ($(...) in a loop) and met the host channels: "Pipe call failed",
  // then a $(...) whose output went to the terminal and a read that never ended.
  const newFd = () => {
    let n = 3;
    while (fds.has(n) || pre.has(n) || ctls.has(n)) n++;
    if (n >= nextFd) nextFd = n + 1;
    return n;
  };
  // HELLO-PREFETCH: what every program asks first (folder, "/" opened, fstat + F_GETFL + is-a-terminal of 0-2) in ONE call of the stub
  // (nr 1002) instead of ~5; a stub without it answers ENOSYS (-38). INK_NOPREFETCH=1 = the test's "before".
  let preRoot = -1,
    preCwd = null;
  if (SPAWN === 2 && !envs.includes('INK_NOPREFETCH=1')) {
    const { r, out } = sys(1002, [BASE], null, 512 + 4096);
    if (r !== -38 && out && out.length >= 512) {
      const v = new DataView(out.buffer, out.byteOffset);
      preRoot = Number(v.getBigInt64(0, true));
      for (let i = 0; i < 3; i++) {
        const b = 8 + 168 * i,
          sr = Number(v.getBigInt64(b, true)),
          fl = Number(v.getBigInt64(b + 152, true));
        if (sr === -9) continue; // not open: asked again if the program asks
        const k = kindOf(i, sr, out.slice(b + 8, b + 152), fl);
        if (sr >= 0) {
          k.pfl = fl;
          if (ftype(k.mode) === 2) k.tty = v.getBigInt64(b + 160, true) === 1n;
          if (trimOn) {
            k.st = out.slice(b + 8, b + 152);
            k.stT = performance.now();
          }
        } // HELLO-STAT: stdio's fstat at start answered from it (SC_TTL)
        kinds.set(i, k);
      }
      if (r > 1) preCwd = dec.decode(out.subarray(512, 512 + r - 1));
    }
  }
  const opendir = (p) => {
    if (p === '/' && preRoot >= 0) {
      const f = preRoot;
      preRoot = -1;
      return f;
    }
    return sys(257, [-100, BASE, 0x10000 | 0x80000], cstr(p)).r;
  };
  const preopen = (lfd, name) => {
    if (lfd >= 0) {
      fds.set(nextFd, lfd);
      preL.set(nextFd, lfd);
      pre.set(nextFd++, name);
      if (trimOn) openFl.set(lfd, 0);
    }
  }; // opened O_DIRECTORY here: no O_APPEND/O_NONBLOCK, wasi-libc's fdstat per open needs no fcntl
  let slot = null,
    vroot = -1,
    cwdFd = -1,
    rootFd = -1,
    shellCwd = '/',
    cwdChanged = false; // shellCwd: what ashell_getcwd answers (a-Shell builds, item AS1)
  const hints = []; // { h: path without the leading "/" or "./", abs: it began with "/" }
  const strip = (x) => {
    for (;;) {
      if (x[0] === '/') x = x.slice(1);
      else if (x.startsWith('./')) x = x.slice(2);
      else if (x === '.') x = '';
      else break;
    }
    return x.replace(/\/+$/, '');
  };
  const has = (lfd, name) => sys(262, [lfd, BASE, BASE + 4096, 0x100], cstr(name), 4096 + 144).r === 0;
  /** Without chdir in the module wasi-libc sends "x" and "/x" alike, as "x" on the "/" preopen: true when the
   *  real root is meant. The longest argument path that contains it says which; else the one of the shell's
   *  folder and the real root that has its first name; else an argument "/" or "." (alone); else the folder. */
  const pick = (p) => {
    const q = strip(p);
    let best = 0,
      kinds = new Set(),
      zero = new Set();
    for (const { h, abs } of hints) {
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
      const r = has(rootFd, first);
      if (r !== has(cwdFd, first)) return r;
    }
    return zero.size === 1 && [...zero][0];
  };
  try {
    let cwd = preCwd;
    if (cwd == null) {
      const { r, out } = sys(79, [BASE, 4096], null, 4096);
      cwd = r > 1 ? dec.decode(out.subarray(0, r - 1)) : '/';
    }
    shellCwd = cwd;
    slot = cwd !== '/' ? slotOf(bytes, slots, onSlot, key) : null;
    if (slot) {
      // real root at "/", the shell's folder becomes wasi-libc's cwd (see environ_get)
      envs = [...envs.filter((e) => !e.startsWith('PWD=')), 'PWD=' + cwd];
      slot.at = envs.slice(0, -1).reduce((n, e) => n + enc.encode(e).length + 1, 4);
      slot.cwd = cwd;
    }
    if (cwd !== '/' && !slot) {
      // one "/" preopen for both: each path goes to the shell's folder or the real root (pick)
      cwdFd = opendir(cwd);
      rootFd = opendir('/');
      if (cwdFd >= 0 && rootFd >= 0) {
        vroot = nextFd;
        for (let i = 1; i < args.length; i++) {
          // the paths named in the arguments ("--out=x" too)
          let a = args[i];
          if (!a || a.length > 1024) continue;
          {
            const e = a.indexOf('=');
            if (a[0] === '-' && e < 0) continue;
            if (e > 0 && /^-*[A-Za-z_][\w.-]*=/.test(a)) a = a.slice(e + 1);
          } // "--out=x", awk -v "D=/x" (FILE-RT)
          const abs = a[0] === '/',
            h = strip(a),
            first = h.split('/')[0];
          if (!h || first === '..' || has(abs ? rootFd : cwdFd, first)) hints.push({ h, abs });
        }
      }
    }
    const c = slot ? -1 : vroot >= 0 ? cwdFd : opendir(cwd);
    preopen(c >= 0 ? c : opendir('/'), '/');
    if (preRoot >= 0) {
      if (lazyOn) lazy.push(preRoot);
      else sys(3, [preRoot]);
      preRoot = -1;
    } // HELLO-PREFETCH: "/" not needed after all (CLOSE-LAZY: closed with the next batch or at exit)
  } catch {
    return -1;
  } // ended before it started
  prof && prof('setup');
  const dirs = new Map(); // fd -> entries read by fd_readdir
  const opened = new Map(); // fd of a folder opened by path_open -> [linux fd it was opened from, its normalized path] (STAT-MANY-FIX)
  const tcp = new Map(); // fd of a "/dev/tcp/IP/PORT" socket -> idle read timeout in ms (-1: none)
  const ctls = new Map(); // fd of "/dev/inksoc" (the host channel, see ctlCall) -> { inb: text written, out: answer bytes }
  // pipe ends that spawn handed out: a program whose fds are its own table (VMware python3's wasi-vfs) knows
  // them only after opening "/dev/inksoc/fd/N" (path_open answers N itself, once); others use N directly
  const adopt = new Set();
  let seekFd = -1; // PY-PROC: the descriptor of the last fd_seek: how such a program learns this host's number of one of its files
  /** Starts argv as a child process (item 78): the stub forks; this host drives the child (dup2, chdir,
   *  execve through PATH). A .wasm runs as WebAssembly in its own Worker, anything else as x86 Linux. */
  let fastSpawn = !envs.includes('INK_NOFASTSPAWN=1');
  const spawnCall = (q) => {
    if (!SPAWN) return { error: 52, msg: 'this engine cannot start processes from WebAssembly' };
    flushLazy(); // CLOSE-LAZY: a child must not inherit fds the program already closed
    eof0 = 0; // STDIN-EOF: a child shares fd 0's offset (it may seek back)
    const argv = Array.isArray(q.argv) ? q.argv.map(String) : [];
    if (!argv.length || !argv[0]) return { error: 28, msg: 'argv is empty' };
    const env = Array.isArray(q.env) ? q.env.map(String) : envs,
      cwd = q.cwd ? String(q.cwd) : '';
    const paths = [];
    if (q.path)
      paths.push(String(q.path)); // "path": the program file (Popen's executable), argv[0] stays
    else if (argv[0].includes('/')) paths.push(argv[0]);
    // SUB-SELF: a dash sub-shell (ink_forkshell asks for "dash" with INK_DASH_STATE) runs the very file of this dash, not
    // the first "dash" on PATH: an older catalog dash in /usr/local/bin lacked the direct $(...) paths, and no PATH search
    else if (
      argv[0] === 'dash' &&
      SELF &&
      SELF[0] === '/' &&
      !envs.includes('INK_NOSUBSELF=1') &&
      env.some((e) => e.startsWith('INK_DASH_STATE='))
    )
      paths.push(SELF);
    else
      for (const d of (
        env.find((e) => e.startsWith('PATH=')) || 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
      )
        .slice(5)
        .split(':'))
        paths.push((d || '.') + '/' + argv[0]);
    const theirs = [0, 1, 2].map((i) => fds.get(i) ?? i),
      mine = [],
      shut = [];
    const undo = () => {
      for (const f of [...shut, ...mine.map((m) => m[1])]) sys(3, [f]);
    };
    for (const [i, k] of [
      [0, 'stdin'],
      [1, 'stdout'],
      [2, 'stderr'],
    ]) {
      const v = q[k] ?? 'inherit';
      if (v === 'pipe') {
        const { r, out } = sys(293, [BASE, 0x80000], null, 8);
        if (r < 0) {
          undo();
          return { error: errno(r), msg: 'pipe' };
        }
        const pv = new DataView(out.buffer, out.byteOffset),
          rd = pv.getInt32(0, true),
          wr = pv.getInt32(4, true);
        if (i === 0) {
          theirs[0] = rd;
          shut.push(rd);
          mine.push([k, wr]);
        } else {
          theirs[i] = wr;
          shut.push(wr);
          mine.push([k, rd]);
        }
      } else if (v === 'null') {
        const { r } = sys(257, [-100, BASE, (i ? 1 : 0) | 0x80000, 0], cstr('/dev/null'));
        if (r < 0) {
          undo();
          return { error: errno(r), msg: '/dev/null' };
        }
        theirs[i] = r;
        shut.push(r);
      } else if (v === 'stdout' && i === 2) theirs[2] = theirs[1];
      else if (typeof v === 'number') {
        const l = L(v);
        if (l == null) {
          undo();
          return { error: 8, msg: k + ': bad descriptor' };
        }
        theirs[i] = l;
      }
    }
    // inline (spawn 1): a WebAssembly child cannot run while this program waits in the same thread
    if (SPAWN === 1)
      for (const pth of paths) {
        const f = cwd && pth[0] !== '/' ? cwd + '/' + pth : pth,
          { r: o } = sys(257, [-100, BASE, 0x80000, 0], cstr(f));
        if (o < 0) continue;
        const { r, out } = sys(0, [o, BASE, 4], null, 4);
        sys(3, [o]);
        if (r === 4 && out[0] === 0 && out[1] === 0x61 && out[2] === 0x73 && out[3] === 0x6d) {
          undo();
          return {
            error: 52,
            msg: argv[0] + ': a WebAssembly program cannot start another one here (no service worker)',
          };
        }
        break;
      }
    // SPAWN-FAST: the whole spawn (fork, dup2, chdir, execve over the PATH list) as one call of the stub (nr 1001); a stub
    // without it answers ENOSYS once and the calls below are used (INK_NOFASTSPAWN=1 = the test's "before")
    if (fastSpawn) {
      const strs = [cwd, ...paths, ...argv, ...env].map(cstr),
        len = strs.reduce((t, b) => t + b.length, 12);
      if (len <= SIZE) {
        const b = new Uint8Array(len),
          bv = new DataView(b.buffer);
        for (let i = 0; i < 3; i++) bv.setInt32(4 * i, theirs[i] === i ? -1 : theirs[i], true);
        let o = 12;
        for (const x of strs) {
          b.set(x, o);
          o += x.length;
        }
        const { r } = sys(1001, [paths.length, argv.length, env.length], b);
        if (r === -38) fastSpawn = false;
        else {
          for (const f of shut) sys(3, [f]);
          if (r < 0) {
            for (const m of mine) sys(3, [m[1]]);
            return { error: errno(r), msg: argv[0] + ': ' + (r === -2 ? 'not found' : 'cannot run') };
          }
          const ans = { pid: r };
          for (const [k, l] of mine) {
            const nfd = newFd();
            fds.set(nfd, l);
            adopt.add(nfd);
            ans[k] = nfd;
          }
          return ans;
        }
      }
    }
    const { r: kid } = sys(57);
    if (kid < 0) {
      undo();
      return { error: errno(kid), msg: 'fork' };
    }
    const C = (nr, a = [], d, o = 0) => sys(nr, a, d, o, kid);
    let err = 0;
    for (let i = 0; i < 3 && !err; i++)
      if (theirs[i] !== i) {
        const { r } = C(33, [theirs[i], i]);
        if (r < 0) err = r;
      }
    if (!err && cwd) {
      const { r } = C(80, [BASE], cstr(cwd));
      if (r < 0) err = r;
    }
    if (!err) {
      err = -2;
      for (const pth of paths) {
        // execve(path, argv, env): pointers, then the strings, all in the child's buffer
        const strs = [pth, ...argv, ...env].map(cstr),
          a0 = 0,
          e0 = (argv.length + 1) * 8,
          s0 = e0 + (env.length + 1) * 8;
        const len = strs.reduce((t, b) => t + b.length, s0);
        if (len > SIZE) {
          err = -7;
          break;
        }
        const b = new Uint8Array(len),
          bv = new DataView(b.buffer);
        let o = s0;
        const at = strs.map((x) => {
          b.set(x, o);
          const v = o;
          o += x.length;
          return v;
        });
        argv.forEach((_, j) => bv.setBigUint64(a0 + 8 * j, BigInt(BASE + at[1 + j]), true));
        env.forEach((_, j) => bv.setBigUint64(e0 + 8 * j, BigInt(BASE + at[1 + argv.length + j]), true));
        const { r } = C(59, [BASE + at[0], BASE + a0, BASE + e0], b);
        if (r === 0) {
          err = 0;
          break;
        }
        if (r === -3) {
          err = 0;
          break;
        } // ended at once (killed): wait tells
        if (err === -2 || r !== -2) err = r;
        if (r !== -2 && r !== -13 && r !== -20) break;
      }
    }
    for (const f of shut) sys(3, [f]);
    if (err) {
      C(231, [127]);
      sys(61, [kid, 0, 0, 0]);
      for (const m of mine) sys(3, [m[1]]);
      return { error: errno(err), msg: argv[0] + ': ' + (err === -2 ? 'not found' : 'cannot run') };
    }
    const ans = { pid: kid };
    for (const [k, l] of mine) {
      const nfd = newFd();
      fds.set(nfd, l);
      adopt.add(nfd);
      ans[k] = nfd;
    }
    return ans;
  };
  /** One request line of the host channel "/dev/inksoc" (JSON, answer = one JSON line to read back):
   *  {"op":"spawn","argv":[...],"path":"/bin/x","cwd":"/x","env":["K=V"...],"stdin"|"stdout"|"stderr":"inherit"|"pipe"|"null"|FD|"stdout"}
   * -> {"pid":N,"stdin":FD,...} (pipe ends: use FD, or open "/dev/inksoc/fd/FD" once to get it through a wasi-vfs);
   * {"op":"wait","pid":N,"nohang":true} -> {"pid":N or 0,"status":wait status};
   * {"op":"kill","pid":N,"sig":15} -> {"r":0}; {"op":"pid"} -> {"pid":N} (this program's guest process);
   * {"op":"seekfd"} -> {"fd":FD} (the one of the last seek, told once); {"op":"dup","fd":N,"min":M} /
   * {"op":"dup2","from":A,"to":B} -> {"fd":N}; {"op":"pipe"} -> {"r":FD,"w":FD}; errors {"error":WASI
   * errno,"msg":"..."}. New ops go here. */
  const ctlCall = (line) => {
    let q;
    try {
      q = JSON.parse(line);
    } catch {
      return { error: 28, msg: 'not JSON' };
    }
    if (q.op === 'spawn') return spawnCall(q);
    if (q.op === 'wait') {
      const { r, out } = sys(61, [q.pid | 0, BASE, q.nohang ? 1 : 0, 0], null, 4);
      return r < 0
        ? { error: errno(r), msg: 'wait' }
        : { pid: r, status: r ? new DataView(out.buffer, out.byteOffset).getInt32(0, true) : 0 };
    }
    if (q.op === 'seekfd') {
      const fd = seekFd;
      seekFd = -1;
      return fd < 0 || L(fd) == null ? { error: 8, msg: 'no host file' } : { fd };
    } // PY-PROC
    if (q.op === 'pid') return PID ? { pid: PID } : { error: 52, msg: 'pid unknown' }; // BASH-WASM: $$ = the guest process of this program
    if (q.op === 'kill') {
      const { r } = sys(62, [q.pid | 0, q.sig == null ? 15 : q.sig | 0]);
      return r < 0 ? { error: errno(r), msg: 'kill' } : { r: 0 };
    }
    // item SH-WASM2 (dash): descriptors that WASI has no call for. "dup" = a copy >= min; "dup2" = a copy at `to` (the guest
    // number `to` itself when no other descriptor uses it, so 0/1/2 stay 0/1/2 for children; only for 0-2); "pipe" = both ends. Copies are
    // close-on-exec in the guest: a child gets only what spawn puts on its 0/1/2.
    if (q.op === 'dup' || q.op === 'dup2') {
      const a = q.op === 'dup' ? q.fd | 0 : q.from | 0,
        la = L(a);
      if (la == null || isDir0(a) || ctls.has(a)) return { error: 8, msg: q.op }; // a preopen's folder is not the shell's file
      const used = (g) => {
        for (const v of fds.values()) if (v === g) return true;
        return false;
      };
      if (q.op === 'dup2') {
        const b = q.to | 0;
        if (b < 0 || ctls.has(b)) return { error: 8, msg: 'dup2' };
        if (a === b) return { fd: b };
        dirs.delete(b);
        const lb = isDir0(b) ? null : L(b); // on a preopen's number: a new descriptor, the folder stays for path calls
        if (lb != null) {
          const { r } = sys(33, [la, lb]);
          if (r < 0) return { error: errno(r), msg: 'dup2' };
        } else {
          let g;
          if (b <= 2 && !used(b)) {
            const { r } = sys(33, [la, b]);
            g = r < 0 ? -1 : b;
          } // only 0-2: other guest numbers may be the stub's own (its vsock)
          if (g == null || g < 0) {
            const { r } = sys(72, [la, 1030, 0]);
            if (r < 0) return { error: errno(r), msg: 'dup2' };
            g = r;
          }
          fds.set(b, g);
          if (b >= nextFd) nextFd = b + 1;
        }
        if (tcp.has(a)) tcp.set(b, tcp.get(a));
        else tcp.delete(b);
        return { fd: b };
      }
      const { r } = sys(72, [la, 1030, 0]);
      if (r < 0) return { error: errno(r), msg: 'dup' };
      let n = Math.max(3, q.min | 0);
      while (fds.has(n) || ctls.has(n)) n++;
      fds.set(n, r);
      if (n >= nextFd) nextFd = n + 1;
      if (tcp.has(a)) tcp.set(n, tcp.get(a));
      return { fd: n };
    }
    if (q.op === 'pipe') {
      const { r, out } = sys(293, [BASE, 0x80000], null, 8);
      if (r < 0) return { error: errno(r), msg: 'pipe' };
      const pv = new DataView(out.buffer, out.byteOffset),
        rd = newFd();
      fds.set(rd, pv.getInt32(0, true));
      const wr = newFd();
      fds.set(wr, pv.getInt32(4, true));
      return { r: rd, w: wr };
    }
    return { error: 28, msg: 'unknown op ' + q.op };
  };
  const ctlWrite = (c, bytes) => {
    c.inb += c.dec.decode(bytes, { stream: true });
    for (let k; (k = c.inb.indexOf('\n')) >= 0; ) {
      const line = c.inb.slice(0, k);
      c.inb = c.inb.slice(k + 1);
      const a = enc.encode(JSON.stringify(ctlCall(line)) + '\n'),
        o = new Uint8Array(c.out.length + a.length);
      o.set(c.out);
      o.set(a, c.out.length);
      c.out = o;
    }
  };
  /** "/dev/tcp/IP/PORT[?t=MS]" on a preopen: a connected TCP socket (see the top of this file). */
  const tcpOpen = (m, fdp) => {
    const ip = m[1] === 'localhost' ? [127, 0, 0, 1] : m[1].split('.').map(Number),
      port = +m[2];
    if (port < 1 || port > 65535 || ip.some((v) => v > 255)) return 28;
    const { r: s } = sys(41, [2, 1 | 0x80000, 0]);
    if (s < 0) return errno(s);
    const a = new Uint8Array(16);
    a[0] = 2;
    a[2] = port >> 8;
    a[3] = port & 255;
    a.set(ip, 4);
    const { r } = sys(42, [s, BASE, 16], a);
    if (r < 0) {
      sys(3, [s]);
      return errno(r);
    }
    const nfd = newFd();
    fds.set(nfd, s);
    tcp.set(nfd, m[3] ? +m[3] : -1);
    dv().setUint32(fdp, nfd, true);
    return 0;
  };
  let inst, mem;
  const dv = () => new DataView(mem.buffer);
  const u8 = () => new Uint8Array(mem.buffer);
  const L = (fd) => fds.get(fd);
  const P = (fd) => (preL.has(fd) ? preL.get(fd) : fds.get(fd)); // SH-SIG: the Linux fd for a path call on fd
  const isDir0 = (fd) => pre.has(fd) && fds.get(fd) === preL.get(fd); // a preopen number still holding its folder
  const str = (p, n) => dec.decode(u8().slice(p, p + n));
  // a-Shell's wasi-libc (no preopen of the folder) calls path_open & co with dirfd = AT_FDCWD (-2 in wasi-libc, -100
  // in musl headers): the process's own folder, as Linux openat
  const at = (fd, p) => (fd === -2 || fd === -100 ? -100 : fd === vroot ? (pick(p) ? rootFd : cwdFd) : P(fd)); // the Linux fd for a path on fd
  const pathCall = (nr, fd, p, n, extra = [], outLen = 0) => {
    let s = str(p, n);
    const lfd = at(fd, s);
    if (lfd == null) return { r: -9 };
    if ((fd === -2 || fd === -100) && cwdChanged && s[0] !== '/') s = shellCwd + '/' + s; // after ashell_chdir
    return sys(nr, [lfd, BASE, ...extra], cstr(s), outLen);
  };
  // rename across disks, as mv does: copy a regular file (read/write in SIZE pieces through the host channel), keep its mode,
  // then remove the source; a folder or another kind of file keeps EXDEV (the program then copies itself or reports it)
  const moveAcross = (a, s1, b, s2) => {
    const st = sys(262, [a, BASE, BASE + 4096, 0x100], s1, 4096 + 144); // newfstatat, no follow
    if (st.r < 0) return errno(st.r);
    const mode = new DataView(st.out.buffer, st.out.byteOffset + 4096).getUint32(24, true);
    if ((mode & 0o170000) !== 0o100000) return errno(-18);
    const src = sys(257, [a, BASE, 0x80000, 0], s1).r;
    if (src < 0) return errno(src);
    const dst = sys(257, [b, BASE, 1 | 0x40 | 0x200 | 0x80000, mode & 0o7777], s2).r; // O_WRONLY|O_CREAT|O_TRUNC|O_CLOEXEC
    if (dst < 0) {
      sys(3, [src]);
      return errno(dst);
    }
    let r;
    for (;;) {
      const g = sys(0, [src, BASE, SIZE], null, SIZE);
      r = g.r;
      if (r <= 0) break;
      const w = sys(1, [dst, BASE, r], g.out.subarray(0, r));
      if (w.r !== r) {
        r = w.r < 0 ? w.r : -5;
        break;
      }
    }
    sys(3, [src]);
    const c = sys(3, [dst]).r;
    if (r < 0 || c < 0) {
      sys(263, [b, BASE, 0], s2);
      return errno(r < 0 ? r : c);
    } // a half copy is removed, the source stays
    sys(263, [a, BASE, 0], s1);
    return 0;
  };
  const filestat = (b, ptr) => {
    const s = new DataView(b.buffer, b.byteOffset),
      d = dv();
    const ns = (o) => BigInt(s.getUint32(o, true)) * 1000000000n + BigInt(s.getUint32(o + 8, true));
    d.setBigUint64(ptr, s.getBigUint64(0, true), true);
    d.setBigUint64(ptr + 8, s.getBigUint64(8, true), true);
    d.setUint8(ptr + 16, ftype(s.getUint32(24, true)));
    for (let k = 17; k < 24; k++) d.setUint8(ptr + k, 0);
    d.setBigUint64(ptr + 24, s.getBigUint64(16, true), true);
    d.setBigUint64(ptr + 32, s.getBigUint64(48, true), true);
    d.setBigUint64(ptr + 40, ns(72), true);
    d.setBigUint64(ptr + 48, ns(88), true);
    d.setBigUint64(ptr + 56, ns(104), true);
  };
  // STAT-MANY-FIX: normalized path without "." and empty parts; null when it has ".." or starts with "/" (not cached)
  const normP = (q) => {
    if (!q || q[0] === '/') return null;
    const o = [];
    for (const c of q.split('/')) {
      if (c === '' || c === '.') continue;
      if (c === '..') return null;
      o.push(c);
    }
    return o.join('/');
  };
  const unl = new Map(); // linux fd -> Map(folder path -> stats asked without a listing)
  const hiddenList = (lfd, dp) => {
    // list a folder the program did not list (open, getdents, close: 3+ calls once)
    const o = sys(257, [lfd, BASE, 0x10000 | 0x80000, 0], cstr(dp || '.')).r;
    if (o < 0) return null;
    const names = [],
      idx = new Map();
    let bad = false;
    for (;;) {
      const { r, out } = sys(217, [o, BASE, 65536], null, 65536);
      if (r <= 0) {
        bad = r < 0;
        break;
      }
      const s = new DataView(out.buffer, out.byteOffset);
      for (let q = 0; q < r; ) {
        const rl = s.getUint16(q + 16, true);
        let e = q + 19;
        while (e < q + rl && out[e]) e++;
        const nm = dec.decode(out.subarray(q + 19, e));
        q += rl;
        if (nm === '.' || nm === '..' || nm.includes('\ufffd')) continue;
        idx.set(nm, names.length);
        names.push(nm);
      }
      if (names.length > 20000) {
        bad = true;
        break;
      }
    }
    sys(3, [o]);
    if (bad) return null;
    let m = listed.get(lfd);
    if (!m) {
      if (listed.size > 64) listed.delete(listed.keys().next().value);
      listed.set(lfd, (m = new Map()));
    }
    if (m.size > 64) m.delete(m.keys().next().value);
    const L = { names, idx, bs: 32 };
    m.set(dp, L);
    return L;
  };
  /** The cached lstat (144 bytes) of path q on linux fd lfd, fetching a batch of the entries of its folder when the program listed that
   *  folder; null = ask the guest the normal way. fl: 0x100 = the program does not follow a last link. */
  const statCached = (lfd, q, fl) => {
    const k = normP(q);
    if (!k) return null;
    const i = k.lastIndexOf('/'),
      dp = i < 0 ? '' : k.slice(0, i),
      nm = k.slice(i + 1);
    let L = listed.get(lfd)?.get(dp);
    if (!L) {
      // not listed by the program (an index refresh stats in path order before any folder is read): the 3rd stat in a folder lists it here
      if (!scNr) return null;
      let u = unl.get(lfd);
      if (!u) {
        if (unl.size > 64) unl.clear();
        unl.set(lfd, (u = new Map()));
      }
      const c = (u.get(dp) || 0) + 1;
      u.set(dp, c);
      if (c !== 3) return null;
      L = hiddenList(lfd, dp);
      if (!L) return null;
    }
    const i0 = L.idx.get(nm);
    if (i0 === undefined) return null;
    let m = scs.get(lfd),
      e = m && m.get(k),
      now = performance.now();
    if (!e || now - e.t > SC_TTL) {
      if (!scNr) return null;
      const parts = [],
        keys = [];
      let len = 0;
      for (
        let c = 0, j = i0;
        c < L.names.length && keys.length < L.bs && len < 32768;
        c++, j = (j + 1) % L.names.length
      ) {
        const pk = dp ? dp + '/' + L.names[j] : L.names[j],
          o = m && m.get(pk);
        if (c && o && now - o.t <= SC_TTL) continue;
        const b = cstr(pk);
        parts.push(b);
        keys.push(pk);
        len += b.length;
      }
      const off = (len + 7) & ~7,
        d = new Uint8Array(len);
      let at = 0;
      for (const b of parts) {
        d.set(b, at);
        at += b.length;
      }
      const { r, out } = sys(1000, [lfd, BASE + off, keys.length, 0x100], d, off + 152 * keys.length);
      if (r !== keys.length || !out) {
        if (r === -38) scNr = false;
        return null;
      }
      L.bs = Math.min(SC_MAX, L.bs * 2);
      if (!m) scs.set(lfd, (m = new Map()));
      if (m.size > 2 * SC_MAX) for (const [pk, o] of m) if (now - o.t > SC_TTL) m.delete(pk);
      const t = performance.now(),
        v = new DataView(out.buffer, out.byteOffset);
      for (let q2 = 0; q2 < keys.length; q2++) {
        const o = off + 152 * q2;
        if (v.getInt32(o, true) !== 0) continue;
        m.set(keys[q2], {
          t,
          st: out.slice(o + 8, o + 152),
          ln: (v.getUint32(o + 8 + 24, true) & 0o170000) === 0o120000,
        });
      }
      e = m.get(k);
    }
    return e && !(e.ln && !fl) ? e.st : null; // fl 0: the program follows a last link: ask for real
  };
  const strings = (list, ptrs, buf) => {
    const d = dv();
    let o = buf;
    list.forEach((s, i) => {
      const b = cstr(s);
      d.setUint32(ptrs + 4 * i, o, true);
      u8().set(b, o);
      o += b.length;
    });
    return 0;
  };
  const sizes = (list, a, b) => {
    dv().setUint32(a, list.length, true);
    dv().setUint32(
      b,
      list.reduce((t, s) => t + enc.encode(s).length + 1, 0),
      true,
    );
    return 0;
  };
  const iovs = (p, n) => {
    const d = dv(),
      v = [];
    for (let i = 0; i < n; i++) v.push([d.getUint32(p + 8 * i, true), d.getUint32(p + 8 * i + 4, true)]);
    return v;
  };
  const write = (fd, iov, n, off) => {
    if (ctls.has(fd)) {
      let t = 0;
      for (const [p, l] of iovs(iov, n)) {
        ctlWrite(ctls.get(fd), u8().slice(p, p + l));
        t += l;
      }
      return [0, t];
    }
    const lfd = L(fd);
    if (lfd == null) return [8, 0];
    if (scs.size && kind(lfd).reg) scClear(); // a stat of that file must see this write
    const v = iovs(iov, n),
      tot = v.reduce((t, [, l]) => t + l, 0);
    // DEVNULL-FAST (owner iPhone 10/12: awk > /dev/null 3.26 s, 300k lines): writes to /dev/null end here, no Linux round trip per 1 KB
    if (off == null && !tcp.has(fd) && kind(lfd).nul) return [0, tot];
    const gk = off == null && tot && tot < WCAP && !tcp.has(fd) && !dirs.has(fd) ? kind(lfd) : null,
      cap = gk && gk.pipe ? PCAP : WCAP;
    if (gk && (gk.reg || gk.pipe) && tot < cap) {
      // a small write to a file or pipe: gather (PCAP 0: no pipe gather)
      if (gk.reg) {
        raDrop(lfd);
        noRA.add(lfd);
      }
      if (wlen && (wl !== lfd || wlen + tot > cap)) flushW();
      let e = takeErr();
      if (e) return [errno(e), 0];
      if (!wbuf) wbuf = new Uint8Array(WCAP);
      if (!wlen) {
        wl = lfd;
        wkey = gk.key;
        wt = gk.pipe ? performance.now() : 0;
      }
      for (const [p, l] of v) {
        wbuf.set(u8().subarray(p, p + l), wlen);
        wlen += l;
      }
      if (wlen >= cap || (gk.pipe && performance.now() - wt > PAGE_MS)) {
        flushW();
        e = takeErr();
        if (e) return [errno(e), 0];
      }
      return [0, tot];
    }
    {
      const e = takeErr();
      if (e) return [errno(e), 0];
    }
    let total = 0;
    const all = new Uint8Array(tot);
    {
      let o = 0;
      for (const [p, l] of v) {
        all.set(u8().subarray(p, p + l), o);
        o += l;
      }
    }
    while (total < all.length) {
      const c = all.subarray(total, total + Math.min(SIZE, all.length - total));
      const { r } = tcp.has(fd)
        ? sys(44, [lfd, BASE, c.length, 0x4000, 0, 0], c)
        : off == null
          ? sys(1, [lfd, BASE, c.length], c)
          : sys(18, [lfd, BASE, c.length, off + total], c);
      if (r < 0) {
        if (total) break;
        return [errno(r), 0];
      }
      if (r === 0) break;
      total += r;
    }
    return [0, total];
  };
  const read = (fd, iov, n, off) => {
    if (ctls.has(fd)) {
      const c = ctls.get(fd);
      let t = 0;
      for (const [p, l] of iovs(iov, n)) {
        const k = Math.min(l, c.out.length);
        u8().set(c.out.subarray(0, k), p);
        c.out = c.out.slice(k);
        t += k;
        if (k < l) break;
      }
      return [0, t];
    }
    const lfd = L(fd);
    if (lfd == null) return [8, 0];
    let total = 0;
    const tmo = tcp.has(fd) ? tcp.get(fd) : -1;
    for (const [p, l] of iovs(iov, n)) {
      let got = 0;
      while (got < l) {
        const want = Math.min(SIZE, l - got);
        if (tmo >= 0) {
          // a /dev/tcp socket with an idle timeout: poll(POLLIN) first
          const pf = new Uint8Array(8),
            pv = new DataView(pf.buffer);
          pv.setInt32(0, lfd, true);
          pv.setInt16(4, 1, true);
          const { r: pr } = sys(7, [BASE, 1, tmo], pf);
          if (pr === 0) return total ? [0, total] : [73, 0];
        }
        const { r, out } =
          off == null
            ? tmo < 0
              ? readSeq(lfd, want)
              : sys(0, [lfd, BASE, want], null, want)
            : sys(17, [lfd, BASE, want, off + total], null, want);
        if (r < 0) return total ? [0, total] : [errno(r), 0];
        if (r === 0) return [0, total];
        u8().set(out.subarray(0, r), p + got);
        got += r;
        total += r;
        if (r < want) return [0, total]; // a short read (terminal line, pipe): give what came
      }
    }
    return [0, total];
  };
  // BRIDGE-IO: WASI-level counters of fd_read/fd_write (calls, bytes, ms) when the host asks (prof.io); one test when off
  const iot = (k, np, f) => {
    if (!(prof && prof.io)) return f();
    const t = performance.now(),
      e = f();
    prof.io(k, e ? 0 : dv().getUint32(np, true), performance.now() - t);
    return e;
  };
  const done = ([err, n], np) => {
    if (!err) dv().setUint32(np, n, true);
    return err;
  };
  // the process ends: exit_group in the stub (its parent gets `code`)
  const exit = (code) => {
    prof && prof('exit');
    try {
      flushW();
      if (werr === -32) werr = 0;
      if (werr) {
        werr = 0;
        if (!code) code = 1;
        const m = enc.encode(`${args[0] || 'wasm'}: write error\n`);
        sys(1, [2, BASE, m.length], m);
      }
    } catch {}
    try {
      sys(231, [code]);
    } catch {}
    throw new Exit(code);
  };
  const w = {
    args_get: (a, b) => strings(args, a, b),
    args_sizes_get: (a, b) => sizes(args, a, b),
    environ_get: (a, b) => {
      // the "PWD=..." string, in the program's memory now, becomes its cwd
      strings(envs, a, b);
      if (slot && dv().getUint32(slot.ptr, true) === slot.lit) dv().setUint32(slot.ptr, b + slot.at, true);
      return 0;
    },
    environ_sizes_get: (a, b) => sizes(envs, a, b),
    clock_res_get: (id, p) => {
      dv().setBigUint64(p, 1000n, true);
      return 0;
    },
    clock_time_get: (id, prec, p) => {
      dv().setBigUint64(
        p,
        id === 0 ? BigInt(Date.now()) * 1000000n : BigInt(Math.round(performance.now() * 1e6)),
        true,
      );
      return 0;
    },
    random_get: (p, n) => {
      const b = new Uint8Array(n);
      for (let o = 0; o < n; o += 65536) crypto.getRandomValues(b.subarray(o, Math.min(n, o + 65536)));
      u8().set(b, p);
      return 0;
    },
    sched_yield: () => 0,
    proc_exit: (code) => exit(code),
    proc_raise: () => 52,
    fd_write: (fd, iov, n, np) => iot(1, np, () => done(write(fd, iov, n), np)),
    fd_pwrite: (fd, iov, n, off, np) => iot(1, np, () => done(write(fd, iov, n, Number(off)), np)),
    fd_read: (fd, iov, n, np) => iot(0, np, () => done(read(fd, iov, n), np)),
    fd_pread: (fd, iov, n, off, np) => iot(0, np, () => done(read(fd, iov, n, Number(off)), np)),
    fd_close: (fd) => {
      if (ctls.delete(fd)) return 0;
      const lfd = L(fd);
      if (lfd == null) return 8;
      if (pre.has(fd)) {
        // SH-SIG: the shell's file on a preopen's number goes; the folder never closes
        if (lfd === preL.get(fd)) return 8;
        let c = 0;
        for (const x of fds.values()) if (x === lfd) c++;
        fds.set(fd, preL.get(fd));
        tcp.delete(fd);
        if (c === 1) {
          kinds.delete(lfd);
          RA.delete(lfd);
          openFl.delete(lfd);
          scs.delete(lfd);
          roL.delete(lfd);
          sys(3, [lfd]);
        }
        return 0;
      }
      if (lazyOn && fd > 2 && roL.has(lfd) && !noRA.has(lfd) && !pre.has(fd)) {
        // CLOSE-LAZY
        let c = 0;
        for (const x of fds.values()) if (x === lfd) c++;
        if (c === 1) {
          roL.delete(lfd);
          RA.delete(lfd);
          kinds.delete(lfd);
          openFl.delete(lfd);
          scs.delete(lfd);
          listed.delete(lfd);
          fds.delete(fd);
          dirs.delete(fd);
          opened.delete(fd);
          tcp.delete(fd);
          adopt.delete(fd);
          lazy.push(lfd);
          if (lazy.length >= LAZY_MAX) flushLazy();
          return 0;
        }
      }
      if (lazyOn && (fd === 1 || fd === 2) && lfd === fd) {
        // CLOSE-LAZY: gnulib's close_stdout at exit (pending write errors still answered)
        let c = 0;
        for (const x of fds.values()) if (x === lfd) c++;
        if (c === 1) {
          if (wlen) flushW();
          const e = takeErr();
          if (e) return errno(e);
          kinds.delete(lfd);
          RA.delete(lfd);
          openFl.delete(lfd);
          scs.delete(lfd);
          fds.delete(fd);
          tcp.delete(fd);
          dirs.delete(fd);
          opened.delete(fd);
          adopt.delete(fd);
          lazy.push(lfd);
          if (lazy.length >= LAZY_MAX) flushLazy();
          return 0;
        }
      }
      const { r } = sys(3, [lfd]);
      fds.delete(fd);
      dirs.delete(fd);
      opened.delete(fd);
      tcp.delete(fd);
      adopt.delete(fd);
      const e = takeErr();
      return r < 0 ? errno(r) : e ? errno(e) : 0;
    },
    fd_seek: (fd, off, wh, p) => {
      seekFd = fd;
      const lfd = L(fd);
      if (lfd == null) return 8;
      const { r } = sys(8, [lfd, Number(off), wh]);
      if (r < 0) return errno(r);
      dv().setBigUint64(p, BigInt(r), true);
      return 0;
    },
    fd_tell: (fd, p) => w.fd_seek(fd, 0n, 1, p),
    fd_sync: () => {
      flushW();
      const e = takeErr();
      return e ? errno(e) : 0;
    },
    fd_datasync: () => w.fd_sync(),
    fd_advise: () => 0,
    fd_allocate: () => 0,
    fd_fdstat_get: (fd, p) => {
      if (ctls.has(fd)) {
        const d = dv();
        d.setUint8(p, 2);
        d.setUint8(p + 1, 0);
        d.setUint16(p + 2, 0, true);
        d.setUint32(p + 4, 0, true);
        d.setBigUint64(p + 8, 0x1fffffffn & ~0x24n, true);
        d.setBigUint64(p + 16, 0n, true);
        return 0;
      }
      const lfd = L(fd);
      if (lfd == null) return 8;
      // FILE-RT: type, flags and "is a terminal" are kept with kind() (dropped on close, dup2, F_SETFL like it): stdio asks per FILE,
      // awk asked 2x fstat + 2x fcntl per file it wrote (9 Linux round trips per file, now 5)
      const k = kind(lfd);
      if (k.err || k.mode == null) {
        kinds.delete(lfd);
        return errno(k.err || -9);
      }
      if (k.fl == null && openFl.has(lfd)) k.fl = openFl.get(lfd);
      const fl =
          lfd < 3 ? (k.pfl != null ? k.pfl : sys(72, [lfd, 3]).r) : k.fl != null ? k.fl : (k.fl = sys(72, [lfd, 3]).r),
        d = dv(); // 0-2 are shared: asked each time
      d.setUint8(p, ftype(k.mode));
      d.setUint8(p + 1, 0); // FDSTAT-FIX: this line sat inside the comment above since #500 (no file type: isatty() false, no Python prompt)
      k.pfl = null; // HELLO-PREFETCH: the prefetched F_GETFL answers once; 0-2 are shared, later asks go to Linux
      d.setUint16(p + 2, (fl > 0 && fl & 0x400 ? 1 : 0) | (fl > 0 && fl & 0x800 ? 4 : 0), true);
      d.setUint32(p + 4, 0, true);
      // a terminal (TCGETS works) has no seek/tell rights: that is how wasi-libc's isatty() tells (Python's prompt)
      if (k.tty == null) k.tty = d.getUint8(p) === 2 && sys(16, [lfd, 0x5401, BASE], null, 64).r === 0;
      d.setBigUint64(p + 8, k.tty ? 0x1fffffffn & ~0x24n : 0x1fffffffn, true);
      d.setBigUint64(p + 16, 0x1fffffffn, true);
      return 0;
    },
    fd_fdstat_set_flags: (fd, f) => {
      const lfd = L(fd);
      if (lfd == null) return 8;
      sys(72, [lfd, 4, (f & 1 ? 0x400 : 0) | (f & 4 ? 0x800 : 0)]);
      return 0;
    },
    fd_fdstat_set_rights: () => 0,
    fd_filestat_get: (fd, p) => {
      const lfd = L(fd);
      if (lfd == null) return 8;
      {
        const k = kinds.get(lfd);
        if (k && k.st && performance.now() - k.stT < SC_TTL) {
          filestat(k.st, p);
          return 0;
        }
      } // OPEN-READ
      const { r, out } = sys(5, [lfd, BASE], null, 144);
      if (r < 0) return errno(r);
      filestat(out, p);
      return 0;
    },
    fd_filestat_set_size: (fd, n) => {
      const lfd = L(fd);
      if (lfd == null) return 8;
      const { r } = sys(77, [lfd, Number(n)]);
      return r < 0 ? errno(r) : 0;
    },
    fd_filestat_set_times: () => 0,
    fd_prestat_get: (fd, p) => {
      if (!pre.has(fd)) return 8;
      dv().setUint32(p, 0, true);
      dv().setUint32(p + 4, enc.encode(pre.get(fd)).length, true);
      return 0;
    },
    fd_prestat_dir_name: (fd, p, n) => {
      if (!pre.has(fd)) return 8;
      u8().set(enc.encode(pre.get(fd)).subarray(0, n), p);
      return 0;
    },
    fd_renumber: (a, b) => {
      const la = L(a),
        lb = L(b);
      if (la == null || lb == null) return 8;
      const { r } = sys(33, [la, lb]);
      if (r < 0) return errno(r);
      sys(3, [la]);
      fds.delete(a);
      opened.delete(a);
      opened.delete(b);
      if (tcp.has(a)) tcp.set(b, tcp.get(a));
      else tcp.delete(b);
      tcp.delete(a);
      return 0;
    },
    fd_readdir: (fd, buf, len, cookie, np) => {
      const lfd = L(fd);
      if (lfd == null) return 8;
      let list = dirs.get(fd);
      if (!list || cookie === 0n) {
        list = [];
        sys(8, [lfd, 0, 0]);
        for (;;) {
          const { r, out } = sys(217, [lfd, BASE, 65536], null, 65536);
          if (r < 0) return errno(r);
          if (r === 0) break;
          const s = new DataView(out.buffer);
          for (let o = 0; o < r; ) {
            const rl = s.getUint16(o + 16, true),
              ty = s.getUint8(o + 18);
            let e = o + 19;
            while (e < o + rl && out[e]) e++;
            list.push({ ino: s.getBigUint64(o, true), type: dtype[ty] ?? 0, name: out.slice(o + 19, e) });
            o += rl;
          }
        }
        dirs.set(fd, list);
        const od = scOn && vroot < 0 && opened.get(fd);
        if (od && list.length && list.length <= 200000) {
          // let the next path_filestat_get of these names fetch their stats in batches
          const names = [],
            idx = new Map();
          for (const e of list) {
            const nm = dec.decode(e.name);
            if (nm === '.' || nm === '..' || nm.includes('\ufffd')) continue;
            idx.set(nm, names.length);
            names.push(nm);
          }
          const reg = (k, dp) => {
            let m = listed.get(k);
            if (!m) {
              if (listed.size > 64) listed.delete(listed.keys().next().value);
              listed.set(k, (m = new Map()));
            }
            if (m.size > 64) m.delete(m.keys().next().value);
            m.set(dp, { names, idx, bs: 32 });
          };
          reg(od[0], od[1]);
          reg(lfd, ''); // by the folder's path from where it was opened, and by its own fd (a path relative to it)
        }
      }
      let used = 0;
      for (let i = Number(cookie); i < list.length && used < len; i++) {
        const e = list[i],
          h = new Uint8Array(24 + e.name.length),
          hv = new DataView(h.buffer);
        hv.setBigUint64(0, BigInt(i + 1), true);
        hv.setBigUint64(8, e.ino, true);
        hv.setUint32(16, e.name.length, true);
        hv.setUint8(20, e.type);
        h.set(e.name, 24);
        const c = h.subarray(0, Math.min(h.length, len - used));
        u8().set(c, buf + used);
        used += c.length;
      }
      dv().setUint32(np, used, true);
      return 0;
    },
    path_open: (fd, lookup, p, n, oflags, rb, ri, fdflags, fdp) => {
      const m =
        pre.has(fd) &&
        n < 64 &&
        /^\/?dev\/tcp\/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|localhost)\/(\d{1,5})(?:\?t=(\d{1,9}))?$/.exec(str(p, n));
      if (m) return tcpOpen(m, fdp);
      const fm = pre.has(fd) && n < 32 && /^\/?dev\/inksoc\/fd\/(\d{1,9})$/.exec(str(p, n));
      if (fm) {
        const k = +fm[1];
        if (!adopt.delete(k)) return 8;
        dv().setUint32(fdp, k, true);
        return 0;
      }
      if (pre.has(fd) && n < 16 && /^\/?dev\/inksoc$/.test(str(p, n))) {
        const nfd = ctlNext++;
        ctls.set(nfd, { inb: '', out: new Uint8Array(0), dec: new TextDecoder() });
        dv().setUint32(fdp, nfd, true);
        return 0;
      }
      const rd = (rb & 2n) !== 0n,
        wr = (rb & 0x40n) !== 0n || (fdflags & 1) !== 0;
      let fl = oflags & 2 ? 0x10000 : wr ? (rd ? 2 : 1) : 0;
      if (oflags & 1) fl |= 0x40;
      if (oflags & 4) fl |= 0x80;
      if (oflags & 8) fl |= 0x200;
      if (fdflags & 1) fl |= 0x400;
      if (fdflags & 4) fl |= 0x800;
      if (!(lookup & 1)) fl |= 0x20000;
      fl |= 0x80000; // O_CLOEXEC: the module's files are not for programs the stub would start
      let r,
        orOut = null;
      if (orOn && !wr && !(oflags & 0xf)) {
        // OPEN-READ
        const q = pathCall(1003, fd, p, n, [fl, 0o666, BASE + 4096, OR_CAP], 4096 + 160 + OR_CAP);
        if (q.r === -38) orOn = false;
        else {
          r = q.r;
          if (r >= 0) orOut = q.out;
        }
      }
      if (r === undefined) r = pathCall(257, fd, p, n, [fl, 0o666]).r;
      const r0 = r;
      if (r === -21 && !(oflags & 2)) r = pathCall(257, fd, p, n, [0x10000 | 0x80000, 0]).r; // a folder opened to read it
      if (r < 0) return errno(r);
      const nfd = newFd();
      fds.set(nfd, r);
      dv().setUint32(fdp, nfd, true);
      const roCand = lazyOn && !wr && !(oflags & 0xd);
      if (roCand && (oflags & 2 || r0 === -21)) roL.add(r); // a folder
      if (orOut) {
        const v = new DataView(orOut.buffer, orOut.byteOffset + 4096),
          sr = Number(v.getBigInt64(0, true));
        if (sr === 0) {
          const st = orOut.slice(4096 + 8, 4096 + 152),
            nn = Number(v.getBigInt64(152, true)),
            k = kindOf(r, 0, st, fl),
            now = performance.now();
          k.fl = fl & 0xc00;
          k.st = st;
          k.stT = now;
          kinds.set(r, k);
          if (roCand && k.reg) roL.add(r); // a regular file
          if (nn >= 0 && k.reg)
            RA.set(r, {
              key: k.key,
              n: 2,
              buf: nn ? orOut.slice(4096 + 160, 4096 + 160 + nn) : null,
              pos: 0,
              eofT: nn < OR_CAP ? now : 0,
            });
        }
      }
      {
        const k = kinds.get(r);
        if (!k) openFl.set(r, fl & 0xc00);
      } // FILE-RT: its O_APPEND/O_NONBLOCK, for fd_fdstat_get without fcntl
      if (scOn && vroot < 0 && (oflags & 2 || r0 === -21)) {
        const pl = P(fd),
          pn = normP(str(p, n));
        if (pl != null && pl >= 0 && pn != null) opened.set(nfd, [pl, pn]);
      }
      return 0;
    },
    path_filestat_get: (fd, lookup, p, n, sp) => {
      if (scOn && vroot < 0 && !cwdChanged) {
        // STAT-MANY-FIX
        const q = str(p, n),
          lfd = P(fd),
          fl = lookup & 1 ? 0 : 0x100;
        if (lfd != null && lfd >= 0) {
          const st = statCached(lfd, q, fl);
          if (st) {
            filestat(st, sp);
            return 0;
          }
        }
      }
      const { r, out } = pathCall(262, fd, p, n, [BASE + 4096, lookup & 1 ? 0 : 0x100], 4096 + 144);
      if (r < 0) return errno(r);
      filestat(out.subarray(4096), sp);
      return 0;
    },
    path_filestat_set_times: () => 0,
    path_create_directory: (fd, p, n) => {
      const { r } = pathCall(258, fd, p, n, [0o777]);
      return r < 0 ? errno(r) : 0;
    },
    path_unlink_file: (fd, p, n) => {
      flushLazy();
      const { r } = pathCall(263, fd, p, n, [0]);
      return r < 0 ? errno(r) : 0;
    },
    path_remove_directory: (fd, p, n) => {
      flushLazy();
      const { r } = pathCall(263, fd, p, n, [0x200]);
      return r < 0 ? errno(r) : 0;
    },
    path_rename: (fd, p, n, fd2, p2, n2) => {
      const a = at(fd, str(p, n)),
        b = at(fd2, str(p2, n2));
      if (a == null || b == null) return 8;
      const s1 = cstr(str(p, n)),
        s2 = cstr(str(p2, n2)),
        d = new Uint8Array(4096 + s2.length);
      d.set(s1);
      d.set(s2, 4096);
      const { r } = sys(264, [a, BASE, b, BASE + 4096], d);
      if (r === -18) return moveAcross(a, s1, b, s2); // EXDEV: /tmp and ~ are different disks (AS3a: sd -i writes its temp file in TMPDIR)
      return r < 0 ? errno(r) : 0;
    },
    path_readlink: (fd, p, n, buf, len, np) => {
      const { r, out } = pathCall(267, fd, p, n, [BASE + 4096, len], 4096 + len);
      if (r < 0) return errno(r);
      u8().set(out.subarray(4096, 4096 + r), buf);
      dv().setUint32(np, r, true);
      return 0;
    },
    path_symlink: (p, n, fd, p2, n2) => {
      const b = at(fd, str(p2, n2));
      if (b == null) return 8;
      const s1 = cstr(str(p, n)),
        s2 = cstr(str(p2, n2)),
        d = new Uint8Array(4096 + s2.length);
      d.set(s1);
      d.set(s2, 4096);
      const { r } = sys(266, [BASE, b, BASE + 4096], d);
      return r < 0 ? errno(r) : 0;
    },
    path_link: (fd, fl, p, n, fd2, p2, n2) => {
      // hard link (cp -l, ln without -s): linkat
      const a = at(fd, str(p, n)),
        b = at(fd2, str(p2, n2));
      if (a == null || b == null) return 8;
      const s1 = cstr(str(p, n)),
        s2 = cstr(str(p2, n2)),
        d = new Uint8Array(4096 + s2.length);
      d.set(s1);
      d.set(s2, 4096);
      const { r } = sys(265, [a, BASE, b, BASE + 4096, fl & 1 ? 0x400 : 0], d);
      return r < 0 ? errno(r) : 0;
    },
    poll_oneoff: (inp, outp, n, np) => {
      const d = dv();
      let wait = -1;
      const fdsub = [];
      for (let i = 0; i < n; i++) {
        const s = inp + 48 * i,
          o = outp + 32 * i,
          tag = d.getUint8(s + 8);
        d.setBigUint64(o, d.getBigUint64(s, true), true);
        d.setUint16(o + 8, 0, true);
        d.setUint8(o + 10, tag);
        if (tag === 0) {
          let t = Number(d.getBigUint64(s + 24, true));
          if (d.getUint16(s + 40, true) & 1) t = Math.max(0, t - Date.now() * 1e6);
          wait = wait < 0 ? t : Math.min(wait, t);
        } else {
          const lfd = L(d.getUint32(s + 16, true));
          if (lfd != null) fdsub.push({ i, tag, lfd });
        }
      }
      if (fdsub.length) {
        // fd_read / fd_write subscriptions (Vim waiting for a key): Linux poll(), with the clock subscription as timeout
        const pf = new Uint8Array(8 * fdsub.length),
          pv = new DataView(pf.buffer);
        fdsub.forEach((f, k) => {
          pv.setInt32(8 * k, f.lfd, true);
          pv.setInt16(8 * k + 4, f.tag === 1 ? 1 : 4, true);
        });
        const ms = wait < 0 ? 0x7fffffff : Math.min(0x7fffffff, Math.ceil(wait / 1e6));
        const { r, out } = sys(7, [BASE, fdsub.length, ms], pf, pf.length);
        if (r >= 0 && out) {
          const ov = new DataView(out.buffer, out.byteOffset, out.byteLength);
          let m = 0;
          const put = (i) => {
            const s = inp + 48 * i,
              o = outp + 32 * m++;
            d.setBigUint64(o, d.getBigUint64(s, true), true);
            d.setUint16(o + 8, 0, true);
            d.setUint8(o + 10, d.getUint8(s + 8));
            d.setBigUint64(o + 16, 0n, true);
            d.setUint16(o + 24, 0, true);
          };
          fdsub.forEach((f, k) => {
            if (ov.getInt16(8 * k + 6, true)) put(f.i);
          });
          if (!m)
            for (let i = 0; i < n; i++)
              if (d.getUint8(inp + 48 * i + 8) === 0) {
                put(i);
                break;
              }
          d.setUint32(np, m, true);
          return 0;
        }
      }
      if (wait > 0) {
        const ts = new Uint8Array(16),
          tv = new DataView(ts.buffer);
        tv.setBigUint64(0, BigInt(Math.floor(wait / 1e9)), true);
        tv.setBigUint64(8, BigInt(wait % 1e9), true);
        sys(35, [BASE, 0], ts);
      }
      d.setUint32(np, n, true);
      return 0;
    },
    // a-Shell's wasi-libc (holzschu/wasi-libc, programs of github.com/holzschu/a-Shell-commands) replaces getcwd/chdir/fchdir/system
    // with imports in the wasi_snapshot_preview1 module itself (item AS1; shared by the catalog's a-Shell programs):
    //   ashell_getcwd(buf, len, &used): the shell's folder; ashell_chdir(path, len): checked, then only what getcwd answers
    //   (relative paths of fd calls still follow the folder the program started in); ashell_fchdir: not supported;
    //   ashell_system(cmd, len): /bin/sh -c cmd through the host channel (spawnCall), waits; 0 = it ran (a-Shell gives no status)
    ashell_getcwd: (buf, len, usedp) => {
      const b = enc.encode(shellCwd);
      if (b.length + 1 > len) return 68;
      u8().set(b, buf);
      dv().setUint32(usedp, b.length, true);
      return 0;
    },
    ashell_chdir: (p, n) => {
      const t = dec.decode(u8().slice(p, p + n)),
        parts = [];
      for (const s of ((t[0] === '/' ? '' : shellCwd + '/') + t).split('/')) {
        if (!s || s === '.') continue;
        if (s === '..') parts.pop();
        else parts.push(s);
      }
      const abs = '/' + parts.join('/'),
        fd = opendir(abs);
      if (fd < 0) return errno(fd);
      sys(3, [fd]);
      shellCwd = abs;
      cwdChanged = true;
      return 0;
    },
    ashell_fchdir: () => 52,
    ashell_system: (p, n) => {
      const a = spawnCall({ argv: ['/bin/sh', '-c', dec.decode(u8().slice(p, p + n))], cwd: shellCwd });
      if (a.error) return a.error;
      for (;;) {
        const { r } = sys(61, [a.pid, BASE, 0, 0], null, 4);
        if (r !== -4) break;
      } // EINTR: again
      return 0;
    },
    sock_accept: () => 52,
    sock_recv: () => 52,
    sock_send: () => 52,
    sock_shutdown: () => 52,
  };
  let code = 0;
  try {
    const msrc = prof ? (module ? 'msg' : key && mods.get(key) ? 'cache' : 'compile') : '';
    let mod = module || (key && mods.get(key));
    if (!mod) {
      try {
        if (globalThis.INKSHELL_NO_EXNREF) throw new WebAssembly.CompileError('test hook');
        mod = new WebAssembly.Module(bytes);
      } catch (e) {
        if (e instanceof WebAssembly.CompileError && !hasExnref()) throw new NoExnref();
        throw e;
      }
      if (key) {
        cacheModule(mods, key, mod);
        if (onModule) onModule(key, mod);
      }
    } else if (key) cacheModule(mods, key, mod);
    prof && prof('mod:' + msrc);
    const imports = { wasi_snapshot_preview1: w, wasi_unstable: w };
    imports.inksoc = {
      // terminal control for full-screen programs (less): WASI has no ioctl. TCGETS / TCSETS (36 bytes, the kernel's struct termios) and TIOCGWINSZ; 0 = ok
      tty_get: (fd, p) => {
        const lfd = L(fd);
        if (lfd == null) return 1;
        const { r, out } = sys(16, [lfd, 0x5401, BASE], null, 36);
        if (r < 0 || !out) return 1;
        u8().set(out.subarray(0, 36), p);
        return 0;
      },
      tty_set: (fd, p) => {
        const lfd = L(fd);
        if (lfd == null) return 1;
        return sys(16, [lfd, 0x5402, BASE], u8().slice(p, p + 36)).r < 0 ? 1 : 0;
      },
      tty_size: (fd, p) => {
        const lfd = L(fd);
        if (lfd == null) return 1;
        const { r, out } = sys(16, [lfd, 0x5413, BASE], null, 8);
        if (r < 0 || !out) return 1;
        u8().set(out.subarray(0, 8), p);
        return 0;
      },
    };
    for (const i of WebAssembly.Module.imports(mod)) if (!imports[i.module]) imports[i.module] = {};
    prof && prof('imports');
    // WASM-MANY: no room in the browser for this program's memory (a RangeError). Workers that just ended give theirs back a moment
    // later, so wait in the guest (nanosleep: 20, 40, 80, 160, 320 ms) and ask again; the last refusal is the program's error.
    for (let wait = 20; !inst; wait *= 2) {
      try {
        inst = new WebAssembly.Instance(mod, imports);
      } catch (e) {
        if (!(e instanceof RangeError) || wait > 320) throw e;
        const ts = new Uint8Array(16);
        new DataView(ts.buffer).setBigUint64(8, BigInt(wait) * 1000000n, true);
        sys(35, [BASE, 0], ts);
      }
    }
    prof && prof('inst');
    mem = inst.exports.memory;
    if (slot && !WebAssembly.Module.imports(mod).some((i) => i.name === 'environ_get')) {
      // no environ_get (a small C program: item 77): the folder goes in a page of its own
      try {
        const c = cstr(slot.cwd),
          at = mem.grow(1) * 65536;
        u8().set(c, at);
        if (dv().getUint32(slot.ptr, true) === slot.lit) dv().setUint32(slot.ptr, at, true);
      } catch {}
    }
    if (inst.exports._start) inst.exports._start();
    else if (inst.exports._initialize) inst.exports._initialize();
    exit(0);
  } catch (e) {
    if (e instanceof Exit) code = e.code;
    else if (e instanceof NoExnref) {
      // an older engine (Safari < 18.4, Chrome < 137): say it plainly, 126 = cannot execute
      code = 126;
      try {
        const nm = (args[0] || 'wasm').split('/').pop(),
          m = enc.encode(
            `${nm}: this program needs WebAssembly exception handling (Safari 18.4+ / Chrome 137+). Try the x86 ` +
              `version: busybox ${nm} ... or apk add --x86 ${nm}\n`,
          );
        sys(1, [2, BASE, m.length], m);
        exit(code);
      } catch {}
    } else {
      // a trap or a bad module: say why on stderr, exit 127 (134 for a trap, like an abort)
      code = e instanceof WebAssembly.RuntimeError ? 134 : 127;
      try {
        const m = enc.encode(`${args[0] || 'wasm'}: ${e.message}\n`);
        sys(1, [2, BASE, m.length], m);
        exit(code);
      } catch {}
    }
  }
  prof && prof('ran');
  return code;
}

/** Message framing between wasi-worker.js and the engine's worker: [u32 header length][JSON header][data]. */
export function pack(h, data) {
  const j = new TextEncoder().encode(JSON.stringify(h)),
    d = data || new Uint8Array(0);
  const b = new Uint8Array(4 + j.length + d.length);
  new DataView(b.buffer).setUint32(0, j.length, true);
  b.set(j, 4);
  b.set(d, 4 + j.length);
  return b;
}
export function unpack(b) {
  const n = new DataView(b.buffer, b.byteOffset).getUint32(0, true);
  return { h: JSON.parse(new TextDecoder().decode(b.subarray(4, 4 + n))), out: b.slice(4 + n) };
}
