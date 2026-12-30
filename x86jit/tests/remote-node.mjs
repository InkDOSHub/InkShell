// X86-M3 quick check of remote.mjs with a fake stub (Node): the stub's buffer is a 2 MB array at a made-up
// address; the fake makes write/getcwd/openat/read/fstat/close with Node. Runs hello and sum_reg.10000000 in
// flat JIT mode with m.remote set and checks their output. Ends with === SUMMARY ===.
import fs from 'node:fs';
import cp from 'node:child_process';
import { makeMachine, loadElf, run, resetCaches, restoreFork, forkBytes } from '../core.mjs?v=40';
import { lin } from '../x86.mjs?v=36';
import { remoteBackend } from '../remote.mjs?v=35';
const dir = new URL('./bin/', import.meta.url).pathname,
  BASE = 0x7f0000000000,
  SIZE = 1 << 20,
  buf = new Uint8Array(2 << 20);
const calls = new Map();
// X86-M4b: pipes (pipe2) and processes (SPAWN-FAST nr 1001 + wait4) for the fake stub
const pipes = new Map(),
  kids = new Map();
let nextFd = 1000,
  nextPid = 5000;
// X86-M5: forked children (pid -> unreaped), live = not yet reaped (the host's cap counts these)
const forked = new Set();
let live = 0;
const sigs = []; // X86-BRIDGE-SIG: siginfos for the running row's program
let main = null; // its machine (the fake page raises its flag)
// X86-M4b: the fake stub's pipes and processes (pipe2, SPAWN-FAST, wait4); undefined for the rest
function fakeProc(nr, a, at, out, str, self) {
  switch (nr) {
    case 293: {
      const rd = nextFd++,
        wr = nextFd++,
        pp = { data: [], w: true };
      pipes.set(rd, { pp, rd: true });
      pipes.set(wr, { pp, rd: false });
      const v = new DataView(buf.buffer, at(a[0]), 8);
      v.setInt32(0, rd, true);
      v.setInt32(4, wr, true);
      return 0;
    }
    case 1001: {
      const v = new DataView(buf.buffer, 0, 12),
        fds = [0, 1, 2].map((i) => v.getInt32(i * 4, true));
      const parts = Buffer.from(buf.subarray(12, 12 + 65536))
          .toString('latin1')
          .split('\0'),
        [cwd, file] = parts,
        argv = parts.slice(2, 2 + a[1]),
        env = parts.slice(2 + a[1], 2 + a[1] + a[2]);
      const k = cp.spawnSync(file, argv.slice(1), {
        argv0: argv[0],
        cwd: cwd || undefined,
        env: Object.fromEntries(env.map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)])),
        stdio: ['ignore', fds[1] < 0 ? 'pipe' : fds[1], fds[2] < 0 ? 'inherit' : fds[2]],
      });
      if (k.error) {
        return -(k.error.errno ? Math.abs(k.error.errno) : 2);
      }
      if (k.stdout) out.push(k.stdout.toString());
      kids.set(k.pid, (k.status & 255) << 8);
      return k.pid;
    }
    case 57:
      return nextPid++; // X86-M5: the guest's fork; the host below runs the child's machine
    case 59: {
      // X86-M5: execve of a forked child: run it natively, the stub is then gone (-5)
      const ptrs = (p) => {
        const o = [];
        for (let i = 0; ; i++) {
          const e = Number(new DataView(buf.buffer).getBigUint64(at(p) + i * 8, true));
          if (!e) return o;
          o.push(str(e));
        }
      };
      const argv = ptrs(a[1]),
        k = cp.spawnSync(str(a[0]), argv.slice(1), { argv0: argv[0], stdio: ['ignore', 'pipe', 'inherit'] });
      if (k.error) return -2;
      out.push(k.stdout.toString());
      kids.set(self, (k.status & 255) << 8);
      return -5;
    }
    // X86-BRIDGE-SIG: the stub's signal calls. A child that ended (the host below runs it at fork) is a SIGCHLD of the
    // program: kept here and handed over by SIG-TAKE, as the real stub hands over what the kernel sent it
    case 1005:
      if (a[2] === 1) buf.fill(0, at(a[3]), at(a[3]) + 16);
      return 0;
    case 1006: {
      const n = Math.min(sigs.length, a[1]);
      sigs.splice(0, n).forEach((b, i) => buf.set(b, at(a[0]) + 128 * i));
      return n;
    }
    case 1007:
      return 0;
    case 61: {
      // X86-SIGCHLD: pid -1 = any child (here they have all exited already: the host runs a child at fork)
      const pid = a[0] === -1 ? kids.keys().next().value : a[0],
        st = kids.get(pid);
      if (st === undefined) {
        return -10;
      }
      if (forked.delete(pid)) live--;
      kids.delete(pid);
      new DataView(buf.buffer, at(a[1]), 4).setInt32(0, st, true);
      return pid;
    }
    default:
      return undefined;
  }
}
function fakeStub(out, self = 4000) {
  return (nr, a, d, outLen) => {
    calls.set(nr, (calls.get(nr) || 0) + 1);
    if (d) buf.set(d);
    const at = (p) => p - BASE,
      str = (p) => {
        const o = at(p);
        let e = o;
        while (buf[e]) e++;
        return Buffer.from(buf.subarray(o, e)).toString();
      };
    let r;
    try {
      r = fakeProc(nr, a, at, out, str, self);
      if (r === undefined)
        switch (nr) {
          case 72:
            r = pipes.has(a[0]) ? 0 : 0;
            break;
          case 1:
            r = pipes.has(a[0])
              ? (pipes.get(a[0]).pp.data.push(...buf.subarray(at(a[1]), at(a[1]) + a[2])), a[2])
              : a[0] === 1 || (a[0] === 2 && out.both)
                ? (out.push(Buffer.from(buf.subarray(at(a[1]), at(a[1]) + a[2])).toString()), a[2])
                : fs.writeSync(a[0], buf, at(a[1]), a[2]);
            break;
          case 0:
            if (pipes.has(a[0])) {
              const pp = pipes.get(a[0]).pp,
                n = Math.min(a[2], pp.data.length);
              buf.set(pp.data.splice(0, n), at(a[1]));
              r = n;
              break;
            }
            r = fs.readSync(a[0], buf, at(a[1]), a[2], null);
            break;
          case 79: {
            const s = Buffer.from('/fake/cwd\0');
            buf.set(s, at(a[0]));
            r = s.length;
            break;
          }
          case 257:
            r = fs.openSync(str(a[1]), a[2] & ~0x80000, a[3] || 0o644);
            break;
          case 3:
            if (pipes.has(a[0])) {
              pipes.delete(a[0]);
              r = 0;
              break;
            }
            fs.closeSync(a[0]);
            r = 0;
            break;
          case 17:
            r = fs.readSync(a[0], buf, at(a[1]), a[2], a[3]);
            break;
          case 5: {
            const st = fs.fstatSync(a[0], { bigint: true }),
              v = new DataView(buf.buffer, at(a[1]), 144);
            new Uint8Array(buf.buffer, at(a[1]), 144).fill(0); // struct stat (x86-64 layout)
            v.setBigUint64(0, st.dev, true);
            v.setBigUint64(8, st.ino, true);
            v.setUint32(24, Number(st.mode), true);
            v.setBigInt64(48, st.size, true);
            r = 0;
            break;
          }
          default:
            r = -38;
        }
    } catch (e) {
      r = -(e.errno ? Math.abs(e.errno) : 5);
    }
    return { r, out: outLen ? buf.slice(0, outLen) : null };
  };
}
// X86-M5: the host side of fork: run the child's machine at once (the page runs it in a Worker of its own)
let copied = 0;
const forkHost = (out) => {
  const h = {
    forkOk: () => live < 8,
    fork(s, pid) {
      forked.add(pid);
      live++;
      copied = Math.max(copied, forkBytes(s));
      const cm = restoreFork(s, {}),
        r = remoteBackend(fakeStub(out, pid), BASE, SIZE, h);
      cm.remote = r;
      cm.mmapFile = r.mmapFile;
      run(cm, { mode: 'jit' });
      if (!kids.has(pid)) kids.set(pid, (cm.exited & 255) << 8);
      const st = kids.get(pid),
        info = new Uint8Array(128),
        v = new DataView(info.buffer);
      v.setInt32(0, 17, true); // SIGCHLD, CLD_EXITED, the child's pid and exit code
      v.setInt32(8, 1, true);
      v.setInt32(16, pid, true);
      v.setInt32(24, (st >> 8) & 255, true);
      sigs.push(info);
      if (main) main.sigF[0] = 1;
      return 0;
    },
  };
  return h;
};
const res = [],
  fails = [];
const LD = '/lib/ld-musl-x86_64.so.1'; // X86-M4a: musl's interpreter (MIT; musl-tools), read through the fake stub like the worker does
const GLD = '/lib64/ld-linux-x86-64.so.2'; // X86-THREADS: the runner's own glibc, for the glibc-built row
for (const [name, want, args, envs, code = 0] of [
  ['hello', 'hello from x86-64 (x86jit)\ncwd: /fake/cwd\n'],
  ['sum_reg.10000000', '50000005000000\n'],
  ['hello-dyn', 'hello-dyn argc=3 [a] [b c]\ncwd: /fake/cwd\n', ['a', 'b c']],
  ['hello-lib', 'libm4.so: sum 1..1000 = 500500\n', [], ['LD_LIBRARY_PATH=' + dir]],
  [
    'fork-x86',
    cp
      .execFileSync(dir + 'fork-x86', [dir + 'hello'])
      .toString()
      .replace(/cap: 10 forked, 0 EAGAIN/, 'cap: 8 forked, 2 EAGAIN'),
    [dir + 'hello'],
  ],
  // X86-LOWBASE: the same fork test linked at 0x10000 (= BASE): fork must still copy an image that low
  [
    'fork-low',
    cp
      .execFileSync(dir + 'fork-low', [dir + 'hello'])
      .toString()
      .replace(/cap: 10 forked, 0 EAGAIN/, 'cap: 8 forked, 2 EAGAIN'),
    [dir + 'hello'],
  ],
  [
    'spawn-x86',
    cp.execFileSync(dir + 'spawn-x86', ['/tmp/spawn-native.txt']).toString(),
    ['/tmp/spawn-node.txt'],
    ['PATH=/usr/bin:/bin'],
  ],
  // X86-THREADS: pthreads as green threads (mutex, __thread, condvar, detached + sem, timedwait); musl static and glibc
  // dynamic (glibc tries clone3 first: ENOSYS, then clone). A deadlock ends with one line instead of hanging.
  // X86-SIGCHLD: busybox ash's `wait`: a SIGCHLD handler, wait4(-1, WNOHANG) and rt_sigsuspend (main: spins on ENOSYS)
  ['wait-x86', cp.execFileSync(dir + 'wait-x86').toString()],
  ['threads-x86', cp.execFileSync(dir + 'threads-x86').toString()],
  ['threads-glibc', cp.execFileSync(dir + 'threads-glibc').toString()],
  ['threads-x86', 'x86run: deadlock: all 2 threads wait on a futex (tids 1000 1001)\n', ['deadlock'], [], 1],
]) {
  resetCaches();
  const out = [],
    m = makeMachine({});
  main = m;
  sigs.length = 0;
  out.both = code !== 0; // a row that must fail checks its stderr line too
  const remote = remoteBackend(fakeStub(out), BASE, SIZE, forkHost(out));
  let interp = null;
  if (name.startsWith('hello-') || name.endsWith('-glibc')) {
    const L = name.endsWith('-glibc') ? GLD : LD;
    interp = remote.readFile(L);
    if (!(interp instanceof Uint8Array)) {
      fails.push(`${name}: ${L} not readable (${interp})`);
      continue;
    }
  }
  loadElf(m, fs.readFileSync(dir + name), [name, ...(args || [])], envs || [], interp);
  m.remote = remote;
  m.mmapFile = remote.mmapFile;
  const t0 = performance.now();
  run(m, { mode: 'jit' });
  const ms = performance.now() - t0;
  const got = out.join('') + m.out.join(''),
    ok = got === want && m.exited === code;
  if (!ok) fails.push(`${name}: ${JSON.stringify(got)} code ${m.exited}`);
  res.push(
    `| ${[name, ...(args || [])].join(' ').slice(0, 40)} | ${ok ? 'yes' : 'NO'} | ${m.exited} | ${ms.toFixed(0)} |`,
  );
}
console.log(
  '=== SUMMARY ===\nx86jit remote backend, fake stub (Node)\n| program | output = native | exit | ms |\n|---|---|---|---|\n' +
    res.join('\n'),
);
{
  // a shared writable file mapping cannot follow the file: ENODEV (X86-M4 rule)
  const r = remoteBackend(fakeStub([]), BASE, SIZE).mmapFile(makeMachine({}), 3, 0, 4096, 0x400000n, 3, 1);
  if (r !== -19) fails.push('MAP_SHARED|PROT_WRITE gave ' + r);
  console.log(`mmap MAP_SHARED+PROT_WRITE of a file: ${r === -19 ? 'ENODEV' : r}`);
}
if (fs.existsSync(LD)) {
  // the same dynamic binary, native: same output (cwd aside)
  const nat = (await import('node:child_process'))
    .execFileSync(dir + 'hello-dyn', ['a', 'b c'], { cwd: '/' })
    .toString();
  const ok = nat === 'hello-dyn argc=3 [a] [b c]\ncwd: /\n';
  if (!ok) fails.push('native hello-dyn: ' + JSON.stringify(nat));
  console.log(`native hello-dyn (cwd /): ${ok ? 'same' : 'DIFFERENT'}`);
}
{
  // X86-GLIBC-EXE: libgcompat's realpath(LINKER) before readlink("/proc/self/exe"): readlink/readlinkat of exactly
  // /lib/ld-musl-x86_64.so.1 is asked of the gcompat sysroot's file (remote.linker, set by x86-worker.js), nothing else
  const asked = [];
  const stub = (nr, a, d) => {
    if (nr === 267)
      asked.push(
        Buffer.from(d.subarray(a[1] - BASE))
          .toString('latin1')
          .split('\0')[0],
      );
    return { r: nr === 267 ? -22 : -38, out: null };
  };
  const r = remoteBackend(stub, BASE, SIZE),
    mm = makeMachine({}),
    P = 0x410000n,
    B = 0x420000n;
  const ask = (path, at) => {
    const b = Buffer.from(path + '\0');
    mm.u8.set(b, lin(P));
    return at ? r(mm, 267, [-100n & 0xffffffffffffffffn, P, B, 4096n]) : r(mm, 89, [P, B, 4096n]);
  };
  const L = '/lib/ld-musl-x86_64.so.1',
    root = '/usr/x86_64-alpine/lib/ld-musl-x86_64.so.1';
  const got = [ask(L), ask('/lib'), ask('/proc/self/exe')];
  r.linker = root;
  got.push(ask(L), ask(L, 1), ask('/lib'), ask('/lib/ld-musl-x86_64.so.1x'), ask('/proc/self/exe'));
  const want = [L, '/lib', root, root, '/lib', '/lib/ld-musl-x86_64.so.1x'];
  const ok =
    JSON.stringify(asked) === JSON.stringify(want) && got[2] === undefined && got[7] === undefined && got[3] === -22;
  if (!ok) fails.push('readlink of the gcompat LINKER: asked ' + JSON.stringify(asked) + ' got ' + JSON.stringify(got));
  console.log(`readlink ${L} with a gcompat sysroot: ${ok ? 'the sysroot file' : 'WRONG'} (other paths unchanged)`);
}
console.log(
  `fork: largest copy per child ${(copied / 1048576).toFixed(2)} MB (the used window parts + 64 KB CPU state)`,
);
// X86-LOWBASE: fork copies from the lowest mapped page, not from BASE (0x10000): copying the empty 4 MB below a program
// at 0x400000 made each fork 2x slower in the page. main before the low BASE: 1.11 MB; the regression: 5.05 MB.
if (copied > 2 * 1048576) fails.push(`fork copies ${(copied / 1048576).toFixed(2)} MB per child (want <= 2 MB)`);
console.log('stub calls by nr: ' + JSON.stringify(Object.fromEntries(calls)));
console.log(fails.length ? 'FAIL: ' + fails.join(' / ') : 'OK');
process.exit(fails.length ? 1 : 0);
