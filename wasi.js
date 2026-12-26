// What: runs a WebAssembly program and joins the parts wasi-*.js.
// Never: hold the calls themselves: they are in the wasi-*.js files.
// WASI (preview1) programs on the InkShell kernel. When a process execs a .wasm file, the kernel
// turns it into a small stub process and lists it in wasi_next(); this file runs the module and
// makes each WASI call a Linux call of that stub (wasi_call / wasi_take), so the program uses the
// process's own files, pipes, terminal and /mnt, and the shell sees a normal process (pid, exit code).
// Calls are synchronous. In node (tests) the module runs in the engine's thread (runWasi); on the
// page it runs in its own Worker (wasi-worker.js) and each call is a synchronous request that the
// service worker (sw.js) passes to the engine's worker, which keeps running meanwhile.
// Folders: wasi-libc keeps its own working directory, always "/" at start (preview1 has no initial one).
// When the module has wasi-libc's chdir/getcwd (its cwd pointer, a word in the data that points at "/"
// and is used by the code, is found by cwdSlot in wasi-module.js), "/" is preopened as the real root and the pointer is set
// to the shell's folder (the "PWD=..." string that environ_get writes in the program's own memory): relative
// paths follow the shell's folder, absolute paths the real root, os.getcwd() is the shell's folder.
// The catalog tools (tools/wasm-tools/build.sh) are linked with chdir forced in, so they all take this path.
// Otherwise (a third-party module without chdir: wasi-libc then sends "x.txt" and "/x.txt" alike to the "/"
// preopen as "x.txt") each path on the "/" preopen goes to the shell's folder or to the real root (meansRoot in wasi-paths.js):
// the argument it comes from ("/etc" or "etc") says which, else the side that has its first name.
// Limits: getcwd() says "/"; a name in both places that no argument names goes to the folder.
// Processes (item 78): WASI has none, so "/dev/inksoc" is the host channel: a program opens it, writes one JSON
// line per request and reads one JSON line back (wasi-spawn.js: spawn, wait, kill). spawn forks the stub and this
// host drives the child (dup2, chdir, execve): a .wasm child runs as WebAssembly (its own Worker, no x86 code),
// anything else as x86 Linux. Users: python3's subprocess/os.system (/etc/inksoc/python/inksoc_proc.py) and
// system()/popen() of tools built with tools/wasm-tools/compat. Inline (runWasi, no service worker): x86 children only.
// Sockets: WASI preview1 has none, so opening "/dev/tcp/IP/PORT" (optionally "?t=MS", an idle read timeout:
// a read that waits longer fails with ETIMEDOUT) connects a TCP socket of the stub instead (127.x is a local
// server, e.g. /usr/local/sbin/inksoc-net; other IPs go through the page's wisp tunnel); reads and writes
// on that fd are the socket's (writes with MSG_NOSIGNAL: a closed peer is EPIPE, not a killed program).
// Python's urllib uses it through /etc/inksoc/python (inksoc_net.py). Remote hosts need the program in
// its own Worker (service worker path): inline runWasi blocks the engine's thread, so its WebSocket too.
//
// The files, by subject:
//   wasi.js         starts a program and ends it (this file)
//   wasi-linux.js   its state, and the Linux calls it makes: gathered writes, files read ahead, closes that wait
//   wasi-files.js   calls on an open descriptor: read, write, close, seek
//   wasi-paths.js   calls with a path, and the folder a path starts from
//   wasi-stats.js   stat and readdir, with stats fetched in batches
//   wasi-spawn.js   other processes, through "/dev/inksoc"
//   wasi-system.js  arguments, clock, random numbers, poll, terminal
//   wasi-module.js  what is known of a WebAssembly file: keys, compiled modules, its folder pointer
import { fileCalls } from './wasi-files.js?v=7';
import { createRun, Exit, NR, sys } from './wasi-linux.js?v=6';
import { cacheModule, genKey, hasExnref, modCache, slotCache, slotOf } from './wasi-module.js?v=3';
import { askFirstAnswers, openStartFolders, pathCalls } from './wasi-paths.js?v=7';
import './wasi-spawn.js?v=7'; // for wasi-files.js and wasi-system.js: named here so that all files load at once
import { statCalls } from './wasi-stats.js?v=7';
import { complain, exit, setFolderInMemory, systemCalls, terminalCalls } from './wasi-system.js?v=7';

export { Exit } from './wasi-linux.js?v=6';
export {
  cacheModule,
  cwdSlot,
  cwdStats,
  fastKey,
  genKey,
  hasExnref,
  KNOWN,
  moduleKey,
} from './wasi-module.js?v=3';

/** Where the arguments end in the strings of a program's description. An empty string ends them, and an empty argument is one too:
 *  so inkwasi.c adds an empty string at the very end for each of the k empty arguments, which makes 2k + 2 in all (theirs, the end
 *  of the arguments, the added ones, what follows the last \0). From one that does not add them: the first empty string. */
function argsEnd(parts) {
  const empty = parts.flatMap((s, i) => (i && !s ? [i] : [])),
    k = empty.length / 2 - 1,
    atTheEnd = parts.length - 1 - parts.findLastIndex((s) => s);
  return k > 0 && Number.isInteger(k) && atTheEnd > k ? empty[k] : empty[0];
}

/** The "path\0args\0\0env" description (wasi_info, inkwasi.c) as { path, args, envs }. */
export function parseInfo(bytes) {
  const parts = new TextDecoder().decode(bytes).split('\0');
  const sep = argsEnd(parts);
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
const JS = {
  dl: () => import('./dl.js?v=3'),
  inkvideo: () => import('./inkvideo.js?v=5'),
  js: () => import('./js.js?v=4'),
};
export function jsProgram(bytes) {
  if (bytes.length > 64 || bytes[8] !== 0 || bytes[9] !== bytes.length - 10) return null;
  const d = new TextDecoder(),
    n = bytes[10];
  return d.decode(bytes.subarray(11, 11 + n)) === 'inkshell.js' ? JS[d.decode(bytes.subarray(11 + n))] || null : null;
}

class NoExnref extends Error {}

/** Runs a JS program, loaded only now: every program's Worker reads this file, few run one. A Promise of its exit code. */
async function runJsProgram(load, { args, envs, base, size, sys, inline = false }) {
  let code = 1;
  try {
    code = await (await load()).main({ args, envs, sys, base, size, inline });
  } catch {}
  try {
    sys(231, [code]); // exit_group
  } catch {}
  return code;
}

/** The compiled module: the page's, one kept from an earlier run, or compiled now. */
function compiled(prof, { bytes, key = null, module = null, mods = modCache, onModule }) {
  const kept = key && mods.get(key);
  let mod = module || kept;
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
  prof && prof('mod:' + (module ? 'msg' : kept ? 'cache' : 'compile'));
  return mod;
}

/** Everything a program can import, by module name. */
function importsFor(run, wanted) {
  const wasi = { ...systemCalls(run), ...fileCalls(run), ...pathCalls(run), ...statCalls(run) };
  const imports = { wasi_snapshot_preview1: wasi, wasi_unstable: wasi, inksoc: terminalCalls(run) };
  for (const i of wanted) if (!imports[i.module]) imports[i.module] = {};
  return imports;
}

/** WASM-MANY: no room in the browser for this program's memory is a RangeError. Workers that just ended give theirs back a
 *  moment later, so wait in the guest (20, 40, 80, 160, 320 ms) and ask again; the last refusal is the program's error. */
function instanceOf(run, mod, imports) {
  for (let wait = 20; ; wait *= 2) {
    try {
      return new WebAssembly.Instance(mod, imports);
    } catch (e) {
      if (!(e instanceof RangeError) || wait > 320) throw e;
      const ts = new Uint8Array(16);
      new DataView(ts.buffer).setBigUint64(8, BigInt(wait) * 1000000n, true);
      sys(run, NR.nanosleep, [run.base, 0], ts);
    }
  }
}

/** WASM-SPARE (SHORT-PROGS): the module instantiated ahead, while its Worker waits for the next program (inkwasi-worker.js park).
 *  Its imports call through `run`, an empty object until runModule fills it (every import reads run's fields at call time); an
 *  import called now (a module with a start section) finds no stub and throws, so there is no spare. null when it cannot be made
 *  (no room for its memory: the next program instantiates as before). */
export function prepareModule(mod) {
  try {
    const run = {},
      wanted = WebAssembly.Module.imports(mod);
    return { mod, run, wanted, inst: new WebAssembly.Instance(mod, importsFor(run, wanted)) };
  } catch {
    return null;
  }
}

/** Runs the program to its end: always throws, an Exit when it ended by itself. */
function runToEnd(run, mod, spare) {
  const { prof } = run,
    wanted = spare ? spare.wanted : WebAssembly.Module.imports(mod),
    imports = spare ? null : importsFor(run, wanted);
  prof && prof('imports');
  const inst = spare ? spare.inst : instanceOf(run, mod, imports);
  prof && prof(spare ? 'inst:spare' : 'inst');
  run.mem = inst.exports.memory;
  if (run.slot && !wanted.some((i) => i.name === 'environ_get')) setFolderInMemory(run);
  if (inst.exports._start) inst.exports._start();
  else if (inst.exports._initialize) inst.exports._initialize();
  exit(run, 0);
}

/** The exit code for what ended the program. A failure is told on its error output first. */
function codeOf(run, e) {
  if (e instanceof Exit) return e.code;
  const name = run.args[0] || 'wasm';
  let code, text;
  if (e instanceof NoExnref) {
    // an older engine (Safari < 18.4, Chrome < 137): say it plainly, 126 = cannot execute
    const nm = name.split('/').pop();
    code = 126;
    text =
      `${nm}: this program needs WebAssembly exception handling (Safari 18.4+ / Chrome 137+). Try the x86 ` +
      `version: busybox ${nm} ... or apk add --x86 ${nm}\n`;
  } else {
    // a trap or a bad module: say why on stderr, exit 127 (134 for a trap, like an abort)
    code = e instanceof WebAssembly.RuntimeError ? 134 : 127;
    text = `${name}: ${e.message}\n`;
  }
  try {
    complain(run, text);
    exit(run, code);
  } catch {}
  return code;
}

/** Runs a WASI module to its end; its exit code. Its calls go through `sys(nr, args, data, outLen, child) -> { r, out }`
 *  (a Linux call of the stub process; throws Exit when the process is gone); sendClose(fd), if given, closes one without an answer.
 *  bytes: the .wasm (none when `module` is given); key: names this version of the file; self: its path; pid: its process;
 *  base, size: the stub's buffer for data; inline: in the engine's thread; slots, mods: what earlier runs found and compiled,
 *  onSlot, onModule: told of new ones; spawn: 0 cannot start programs, 1 x86 ones only, 2 all; prof: told of each phase. */
export function runModule(options) {
  const { bytes, key = null, self = '', pid = 0, args, envs, base, size, sys, spawn = 0, prof = null } = options,
    { sendClose = null, slots = slotCache, onSlot } = options;
  prof && prof('rm0'); // item 91: debug timestamps (page ?wasiprof=1), off by default
  const prog = bytes && jsProgram(bytes); // no bytes: the page holds the compiled Module (item 93; never a JS program)
  if (prog) return runJsProgram(prog, options);
  // WASM-SPARE: a spare instantiated ahead for this very module gets this program's run (same object, see prepareModule)
  const spare = options.spare && options.module && options.spare.mod === options.module ? options.spare : null;
  const fresh = createRun({ self, pid, args, envs, base, size, callStub: sys, sendClose, spawn, prof });
  const run = spare ? Object.assign(spare.run, fresh) : fresh;
  askFirstAnswers(run, options.first);
  try {
    openStartFolders(run, () => slotOf(bytes, slots, onSlot, key));
  } catch {
    return -1; // ended before it started
  }
  prof && prof('setup');
  let code = 0;
  try {
    runToEnd(run, compiled(prof, options), spare);
  } catch (e) {
    code = codeOf(run, e);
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
