// What: runs one x86-64 Linux program of the guest on x86jit in its own Worker, its system calls going to the inkwasi stub.
// Never: carry GPL or code from other x86 emulators, or become the default for x86 files (qemu-x86_64 stays it).
// X86-M3 (MIT, own code): one x86-64 Linux program of the unkernel guest, run by x86jit (x86jit/, clean room,
// docs/X86-JIT-SPEC.md) in a Worker of its own. Started by inkwasi.js like a WebAssembly program, when the file the
// guest stub (tools/inkwasi/inkwasi.c) sent is an ELF: today only through `x86run PROG` (qemu-x86_64 stays the
// default for x86 files). The program's memory is x86jit's window; its file, pipe and tty calls go to the stub
// over the same SharedArrayBuffer channel as inkwasi-worker.js (x86jit/remote.mjs), so its files and terminal are
// the guest Linux's. Messages: 'up', 'call' (a call waits), { type: 'done', code }.
import { makeMachine, loadElf, run } from './x86jit/core.mjs?v=7';
import { remoteBackend } from './x86jit/remote.mjs?v=1';

const node =
  typeof process !== 'undefined' && !!(process.versions && process.versions.node) && typeof self === 'undefined';
const wt = node ? process.getBuiltinModule('node:worker_threads') : null;
const post = (m) => (node ? wt.parentPort.postMessage(m) : self.postMessage(m));
const onMsg = (f) => (node ? wt.parentPort.on('message', f) : (self.onmessage = (e) => f(e.data)));

/** "path\0argv0\0argv1...\0\0ENV=1\0..." (inkwasi.c HELLO; one more \0 per empty argument) as { args, envs }. */
function info(bytes) {
  const parts = new TextDecoder().decode(bytes).split('\0');
  const empty = parts.flatMap((s, i) => (i && !s ? [i] : [])),
    k = empty.length / 2 - 1,
    atEnd = parts.length - 1 - parts.findLastIndex((s) => s),
    sep = k > 0 && Number.isInteger(k) && atEnd > k ? empty[k] : empty[0];
  return { path: parts[0], args: parts.slice(1, sep), envs: parts.slice(sep + 1).filter((s) => s) };
}

post('up');
onMsg((m) => {
  const ctl = new Int32Array(m.sab, 0, 8),
    f64 = new Float64Array(m.sab, 32, 7),
    data = new Uint8Array(m.sab, 128);
  let gone = false;
  // one call to the stub, as inkwasi-worker.js sys1 (no profiling); -1000 = AGAIN on a pipe: ask again
  const sys = (nr, a = [], d = null, outLen = 0) => {
    for (;;) {
      if (gone) return { r: -5, out: null };
      ctl[1] = m.pid;
      ctl[2] = nr;
      ctl[3] = outLen;
      ctl[4] = d ? d.length : 0;
      for (let i = 0; i < 6; i++) f64[i] = a[i] || 0;
      if (d && d.length) data.set(d);
      Atomics.store(ctl, 0, 1);
      post('call');
      while (Atomics.load(ctl, 0) !== 2) Atomics.wait(ctl, 0, 1, 1000);
      gone = ctl[5] !== 0;
      const n = ctl[6],
        r = f64[6],
        out = !gone && n > 0 ? data.slice(0, n) : null;
      Atomics.store(ctl, 0, 0);
      if (gone) return { r: -5, out: null };
      if (r !== -1000 || (nr !== 0 && nr !== 1)) return { r, out };
    }
  };
  const say = (s) => {
    const b = new TextEncoder().encode(s + '\n');
    sys(1, [2, m.base, b.length], b);
  };
  let code = 134;
  try {
    const { path, args, envs } = info(m.info);
    const mach = makeMachine({});
    mach.exe = path;
    loadElf(mach, m.bytes, args.length ? args : [path], envs);
    mach.remote = remoteBackend(sys, m.base, m.size);
    run(mach, { mode: 'jit', tlb: false });
    code = mach.exited ?? 134;
  } catch (e) {
    say('x86run: ' + ((e && e.message) || e));
    code = 134;
  }
  sys(231, [code]); // the stub ends here; its connection's end tells inkwasi.js
  post({ type: 'done', code });
});
