// What: the modules a script of `js` gets with require(): fs, path, os and util.
// Never: end the program or keep it alive: options, timers and the exit are in js.js.
// The modules a script of `js` can ask for with require(): fs, path, os and util, with the calls most scripts use (item JS-JIT).
// Own code, MIT. Only js.js loads this file, in the Worker of the program.
// It must not end the program or keep it alive: options, timers and the exit are in js.js.
const enc = new TextEncoder(),
  dec = new TextDecoder();
const ERR = {
  1: 'EPERM',
  2: 'ENOENT',
  13: 'EACCES',
  17: 'EEXIST',
  20: 'ENOTDIR',
  21: 'EISDIR',
  22: 'EINVAL',
  28: 'ENOSPC',
  39: 'ENOTEMPTY',
};
const WHY = {
  ENOENT: 'no such file or directory',
  EACCES: 'permission denied',
  EEXIST: 'file already exists',
  ENOTDIR: 'not a directory',
  EISDIR: 'illegal operation on a directory',
  ENOTEMPTY: 'directory not empty',
  EPERM: 'operation not permitted',
  ENOSPC: 'no space left on device',
  EINVAL: 'invalid argument',
};

/** One array with the bytes of all parts. */
export const joinBytes = (parts) => {
  const n = parts.reduce((s, p) => s + p.length, 0),
    o = new Uint8Array(n);
  let i = 0;
  for (const p of parts) {
    o.set(p, i);
    i += p.length;
  }
  return o;
};

/** The error Node gives for a Linux call that answered r (negative). */
const fail = (r, call, path) => {
  const code = ERR[-r] || 'E' + -r;
  const e = new Error(`${code}: ${WHY[code] || 'error ' + -r}, ${call}${path !== undefined ? " '" + path + "'" : ''}`);
  e.code = code;
  e.errno = r;
  e.syscall = call;
  if (path !== undefined) e.path = path;
  return e;
};

const toBytes = (d) =>
  typeof d === 'string'
    ? enc.encode(d)
    : d instanceof Uint8Array
      ? d
      : ArrayBuffer.isView(d)
        ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
        : enc.encode(String(d));
const encodingOf = (options) => (typeof options === 'string' ? options : options && options.encoding);
const cstr = (s) => {
  const b = enc.encode(s),
    o = new Uint8Array(b.length + 1);
  o.set(b);
  return o;
};
const O = { r: 0x80000, w: 0x241 | 0x80000, a: 0x441 | 0x80000, d: 0x10000 | 0x80000 };

/** The names in the answer of getdents64. */
function namesIn(bs) {
  const dv = new DataView(bs.buffer, bs.byteOffset, bs.length),
    names = [];
  for (let o = 0; o + 19 <= bs.length; ) {
    const len = dv.getUint16(o + 16, true);
    if (!len) break;
    let e = o + 19;
    while (e < o + len && bs[e]) e++;
    const n = dec.decode(bs.subarray(o + 19, e));
    if (n !== '.' && n !== '..') names.push(n);
    o += len;
  }
  return names;
}

/** The Linux calls behind fs. `sys` makes one call, with its data at address `base` of the guest, at most `chunk` bytes. */
function fileCalls({ sys, base, chunk, rawWrite }) {
  const open = (p, fl, mode = 0o644) => {
    const fd = sys(257, [-100, base, fl, mode], cstr(String(p))).r;
    if (fd < 0) throw fail(fd, 'open', p);
    return fd;
  };
  const withFile = (p, fl, use) => {
    const fd = open(p, fl);
    try {
      return use(fd);
    } finally {
      sys(3, [fd]);
    }
  };
  // reads the whole file, or the whole folder: one call after another until nothing comes
  const readParts = (nr, fd, call, name) => {
    const parts = [];
    for (;;) {
      const g = sys(nr, [fd, base, chunk], null, chunk);
      if (g.r < 0) throw fail(g.r, call, name);
      if (g.r === 0 || !g.out) return parts;
      parts.push(g.out.subarray(0, g.r));
    }
  };
  return {
    readAll(fd, name) {
      const parts = readParts(0, fd, 'read', name);
      return parts.length === 1 ? parts[0] : joinBytes(parts);
    },
    readFile(p) {
      return withFile(p, O.r, (fd) => this.readAll(fd, p));
    },
    writeFile(p, fl, d) {
      withFile(p, fl, (fd) => {
        if (!rawWrite(fd, toBytes(d))) throw fail(-5, 'write', p);
      });
    },
    readFolder: (p) => withFile(p, O.d, (fd) => readParts(217, fd, 'scandir', p).flatMap(namesIn)),
    exists: (p) => sys(262, [-100, base, base + 4096, 0], cstr(String(p)), 4096 + 144).r === 0,
    // a call with one path and one number, which gives only 0 or an error
    onPath: (nr, p, number) => sys(nr, [-100, base, number], cstr(String(p))).r,
  };
}

/** require('fs'). put(fd, data) writes to the output of the program, in order with what console prints. */
export function fsModule(guest, put) {
  const files = fileCalls(guest);
  return {
    readFileSync(p, o) {
      const b = p === 0 || p === '/dev/stdin' ? files.readAll(0, 'stdin') : files.readFile(p);
      const e = encodingOf(o);
      return e ? dec.decode(b) : b;
    },
    writeFileSync(p, d) {
      if (p === 1 || p === 2) put(p, toBytes(d));
      else files.writeFile(p, O.w, d);
    },
    appendFileSync(p, d) {
      files.writeFile(p, O.a, d);
    },
    existsSync(p) {
      return files.exists(p);
    },
    readdirSync(p) {
      return files.readFolder(p).sort();
    },
    mkdirSync(p, o) {
      const r = files.onPath(258, p, 0o777);
      if (r < 0 && !(r === -17 && o && o.recursive)) throw fail(r, 'mkdir', p);
    },
    unlinkSync(p) {
      const r = files.onPath(263, p, 0);
      if (r < 0) throw fail(r, 'unlink', p);
    },
    rmdirSync(p) {
      const r = files.onPath(263, p, 0x200);
      if (r < 0) throw fail(r, 'rmdir', p);
    },
  };
}

// V8 starts an error's stack with "Error: message". WebKit's stack has only the calls, so the message is put before it.
const STACK_HAS_MESSAGE = String(new Error('x').stack).startsWith('Error: x');

/** The text of an error in every browser: its name, its message and the calls that led to it. */
export const errorText = (e) => {
  if (!e.stack) return String(e);
  if (STACK_HAS_MESSAGE || !(e instanceof Error)) return String(e.stack);
  return `${e}\n${e.stack}`.trimEnd();
};

// ---- a small inspect/format (not node's: JSON-like with cycles marked, strings quoted inside objects)
export const inspect = (v, depth = 2, seen = []) => {
  if (typeof v === 'string') return seen.length ? "'" + v.replace(/'/g, "\\'") + "'" : v;
  if (typeof v === 'bigint') return v + 'n';
  if (typeof v === 'function') return `[Function${v.name ? ': ' + v.name : ' (anonymous)'}]`;
  if (typeof v === 'symbol') return v.toString();
  if (v === null || typeof v !== 'object') return String(v);
  if (v instanceof Error) return errorText(v);
  if (seen.includes(v)) return '[Circular]';
  if (v instanceof Date) return v.toISOString();
  if (v instanceof RegExp) return String(v);
  if (depth < 0) return Array.isArray(v) ? '[Array]' : '[Object]';
  const s2 = seen.concat([v]),
    pre =
      v.constructor && v.constructor.name && v.constructor.name !== 'Object' && !Array.isArray(v)
        ? v.constructor.name + ' '
        : '';
  if (ArrayBuffer.isView(v) && !(v instanceof DataView))
    return `${v.constructor.name}(${v.length}) [ ${Array.from(v.slice(0, 50)).join(', ')}${v.length > 50 ? ', ...' : ''} ]`;
  if (v instanceof Map)
    return `Map(${v.size}) { ${[...v].map(([k, x]) => inspect(k, depth - 1, s2) + ' => ' + inspect(x, depth - 1, s2)).join(', ')} }`;
  if (v instanceof Set) return `Set(${v.size}) { ${[...v].map((x) => inspect(x, depth - 1, s2)).join(', ')} }`;
  const parts = Array.isArray(v)
    ? v.map((x) => inspect(x, depth - 1, s2))
    : Object.keys(v).map(
        (k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : "'" + k + "'") + ': ' + inspect(v[k], depth - 1, s2),
      );
  const body = parts.join(', '),
    [o, c] = Array.isArray(v) ? ['[', ']'] : ['{', '}'];
  if (!parts.length) return pre + o + c;
  return body.length > 72
    ? `${pre}${o}\n  ${parts
        .join(',\n  ')
        .replace(/\n/g, '\n  ')
        .replace(/\n {2}( {2})/g, '\n$1')}\n${c}`
    : `${pre}${o} ${body} ${c}`;
};
export const format = (...a) => {
  let i = 0,
    first = '';
  if (typeof a[0] === 'string' && a.length > 1 && a[0].includes('%')) {
    i = 1;
    first = a[0].replace(/%([sdifjoO%])/g, (m, c) => {
      if (c === '%') return '%';
      if (i >= a.length) return m;
      const x = a[i++];
      return c === 's'
        ? typeof x === 'string'
          ? x
          : inspect(x, 0, [0])
        : c === 'd' || c === 'i'
          ? String(c === 'i' ? parseInt(x) : Number(x))
          : c === 'f'
            ? String(parseFloat(x))
            : c === 'j'
              ? JSON.stringify(x)
              : inspect(x, 4);
    });
    return [first, ...a.slice(i).map((x) => inspect(x))].join(' ');
  }
  return a.map((x) => inspect(x)).join(' ');
};

/** require('util'). */
export const util = {
  format,
  inspect: (v, o) => inspect(v, o && typeof o.depth === 'number' ? o.depth : 2),
  promisify:
    (f) =>
    (...x) =>
      new Promise((res, rej) => f(...x, (e, v) => (e ? rej(e) : res(v)))),
};

/** require('path'). cwd() gives the folder of the program. */
export function pathModule(cwd) {
  const path = {
    sep: '/',
    normalize(p) {
      const abs = p[0] === '/',
        out = [];
      for (const s of p.split('/')) {
        if (!s || s === '.') continue;
        if (s === '..') {
          if (out.length && out[out.length - 1] !== '..') out.pop();
          else if (!abs) out.push('..');
        } else out.push(s);
      }
      return (abs ? '/' : '') + out.join('/') || (abs ? '/' : '.');
    },
    join(...p) {
      return path.normalize(p.filter(Boolean).join('/') || '.');
    },
    resolve(...p) {
      let r = '';
      for (let i = p.length - 1; i >= 0 && r[0] !== '/'; i--) if (p[i]) r = p[i] + (r ? '/' + r : '');
      if (r[0] !== '/') r = cwd() + (r ? '/' + r : '');
      const n = path.normalize(r);
      return n.length > 1 ? n.replace(/\/$/, '') : n;
    },
    basename(p, ext) {
      let b = p.replace(/\/+$/, '').split('/').pop();
      if (ext && b.endsWith(ext) && b !== ext) b = b.slice(0, -ext.length);
      return b;
    },
    dirname(p) {
      const t = p.replace(/\/+$/, ''),
        i = t.lastIndexOf('/');
      return i < 0 ? '.' : i === 0 ? '/' : t.slice(0, i);
    },
    extname(p) {
      const b = path.basename(p),
        i = b.lastIndexOf('.');
      return i <= 0 ? '' : b.slice(i);
    },
    isAbsolute(p) {
      return p[0] === '/';
    },
  };
  return path;
}

/** require('os'). env is process.env. */
export function osModule(env) {
  return {
    EOL: '\n',
    platform: () => 'linux',
    type: () => 'Linux',
    arch: () => 'x64',
    homedir: () => env.HOME || '/root',
    tmpdir: () => env.TMPDIR || '/tmp',
  };
}
