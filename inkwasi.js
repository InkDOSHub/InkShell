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
import { cwdSlot, fastKey, KNOWN, unpack, pack, jsProgram } from './wasi.js?v=66';

export const INKWASI_PORT = 1031;
const BUFSZ = 2 << 20; // the guest buffer's size (inkwasi.c BUFSZ): most a call may carry either way
// SharedArrayBuffer channel: Int32 [0] state (0 idle, 1 request, 2 reply), [1] to, [2] nr, [3] outLen, [4] dataLen,
// [5] gone, [6] out bytes; Float64 at 32: a[0..5], r; data at 128
const HDR = 128;
const isNode =
  typeof process !== 'undefined' && !!(process.versions && process.versions.node) && typeof window === 'undefined';

class Reader {
  constructor(rs) {
    this.r = rs.getReader();
    this.q = [];
    this.n = 0;
  }
  async need(n) {
    while (this.n < n) {
      const { value, done } = await this.r.read();
      if (done) return false;
      if (value.length) {
        this.q.push(value);
        this.n += value.length;
      }
    }
    return true;
  }
  take(n, into, at = 0) {
    const out = into || new Uint8Array(n);
    let o = 0;
    while (o < n) {
      const c = this.q[0],
        k = Math.min(c.length, n - o);
      out.set(c.subarray(0, k), at + o);
      o += k;
      if (k === c.length) this.q.shift();
      else this.q[0] = c.subarray(k);
    }
    this.n -= n;
    return out;
  }
  async head() {
    if (!(await this.need(8))) return null;
    const h = this.take(8),
      d = new DataView(h.buffer);
    return { len: d.getUint32(0, true), type: d.getUint32(4, true) };
  }
  async frame(into, at) {
    const h = await this.head();
    if (!h || !(await this.need(h.len))) return null;
    h.p = this.take(h.len, into && h.type === 3 ? into : null, at);
    return h;
  }
}

/** One guest process (a program's stub or a fork of it): its connection, one call at a time. */
class Link {
  constructor(conn, reader) {
    this.conn = conn;
    this.reader = reader;
    this.w = conn.writable.getWriter();
    this.closed = false;
    this.wait = null;
  }
  send(type, payload) {
    const b = new Uint8Array(8 + payload.length),
      d = new DataView(b.buffer);
    d.setUint32(0, payload.length, true);
    d.setUint32(4, type, true);
    b.set(payload, 8);
    return this.w.write(b).catch(() => {});
  }
  call(nr, a, data, outLen) {
    if (this.closed) return Promise.resolve({ closed: true });
    const dl = data ? data.length : 0,
      p = new Uint8Array(64 + dl),
      d = new DataView(p.buffer);
    d.setUint32(0, nr, true);
    d.setUint32(4, outLen, true);
    d.setUint32(8, dl, true);
    for (let i = 0; i < 6; i++) d.setBigInt64(16 + 8 * i, BigInt(Math.trunc(Number(a[i] || 0))), true);
    if (dl) p.set(data, 64);
    return new Promise((res) => {
      this.wait = res;
      this.send(17, p);
    });
  }
  /** Reads REPLY frames until the connection ends; then onEnd. */
  async loop(onEnd) {
    for (;;) {
      const f = await this.reader.frame().catch(() => null);
      if (!f) break;
      if (f.type === 5 && this.wait) {
        const d = new DataView(f.p.buffer, f.p.byteOffset),
          r = Number(d.getBigInt64(0, true)),
          w = this.wait;
        // READ-COPY (20/12): a view, not a copy: f.p is this frame's own new array (Reader.take); a 1 MiB read was copied once more here
        // [Node 64 MB WASM cat > /dev/null: median 303 -> 211 ms]
        this.wait = null;
        w({ r, out: f.p.length > 8 ? f.p.subarray(8) : null });
      }
    }
    this.closed = true;
    if (this.wait) {
      const w = this.wait;
      this.wait = null;
      w({ closed: true });
    }
    try {
      this.conn.close();
    } catch {}
    onEnd();
  }
}

/** A program: its main process and the forks it drives. */
class Program {
  constructor(srv, pid, link, info) {
    this.srv = srv;
    this.pid = pid;
    this.links = new Map([[pid, link]]);
    this.kidWait = new Map();
    this.info = info;
    this.ended = false;
    this.runner = null;
    this.calls = 0;
    this.exited = false;
    this.tries = 0;
    this.t0 = performance.now();
    this.msgs = 0;
    this.step = 'hello';
  }
  kid(pid) {
    const l = this.links.get(pid);
    if (l) return Promise.resolve(l);
    return new Promise((res) => {
      const t = setTimeout(() => {
        this.kidWait.delete(pid);
        res(null);
      }, 15000);
      this.kidWait.set(pid, (l2) => {
        clearTimeout(t);
        res(l2);
      });
    });
  }
  addKid(pid, link) {
    this.links.set(pid, link);
    this.srv.byPid.set(pid, this);
    const w = this.kidWait.get(pid);
    if (w) {
      this.kidWait.delete(pid);
      w(link);
    }
  }
  /** One call of process `to` (this program or a fork of it) -> { r, out } or { gone: true }. */
  async request(to, nr, a, data, outLen) {
    if (to === this.pid) this.calls++;
    const pf = this.pf,
      c0 = pf ? performance.now() : 0;
    if (pf && to === this.pid && this.calls === 1) pf.first = c0;
    if (pf && nr === 231) pf.exit = c0;
    if (nr === 231) {
      if (to === this.pid) this.exited = true;
      const l = this.links.get(to);
      if (l) l.call(231, a, null, 0);
      return { r: 0, out: null };
    } // exit_group: no answer comes
    const link = to === this.pid ? this.links.get(to) : await this.kid(to);
    if (!link) return { gone: true };
    const rep = await link.call(nr, a, data, outLen);
    if (pf) {
      const ms = performance.now() - c0;
      pf.cn++;
      pf.cms += ms;
      if (pf.nr) {
        const o = pf.nr[nr] || (pf.nr[nr] = [0, 0, 0]);
        o[0]++;
        o[1] += ms;
        if (ms > 1) o[2] += ms;
      }
    } // STEPPROF-SPLIT: per call kind: count, ms, ms of the calls over 1 ms
    if (rep.closed) return nr === 59 && to !== this.pid ? { r: 0, out: null } : { gone: true }; // execve worked: the stub became the program
    return rep;
  }
  argv0() {
    return new TextDecoder().decode(this.info).split('\0')[1] || '?';
  }
  end() {
    if (this.ended) return;
    this.ended = true;
    if (this.pf) profEnd(this.srv, this.pf, this.calls, this.hio, this);
    // DASH-SPAWN: a pid may already be a new program's (a fork that ran execve)
    for (const p of this.links.keys()) if (this.srv.byPid.get(p) === this) this.srv.byPid.delete(p);
    this.srv.programs.delete(this);
    this.srv.stats.running = this.srv.programs.size;
    const w = this.runner;
    this.runner = null;
    if (!w) return;
    // WORKER-REUSE: a program that called exit_group ends here (its stub's connection closed) just BEFORE its Worker posts
    // "done"; that Worker goes back to srv.idle when "done" comes (onMessage), not killed: the next program skips a Worker start
    if (this.exited && w.prog === this && !this.srv.closed) {
      this.last = w;
      setTimeout(() => {
        if (w.prog === this) {
          w.prog = null;
          try {
            w.terminate();
          } catch {}
        }
      }, 5000);
      return;
    }
    try {
      w.terminate();
    } catch {} // killed (Ctrl-C) or its machine went away: mid computation too
  }
}

/** WASI-PROF: adds one program's phases; every 20 programs prints the averages (ms) on the terminal. */
function profEnd(srv, pf, calls, hio, prog) {
  const now = performance.now(),
    a = srv.pfAcc || (srv.pfAcc = { n: 0, gap: 0, hello: 0, start: 0, run: 0, end: 0, calls: 0, cn: 0, cms: 0 });
  if (!pf.launch || !pf.first || !pf.exit) {
    srv.pfLast = now;
    return;
  } // killed or failed: not a normal run
  // STEPPROF (?wasiprof=2): one record per program for unkernel.js, which sums them per realbench step
  if (srv.opts.profLog) {
    srv.opts.profLog.push({
      name: prog ? prog.argv0().split('/').pop() : '?',
      t0: pf.t0,
      first: pf.first,
      exit: pf.exit,
      end: now,
      calls,
      cn: pf.cn,
      cms: pf.cms,
      comp: pf.comp || 0,
      nr: pf.nr || null,
    });
    if (srv.opts.profLog.length > 20000) srv.opts.profLog.splice(0, 10000);
  }
  if (!srv.opts.profOut) return;
  a.n++;
  a.gap += pf.gap;
  a.hello += pf.hello;
  a.start += pf.first - pf.launch;
  a.run += pf.exit - pf.first;
  a.end += now - pf.exit;
  a.calls += calls;
  a.cn += pf.cn;
  a.cms += pf.cms;
  srv.pfLast = now;
  if (hio)
    for (const nr in hio.ops) {
      const o = hio.ops[nr];
      a.wk = (a.wk || 0) + o.wake;
      a.wkn = (a.wkn || 0) + o.n;
      (a.nr || (a.nr = {}))[nr] = ((a.nr || {})[nr] || 0) + o.n;
    }
  if (a.n < 20) return;
  const f = (x) => (x / a.n).toFixed(1);
  const W = srv.pfW || {},
    top = Object.entries(a.nr || {})
      .sort((x, y) => y[1] - x[1])
      .slice(0, 8)
      .map(([k, v]) => k + 'x' + (v / a.n).toFixed(1))
      .join(' ');
  srv.opts.profOut(
    `wasiprof ${srv.shared ? 'SharedArrayBuffer' : 'service-worker'} path (isolated ` +
      `${typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated ? 'yes' : 'no'}), wake per call: ` +
      `Worker->page ${a.wkn ? (a.wk / a.wkn).toFixed(2) : '?'} ms, page->Worker ` +
      `${W.hwn ? (W.hw / W.hwn).toFixed(2) : '?'} ms | calls per program (x86 nr x count): ${top}`,
  );
  srv.pfW = null;
  srv.opts.profOut(
    `wasiprof ${a.n} programs, average ms: before ${f(a.gap)} (Linux: shell, fork, exec, connect) | hello ` +
      `${f(a.hello)} | start ${f(a.start)} (Worker, instantiate) | run ${f(a.run)} ` +
      `(${(a.calls / a.n).toFixed(1)} calls, ${(a.cn ? a.cms / a.cn : 0).toFixed(2)} ms each over the bridge) | end ${f(a.end)}`,
  );
  srv.pfAcc = null;
}

/** A compiled program: its Module, the key/slot wasi.js uses and, for a JS program, its bytes. */
async function compileEntry(bytes, key) {
  const module = await WebAssembly.compile(bytes);
  const k = KNOWN[fastKey(bytes)];
  // a JS program (inkvideo: only a custom section naming it) runs as JS in the Worker: it needs its bytes
  return { module, key, slot: k !== undefined ? k : cwdSlot(bytes), js: jsProgram(bytes) ? bytes : null };
}

/* Item M11d: a stub that apk installs for a big catalog file this page's site also serves (catalog/mirror.txt):
   the 8-byte wasm header and one custom section "inksoc.mirror" whose text is "SHA256 SIZE NAME". The real module
   comes from opts.fetchModule(sha256) (the page fetches it from its own site, outside the guest channels), is checked
   against the sha256 and size, compiled once and kept by sha256 (every stub of that file shares it). */
const STUB = 'inksoc.mirror';
function stubOf(b) {
  if (b.length < 12 || b.length > 4096 || b[8] !== 0) return null;
  let i = 9,
    n = 0,
    sh = 0;
  for (;;) {
    const x = b[i++];
    n |= (x & 127) << sh;
    sh += 7;
    if (!(x & 128)) break;
    if (sh > 21) return null;
  }
  const end = i + n,
    nl = b[i++];
  if (end > b.length || nl !== STUB.length || new TextDecoder().decode(b.subarray(i, i + nl)) !== STUB) return null;
  const m = /^([0-9a-f]{64}) (\d+) ?(\S*)/.exec(new TextDecoder().decode(b.subarray(i + nl, end)));
  return m ? { sha: m[1], size: +m[2], name: m[3] || '?' } : null;
}
const hex = (buf) => Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, '0')).join('');
/* Item CAT-UPGRADE: a catalog update changes a file's sha256, so an installed stub can name a build the mirror no longer has.
   Then (1) the catalog in the guest (opts.catalogSha(name)) names the new build: if the mirror has it, run that and let the guest
   rewrite the stub (opts.refreshStub(name, true) = "apk add NAME", mirror only); (2) else the guest installs the real file from
   the release URL (opts.refreshStub(name, false) = "apk add --no-mirror NAME"); this run stops with a message, the next one runs. */
async function fromMirror(srv, stub, remember) {
  const key = 'sha:' + stub.sha,
    have = srv.mods.get(key);
  if (have) return have;
  if (!srv.mirrorGets.has(key))
    srv.mirrorGets.set(
      key,
      (async () => {
        const o = srv.opts,
          again = `run: apk del ${stub.name} && apk add --no-mirror ${stub.name}`;
        const get = (sha) =>
          o.fetchModule(sha).catch((err) => {
            throw new Error(`${stub.name}: this page's mirror failed (${(err && err.message) || err}); ${again}`);
          });
        const L = (m) => srv.log && srv.log(`catup ${stub.name}: ${m}`); // item CATUP-LOOP: each step in the page console
        L('mirror ' + stub.sha.slice(0, 8));
        let bytes = o.fetchModule ? await get(stub.sha) : null,
          sha = stub.sha,
          size = stub.size,
          note = null;
        L('mirror bytes ' + (bytes ? bytes.length : 'none'));
        // item CAT-NEWER: the catalog names a newer build while the mirror still has the stub's old one (iPhone 11/12: sqlite
        // kept the build with the temp-file trap after #520): run the catalog's build and refresh the stub in the background
        const cn = bytes && o.catalogNow ? o.catalogNow(stub.name) : null;
        if (cn && cn !== stub.sha) {
          const nb = await o.fetchModule(cn).catch(() => null);
          L('catalog now ' + cn.slice(0, 8) + ', mirror bytes ' + (nb ? nb.length : 'none'));
          if (nb) {
            bytes = nb;
            sha = cn;
            size = nb.length;
            note = `${stub.name}: updated to the new catalog version`;
            if (o.refreshStub && !(srv.refreshed ||= new Set()).has(stub.name)) {
              srv.refreshed.add(stub.name);
              Promise.resolve(o.refreshStub(stub.name, true)).catch(() => {});
            }
          }
        }
        if (!bytes && o.fetchModule && o.catalogSha) {
          // the stub's build left the mirror: the catalog's newer one?
          const cs = await Promise.resolve(o.catalogSha(stub.name)).catch((err) => {
            L('catalogSha error ' + ((err && err.message) || err));
            return null;
          });
          L('catalog says ' + (cs ? cs.slice(0, 8) : 'none'));
          if (cs && cs !== stub.sha && (bytes = await get(cs))) {
            sha = cs;
            size = bytes.length;
            note = `${stub.name}: updated to the new catalog version`;
            // item CATUP-LOOP: once per page per program; the refresh runs apk, whose own commands can be these same stale stubs
            if (o.refreshStub && !(srv.refreshed ||= new Set()).has(stub.name)) {
              srv.refreshed.add(stub.name);
              Promise.resolve(o.refreshStub(stub.name, true)).catch(() => {});
            }
          }
        }
        if (!bytes && o.refreshStub && !(srv.refreshed ||= new Set()).has(stub.name)) {
          // no newer build in the mirror: the real file from its release URL (once per page)
          srv.refreshed.add(stub.name);
          // item CATUP-LOOP: never hold the command for the download (up to 4 min, the iPhone looked frozen): it goes on in the background
          Promise.resolve(o.refreshStub(stub.name, false)).then(
            (r) => L('release download ' + (r && r.ok ? 'done' : 'failed: ' + (r && r.msg))),
            () => {},
          );
          throw new Error(
            `${stub.name}: the mirror no longer has this build; downloading the current one from its release ` +
              `page in the background, run the command again in a minute (or: apk add --no-mirror ${stub.name})`,
          );
        }
        if (!bytes)
          throw new Error(
            `${stub.name}: installed from this page's mirror, which does not have it now (sha256 ${stub.sha.slice(0, 12)}); ${again}`,
          );
        L('got ' + bytes.length + ' bytes, checking');
        const got = hex(await crypto.subtle.digest('SHA-256', bytes));
        if (bytes.length !== size || got !== sha)
          throw new Error(`${stub.name}: checksum mismatch from this page's mirror (${got}); ${again}`);
        srv.stats.mirror++;
        const e = await compileEntry(bytes, 'uk:sha:' + sha);
        e.note = note;
        L('compiled');
        remember('sha:' + sha, e);
        if (sha !== stub.sha) remember(key, e); // item CATUP-LOOP: the old stub runs the new build at once, no second lookup
        return e;
      })().finally(() => srv.mirrorGets.delete(key)),
    );
  return srv.mirrorGets.get(key);
}

let nodeWorker = null; // node:worker_threads' Worker, loaded once

/** WASM-MANY: a Worker ends after this many programs. The memory of an ended program (8 MB for a small one) stays with its Worker until that
 *  Worker cleans up, and no other one can: Chromium has room for about 124 per page, then no program starts ("Cannot allocate Wasm memory"). */
const MAX_RUNS = 8;

/** A program Worker (inkwasi-worker.js) whose messages go to the program it runs now (w.prog). */
async function newWorker(workerUrl) {
  let w;
  if (isNode) {
    if (!nodeWorker) nodeWorker = (await import('node:worker_threads')).Worker;
    w = new nodeWorker(workerUrl);
    w.on('message', (m) => w.prog && w.prog.onMessage(m));
    w.on('error', () => {
      w.dead = true;
      if (w.prog) w.prog.onMessage({ type: 'done', code: 134, dead: true });
    });
  } else {
    w = new Worker(workerUrl, { type: 'module' });
    w.onmessage = (e) => w.prog && w.prog.onMessage(e.data);
    // SPARE-DEAD (term-snap [CI-WebKit]): WebKit can refuse a module Worker for a moment; a spare that failed so (no program yet)
    // is marked dead and never given a program: before, the next program waited forever on it (0 calls, no message)
    w.onerror = (e) => {
      if (e && e.preventDefault) e.preventDefault();
      w.dead = true;
      if (w.prog)
        w.prog.onMessage({ type: 'done', code: 134, dead: true, why: (e && (e.message || e.filename)) || 'error' });
    };
  }
  w.prog = null;
  return w;
}

/** Runs `prog` in a Worker with a SharedArrayBuffer channel (Node; pages that are cross-origin isolated).
 *  Workers whose program ended by itself are kept (srv.idle, 2 at most) for the next one: no Worker start, wasi.js already loaded. */
async function runShared(prog, start, srv) {
  const sab = new SharedArrayBuffer(HDR + BUFSZ),
    ctl = new Int32Array(sab, 0, 8),
    f64 = new Float64Array(sab, 32, 7),
    data = new Uint8Array(sab, HDR);
  let w = srv.idle.pop();
  while (w && w.dead) {
    try {
      w.terminate();
    } catch {}
    w = srv.idle.pop();
  }
  if (!w) w = await newWorker(srv.workerUrl);
  if (prog.ended) {
    srv.idle.push(w);
    return;
  }
  w.prog = prog;
  prog.runner = w;
  prog.step = 'worker';
  if (!srv.idle.length)
    newWorker(srv.workerUrl).then(
      (x) => {
        if (srv.closed || srv.idle.length >= 2) x.terminate();
        else if (!x.dead) srv.idle.push(x);
      },
      () => {},
    ); // a spare for the next program
  w.postMessage({ ...start, sab });
  // BRIDGE-IO (opt-in, srv.opts.prof): host side counters per call kind: worker -> host wake, copy in, guest round trip (vsock, stub, kernel), copy out
  const ts = new Float64Array(sab, 88, 5),
    HP = srv.opts.prof ? (prog.hio = { ops: {}, wake: 0 }) : null,
    epoch = () => performance.timeOrigin + performance.now();
  for (;;) {
    // answer the program's calls; the worker sleeps in Atomics.wait meanwhile (it resets 2 -> 0 without a notify: one page wake per call)
    const s = Atomics.load(ctl, 0);
    if (s !== 1) {
      const r = Atomics.waitAsync(ctl, 0, s, 2000);
      if (r.async) await r.value;
      if (prog.ended) return;
      continue;
    }
    const h0 = HP ? performance.now() : 0,
      wk = HP ? epoch() - ts[0] : 0;
    const to = ctl[1],
      nr = ctl[2],
      outLen = Math.min(ctl[3], BUFSZ),
      dl = ctl[4];
    const a = Array.from(f64.subarray(0, 6)),
      d = dl ? data.slice(0, dl) : null;
    const h1 = HP ? performance.now() : 0;
    prog.step = 'call ' + nr;
    const rep = await prog.request(to, nr, a, d, outLen);
    prog.step = 'answered ' + nr;
    const h2 = HP ? performance.now() : 0;
    if (rep.gone) ctl[5] = 1;
    else {
      ctl[5] = 0;
      f64[6] = rep.r;
      const n = rep.out ? Math.min(rep.out.length, BUFSZ) : 0;
      if (n) data.set(rep.out.subarray(0, n));
      ctl[6] = n;
    }
    if (HP) {
      const h3 = performance.now(),
        o = HP.ops[nr] || (HP.ops[nr] = { n: 0, wake: 0, in: 0, req: 0, out: 0 });
      o.n++;
      o.wake += wk;
      o.in += h1 - h0;
      o.req += h2 - h1;
      o.out += h3 - h2;
      ts[1] = epoch();
    }
    Atomics.store(ctl, 0, 2);
    Atomics.notify(ctl, 0);
  }
}

/** Runs `prog` in wasi-worker.js, its calls through the service worker to this host's BroadcastChannel (pages that are not isolated). */
function runViaServiceWorker(prog, start, srv) {
  const w = new Worker(srv.opts.wasiWorkerUrl || 'wasi-worker.js?v=140', { type: 'module' });
  prog.runner = w;
  w.onmessage = (e) => prog.onMessage(e.data);
  w.onerror = (e) => {
    if (e && e.preventDefault) e.preventDefault();
    prog.onMessage({ type: 'done', code: 134, dead: true, why: (e && (e.message || e.filename)) || 'error' });
  };
  w.postMessage({
    pid: prog.pid,
    sid: srv.opts.sid,
    info: prog.info,
    bytes: start.bytes || null,
    key: start.key,
    module: start.module,
    base: start.base,
    size: start.size,
    slots: [[start.key, start.slot]],
    spawn: 1,
  });
}

/** The service worker's requests ({op:"call"|"wait", pid, nr, a, outLen} + data) -> answers, as worker.js gives them. */
function listenServiceWorker(srv) {
  const bc = new BroadcastChannel('inkshell-wasi-' + srv.opts.sid),
    inflight = new Map(),
    last = new Map();
  const reply = (id, h, data) => {
    const b = pack(h, data);
    bc.postMessage({ id, body: b.buffer }, [b.buffer]);
  };
  const answer = (id, res) => {
    if (res.gone) reply(id, { gone: 1 });
    else reply(id, { r: res.r }, res.out);
  };
  bc.onmessage = async (e) => {
    const { id, body } = e.data,
      { h, out } = unpack(new Uint8Array(body));
    // DASH-SPAWN: a call to a fork right after fork (chdir, dup2) can come before the fork's own connection: the program
    // that forked it (h.by) waits for it (Program.kid, as the SharedArrayBuffer path does), not an immediate "gone"
    const prog = srv.byPid.get(h.pid) || (h.by ? srv.byPid.get(h.by) : undefined);
    if (h.op === 'call') {
      if (!prog) {
        last.delete(h.pid);
        reply(id, { gone: 1 });
        return;
      }
      // item M19: the Worker sends a call again when its request failed; the same seq is the same call (not made twice)
      const l = last.get(h.pid),
        f0 = inflight.get(h.pid);
      if (h.seq && l && l.seq === h.seq) {
        answer(id, l.res);
        return;
      }
      if (!(h.seq && f0 && f0.seq === h.seq))
        inflight.set(h.pid, {
          seq: h.seq,
          p: prog.request(h.pid, h.nr, h.a || [], out.length ? out : null, h.outLen || 0),
        });
    }
    const f = inflight.get(h.pid);
    if (!f) {
      reply(id, { gone: 1 });
      return;
    }
    let timer;
    const res = await Promise.race([
      f.p,
      new Promise((r) => {
        timer = setTimeout(() => r(null), 12000);
      }),
    ]);
    clearTimeout(timer); // REPLY-MEM: a timer left running kept the answer (up to 2 MB) in memory for 12 s
    if (!res) {
      reply(id, { pending: 1 });
      return;
    }
    if (inflight.get(h.pid) === f) inflight.delete(h.pid);
    if (f.seq) {
      last.delete(h.pid);
      last.set(h.pid, { seq: f.seq, res });
      while (last.size > 64) last.delete(last.keys().next().value);
    }
    answer(id, res);
  };
  return bc;
}

/**
 * Serves InkShell's WebAssembly programs for the guest of `vsock` (an unkernel kernel's vm.vsock).
 * opts: port (1031), workerUrl (inkwasi-worker.js), sid (pages without cross-origin isolation: the
 * service worker session, see sw.js), wasiWorkerUrl, modules (compiled modules kept, 8), log(msg), prof (log each
 * program's phases in ms and its number of calls), fetchModule(sha256) -> Uint8Array | null (item M11d: the module
 * behind an apk stub, from the page's own site).
 */
// OFFLINE-WORKER: the page names it in its service worker keep list, so programs start offline on the next visit
export const WORKER_URL = new URL('./inkwasi-worker.js?v=45', import.meta.url); // a URL (node:worker_threads needs one)

export function serveInkWasi(vsock, opts = {}) {
  const port = opts.port || INKWASI_PORT;
  const workerUrl = opts.workerUrl || WORKER_URL;
  const shared = isNode || (typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated);
  const srv = {
    opts,
    shared,
    log: opts.log,
    byPid: new Map(),
    programs: new Set(),
    mods: new Map(),
    sending: new Map(),
    mirrorGets: new Map(),
    refreshed: new Set(),
    idle: [],
    workerUrl,
    closed: false,
    stats: { programs: 0, children: 0, received: 0, cached: 0, running: 0, mirror: 0 },
  };
  // TERM-SNAP diagnostics: the running programs (JSON of stats lists them): how far each got
  Object.defineProperty(srv.stats, 'now', {
    enumerable: true,
    get: () =>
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
      })),
  });
  srv.stats.shared = !!shared;
  const bc = !shared && opts.sid ? listenServiceWorker(srv) : null;
  // WASIMODS-16: keep 16 compiled programs, not 8. realbench uses about 14 distinct programs, so with 8 python3 and clang were
  // compiled again on every run; owner's iPhone (STEPPROF v2, runs 2-3): 8 -> 6070/5950 ms, 16 -> 4760/4920 ms. A fresh compile
  // also runs slower (Safari tiers up again): build compute 1300 -> 740 ms, python 460 -> 335 ms
  const keep = opts.modules || 16;
  // MOD-CACHE-FIX: keep counts compiled modules, not keys: a catalog program is kept under two keys (the stub's id and its
  // sha), so counting keys kept only about 4 programs (owner's iPad: python3 recompiled after a few other programs, +0.4 s)
  const kept = () => new Set(srv.mods.values()).size;
  const remember = (id, e) => {
    srv.mods.delete(id);
    srv.mods.set(id, e);
    while (kept() > keep) srv.mods.delete(srv.mods.keys().next().value);
    srv.stats.cached = kept();
  };

  const onConn = async (conn, at0) => {
    // at0.prog: the program, for the cleanup when this throws
    const T0 = performance.now();
    const reader = new Reader(conn.readable),
      link = new Link(conn, reader);
    const h = await reader.frame().catch(() => null);
    if (!h) {
      try {
        conn.close();
      } catch {}
      return;
    }
    const d = new DataView(h.p.buffer, h.p.byteOffset, h.p.length);
    if (h.type === 2) {
      // a fork of a served process
      const pid = d.getUint32(0, true),
        ppid = d.getUint32(4, true),
        prog = srv.byPid.get(ppid);
      if (!prog) {
        conn.close();
        return;
      }
      srv.stats.children++;
      prog.addKid(pid, link);
      // DASH-SPAWN: a fork that ran execve of a WebAssembly program is a NEW program with the same pid (its own connection,
      // often registered before this one's close is read): drop the pid only while it still names this program
      link.loop(() => {
        prog.links.delete(pid);
        if (srv.byPid.get(pid) === prog) srv.byPid.delete(pid);
      });
      return;
    }
    if (h.type !== 1) {
      conn.close();
      return;
    }
    const pid = d.getUint32(0, true),
      size = d.getUint32(4, true),
      base = Number(d.getBigUint64(8, true));
    const id = [16, 24, 32, 40, 48].map((o) => d.getBigUint64(o, true).toString(36)).join(':'),
      fsize = Number(d.getBigUint64(32, true));
    const info = h.p.slice(56);
    const prog = (at0.prog = new Program(srv, pid, link, info));
    // WASI-PROF (?wasiprof=1): per program phases, averaged over 20 programs, one line on the terminal (opts.profOut)
    if (opts.profOut || opts.profLog)
      prog.pf = {
        nr: opts.profLog ? {} : null,
        t0: T0,
        gap: srv.pfLast ? T0 - srv.pfLast : 0,
        hello: performance.now() - T0,
        launch: 0,
        first: 0,
        exit: 0,
        cn: 0,
        cms: 0,
        comp: 0,
      };
    srv.byPid.set(pid, prog);
    srv.programs.add(prog);
    srv.stats.programs++;
    srv.stats.running = srv.programs.size;
    const fail = async (msg, code) => {
      // a message on the program's stderr, then exit
      const b = new TextEncoder().encode(msg + '\n');
      await prog.request(pid, 1, [2, base, b.length], b, 0);
      await prog.request(pid, 231, [code]);
      prog.end();
    };
    // the module: compiled already for this file version, or sent now (once, also for simultaneous starts)
    let e = srv.mods.get(id);
    if (!e && srv.sending.has(id)) e = await srv.sending.get(id);
    if (e) {
      remember(id, e);
      link.send(16, new Uint8Array([0, 0, 0, 0]));
    } else {
      const c0 = performance.now(); // STEPPROF: this program's module came now (sent by the guest or fetched from the mirror) and was compiled
      // INKWASI-FAIL: no memory for the module: "0" = nothing to send, so the stub takes the message and the exit below
      // (before: it threw here, and every later start of this file waited for this one forever)
      let bytes = null;
      try {
        bytes = new Uint8Array(fsize);
      } catch {}
      let done;
      srv.sending.set(
        id,
        new Promise((r) => {
          done = r;
        }),
      );
      link.send(16, new Uint8Array([bytes ? 1 : 0, 0, 0, 0]));
      let at = 0,
        ok = !bytes;
      while (bytes) {
        const f = await reader.frame(bytes, at).catch(() => null);
        if (!f) break;
        if (f.type === 3) {
          if (at + f.len > fsize) break;
          at += f.len;
          continue;
        }
        if (f.type === 4) {
          ok = at === fsize;
          break;
        }
      }
      e = bytes
        ? null
        : {
            error: `not enough memory in this page for ${prog.argv0().split('/').pop()} (${Math.ceil(fsize / 1048576)} MB)`,
          };
      if (ok && bytes) {
        srv.stats.received++;
        try {
          const stub = stubOf(bytes);
          e = stub ? await fromMirror(srv, stub, remember) : await compileEntry(bytes, 'uk:' + id);
          remember(id, e);
        } catch (err) {
          e = { error: String((err && err.message) || err) };
        }
      }
      srv.sending.delete(id);
      done(e && !e.error ? e : null);
      if (prog.pf) prog.pf.comp = performance.now() - c0;
      if (!ok) {
        prog.end();
        try {
          conn.close();
        } catch {}
        return;
      }
    }
    link.loop(() => prog.end());
    if (e.error) {
      await fail('inkwasi: ' + e.error, 127);
      return;
    }
    if (e.note && srv.log) srv.log('catup: note line, then start');
    if (e.note) {
      // item CAT-UPGRADE: one dim line, once (the stub is rewritten meanwhile)
      const nb = new TextEncoder().encode('\x1b[2m' + e.note + '\x1b[0m\n');
      e.note = null;
      const c0 = prog.calls;
      await prog.request(pid, 1, [2, base, nb.length], nb, 0);
      prog.calls = c0; // CATUP-RETRY: the host's line is not a program call
    }
    prog.onMessage = (m) => {
      // the program ended by itself: its Worker can run the next one
      prog.msgs++;
      prog.lastMsg = m && m.type;
      if (m && m.type === 'prof' && m.io && opts.profOut) {
        const W = srv.pfW || (srv.pfW = { hw: 0, hwn: 0 });
        W.hw += m.io.hw || 0;
        W.hwn += m.io.hwn || 0;
      }
      if (m && m.type === 'prof' && srv.log) {
        srv.log(`${prog.argv0()}: ${m.marks}`);
        if (m.io) srv.log(`${prog.argv0()}: IO ${JSON.stringify({ ...m.io, host: prog.hio || null })}`);
      }
      if (m && m.type === 'done' && prog.ended && prog.last) {
        // WORKER-REUSE: see Program.end
        const w = prog.last;
        prog.last = null;
        if (w.prog !== prog) return;
        w.prog = null;
        w.runs = (w.runs || 0) + 1; // WASM-MANY: the memory of every ended program stays with its Worker, see MAX_RUNS
        if (!m.dead && !srv.closed && srv.idle.length < 2 && w.runs < MAX_RUNS) srv.idle.push(w);
        else
          try {
            w.terminate();
          } catch {}
        return;
      }
      if (!m || m.type !== 'done' || prog.ended) return;
      const w = prog.runner;
      if (!prog.exited) {
        // item M19: the Worker died (or ended) without exit_group: the stub would wait for a call forever
        srv.stats.lost = (srv.stats.lost || 0) + 1;
        srv.log &&
          srv.log(
            `${prog.argv0()}: Worker ended without exit ` +
              `(${m.dead ? 'error: ' : 'code ' + m.code + ' '}${m.why || ''}) after ${prog.calls} calls, try ${prog.tries + 1}`,
          );
        if (w) {
          try {
            w.terminate();
          } catch {}
          w.prog = null;
          prog.runner = null;
        }
        // never ran: start it again. CATUP-RETRY (catup-page [CI-WebKit], 3 of 30 red): right after a catalog upgrade (a 9 MB fetch +
        // compile) WebKit refuses module Workers for a moment ("Importing a module script failed"); 50/100 ms retries all fell in that
        // moment, so the waits grow: 200 ms, 800 ms, 2 s (3 retries)
        if ((m.dead || m.code === -1) && !prog.calls && prog.tries < 3 && !srv.closed) {
          prog.tries++;
          srv.stats.restarts = (srv.stats.restarts || 0) + 1;
          setTimeout(launch, [200, 800, 2000][prog.tries - 1]);
          return;
        }
        prog.request(pid, 231, [m.code || 134]);
        prog.end();
        return;
      }
      if (w) {
        w.runs = (w.runs || 0) + 1;
        w.prog = null;
        prog.runner = null;
        if (!m.dead && !srv.closed && srv.idle.length < 2 && w.runs < MAX_RUNS) srv.idle.push(w);
        else
          try {
            // WORKER-END: now, not in Program.end's 5 s: short programs in a row left up to 30 such Workers waiting, with 8 memories
            // each, and in Chromium the next program found no room (14 of 20 times 300 programs)
            w.terminate();
          } catch {}
      }
      prog.end();
    };
    const start = {
      prof: !!opts.prof,
      pid,
      info,
      key: e.key,
      module: e.module,
      bytes: e.js ? e.js.slice() : null,
      slot: e.slot ? { ptr: e.slot.ptr, lit: e.slot.lit } : null,
      base,
      size,
    };
    prog.step = 'module';
    const launch = async () => {
      if (prog.ended) return;
      prog.step = 'launch';
      if (prog.pf && !prog.pf.launch) prog.pf.launch = performance.now();
      // INKWASI-FAIL: a Worker or its call buffer refused (no memory): the stub still waits for a call, so tell it and end it
      try {
        if (shared) await runShared(prog, start, srv);
        else runViaServiceWorker(prog, start, srv);
      } catch (err) {
        srv.log && srv.log('launch: ' + err);
        if (!prog.ended) await fail('inkwasi: could not start this program: ' + ((err && err.message) || err), 126);
      }
    };
    if (shared || bc)
      await launch(); // an error goes to the listener's catch
    else
      await fail(
        'inkwasi: this page cannot run WebAssembly programs (no SharedArrayBuffer and no service worker session)',
        126,
      );
  };
  const listener = vsock.listen(port, (conn) => {
    const at0 = {};
    onConn(conn, at0).catch((err) => {
      srv.log && srv.log('inkwasi: ' + err);
      if (at0.prog) at0.prog.end();
      try {
        conn.close();
      } catch {}
    });
  });
  return {
    stats: srv.stats,
    // item XEOS-MEM2: the device is short of memory (XeOS memory pressure): drop the spare Workers and the compiled modules kept
    // for the next run; running programs keep theirs, the next run compiles again (~0.1-1 s)
    // item XEOS-MEM2: memory pressure: the spare Workers go. The kept compiled modules (8 at most) stay: clearing them left the
    // next WebAssembly programs stuck in the test (xeos-mem2, Chromium)
    // ROOM-TRIM: all = also drop the compiled programs kept for a fast next start (they are compiled again when run)
    trim(all) {
      const workers = srv.idle.length,
        mods = all ? kept() : 0;
      for (const w of srv.idle.splice(0))
        try {
          w.terminate();
        } catch {}
      if (all) {
        srv.mods.clear();
        srv.stats.cached = 0;
      }
      return { workers, mods };
    },
    close() {
      srv.closed = true;
      listener.close();
      if (bc) bc.close();
      for (const p of [...srv.programs]) p.end();
      for (const w of srv.idle.splice(0))
        try {
          w.terminate();
        } catch {}
    },
  };
}

export { stubOf, fromMirror }; // item CAT-UPGRADE: tests
