// The compiled programs of inkwasi.js: which are kept, a file that Linux sends, and the programs of this page's mirror.
import { inBusybox } from './inkwasi-busybox.js?v=2';
import { cwdSlot, fastKey, KNOWN, jsProgram } from './wasi.js?v=70';

// MOD-CACHE-FIX: keep counts compiled modules, not keys: a catalog program is kept under two keys (the stub's id and its
// sha), so counting keys kept only about 4 programs (owner's iPad: python3 recompiled after a few other programs, +0.4 s)
export const kept = (srv) => new Set(srv.mods.values()).size;
export function remember(srv, id, e) {
  srv.mods.delete(id);
  srv.mods.set(id, e);
  while (kept(srv) > srv.keep) srv.mods.delete(srv.mods.keys().next().value);
  srv.stats.cached = kept(srv);
}
const reason = (err) => (err && err.message) || err;

/** The bytes of a file from its stub, into `bytes`; false when the connection ended or they are not as many as said. */
async function readFile(reader, bytes) {
  for (let at = 0; ; ) {
    const f = await reader.frame(bytes, at).catch(() => null);
    if (!f) return false;
    if (f.type === 3) {
      if (at + f.len > bytes.length) return false;
      at += f.len;
    } else if (f.type === 4) return at === bytes.length;
  }
}

// OFFLINE-GREP: how long a program that BusyBox has too waits for its module, from the start of the download (which goes on)
const MIRROR_WAIT = 5000;

/** The error of a module that is not to be had now, though nothing is wrong with it: BusyBox may answer (inkwasi-busybox.js). */
const absent = (msg) => Object.assign(new Error(msg), { absent: true });

/** The module behind a stub; for a program that BusyBox has too, only if it comes soon. */
async function mirrored(srv, id, stub, name) {
  const got = fromMirror(srv, stub, (key, x) => remember(srv, key, x)).then((e) => {
    remember(srv, id, e);
    return e;
  });
  if (!inBusybox(name)) return got;
  const since = srv.mirrorGets.get('sha:' + stub.sha)?.since ?? performance.now();
  let timer;
  const late = new Promise((_, no) => {
    const ms = Math.max(0, since + MIRROR_WAIT - performance.now());
    timer = setTimeout(() => no(absent(`${stub.name}: this page's mirror does not answer`)), ms);
  });
  return Promise.race([got, late]).finally(() => clearTimeout(timer));
}

async function compileFile(srv, id, bytes, name) {
  srv.stats.received++;
  try {
    const stub = isElf(bytes) ? null : stubOf(bytes);
    if (stub) return await mirrored(srv, id, stub, name);
    const e = await compileEntry(bytes, 'uk:' + id);
    remember(srv, id, e);
    return e;
  } catch (err) {
    return { error: String(reason(err)), absent: !!(err && err.absent) };
  }
}

/** Asks the stub of `prog` for its file and compiles it: the entry, { error } or null (the connection ended). */
async function receive(srv, prog, { id, fsize }, link, reader) {
  // INKWASI-FAIL: no memory for the module: "0" = nothing to send, so the stub takes the message and the exit that follow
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
  let e = null;
  const name = prog.name();
  if (!bytes) {
    e = { error: `not enough memory in this page for ${name} (${Math.ceil(fsize / 1048576)} MB)` };
  } else if (await readFile(reader, bytes)) e = await compileFile(srv, id, bytes, name);
  srv.sending.delete(id);
  done(e && !e.error ? e : null);
  return e;
}

/** The module of a program: compiled already for this file version, or sent now (once, also for simultaneous starts). */
export async function findModule(srv, prog, hello, link, reader) {
  let e = srv.mods.get(hello.id);
  if (!e && srv.sending.has(hello.id)) e = await srv.sending.get(hello.id);
  if (e) {
    remember(srv, hello.id, e);
    link.send(16, new Uint8Array([0, 0, 0, 0]));
    return e;
  }
  const c0 = performance.now(); // STEPPROF: this program's module came now (sent by the guest or fetched from the mirror) and was compiled
  e = await receive(srv, prog, hello, link, reader);
  if (prog.pf) prog.pf.comp = performance.now() - c0;
  return e;
}

/** X86-M3: an x86-64 ELF that the stub sent (`x86run PROG`; binfmt_misc still gives x86 files to qemu-x86_64). */
const isElf = (b) => b.length > 64 && b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46;

/** A compiled program: its Module, the key/slot wasi.js uses and, for a JS program, its bytes; for an ELF, its bytes
 *  (elf: x86-worker.js runs it with x86jit). */
export async function compileEntry(bytes, key) {
  if (isElf(bytes)) return { module: null, key, slot: null, js: null, elf: bytes };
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
export function stubOf(b) {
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
export async function fromMirror(srv, stub, remember) {
  const key = 'sha:' + stub.sha,
    have = srv.mods.get(key);
  if (have) return have;
  if (!srv.mirrorGets.has(key)) {
    const get = mirrorEntry(srv, stub, remember).finally(() => srv.mirrorGets.delete(key));
    get.since = performance.now();
    srv.mirrorGets.set(key, get);
  }
  return srv.mirrorGets.get(key);
}

const byHand = ({ name }) => `run: apk del ${name} && apk add --no-mirror ${name}`;

async function mirrorEntry(srv, stub, remember) {
  const L = (m) => srv.log && srv.log(`catup ${stub.name}: ${m}`); // item CATUP-LOOP: each step in the page console
  const { bytes, sha, size, note = null } = await mirrorBuild(srv, stub, L);
  if (!bytes) throw missingBuild(srv, stub, L);
  L('got ' + bytes.length + ' bytes, checking');
  const got = hex(await crypto.subtle.digest('SHA-256', bytes));
  if (bytes.length !== size || got !== sha)
    throw new Error(`${stub.name}: checksum mismatch from this page's mirror (${got}); ${byHand(stub)}`);
  srv.stats.mirror++;
  const e = await compileEntry(bytes, 'uk:sha:' + sha);
  e.note = note;
  L('compiled');
  remember('sha:' + sha, e);
  if (sha !== stub.sha) remember('sha:' + stub.sha, e); // item CATUP-LOOP: the old stub runs the new build at once, no second lookup
  return e;
}

/** Which build runs: the stub's own, or the one that the catalog names now. */
async function mirrorBuild(srv, stub, L) {
  const o = srv.opts;
  const get = (sha) =>
    o.fetchModule(sha).catch((err) => {
      throw absent(`${stub.name}: this page's mirror failed (${reason(err)}); ${byHand(stub)}`);
    });
  const newer = (bytes, sha) => {
    refreshOnce(srv, stub, true);
    return { bytes, sha, size: bytes.length, note: `${stub.name}: updated to the new catalog version` };
  };
  L('mirror ' + stub.sha.slice(0, 8));
  const bytes = o.fetchModule ? await get(stub.sha) : null;
  L('mirror bytes ' + (bytes ? bytes.length : 'none'));
  if (bytes) {
    // item CAT-NEWER: the catalog names a newer build while the mirror still has the stub's old one (iPhone 11/12: sqlite
    // kept the build with the temp-file trap after #520): run the catalog's build and refresh the stub in the background
    const now = o.catalogNow ? o.catalogNow(stub.name) : null;
    if (now && now !== stub.sha) {
      const b = await o.fetchModule(now).catch(() => null);
      L('catalog now ' + now.slice(0, 8) + ', mirror bytes ' + (b ? b.length : 'none'));
      if (b) return newer(b, now);
    }
  } else if (o.fetchModule && o.catalogSha) {
    // the stub's build left the mirror: the catalog's newer one?
    const now = await Promise.resolve(o.catalogSha(stub.name)).catch((err) => {
      L('catalogSha error ' + reason(err));
      return null;
    });
    L('catalog says ' + (now ? now.slice(0, 8) : 'none'));
    const b = now && now !== stub.sha ? await get(now) : null;
    if (b) return newer(b, now);
  }
  return { bytes, sha: stub.sha, size: stub.size };
}

/** Lets Linux write the stub again (or, not mirrorOnly, download the real file), in the background: the answer, or null when it
 *  was asked before. Item CATUP-LOOP: once per page per program; the refresh runs apk, whose own commands can be these same stale stubs. */
function refreshOnce(srv, { name }, mirrorOnly) {
  const asked = (srv.refreshed ||= new Set());
  if (!srv.opts.refreshStub || asked.has(name)) return null;
  asked.add(name);
  const answer = Promise.resolve(srv.opts.refreshStub(name, mirrorOnly));
  answer.catch(() => {});
  return answer;
}

/** No build in the mirror: the real file from its release URL (once per page), and what the user reads meanwhile. */
function missingBuild(srv, stub, L) {
  // item CATUP-LOOP: never hold the command for the download (up to 4 min, the iPhone looked frozen): it goes on in the background
  const download = refreshOnce(srv, stub, false);
  if (!download)
    return absent(
      `${stub.name}: installed from this page's mirror, which does not have it now (sha256 ${stub.sha.slice(0, 12)}); ${byHand(stub)}`,
    );
  download.then(
    (r) => L('release download ' + (r && r.ok ? 'done' : 'failed: ' + (r && r.msg))),
    () => {},
  );
  return absent(
    `${stub.name}: the mirror no longer has this build; downloading the current one from its release ` +
      `page in the background, run the command again in a minute (or: apk add --no-mirror ${stub.name})`,
  );
}
