// What: runs one x86-64 Linux program of the guest on x86jit in its own Worker, its system calls going to the inkwasi stub.
// Never: carry GPL or code from other x86 emulators, or become the default for x86 files (qemu-x86_64 stays it).
// X86-M3 (MIT, own code): one x86-64 Linux program of the unkernel guest, run by x86jit (x86jit/, clean room,
// docs/X86-JIT-SPEC.md) in a Worker of its own. Started by inkwasi.js like a WebAssembly program, when the file the
// guest stub (tools/inkwasi/inkwasi.c) sent is an ELF: today only through `x86run PROG` (qemu-x86_64 stays the
// default for x86 files). The program's memory is x86jit's window; its file, pipe and tty calls go to the stub
// over the same SharedArrayBuffer channel as inkwasi-worker.js (x86jit/remote.mjs), so its files and terminal are
// the guest Linux's. Messages: 'up', 'call' (a call waits), { type: 'done', code }. X86-M5: fork posts { type: 'fork', s, pid }
// (the used memory and CPU state, x86jit forkSnapshot); the page starts the child in another of these Workers ({ fork: s }).
import { makeMachine, loadElf, elfInterp, run, restoreFork, resetCaches, wineLayout } from './x86jit/core.mjs?v=44';
import { remoteBackend } from './x86jit/remote.mjs?v=37';

const node =
  typeof process !== 'undefined' && !!(process.versions && process.versions.node) && typeof self === 'undefined';
const wt = node ? process.getBuiltinModule('node:worker_threads') : null;
const post = (m, tr) => (node ? wt.parentPort.postMessage(m, tr) : self.postMessage(m, tr));
/** X86-M5: most forks alive at once for one program and its forks (each is a Worker with its own window); more = EAGAIN. */
const MAX_KIDS = 8;
// X86-WINE-WEBKIT: the Wine layout's areas on the page, MB (X86_WINE_L / X86_WINE_H change them; see onMsg)
const WINE_L_MB = 16,
  WINE_H_MB = 256;
const onMsg = (f) => (node ? wt.parentPort.on('message', f) : (self.onmessage = (e) => f(e.data)));

// set NAME=value in an env list (undefined = remove it)
const setEnv = (envs, name, value) => {
  for (let i = envs.length - 1; i >= 0; i--) if (envs[i].startsWith(name + '=')) envs.splice(i, 1);
  if (value !== undefined) envs.push(`${name}=${value}`);
};

// D547 X86-RELPATH: a path made absolute against the current directory (cwd(): asked only when needed), . and .. resolved
function absPath(p, cwd) {
  if (p.startsWith('/')) return p;
  const out = [];
  for (const x of `${cwd() || '/'}/${p}`.split('/'))
    if (x === '..') out.pop();
    else if (x && x !== '.') out.push(x);
  return '/' + out.join('/');
}

// X86-GLIBC: a glibc-built program's loader in the sysroot is gcompat's, a small program that execve's the absolute
// /lib/ld-musl-x86_64.so.1 with libgcompat preloaded; from here that path is the guest's (aarch64) /lib: ENOENT. Do what it does,
// inside the sysroot: ld-musl is the interpreter and libgcompat (libc.so.6 and friends link to it) is preloaded. As with the
// loader's --preload, only this program gets it: its execve hands children the shell's LD_PRELOAD back (remote.envSwap).
// Returns [interpreter, LD_PRELOAD] or null (not a glibc loader, or no gcompat in the sysroot).
function glibc(remote, root, want, env, pre) {
  if (!/\/ld-linux[\w.-]*\.so\.\d$/.test(want)) return null;
  const gc = `${root}/lib/libgcompat.so.0`,
    musl = remote.readFile(`${root}/lib/ld-musl-x86_64.so.1`);
  if (!(musl instanceof Uint8Array) || !(remote.readFile(gc) instanceof Uint8Array)) return null;
  // what gcompat lacks (pthread_attr_setaffinity_np for 7zz): InkShell's own small x86-64 library, from the overlay
  const shim = '/usr/lib/inksoc/x86/libinkglibc.so',
    gcs = remote.readFile(shim) instanceof Uint8Array ? `${gc}:${shim}` : gc,
    all = pre ? `${gcs}:${pre}` : gcs;
  remote.envSwap = new Map([[`LD_PRELOAD=${all}`, env.LD_PRELOAD == null ? null : `LD_PRELOAD=${env.LD_PRELOAD}`]]);
  remote.linker = `${root}/lib/ld-musl-x86_64.so.1`; // X86-GLIBC-EXE: libgcompat's realpath(LINKER) (remote.mjs readlink)
  return [musl, all];
}
/** "path\0argv0\0argv1...\0\0ENV=1\0..." (inkwasi.c HELLO; one more \0 per empty argument) as { args, envs }. */
function info(bytes) {
  const parts = new TextDecoder().decode(bytes).split('\0');
  const empty = parts.flatMap((s, i) => (i && !s ? [i] : [])),
    k = empty.length / 2 - 1,
    atEnd = parts.length - 1 - parts.findLastIndex((s) => s),
    sep = k > 0 && Number.isInteger(k) && atEnd > k ? empty[k] : empty[0];
  return { path: parts[0], args: parts.slice(1, sep), envs: parts.slice(sep + 1).filter((s) => s) };
}

// X86-WINE-PAGE: in Wine mode only, one console line per x86 process at its end: the memory it made accessible (its two
// areas minus what was never made accessible; an upper bound of what it touched), for the step 4 memory numbers
function wineMem(mach, name) {
  const w = mach.mem2;
  if (!w) return;
  const clean = w.clean.reduce((n, [a, b]) => n + (b - a), 0n);
  const mb = Number(w.lSize + w.hSize - clean) / 1048576;
  console.log(`x86run wine-mode: ${name} made ${mb.toFixed(1)} MB accessible`);
  mach.memlog?.(`end ${name}`);
}

// X86-WINE-WEBKIT: X86_MEMLOG=1 (Wine mode only) logs this process's wasm memory size at its start, its end and each
// mmap that answers ENOMEM (os/syscalls.mjs); on a refused memory, the 256 MB memories this Worker could still make
function memlog(mach, pid, what) {
  mach.memlog = (s) => console.log(`x86mem ${pid} ${s}`);
  const b = mach.memory.buffer.byteLength,
    pool = mach.shm ? `${mach.shm.p.mem.buffer.byteLength / 1048576} MB` : '-';
  mach.memlog(`${what}: memory ${b / 1048576} MB, pool ${pool}`);
}
// X86-WINE-PAGE step 4: X86_MEM=wine in the program's environment picks x86jit's Wine memory layout (cpu/mem2.mjs:
// two areas in one memory, reserve is not commit). Off by default: without it, nothing below changes.
// X86-WINE-WEBKIT: on the page the memory is L + H = 16 + 256 MB by default (was 2 GB + 2047 MB = 4 GB): area L is the
// top 16 MB below 2 GB (KUSER_SHARED_DATA at 0x7ffe0000; down to the image of a program that is not PIE, lFor), area H
// 256 MB from 8 GB. JavaScriptCore keeps all wasm memories of a page in one 64 GB space (~44 GB usable for 4 GB
// memories, measured) and counts a memory's size about twice as live heap; with 4 GB per Wine process (and per ended one
// not yet collected) new processes got "Out of memory" and Wine stopped at kernel32.dll c0000135. X86_WINE_L=MB
// (1 .. 2047) and X86_WINE_H=MB (16 .. 2047) size the areas (both 2047: the 4 GB layout of before, with Wine's low reserve).
function newMachine(xm, envs, bytes) {
  const xh = envs.find((e) => e.startsWith('X86_WINE_H=')),
    xl = envs.find((e) => e.startsWith('X86_WINE_L=')),
    xp = envs.find((e) => e.startsWith('X86_WINE_PE=')); // X86-WINE-NEXT: cpu/mem2.mjs pe (off when absent)
  if (xm && xm !== 'X86_MEM=wine') throw new Error('X86_MEM: only "wine" is known');
  const mb = (e, d) => BigInt(e ? e.slice(e.indexOf('=') + 1) : d) << 20n;
  return makeMachine(
    {},
    xm ? wineLayout(mb(xh, WINE_H_MB), xp ? BigInt(xp.slice(12)) << 20n : 0n, xl ? mb(xl) : lFor(bytes)) : null,
  );
}
// X86-WINE-WEBKIT: area L for a program: 16 MB below 2 GB, or down to its lowest load address when it is not PIE (a
// static x86 ELF at 0x400000 gets the 2 GB area L of before; Wine's own programs are PIE)
function lFor(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength),
    top = 0x80000000n;
  let lo = top - (BigInt(WINE_L_MB) << 20n);
  if (b.length > 64 && dv.getUint16(16, true) === 2) {
    const ph = Number(dv.getBigUint64(32, true)),
      sz = dv.getUint16(54, true);
    for (let i = 0; i < dv.getUint16(56, true) && ph + i * sz + 24 <= b.length; i++) {
      const v = dv.getBigUint64(ph + i * sz + 16, true);
      if (dv.getUint32(ph + i * sz, true) === 1 && v < lo) lo = v < 0x10000n ? 0x10000n : v & ~0xffffn;
    }
  }
  return top - lo;
}
function budgetLeft() {
  const a = [];
  try {
    for (let i = 0; i < 200; i++) a.push(new WebAssembly.Memory({ initial: 4096 }));
  } catch {}
  return a.length * 256;
}

const epoch = () => performance.timeOrigin + performance.now(),
  loaded = epoch(); // X86-FORK-POOL: this Worker's start + module load = loaded - performance.timeOrigin
// X86-M5: a forked child: its machine from the parent's snapshot, run to its end
let shm = null; // X86-BRIDGE-SHM: os/shm.mjs, loaded by the first message that brings the page's pool
function runFork(m, sys, say, host, sigF) {
  let code = 134;
  // X86-FORK-POOL: where a fork's time goes (epoch ms), summed by the page (stats.fork)
  const fp = { type: 'forkprof', snap: m.fork.snapMs || 0, sent: m.fork.sent || 0, born: performance.timeOrigin };
  fp.loaded = loaded;
  fp.recv = epoch();
  fp.uses = ++uses;
  try {
    const mach = restoreFork(m.fork);
    mach.pid = m.pid; // X86-BRIDGE-SIG: the child stub's pid
    mach.sigF = sigF;
    fp.restored = epoch();
    fp.mem = mach.u8.buffer.byteLength;
    const remote = remoteBackend(sys, m.base, m.size, host);
    remote.wine = !!mach.mem2; // X86-WINE-PAGE: a fork of a Wine-mode program stays in Wine mode (its execve too)
    if (mach.mem2 && shm) shm.shmRestore(mach, m.shm, m.fork.shm); // X86-BRIDGE-SHM: the parent's shared maps, the same objects
    if (mach.mem2 && m.fork.syslog) mach.syslog = (s) => console.log(`x86 ${m.pid} ${s}`);
    if (mach.mem2 && m.fork.memlog) memlog(mach, m.pid, 'fork');
    mach.remote = remote;
    mach.mmapFile = remote.mmapFile;
    try {
      fp.jitMs = run(mach, { mode: 'jit', tlb: false, hot: m.fork.hot }).jitMs;
    } finally {
      if (mach.shm) mach.shm.ops.exit(mach);
    }
    code = mach.exited ?? 134;
    wineMem(mach, mach.exe + ' (fork)');
  } catch (e) {
    say('x86run: ' + ((e && e.message) || e));
    if (m.fork.memlog) console.log(`x86mem ${m.pid} fork stop: ${e}, ${budgetLeft()} MB left`);
  }
  fp.end = epoch();
  post(fp);
  sys(231, [code]); // the page counts this child out when it sees this call (or any other end)
  // X86-FORK-POOL: the page may keep this Worker for the next fork: no decoded code of this one is kept
  resetCaches();
  post({ type: 'done', code });
}
post('up');
// X86-FORK-POOL: a Worker the page keeps as a spare (fresh, or its fork ended) holds no window: each run makes its own machine
let uses = 0;
/** The channel to the stub (inkwasi-run.js serve): sys(nr, args, data, outLen) -> { r, out } (r -5 once the stub is gone), and
 *  done() = the profile message (?wasiprof=1) or null. */
function channel(m) {
  const ctl = new Int32Array(m.sab, 0, 8),
    f64 = new Float64Array(m.sab, 32, 7),
    data = new Uint8Array(m.sab, 128);
  // X86-BRIDGE-SIG: [0] = 1 when the page heard from the stub that it caught a signal (inkwasi.c frame 7); x86jit looks at it
  // at its safe points (os/signals.mjs), and a pipe read or write that would wait is given up for it (EINTR, then Linux's rules)
  const sigF = m.sig ? new Int32Array(m.sig) : new Int32Array(2);
  let gone = false;
  // X86-BRIDGE-COST (?wasiprof=1 only, m.prof): ts[0] = call posted, ts[1] = the page's reply stamp (inkwasi-run.js serve);
  // here: calls, ms inside them, and reply stamp -> this thread running again
  const ts = new Float64Array(m.sab, 88, 5),
    PR = m.prof ? { n: 0, in: 0, hw: 0 } : null,
    // X86-BRIDGE-COST (X86_BRIDGE=fast, inkwasi-run.js x86Bridge; off by default): watch for the answer up to `spin` us before sleeping
    spin = m.bridge && m.bridge.spin ? m.bridge.spin / 1000 : 0,
    watch = new Int32Array(m.sab, 120, 1); // 1 = the page is watching for this call (inkwasi-run.js serve): no message
  // one call to the stub, as inkwasi-worker.js sys1; -1000 = AGAIN on a pipe: ask again
  // once (X86-WINE-NEXT): a read that would wait answers AGAIN (-1000) instead of asking again here (remote.mjs readInto)
  const sys = (nr, a = [], d = null, outLen = 0, once = false) => {
    for (;;) {
      if (gone) return { r: -5, out: null };
      ctl[1] = m.pid;
      ctl[2] = nr;
      ctl[3] = outLen;
      ctl[4] = d ? d.length : 0;
      for (let i = 0; i < 6; i++) f64[i] = a[i] || 0;
      if (d && d.length) data.set(d);
      const c0 = PR ? (ts[0] = epoch()) : 0;
      Atomics.store(ctl, 0, 1);
      if (!spin || Atomics.load(watch, 0) !== 1) post('call');
      if (spin) for (const end = performance.now() + spin; Atomics.load(ctl, 0) !== 2 && performance.now() < end; );
      while (Atomics.load(ctl, 0) !== 2) Atomics.wait(ctl, 0, 1, 1000);
      if (PR) {
        const c1 = epoch();
        PR.n++;
        PR.in += c1 - c0;
        PR.hw += c1 - ts[1];
      }
      gone = ctl[5] !== 0;
      const n = ctl[6],
        r = f64[6],
        out = !gone && n > 0 ? data.slice(0, n) : null;
      Atomics.store(ctl, 0, 0);
      if (gone) return { r: -5, out: null };
      if (r !== -1000 || (nr !== 0 && nr !== 1) || once) return { r, out };
      if (sigF[0]) return { r: -4, out: null };
    }
  };
  const done = () => PR && { type: 'prof', marks: 'x86', io: { n: PR.n, inMs: PR.in, hw: PR.hw, hwn: PR.n } };
  return { sys, done, sigF };
}

onMsg(async (m) => {
  // X86-WARMUP: X86_HOT=n in the program's environment sets x86jit's compile threshold (core.mjs HOT, WARMUP); its forks keep it
  let hot = m.fork?.hot;
  // X86-BRIDGE-SHM: os/shm.mjs only once the page has a pool (a Wine-mode program ran): other programs never load it
  if (m.shm && !shm) shm = await import('./x86jit/os/shm.mjs?v=3');
  const { sys, done, sigF } = channel(m);
  const say = (s) => {
    const b = new TextEncoder().encode(s + '\n');
    sys(1, [2, m.base, b.length], b);
  };
  // X86-M5: the program's forks, counted in a buffer the page shares with all of them
  const live = m.live ? new Int32Array(m.live) : null;
  const host = live
    ? {
        // a child that just ended may not be counted out yet (the page frees its place when it sees it end): wait up to 200 ms
        forkOk: () => {
          const until = performance.now() + 200;
          for (;;) {
            const n = Atomics.load(live, 0),
              left = until - performance.now();
            if (n < MAX_KIDS) return true;
            if (left <= 0) return false;
            Atomics.wait(live, 0, n, left);
          }
        },
        fork: (s, pid) => {
          Atomics.add(live, 0, 1);
          s.sent = epoch();
          s.hot = hot;
          post({ type: 'fork', s, pid }, [s.cpu.buffer, ...s.parts.map((p) => p.bytes.buffer)]);
          return 0;
        },
      }
    : {};
  let code = 134,
    memOn = false;
  if (m.fork) return runFork(m, sys, say, host, sigF);
  try {
    const { path, args, envs } = info(m.info);
    hot = (envs.findLast((e) => e.startsWith('X86_HOT=')) || '').slice(8) || undefined; // n, 'LxN' or 'LgG' (X86-WARMUP2)
    const xm = envs.find((e) => e.startsWith('X86_MEM='));
    const mach = newMachine(xm, envs, m.bytes);
    mach.pid = m.pid; // X86-BRIDGE-SIG: getpid is the stub's pid, the kernel's process for this program
    mach.sigF = sigF;
    const remote = remoteBackend(sys, m.base, m.size, host);
    remote.wine = !!xm;
    // X86-BRIDGE-SHM: Wine mode shares MAP_SHARED maps with the other Wine-mode programs through the page's pool
    if (xm && shm) shm.shmAttach(mach, m.shm);
    // X86-WINE-PAGE: X86_SYSLOG=1 (with X86_MEM=wine only) logs each system call to the browser console, to find a stop
    if (xm && envs.includes('X86_SYSLOG=1')) mach.syslog = (s) => console.log(`x86 ${m.pid} ${s}`);
    memOn = !!xm && envs.includes('X86_MEMLOG=1');
    if (memOn) memlog(mach, m.pid, 'start ' + path);
    // D547 X86-RELPATH: readlink /proc/self/exe is absolute, as the kernel's (an execve of ./prog by an x86 program, too)
    mach.exe = absPath(path, () => remote.cwd());
    // X86-M4: a dynamic ELF's interpreter comes from the user's x86-64 sysroot ($X86_ROOT, then /), read through the stub
    const want = elfInterp(m.bytes);
    const env = Object.fromEntries(envs.map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
    const root = (env.X86_ROOT || '/usr/x86_64-alpine').replace(/\/+$/, '');
    if (xm) mach.x86Root = root; // X86-WINE-NEXT: Wine mode opens the x86-64 loader by its name from here (remote.mjs)
    let interp = null;
    if (want) {
      for (const [dir, p] of [
        [root, root + want],
        ['', want],
      ]) {
        const b = remote.readFile(p);
        if (b instanceof Uint8Array) {
          interp = b;
          if (dir) {
            // the sysroot's libraries first; the shell's own dirs (aarch64) stay after them
            const own = env.LD_LIBRARY_PATH ? `:${env.LD_LIBRARY_PATH}` : '';
            setEnv(envs, 'LD_LIBRARY_PATH', `${dir}/lib:${dir}/usr/lib${own}`);
          }
          break;
        }
      }
      // the shell's LD_PRELOAD names aarch64 libraries (libkwfast.so): x86-64 ld-musl cannot load them.
      // X86_LD_PRELOAD, if set, is the x86-64 program's own LD_PRELOAD.
      let pre = env.X86_LD_PRELOAD;
      const g = interp && glibc(remote, root, want, env, pre);
      if (g) [interp, pre] = g;
      setEnv(envs, 'LD_PRELOAD', pre);
      const fix =
        root === '/usr/x86_64-alpine' ? 'run x86setup to set it up' : `run X86_ROOT=${root} x86setup to set it up`;
      if (!interp) throw new Error(`dynamic ELF needs ${want}: not in ${root} ($X86_ROOT) nor in /; ${fix}`);
    }
    loadElf(mach, m.bytes, args.length ? args : [path], envs, interp);
    mach.remote = remote;
    mach.mmapFile = remote.mmapFile;
    // X86-WEBKIT-MEM: X86_GC_NUDGE=ms in the program's environment sets the GC nudge period (off by default; 50 measured; x86jit/core.mjs)
    const nudge = envs.find((e) => e.startsWith('X86_GC_NUDGE='));
    try {
      run(mach, { mode: 'jit', tlb: false, hot, ...(nudge ? { nudgeMs: +nudge.slice(13) || 0 } : {}) });
    } finally {
      if (mach.shm) mach.shm.ops.exit(mach);
    }
    code = mach.exited ?? 134;
    wineMem(mach, mach.exe);
  } catch (e) {
    say('x86run: ' + ((e && e.message) || e));
    if (memOn) console.log(`x86mem ${m.pid} stop: ${e}, ${budgetLeft()} MB left`);
    code = 134;
  }
  const pf = done();
  if (pf) post(pf);
  sys(231, [code]); // the stub ends here; its connection's end tells inkwasi.js
  post({ type: 'done', code });
});
