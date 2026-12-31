// Run an x86-64 ELF under the interpreter or JIT in Node, with read-only host files. A dynamic ELF gets its PT_INTERP
// (e.g. /lib64/ld-linux-x86-64.so.2) from the host. GUEST_X=v in the environment becomes X=v in the guest's envp.
// usage: [MODE=interp|jit] [MEM=flat|tlb] [X86_MEM=wine] [PROF=1] [GUEST_HOME=/tmp] node run-node.mjs PROG [args...]
import { readFileSync, statSync, lstatSync, readdirSync, readlinkSync } from 'node:fs';
import { makeMachine, loadElf, elfInterp, run, regsOf, resetCaches, exportFiles } from './core.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
const [prog, ...args] = process.argv.slice(2);
const mode = process.env.MODE || 'jit',
  mem = process.env.MEM || 'flat';
const toStat = (st) => ({
  mode: Number(st.mode),
  size: Number(st.size),
  ino: st.ino,
  uid: Number(st.uid),
  gid: Number(st.gid),
  mtimeNs: st.mtimeNs,
  atimeNs: st.atimeNs,
  ctimeNs: st.ctimeNs,
  nlink: Number(st.nlink),
  blocks: Number(st.blocks),
});
const DEVS = { '1:3': 'null', '1:5': 'zero', '1:8': 'random', '1:9': 'urandom' }; // Linux mem-device numbers
const host = {
  // PROTON-P1: the real link, or a negative errno (EINVAL: not a link, ENOENT: missing), as Linux's readlink
  readlink(path) {
    try {
      return readlinkSync(path);
    } catch (e) {
      return e.code === 'EINVAL'
        ? -22
        : e.code === 'ENOENT'
          ? -2
          : e.code === 'ENOTDIR'
            ? -20
            : e.code === 'EACCES'
              ? -13
              : -5;
    }
  },
  // X86-SWEEP: lstat / fstatat(AT_SYMLINK_NOFOLLOW) see the link itself (ls -l)
  lstat(path) {
    try {
      return toStat(lstatSync(path, { bigint: true }));
    } catch {
      return null;
    }
  },
  stat(path) {
    try {
      return toStat(statSync(path));
    } catch {
      return null;
    }
  },
  open(path) {
    try {
      const st = statSync(path, { bigint: true });
      if (st.isDirectory()) {
        const entries = [
          ['.', 4],
          ['..', 4],
          ...readdirSync(path, { withFileTypes: true }).map((d) => [
            d.name,
            d.isDirectory() ? 4 : d.isSymbolicLink() ? 10 : 8,
          ]),
        ];
        return { dir: true, entries, stat: toStat(st) };
      }
      // X86-DEVFILES: a character device is never read whole (/dev/urandom never ends); os/files.mjs serves the four
      // below on each read, any other one fails to open (ENXIO)
      if (st.isCharacterDevice())
        return { dev: DEVS[`${st.rdev >> 8n}:${st.rdev & 0xffn}`] || 'other', stat: toStat(st) };
      return { data: new Uint8Array(readFileSync(path)), stat: toStat(st) };
    } catch {
      return null;
    }
  },
};
resetCaches();
// X86-WINE-MEM2 step 1: X86_MEM=wine picks the two-area layout of cpu/mem2.mjs (test runner only, off by default)
const mem2 =
  process.env.X86_MEM === 'wine'
    ? (await import('./cpu/mem2.mjs?v=4')).wineLayout(
        process.env.X86_WINE_H ? BigInt(process.env.X86_WINE_H) << 20n : undefined,
        BigInt(process.env.X86_WINE_PE || 0) << 20n,
        process.env.X86_WINE_L ? BigInt(process.env.X86_WINE_L) << 20n : undefined, // X86-WINE-WEBKIT
      )
    : null;
if (mem2 && mem === 'tlb') throw new Error('X86_MEM=wine has no TLB: use MEM=flat');
if (process.env.X86_MEM && !mem2) throw new Error('X86_MEM: only "wine" is known');
const m = makeMachine(host, mem2);
// X86-BRIDGE-SHM: X86_SHM=1 (with X86_MEM=wine) gives the machine a pool of its own, so MAP_SHARED maps go to it
// (os/shm.mjs); one process only here (no fork in Node), for the JIT's slow path and its cost
if (mem2 && process.env.X86_SHM === '1') {
  const { shmAttach, shmNewPool } = await import('./os/shm.mjs');
  shmAttach(m, shmNewPool());
}
m.exe = (await import('node:path')).resolve(prog);
m.cwd = process.cwd();
m.prof = !!process.env.PROF;
if (process.env.PROFB) m.blockProf = new Map();
if (process.env.RUNSTATS) m.runStats = { entries: 0, switches: 0, interpBlocks: 0 }; // run loop counters (core.mjs)
if (process.env.TRACE) m.trace = [];
if (process.env.STEPLOG) m.steplog = { n: +process.env.STEPLOG, out: [] };
if (process.env.SYSLOG) m.syslog = (s) => console.error(s);
// STREAM: the guest's stdout and stderr go out as they are written, not kept until exit, so a run that is killed (or
// prints without end) still shows them and does not grow in memory
if (process.env.STREAM)
  for (const [k, w] of [
    ['out', process.stdout],
    ['err', process.stderr],
  ])
    m[k] = { push: (s) => w.write(s), join: () => '' };
// X86-SWEEP: stdout keeps the program's bytes as written (gzip -c, xz -c); text decoding is only for stderr
if (!process.env.STREAM) m.rawOut = [];
const bytes = readFileSync(prog),
  want = process.env.INTERP || elfInterp(bytes), // INTERP: another interpreter than the ELF's PT_INTERP
  envp = Object.entries(process.env)
    .filter(([k]) => k.startsWith('GUEST_'))
    .map(([k, v]) => k.slice(6) + '=' + v);
loadElf(m, bytes, [prog, ...args], envp, want ? readFileSync(want) : null);
// X86-STEAM-RIP: MAXRSS=<MB> stops a run whose memory passes the cap (a jump into data runs on block after block, each
// new one kept), printing the rip and the last 16 block starts, oldest first, so the bad jump can be found
function runaway() {
  const cap = +(process.env.MAXRSS || 0);
  if (!cap) return null;
  const ring = new Array(16).fill(null);
  let n = 0;
  return (rip) => {
    ring[n++ & 15] = rip;
    if (n & 63 || process.memoryUsage.rss() < cap * 1048576) return;
    const last = [];
    for (let i = n - 16; i < n; i++) if (i >= 0) last.push(ring[i & 15].toString(16));
    const mb = Math.round(process.memoryUsage.rss() / 1048576);
    console.error(
      `ERROR runaway at rip=${rip.toString(16)} (RSS ${mb} MB > ${cap} MB; last 16 block starts ${last.join(' ')})`,
    );
    return 'exit';
  };
}
const t0 = performance.now();
let st = {},
  err = null;
try {
  st = run(m, {
    mode,
    tlb: mem === 'tlb',
    hot: process.env.HOT || undefined, // unset = core.mjs WARMUP; n, 'LxN' or 'LgG' (X86-WARMUP2)
    jitOps: process.env.JITOPS || 'all',
    count: !!process.env.COUNT,
    log: (s) => process.env.LOG && console.error(s),
    watch: runaway(),
  });
} catch (e) {
  err = e;
}
const ms = performance.now() - t0;
if (m.steplog) {
  (await import('node:fs')).writeFileSync(process.env.STEPOUT || 'emu.trace', m.steplog.out.join('\n') + '\n');
}
process.stdout.write(m.rawOut ? Buffer.concat(m.rawOut) : m.out.join(''));
process.stderr.write(m.err.join(''));
if (process.env.OUTDIR) {
  // copy the files the guest wrote (in memory) to OUTDIR, keeping paths relative to cwd
  for (const [p, data] of Object.entries(exportFiles(m))) {
    const rel = p.startsWith(m.cwd + '/') ? p.slice(m.cwd.length + 1) : p.replace(/^\//, 'ROOT/');
    const dst = process.env.OUTDIR + '/' + rel;
    mkdirSync(dst.slice(0, dst.lastIndexOf('/')), { recursive: true });
    writeFileSync(dst, data);
  }
}
const info = {
  mode,
  mem,
  ...(mem2 ? { x86mem: 'wine' } : {}),
  ms: +ms.toFixed(1),
  icount: m.icount,
  exit: m.exited,
  ...st,
  regs: regsOf(m),
};
if (m.runStats) info.runStats = m.runStats;
if (m.unknownSys) info.unknownSys = Object.fromEntries(m.unknownSys);
if (m.prof) info.ops = Object.fromEntries([...m.ops].sort((a, b) => b[1] - a[1]));
if (m.blockProf)
  info.blocks = [...m.blockProf]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([r, n]) => r.toString(16) + ':' + n);
if (process.env.SYS) info.sys = Object.fromEntries(m.sys || []);
console.error(JSON.stringify(info));
if (err) {
  console.error('ERROR', err.message);
  if (m.trace)
    console.error(
      'TRACE ' +
        m.trace
          .slice(-+process.env.TRACE)
          .map((x) => x.toString(16))
          .join(' '),
    );
  process.exitCode = 1;
}
