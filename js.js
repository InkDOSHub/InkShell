// What: the command `js`: runs JavaScript in the browser's own engine.
// Never: run on the page's thread, or give a script the page or the relay's token.
// js (item JS-JIT): `js [-e CODE] [SCRIPT [ARGS...]]` runs JavaScript in the browser's own engine (Safari/WebKit JIT,
// V8 in Node) instead of `qjs` (QuickJS, an interpreter). Own code, MIT. A "JS program" like dl.js: the stub /usr/local/bin/js is a
// wasm module with only a custom section "inkshell.js" = "js"; wasi.js runs main() in the program's own Worker (never the page's
// thread: no DOM, no relay token), whose Linux calls (`sys`) are the guest process's. Ctrl-C / kill / timeout end the guest stub,
// and the host terminates this Worker, also in the middle of a loop.
// The script is a CommonJS-like async function body: require('fs'|'path'|'os'|'util'), process (argv, env, exit, exitCode, cwd,
// stdout.write, stderr.write, platform), console, module/exports, __filename/__dirname, top-level await; timers keep it alive.
// The modules are in js-modules.js. This file must not touch the page: it runs in the program's Worker.
// Not there: npm modules, network, child processes, stdin as a stream (read it with fs.readFileSync(0)).
import { errorText, format, fsModule, inspect, joinBytes, osModule, pathModule, util } from './js-modules.js?v=1';

const enc = new TextEncoder(),
  dec = new TextDecoder();
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const USAGE = `usage: js [-e CODE] [SCRIPT [ARGS...]]   run JavaScript in the browser's engine (JIT), a tiny \`node\`
  -e CODE   run CODE instead of a file          -h  this help
  in the script: require('fs'|'path'|'os'|'util'), process.argv/env/exit/exitCode/cwd/stdout/stderr, console, top-level await
  fs: readFileSync (text with 'utf8', else Uint8Array; fd 0 = stdin), writeFileSync, appendFileSync, existsSync, readdirSync, mkdirSync, unlinkSync, rmdirSync
  no npm modules, no network, no child processes (for now)\n`;
class ExitSignal {
  constructor(code) {
    this.code = code;
  }
}

/** What the command line asks for: { code } or { file }, with { rest }; or { usage: the stream for the help, exit }. */
function readOptions(a) {
  if (a[0] === '-h' || a[0] === '--help') return { usage: 1, exit: 0 };
  if (a[0] === '-e' || a[0] === '--eval') {
    return a.length < 2 ? { usage: 2, exit: 2 } : { code: a[1], file: null, rest: a.slice(2) };
  }
  return a.length ? { code: null, file: a[0], rest: a.slice(1) } : { usage: 2, exit: 2 };
}

function readEnvironment(envs) {
  const env = {};
  for (const e of envs) {
    const i = e.indexOf('=');
    if (i > 0) env[e.slice(0, i)] = e.slice(i + 1);
  }
  return env;
}

/** Standard output and error, buffered: one guest write per ~16 KB or 100 ms, stdout before stderr so the order is kept. */
function createOutput({ sys, base, chunk }) {
  const buf = { 1: [], 2: [] };
  let held = 0,
    last = performance.now();
  const rawWrite = (fd, data) => {
    for (let o = 0; o < data.length; ) {
      const c = data.subarray(o, o + Math.min(chunk, data.length - o));
      const { r } = sys(1, [fd, base, c.length], c);
      if (r <= 0) return false;
      o += r;
    }
    return true;
  };
  const flush = () => {
    for (const fd of [1, 2]) {
      if (!buf[fd].length) continue;
      const all = buf[fd].length === 1 ? buf[fd][0] : joinBytes(buf[fd]);
      buf[fd] = [];
      rawWrite(fd, all);
    }
    held = 0;
    last = performance.now();
  };
  const put = (fd, s) => {
    const b = typeof s === 'string' ? enc.encode(s) : s;
    if (fd === 2) flush(); // keep the order of what the script printed
    buf[fd].push(b);
    held += b.length;
    if (fd === 2 || held >= 16384 || performance.now() - last >= 100) flush();
  };
  return { rawWrite, flush, put };
}

/** The end of the script: `done` gives the exit code of process.exit() or of an error; a pending timer keeps the script alive. */
function createLoop() {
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
  return {
    done,
    die,
    wrap,
    setT,
    setI,
    clearT,
    hasTimers: () => timers > 0,
    error: () => firstError,
  };
}

/** The global `process` of the script. */
function createProcess({ argv, env, cwd, put, wrap }) {
  const process = {
    argv,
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
  return process;
}

/** The global `console` of the script. */
function createConsole(put) {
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
  return console;
}

const createRequire = (mods) => (n) => {
  const k = String(n).replace(/^node:/, '');
  if (mods[k]) return mods[k];
  throw Object.assign(new Error(`Cannot find module '${n}' (js has fs, path, os, util; no npm modules)`), {
    code: 'MODULE_NOT_FOUND',
  });
};

/** Writes an error to standard error: its stack without the lines of InkShell's own files. */
function report(out, e) {
  out.flush();
  const m =
    e && e.stack
      ? errorText(e)
          .split('\n')
          .filter((l) => !/js(-modules)?\.js|wasi|inkwasi|node:internal|\.mjs/.test(l))
          .join('\n')
      : 'Uncaught ' + inspect(e);
  out.rawWrite(2, enc.encode((e instanceof SyntaxError ? 'js: ' : '') + m + '\n'));
}

/** The script as an async function whose parameters are the names in `scope`. */
function compile(src, name, scope) {
  const body = src.startsWith('#!') ? '//' + src : src;
  return new AsyncFunction(...Object.keys(scope), body + '\n//# sourceURL=' + name);
}

/** The exit code, once the script (promise p) has ended and no timer is pending. */
async function untilFinished(p, loop, process) {
  for (;;) {
    const r = await Promise.race([
      loop.done,
      p.then(
        () => 'p',
        () => 'p',
      ),
    ]);
    if (r !== 'p') return r;
    while (loop.hasTimers()) {
      const x = await Promise.race([loop.done, new Promise((res) => setTimeout(() => res('t'), 1))]);
      if (x !== 't') return x;
    }
    await new Promise((res) => setTimeout(res, 0));
    if (!loop.hasTimers()) return process.exitCode | 0;
  }
}

/** Runs the script and gives its exit code. */
async function run({ code, file }, { fs, path, cwd, out, loop, process, require }) {
  let src;
  try {
    src = code !== null ? code : dec.decode(fs.readFileSync(file));
  } catch (e) {
    out.rawWrite(2, enc.encode(`js: cannot read ${file}: ${e.message}\n`));
    return 2;
  }
  const module = { exports: {} };
  const scope = {
    require,
    process,
    console: createConsole(out.put),
    module,
    exports: module.exports,
    __filename: '[eval]',
    __dirname: '',
    setTimeout: loop.setT,
    setInterval: loop.setI,
    clearTimeout: loop.clearT,
    clearInterval: loop.clearT,
    // a Worker has these and Node does not, so the script gets them as undefined
    self: undefined,
    postMessage: undefined,
    onmessage: undefined,
    importScripts: undefined,
  };
  let fn;
  try {
    fn = compile(src, file || '[eval]', scope);
  } catch (e) {
    report(out, e);
    return 1;
  }
  if (file) scope.__filename = path.resolve(file);
  scope.__dirname = file ? path.dirname(scope.__filename) : cwd();
  const p = fn(...Object.values(scope)); // an async function: an error is in the promise
  p.then(null, loop.die);
  return untilFinished(p, loop, process);
}

export function main({ args, sys, base, size, envs = [] }) {
  const guest = { sys, base, chunk: Math.min(size || 1 << 20, 1 << 20) };
  const out = createOutput(guest);
  const options = readOptions(args.slice(1));
  if (options.usage) {
    out.rawWrite(options.usage, enc.encode(USAGE));
    return options.exit;
  }
  const cwd = () => {
    const { r, out } = sys(79, [base, 4096], null, 4096);
    return r > 1 ? dec.decode(out.subarray(0, r - 1)) : '/';
  };
  const env = readEnvironment(envs);
  const fs = fsModule({ ...guest, rawWrite: out.rawWrite }, out.put);
  const path = pathModule(cwd);
  const require = createRequire({ fs, path, os: osModule(env), util });
  const loop = createLoop();
  const { file, rest } = options;
  const argv = ['js', file ? (file[0] === '/' ? file : path.resolve(file)) : '[eval]', ...rest];
  const process = createProcess({ argv, env, cwd, put: out.put, wrap: loop.wrap });
  return run(options, { fs, path, cwd, out, loop, process, require }).then(
    (c) => {
      if (loop.error()) report(out, loop.error());
      out.flush();
      return c;
    },
    (e) => {
      if (e instanceof ExitSignal) {
        out.flush();
        return e.code;
      }
      report(out, e);
      return 1;
    },
  );
}
