// What: the command `js`: runs JavaScript in the browser's own engine.
// Never: run on the page's thread, or give a script the page or the relay's token.
// js (item JS-JIT): `js [-e CODE] [SCRIPT [ARGS...]]` runs JavaScript in the browser's own engine (Safari/WebKit JIT,
// V8 in Node) instead of `qjs` (QuickJS, an interpreter). Own code, MIT. A "JS program" like dl.js: the stub /usr/local/bin/js is a
// wasm module with only a custom section "inkshell.js" = "js"; wasi.js runs main() in the program's own Worker (never the page's
// thread: no DOM, no relay token), whose Linux calls (`sys`) are the guest process's. Ctrl-C / kill / timeout end the guest stub,
// and the host terminates this Worker, also in the middle of a loop.
// The script is a CommonJS-like async function body: require('fs'|'path'|'os'|'util'), process (argv, env, exit, exitCode, cwd,
// stdout.write, stderr.write, platform), console, module/exports, __filename/__dirname, top-level await; timers keep it alive.
// Not there: npm modules, network, child processes, stdin as a stream (read it with fs.readFileSync(0)).
const enc = new TextEncoder(),
  dec = new TextDecoder();
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const USAGE = `usage: js [-e CODE] [SCRIPT [ARGS...]]   run JavaScript in the browser's engine (JIT), a tiny \`node\`
  -e CODE   run CODE instead of a file          -h  this help
  in the script: require('fs'|'path'|'os'|'util'), process.argv/env/exit/exitCode/cwd/stdout/stderr, console, top-level await
  fs: readFileSync (text with 'utf8', else Uint8Array; fd 0 = stdin), writeFileSync, appendFileSync, existsSync, readdirSync, mkdirSync, unlinkSync, rmdirSync
  no npm modules, no network, no child processes (for now)\n`;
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
class ExitSignal {
  constructor(code) {
    this.code = code;
  }
}

export function main({ args, sys, base: BASE, size: SIZE, envs = [] }) {
  const cstr = (s) => {
    const b = enc.encode(s),
      o = new Uint8Array(b.length + 1);
    o.set(b);
    return o;
  };
  const CH = Math.min(SIZE || 1 << 20, 1 << 20);
  // ---- output: buffered (one guest write per ~16 KB or 100 ms), stdout before stderr so the order is kept
  const buf = { 1: [], 2: [] };
  let held = 0,
    last = performance.now();
  const rawWrite = (fd, data) => {
    for (let o = 0; o < data.length; ) {
      const c = data.subarray(o, o + Math.min(CH, data.length - o));
      const { r } = sys(1, [fd, BASE, c.length], c);
      if (r <= 0) return false;
      o += r;
    }
    return true;
  };
  const flush = () => {
    for (const fd of [1, 2]) {
      if (!buf[fd].length) continue;
      const all = buf[fd].length === 1 ? buf[fd][0] : cat(buf[fd]);
      buf[fd] = [];
      rawWrite(fd, all);
    }
    held = 0;
    last = performance.now();
  };
  const cat = (parts) => {
    const n = parts.reduce((s, p) => s + p.length, 0),
      o = new Uint8Array(n);
    let i = 0;
    for (const p of parts) {
      o.set(p, i);
      i += p.length;
    }
    return o;
  };
  const put = (fd, s) => {
    const b = typeof s === 'string' ? enc.encode(s) : s;
    if (fd === 2) flush(); // keep the order of what the script printed
    buf[fd].push(b);
    held += b.length;
    if (fd === 2 || held >= 16384 || performance.now() - last >= 100) flush();
  };
  // ---- errors / files
  const fail = (r, call, path) => {
    const code = ERR[-r] || 'E' + -r;
    const e = new Error(
      `${code}: ${WHY[code] || 'error ' + -r}, ${call}${path !== undefined ? " '" + path + "'" : ''}`,
    );
    e.code = code;
    e.errno = r;
    e.syscall = call;
    if (path !== undefined) e.path = path;
    return e;
  };
  const O = { r: 0x80000, w: 0x241 | 0x80000, a: 0x441 | 0x80000, d: 0x10000 | 0x80000 };
  const open = (p, fl, mode = 0o644) => {
    const fd = sys(257, [-100, BASE, fl, mode], cstr(String(p))).r;
    if (fd < 0) throw fail(fd, 'open', p);
    return fd;
  };
  const readAll = (fd, name) => {
    const parts = [];
    let n = 0;
    for (;;) {
      const g = sys(0, [fd, BASE, CH], null, CH);
      if (g.r < 0) throw fail(g.r, 'read', name);
      if (g.r === 0 || !g.out) break;
      const o = g.out.subarray(0, g.r);
      parts.push(o);
      n += o.length;
    }
    return parts.length === 1 ? parts[0] : cat(parts);
  };
  const toBytes = (d) =>
    typeof d === 'string'
      ? enc.encode(d)
      : d instanceof Uint8Array
        ? d
        : ArrayBuffer.isView(d)
          ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
          : enc.encode(String(d));
  const encOf = (o) => (typeof o === 'string' ? o : o && o.encoding);
  const fs = {
    readFileSync(p, o) {
      let b;
      if (p === 0 || p === '/dev/stdin') b = readAll(0, 'stdin');
      else {
        const fd = open(p, O.r);
        try {
          b = readAll(fd, p);
        } finally {
          sys(3, [fd]);
        }
      }
      const e = encOf(o);
      return e ? dec.decode(b) : b;
    },
    writeFileSync(p, d) {
      if (p === 1 || p === 2) {
        put(p, toBytes(d));
        return;
      }
      const fd = open(p, O.w),
        b = toBytes(d);
      try {
        if (!rawWrite(fd, b)) throw fail(-5, 'write', p);
      } finally {
        sys(3, [fd]);
      }
    },
    appendFileSync(p, d) {
      const fd = open(p, O.a),
        b = toBytes(d);
      try {
        if (!rawWrite(fd, b)) throw fail(-5, 'write', p);
      } finally {
        sys(3, [fd]);
      }
    },
    existsSync(p) {
      return sys(262, [-100, BASE, BASE + 4096, 0], cstr(String(p)), 4096 + 144).r === 0;
    },
    readdirSync(p) {
      const fd = open(p, O.d),
        names = [];
      try {
        for (;;) {
          const g = sys(217, [fd, BASE, CH], null, CH);
          if (g.r < 0) throw fail(g.r, 'scandir', p);
          if (g.r === 0 || !g.out) break;
          const bs = g.out.subarray(0, g.r),
            dv = new DataView(bs.buffer, bs.byteOffset, bs.length);
          for (let o = 0; o + 19 <= bs.length; ) {
            const len = dv.getUint16(o + 16, true);
            if (!len) break;
            let e = o + 19;
            while (e < o + len && bs[e]) e++;
            const n = dec.decode(bs.subarray(o + 19, e));
            if (n !== '.' && n !== '..') names.push(n);
            o += len;
          }
        }
      } finally {
        sys(3, [fd]);
      }
      return names.sort();
    },
    mkdirSync(p, o) {
      const r = sys(258, [-100, BASE, 0o777], cstr(String(p))).r;
      if (r < 0 && !(r === -17 && o && o.recursive)) throw fail(r, 'mkdir', p);
    },
    unlinkSync(p) {
      const r = sys(263, [-100, BASE, 0], cstr(String(p))).r;
      if (r < 0) throw fail(r, 'unlink', p);
    },
    rmdirSync(p) {
      const r = sys(263, [-100, BASE, 0x200], cstr(String(p))).r;
      if (r < 0) throw fail(r, 'rmdir', p);
    },
  };
  // ---- a small inspect/format (not node's: JSON-like with cycles marked, strings quoted inside objects)
  const inspect = (v, depth = 2, seen = []) => {
    if (typeof v === 'string') return seen.length ? "'" + v.replace(/'/g, "\\'") + "'" : v;
    if (typeof v === 'bigint') return v + 'n';
    if (typeof v === 'function') return `[Function${v.name ? ': ' + v.name : ' (anonymous)'}]`;
    if (typeof v === 'symbol') return v.toString();
    if (v === null || typeof v !== 'object') return String(v);
    if (v instanceof Error) return v.stack || String(v);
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
  const format = (...a) => {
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
  const util = {
    format,
    inspect: (v, o) => inspect(v, o && typeof o.depth === 'number' ? o.depth : 2),
    promisify:
      (f) =>
      (...x) =>
        new Promise((res, rej) => f(...x, (e, v) => (e ? rej(e) : res(v)))),
  };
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
  const os = {
    EOL: '\n',
    platform: () => 'linux',
    type: () => 'Linux',
    arch: () => 'x64',
    homedir: () => env.HOME || '/root',
    tmpdir: () => env.TMPDIR || '/tmp',
  };
  const cwd = () => {
    const { r, out } = sys(79, [BASE, 4096], null, 4096);
    return r > 1 ? dec.decode(out.subarray(0, r - 1)) : '/';
  };
  const env = {};
  for (const e of envs) {
    const i = e.indexOf('=');
    if (i > 0) env[e.slice(0, i)] = e.slice(i + 1);
  }
  const mods = { fs, path, os, util };

  // ---- argv: js [-e CODE] [SCRIPT ARGS...]
  const a = args.slice(1);
  let code = null,
    file = null,
    rest = [];
  if (a[0] === '-h' || a[0] === '--help') {
    rawWrite(1, enc.encode(USAGE));
    return 0;
  }
  if (a[0] === '-e' || a[0] === '--eval') {
    if (a.length < 2) {
      rawWrite(2, enc.encode(USAGE));
      return 2;
    }
    code = a[1];
    rest = a.slice(2);
  } else if (a.length) {
    file = a[0];
    rest = a.slice(1);
  } else {
    rawWrite(2, enc.encode(USAGE));
    return 2;
  }

  // ---- the event loop's end: timers counted (a script with a pending timer is not finished)
  let timers = 0,
    finish,
    firstError = null;
  const done = new Promise((res) => {
    finish = res;
  });
  const wrap =
    (cb) =>
    (...x) => {
      try {
        const r = cb(...x);
        if (r && typeof r.then === 'function') r.then(null, die);
      } catch (e) {
        die(e);
      }
    };
  const die = (e) => {
    if (e instanceof ExitSignal) finish(e.code);
    else {
      if (!firstError) firstError = e;
      finish(1);
    }
  };
  const live = new Map();
  const setT = (cb, ms, ...x) => {
    timers++;
    const id = setTimeout(
      wrap(() => {
        live.delete(id);
        timers--;
        return cb(...x);
      }),
      ms,
    );
    live.set(id, 1);
    return id;
  };
  const setI = (cb, ms, ...x) => {
    timers++;
    const id = setInterval(
      wrap(() => cb(...x)),
      ms,
    );
    live.set(id, 2);
    return id;
  };
  const clearT = (id) => {
    if (live.has(id)) {
      live.delete(id);
      timers--;
    }
    clearTimeout(id);
    clearInterval(id);
  };
  const process = {
    argv: ['js', file ? (file[0] === '/' ? file : path.resolve(file)) : '[eval]', ...rest],
    argv0: 'js',
    env,
    platform: 'linux',
    pid: 1,
    version: 'v0-inkshell',
    versions: { inkshell: '1' },
    exitCode: undefined,
    exit(c) {
      throw new ExitSignal(c === undefined ? process.exitCode || 0 : c | 0);
    },
    cwd,
    hrtime: Object.assign(
      (p) => {
        const t = performance.now(),
          s = Math.floor(t / 1000),
          n = Math.floor((t % 1000) * 1e6);
        return p ? [s - p[0], n - p[1]] : [s, n];
      },
      { bigint: () => BigInt(Math.round(performance.now() * 1e6)) },
    ),
    uptime: () => performance.now() / 1000,
    nextTick: (cb, ...x) => queueMicrotask(wrap(() => cb(...x))),
    memoryUsage: () => ({ rss: 0, heapUsed: 0, heapTotal: 0 }),
    stdout: {
      write: (s) => {
        put(1, s);
        return true;
      },
      isTTY: false,
    },
    stderr: {
      write: (s) => {
        put(2, s);
        return true;
      },
      isTTY: false,
    },
    on() {
      return process;
    },
    once() {
      return process;
    },
    emitWarning() {},
  };
  const out =
    (fd) =>
    (...x) => {
      put(fd, format(...x) + '\n');
    };
  const console = {
    log: out(1),
    info: out(1),
    debug: out(1),
    error: out(2),
    warn: out(2),
    trace: out(2),
    dir: (v) => put(1, inspect(v, 2, [0]) + '\n'),
    table: out(1),
    assert: (c, ...x) => {
      if (!c) out(2)('Assertion failed' + (x.length ? ': ' + format(...x) : ''));
    },
    time(l = 'default') {
      console._t[l] = performance.now();
    },
    timeEnd(l = 'default') {
      out(1)(`${l}: ${(performance.now() - console._t[l]).toFixed(3)}ms`);
    },
    _t: {},
  };
  const module = { exports: {} };
  const require = (n) => {
    const k = String(n).replace(/^node:/, '');
    if (mods[k]) return mods[k];
    throw Object.assign(new Error(`Cannot find module '${n}' (js has fs, path, os, util; no npm modules)`), {
      code: 'MODULE_NOT_FOUND',
    });
  };

  const report = (e) => {
    flush();
    const m =
      e && e.stack
        ? String(e.stack)
            .split('\n')
            .filter((l) => !/js\.js|wasi|inkwasi|node:internal|\.mjs/.test(l))
            .join('\n')
        : 'Uncaught ' + inspect(e);
    rawWrite(2, enc.encode((e instanceof SyntaxError ? 'js: ' : '') + m + '\n'));
  };
  const run = async () => {
    let src, name;
    try {
      if (code !== null) {
        src = code;
        name = '[eval]';
      } else {
        src = dec.decode(fs.readFileSync(file));
        name = file;
      }
    } catch (e) {
      rawWrite(2, enc.encode(`js: cannot read ${file}: ${e.message}\n`));
      return 2;
    }
    if (src.startsWith('#!')) src = '//' + src;
    let fn;
    try {
      fn = new AsyncFunction(
        'require',
        'process',
        'console',
        'module',
        'exports',
        '__filename',
        '__dirname',
        'setTimeout',
        'setInterval',
        'clearTimeout',
        'clearInterval',
        'self',
        'postMessage',
        'onmessage',
        'importScripts',
        src + '\n//# sourceURL=' + name,
      );
    } catch (e) {
      report(e);
      return 1;
    }
    const fname = file ? path.resolve(file) : '[eval]';
    let p;
    try {
      p = fn(
        require,
        process,
        console,
        module,
        module.exports,
        fname,
        file ? path.dirname(fname) : cwd(),
        setT,
        setI,
        clearT,
        clearT,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    } catch (e) {
      die(e);
    }
    if (p) p.then(null, die);
    // alive while timers are pending; then one macrotask so promise chains started by the last timer finish
    for (;;) {
      const r = await Promise.race([
        done,
        p
          ? p.then(
              () => 'p',
              () => 'p',
            )
          : 'p',
      ]);
      if (r !== 'p') return r;
      while (timers > 0) {
        const x = await Promise.race([done, new Promise((res) => setTimeout(() => res('t'), 1))]);
        if (x !== 't') return x;
      }
      await new Promise((res) => setTimeout(res, 0));
      if (timers === 0) return process.exitCode | 0;
    }
  };
  return run().then(
    (c) => {
      if (firstError) report(firstError);
      flush();
      return c;
    },
    (e) => {
      if (e instanceof ExitSignal) {
        flush();
        return e.code;
      }
      report(e);
      return 1;
    },
  );
}
