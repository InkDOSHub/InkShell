// Run an x86-64 ELF under the interpreter or JIT in Node, with read-only host files. A dynamic ELF gets its PT_INTERP
// (e.g. /lib64/ld-linux-x86-64.so.2) from the host. GUEST_X=v in the environment becomes X=v in the guest's envp.
// usage: [MODE=interp|jit] [MEM=flat|tlb] [X86_MEM=wine] [PROF=1] [GUEST_HOME=/tmp] node run-node.mjs PROG [args...]
import { readFileSync } from 'node:fs';
import { makeMachine, loadElf, elfInterp, run, regsOf, resetCaches, exportFiles } from './core.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { host } from './os/nodehost.mjs?v=1';
const [prog, ...args] = process.argv.slice(2);
const mode = process.env.MODE || 'jit',
  mem = process.env.MEM || 'flat';
resetCaches();
// X86-WINE-MEM2 step 1: X86_MEM=wine picks the two-area layout of cpu/mem2.mjs (test runner only, off by default)
const mem2 = process.env.X86_MEM === 'wine' ? (await import('./cpu/mem2.mjs?v=1')).WINE : null;
if (mem2 && mem === 'tlb') throw new Error('X86_MEM=wine has no TLB: use MEM=flat');
if (process.env.X86_MEM && !mem2) throw new Error('X86_MEM: only "wine" is known');
let m = makeMachine(host, mem2);
m.exe = (await import('node:path')).resolve(prog);
m.cwd = process.cwd();
m.prof = !!process.env.PROF;
if (process.env.PROFB) m.blockProf = new Map();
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
const bytes = readFileSync(prog),
  want = process.env.INTERP || elfInterp(bytes), // INTERP: another interpreter than the ELF's PT_INTERP
  envp = Object.entries(process.env)
    .filter(([k]) => k.startsWith('GUEST_'))
    .map(([k, v]) => k.slice(6) + '=' + v);
loadElf(m, bytes, [prog, ...args], envp, want ? readFileSync(want) : null);
// X86-WINE-PROC step 2a: with X86_MEM=wine this is process 1000 of a process table (fork, vfork, execve, wait4, kill,
// pipes between processes, symlinks: os/proc2.mjs); stdio goes straight to node's fds 0-2
const P = mem2 ? await import('./os/proc2.mjs?v=1') : null;
if (P) P.procInit(m);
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
let cur = m;
const opts = {
  mode,
  tlb: mem === 'tlb',
  hot: +(process.env.HOT || 50),
  jitOps: process.env.JITOPS || 'all',
  count: !!process.env.COUNT,
  log: (s) => process.env.LOG && console.error(s),
  watch: P ? P.procWatch(() => cur, runaway()) : runaway(),
};
try {
  if (P) ({ m, st, err } = P.runProc(m, run, opts, (x) => (cur = x)));
  else st = run(m, opts);
} catch (e) {
  err = e;
}
if (P) P.procExit(m, err);
const ms = performance.now() - t0;
if (m.steplog) {
  (await import('node:fs')).writeFileSync(process.env.STEPOUT || 'emu.trace', m.steplog.out.join('\n') + '\n');
}
process.stdout.write(m.out.join(''));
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
  ...(P && m.killedBy ? { signal: m.killedBy } : {}),
  ...(P && (m.forkStats || m.vforks || (m.stats && m.stats.execs))
    ? { forks: m.forkStats, vforks: m.vforks, execs: m.stats && m.stats.execs }
    : {}),
  ...st,
  regs: regsOf(m),
};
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
