// InkShell's WebAssembly bridge on the unkernel kernel (item M3; own code, MIT, no unkernel code).
// The guest's .wasm files run on the host's engine with InkShell's own WASI layer (wasi.js runModule:
// cwd slot, /dev/inksoc processes, /dev/tcp sockets, inksoc tty imports for vim/nano/less), not with
// unkernel's kwwasi. binfmt_misc in the guest starts /usr/lib/inksoc/inkwasi (tools/inkwasi/inkwasi.c)
// for each one; it connects to vsock port 1031 (HELLO: pid, buffer, the file's identity, argv + env),
// sends the module when this host does not have it compiled, and then makes each Linux call that wasi.js
// asks for as a call of its own process (x86-64 numbers, as on InkShell's kernel; it translates).
// A child (subprocess, make's recipes, git's pager) is a fork of that process that connects again
// (CHILD) and is driven the same way; a .wasm child is just an exec in the guest, so it runs here too.
//   serveInkWasi(vm.vsock, opts) -> { stats, close() }
// The program runs in a Worker of its own (inkwasi-worker.js) whose synchronous calls wait on a
// SharedArrayBuffer (Node, cross-origin isolated pages); on a page that is not isolated the program
// runs in wasi-worker.js and its calls go through the service worker (sw.js, "__wasi?s=SID") to the
// BroadcastChannel this host listens on (opts.sid), the same path the old engine uses.
// The parts: inkwasi-link.js (the connection), inkwasi-module.js (finding and compiling a program),
// inkwasi-busybox.js (BusyBox instead, when a module cannot be fetched), inkwasi-program.js (a running
// program), inkwasi-run.js and inkwasi-sw.js (its Worker, with and without shared memory), inkwasi-prof.js (measuring).
import { runBusybox, runNative } from './inkwasi-busybox.js?v=5';
import { Link, Reader } from './inkwasi-link.js?v=4';
import { findModule, fromMirror, kept, stubOf } from './inkwasi-module.js?v=9';
import { profStart } from './inkwasi-prof.js?v=1';
import { Program } from './inkwasi-program.js?v=60';
import { dropX86Spare, isNode } from './inkwasi-run.js?v=56';
import { listenServiceWorker } from './inkwasi-sw.js?v=7';

export const INKWASI_PORT = 1031;
// OFFLINE-WORKER: the page names it in its service worker keep list, so programs start offline on the next visit
export const WORKER_URL = isNode
  ? new URL('./inkwasi-worker.js?v=52', import.meta.url) // a URL (node:worker_threads needs one)
  : new URL('./inkwasi-start.js?v=4', import.meta.url);

// TERM-SNAP diagnostics: the running programs (JSON of stats lists them): how far each got
const running = (srv) =>
  [...srv.programs].slice(0, 8).map((p) => ({
    pid: p.pid,
    name: p.argv0().split('/').pop(),
    step: p.step,
    calls: p.calls,
    msgs: p.msgs,
    last: p.lastMsg || null,
    tries: p.tries,
    worker: !!p.runner,
    idle: srv.idle.length,
    s: Math.round((performance.now() - p.t0) / 1000),
  }));

function newServer(opts) {
  const shared = isNode || (typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated);
  const srv = {
    opts,
    shared,
    log: opts.log,
    byPid: new Map(),
    programs: new Set(),
    mods: new Map(),
    // WASIMODS-16: keep 16 compiled programs, not 8. realbench uses about 14 distinct programs, so with 8 python3 and clang were
    // compiled again on every run; owner's iPhone (STEPPROF v2, runs 2-3): 8 -> 6070/5950 ms, 16 -> 4760/4920 ms. A fresh compile
    // also runs slower (Safari tiers up again): build compute 1300 -> 740 ms, python 460 -> 335 ms
    keep: opts.modules || 16,
    sending: new Map(),
    mirrorGets: new Map(),
    refreshed: new Set(),
    idle: [],
    workerUrl: opts.workerUrl || WORKER_URL,
    closed: false,
    stats: { programs: 0, children: 0, received: 0, cached: 0, running: 0, mirror: 0 },
  };
  Object.defineProperty(srv.stats, 'now', { enumerable: true, get: () => running(srv) });
  srv.stats.shared = !!shared;
  srv.calls = !shared && opts.sid ? listenServiceWorker(srv) : null;
  return srv;
}

/** A fork of a served process (CHILD): its calls go through its own connection. */
function addChild(srv, d, link) {
  const pid = d.getUint32(0, true),
    prog = srv.byPid.get(d.getUint32(4, true));
  if (!prog) return link.conn.close();
  srv.stats.children++;
  prog.addKid(pid, link);
  // DASH-SPAWN: a fork that ran execve of a WebAssembly program is a NEW program with the same pid (its own connection,
  // often registered before this one's close is read): drop the pid only while it still names this program
  link.loop(() => {
    prog.links.delete(pid);
    prog.kidRun?.get(pid)?.onGone(); // X86-M5: an x86 fork whose stub ended (killed, or it ran execve): its Worker stops
    if (srv.byPid.get(pid) === prog) srv.byPid.delete(pid);
  });
}

/** HELLO, what a program's stub says first (inkwasi.c): its process, its buffer, its file, argv and env. */
const readHello = (d, bytes) => ({
  pid: d.getUint32(0, true),
  size: d.getUint32(4, true),
  base: Number(d.getBigUint64(8, true)),
  id: [16, 24, 32, 40, 48].map((o) => d.getBigUint64(o, true).toString(36)).join(':'),
  fsize: Number(d.getBigUint64(32, true)),
  info: bytes.slice(56),
});

function addProgram(srv, hello, link, t0) {
  const prog = new Program(srv, hello, link);
  // WASI-PROF (?wasiprof=1): per program phases, averaged over 20 programs, one line on the terminal (opts.profOut)
  if (srv.opts.profOut || srv.opts.profLog) prog.pf = profStart(srv, t0);
  srv.byPid.set(hello.pid, prog);
  srv.programs.add(prog);
  srv.stats.programs++;
  srv.stats.running = srv.programs.size;
  return prog;
}

/** Runs a program whose module `e` is there. */
async function startProgram(srv, prog, hello, e) {
  if (e.note) {
    if (srv.log) srv.log('catup: note line, then start');
    // item CAT-UPGRADE: one dim line, once (the stub is rewritten meanwhile)
    const line = '\x1b[2m' + e.note + '\x1b[0m';
    e.note = null;
    const c0 = prog.calls;
    await prog.print(line);
    prog.calls = c0; // CATUP-RETRY: the host's line is not a program call
  }
  prog.start = {
    prof: !!srv.opts.prof,
    pid: hello.pid,
    info: hello.info,
    key: e.key,
    module: e.module,
    bytes: e.js ? e.js.slice() : e.elf || null,
    x86: !!e.elf, // X86-M3: x86-worker.js, not inkwasi-worker.js
    slot: e.slot ? { ptr: e.slot.ptr, lit: e.slot.lit } : null,
    base: hello.base,
    size: hello.size,
    first: hello.first,
  };
  prog.step = 'module';
  if (srv.shared || srv.calls) return prog.launch(); // an error goes to the listener's catch
  return noWasi(srv, prog, hello);
}

/** NO-WASI: this page cannot run WebAssembly programs. BusyBox's or Alpine's own program of that name runs in its place. */
async function noWasi(srv, prog, hello) {
  if ((await runBusybox(prog, hello)) || (await runNative(prog, hello))) return;
  const name = prog.name();
  return prog.fail(
    `${name}: this browser cannot run WebAssembly programs on this page; install Alpine's build: apk add --native ${name}`,
    126,
  );
}

/** A connection from Linux: a program's stub or a fork of one. at0.prog: the program, for the cleanup when this throws. */
async function onConnection(srv, conn, at0) {
  const t0 = performance.now();
  const reader = new Reader(conn.readable),
    link = new Link(conn, reader);
  const close = () => {
    try {
      conn.close();
    } catch {}
  };
  let h = await reader.frame().catch(() => null),
    first = null;
  if (h && h.type === 6) {
    // SHORT-GREP: the stub's answer to the program's first questions (nr 1002), sent before its HELLO
    first = { r: Number(new DataView(h.p.buffer, h.p.byteOffset).getBigInt64(0, true)), out: h.p.slice(8) };
    h = await reader.frame().catch(() => null);
  }
  if (!h) return close();
  const d = new DataView(h.p.buffer, h.p.byteOffset, h.p.length);
  if (h.type === 2) return addChild(srv, d, link);
  if (h.type !== 1) return conn.close();
  const hello = readHello(d, h.p);
  hello.first = first;
  const prog = (at0.prog = addProgram(srv, hello, link, t0));
  const e = await findModule(srv, prog, hello, link, reader);
  if (!e) {
    prog.end();
    return close();
  }
  link.loop(() => prog.end());
  if (e.error) {
    if (e.absent && (await runBusybox(prog, hello))) return srv.log && srv.log(prog.name() + ': BusyBox, ' + e.error);
    return prog.fail('inkwasi: ' + e.error, 127);
  }
  return startProgram(srv, prog, hello, e);
}

function stopSpares(srv) {
  for (const w of srv.idle.splice(0))
    try {
      w.terminate();
    } catch {}
  dropX86Spare(srv);
}

/**
 * Serves InkShell's WebAssembly programs for the guest of `vsock` (an unkernel kernel's vm.vsock).
 * opts: port (1031), workerUrl (inkwasi-worker.js), sid (pages without cross-origin isolation: the
 * service worker session, see sw.js), wasiWorkerUrl, modules (compiled modules kept, 16), log(msg), prof (log each
 * program's phases in ms and its number of calls), fetchModule(sha256) -> Uint8Array | null (item M11d: the module
 * behind an apk stub, from the page's own site), onLost() (a program's Worker did not start: see stats).
 */
export function serveInkWasi(vsock, opts = {}) {
  const srv = newServer(opts);
  const listener = vsock.listen(opts.port || INKWASI_PORT, (conn) => {
    const at0 = {};
    onConnection(srv, conn, at0).catch((err) => {
      srv.log && srv.log('inkwasi: ' + err);
      if (at0.prog) at0.prog.end();
      try {
        conn.close();
      } catch {}
    });
  });
  return {
    stats: srv.stats,
    // item XEOS-MEM2: the device is short of memory (XeOS memory pressure): the spare Workers go; running programs keep theirs. The
    // kept compiled modules stay: clearing them left the next WebAssembly programs stuck in the test (xeos-mem2, Chromium).
    // ROOM-TRIM: all = also drop the compiled programs kept for a fast next start (they are compiled again when run, ~0.1-1 s)
    trim(all) {
      const workers = srv.idle.length,
        mods = all ? kept(srv) : 0;
      stopSpares(srv);
      if (all) {
        srv.mods.clear();
        srv.stats.cached = 0;
      }
      return { workers, mods };
    },
    close() {
      srv.closed = true;
      listener.close();
      if (srv.calls) srv.calls.close();
      for (const p of [...srv.programs]) p.end();
      stopSpares(srv);
    },
  };
}

export { stubOf, fromMirror }; // item CAT-UPGRADE: tests
