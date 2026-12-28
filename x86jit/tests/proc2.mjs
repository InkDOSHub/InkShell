// X86-WINE-PROC step 2a: processes in run-node with X86_MEM=wine (os/proc2.mjs), off by default. tests/proc2-x86.c is
// built twice (gcc -static, glibc): the parent and, with -DCHILD, another program it starts. It checks fork + wait4
// status, the child's pid/ppid and memory copy (heap, data, a MAP_FIXED map), pipes both ways with EOF, WNOHANG,
// kill SIGTERM (WIFSIGNALED), a SIGUSR1 handler with sigsuspend, SIGPIPE, waitpid(-1), ECHILD, posix_spawn with dup2
// into a pipe, argv and envp, vfork + _exit / execve, execve keeping cwd and plain fds and closing O_CLOEXEC ones, a #!
// script, symlink/readlink/lstat/stat/unlink, and a final execve of the whole process.
// With X86_MEM=wine, run-node (JIT and interpreter) must print byte for byte what Linux prints; the musl programs
// tests/bin/fork-x86 and wait-x86 too. Without the switch, run-node must print what x86jit printed before this change
// (OFF below, recorded on the base branch): the default path is not touched. Also reports time, node's peak RSS (all
// processes are Worker threads of one node process) and the number of processes made.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = mkdtempSync(tmpdir() + '/proc2-');
const OFF = [
  'getpid > 1: yes',
  'getppid > 0: yes',
  'fork: errno 38',
  'kill missing pid: -1 errno 38',
  'waitpid(-1) x3: codes mask 0x0',
  'wait with no children: -1 errno 38',
  'spawn: err 38, child -, its stdout: (none)',
  'spawn missing program: err 38',
  'vfork: errno 38',
  'execve missing: -1 errno 38',
  'symlink: -1 errno 38',
  'readlink: -1 []',
  'lstat: -1 link no size -1',
  'stat: -1 regular no size -1',
  'open through the link: []',
  'symlink again: -1 errno 38',
  'readlink of a file: -1 errno 22',
  'unlink link: -1, readlink after: -1 errno 2',
  'final execve failed: errno 38',
];
const fails = [],
  rows = [];
const rssHook = dir + '/rss.mjs';
writeFileSync(
  rssHook,
  "process.on('exit', () => console.error('MAXRSS ' + Math.round(process.resourceUsage().maxRSS / 1024)));\n",
);
const sh = (c, a, env = {}) =>
  spawnSync(c, a, {
    encoding: 'utf8',
    env: { ...process.env, X86_MEM: '', ...env },
    maxBuffer: 1 << 26,
    timeout: 300000,
  });
const lines = (s) => s.split('\n').filter((l) => l && !l.startsWith('{'));
const info = (r) => {
  const l = r.stderr.split('\n').filter((x) => x.startsWith('{"mode"'));
  try {
    return JSON.parse(l[l.length - 1]);
  } catch {
    return {};
  }
};
const parent = dir + '/proc2-x86',
  child = dir + '/proc2-child';
for (const [out, extra] of [
  [parent, []],
  [child, ['-DCHILD']],
])
  if (sh('gcc', ['-O2', '-static', '-w', ...extra, '-o', out, here + '/proc2-x86.c']).status)
    fails.push(`gcc ${out} failed`);
const tmp = dir + '/t';
sh('mkdir', [tmp]);
const cases = [
  ['proc2-x86 (glibc)', [parent, child, parent, tmp], true],
  ['fork-x86 (musl)', [here + '/bin/fork-x86'], false],
  ['wait-x86 (musl)', [here + '/bin/wait-x86'], false],
];
for (const [name, argv, withOff] of cases) {
  if (fails.length && name.startsWith('proc2')) break;
  const nr = sh(argv[0], argv.slice(1)),
    nat = nr.stdout;
  if (name.startsWith('proc2') && lines(nat).length < 40)
    fails.push(`${name}: native printed ${lines(nat).length} lines`);
  const runs = [
    ['X86_MEM=wine jit', { X86_MEM: 'wine' }, nat],
    ['X86_MEM=wine interp', { X86_MEM: 'wine', MODE: 'interp' }, nat],
    ...(withOff ? [['default (off)', {}, OFF.join('\n') + '\n']] : []),
  ];
  for (const [what, env, want] of runs) {
    const t0 = performance.now(),
      r = sh('node', ['--import', rssHook, here + '/../run-node.mjs', ...argv], env),
      ms = performance.now() - t0,
      got = lines(r.stdout).join('\n') + '\n',
      rss = +(/MAXRSS (\d+)/.exec(r.stderr) || [])[1],
      j = info(r),
      procs = 1 + ((j.forks && j.forks.n) || 0) + (j.vforks || 0),
      wl = lines(want),
      gl = lines(got),
      bad = wl.filter((l, i) => gl[i] !== l).length + Math.max(0, gl.length - wl.length);
    rows.push(
      `| ${name} | ${what} | ${wl.length - bad} of ${wl.length} | ${env.X86_MEM ? procs : 1} | ${rss} | ${ms.toFixed(0)} |`,
    );
    if (bad) {
      fails.push(`${name} ${what}: ${bad} lines differ`);
      wl.forEach((l, i) => gl[i] !== l && fails.push(`  want "${l}" got "${gl[i] ?? '(none)'}"`));
    }
    if (r.status) fails.push(`${name} ${what}: run-node exit ${r.status}: ${r.stderr.split('\n').slice(-3).join(' ')}`);
    if (/^ERROR/m.test(r.stderr)) fails.push(`${name} ${what}: ${/^ERROR.*$/m.exec(r.stderr)[0]}`);
  }
}
// the off run made no process and left nothing behind; the native run cleaned its files
const left = sh('ls', ['-A', tmp]).stdout.trim();
if (left) fails.push(`native run left files: ${left}`);
rmSync(dir, { recursive: true, force: true });
console.log('=== SUMMARY ===');
console.log('X86-WINE-PROC step 2a [Node] (lines as wanted: native for X86_MEM=wine, the old output for off)');
console.log(
  '| program | run-node | lines as wanted | processes | node peak RSS MB, all processes (smaller is better) | ms (smaller is better) |' +
    '\n|---|---|---|---|---|---|',
);
console.log(rows.join('\n'));
for (const f of fails) console.log('FAIL ' + f);
console.log(`RESULT ${fails.length ? 'FAIL' : 'OK'} (${rows.length} runs, ${fails.length} failures)`);
process.exit(fails.length ? 1 : 0);
