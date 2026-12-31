// X86-WINE-MEM2 step 1: the two-area layout (cpu/mem2.mjs), on only with X86_MEM=wine in run-node. tests/mem2-x86.c
// does Wine's memory pattern (top probe, low reserve of 0x10000 .. 8 GB, mmap(NULL) after it, KUSER_SHARED_DATA at
// 0x7ffe0000, munmap reuse, PROT_NONE then mprotect, brk). Built twice (gcc -static: image in area L; -static-pie:
// image in area H). With X86_MEM=wine, run-node (JIT and interpreter) must print what Linux prints. Without it,
// run-node must print what x86jit printed before this change (OFF below, recorded on the base branch): the default
// layout is not touched. The reserve must cost no memory: node's peak RSS with X86_MEM=wine stays under 1 GB although
// the program reserves about 2 GB (before, every reserve was zero-filled).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = mkdtempSync(tmpdir() + '/mem2-');
const OFF = [
  'brk grows by 64 KB: yes',
  'new heap reads zero: yes',
  'top probe finds a limit above 8 GB: no',
  'noreplace on a used range: errno 17',
  'used range kept: yes',
  'mmap(NULL) after munmap reuses the range: no',
  'reused range reads zero: yes',
  'PROT_NONE over a dirty range, then mprotect: ok 0, reads zero: yes',
  'mprotect NONE then RW keeps data: yes',
  'low reserve took more than 64 MB: yes',
  'mmap(NULL) 1 MB after the low reserve: errno 12',
  'MAP_FIXED at 0x7ffe0000: errno 12',
  'MAP_FIXED commit inside the reserve: errno 12',
  '64 more 1 MB maps, zero: 0',
  'view block kept: no',
];
const RSS_CAP = 1024; // MB
const fails = [],
  rows = [],
  nums = [];
const rssHook = dir + '/rss.mjs';
writeFileSync(
  rssHook,
  "process.on('exit', () => console.error('MAXRSS ' + Math.round(process.resourceUsage().maxRSS / 1024)));\n",
);
const sh = (c, a, env = {}) =>
  spawnSync(c, a, { encoding: 'utf8', env: { ...process.env, X86_MEM: '', ...env }, maxBuffer: 1 << 26 });
const lines = (r) => r.stdout.split('\n').filter((l) => l && !l.startsWith('{'));
const node = (prog, env) => sh('node', ['--import', rssHook, here + '/../run-node.mjs', prog], env);
for (const [name, flag] of [
  ['static', '-static'],
  ['static-pie', '-static-pie'],
]) {
  const prog = dir + '/mem2-' + name;
  if (sh('gcc', ['-O2', flag, '-o', prog, here + '/mem2-x86.c']).status) {
    fails.push(`gcc ${flag} failed`);
    continue;
  }
  const nat = lines(sh(prog, []));
  if (nat.length < 22) fails.push(`${name}: native printed ${nat.length} lines, want 22`);
  const runs = [
    ['X86_MEM=wine jit', { X86_MEM: 'wine' }, nat],
    ['X86_MEM=wine interp', { X86_MEM: 'wine', MODE: 'interp' }, nat],
    ['default (off)', {}, OFF],
  ];
  for (const [what, env, want] of runs) {
    const t0 = performance.now(),
      r = node(prog, env),
      ms = performance.now() - t0,
      got = lines(r),
      rss = +(/MAXRSS (\d+)/.exec(r.stderr) || [])[1];
    const bad = want.filter((l, i) => got[i] !== l).length + Math.max(0, got.length - want.length);
    rows.push(`| ${name} | ${what} | ${want.length - bad} of ${want.length} | ${rss} | ${ms.toFixed(0)} |`);
    nums.push({ name, what, rss, ms });
    if (bad) {
      fails.push(`${name} ${what}: ${bad} lines differ`);
      want.forEach((l, i) => got[i] !== l && fails.push(`  want "${l}" got "${got[i] ?? '(none)'}"`));
    }
    if (r.status) fails.push(`${name} ${what}: run-node exit ${r.status}: ${r.stderr.split('\n').slice(-3).join(' ')}`);
    if (env.X86_MEM && !(rss < RSS_CAP)) fails.push(`${name} ${what}: peak RSS ${rss} MB, want < ${RSS_CAP} MB`);
  }
}
// the switch is explicit: an unknown value and MEM=tlb with it are refused, nothing runs
const bad1 = sh('node', [here + '/../run-node.mjs', dir + '/mem2-static'], { X86_MEM: 'other' });
if (!bad1.status || !/only "wine"/.test(bad1.stderr)) fails.push('X86_MEM=other was not refused');
const bad2 = sh('node', [here + '/../run-node.mjs', dir + '/mem2-static'], { X86_MEM: 'wine', MEM: 'tlb' });
if (!bad2.status || !/no TLB/.test(bad2.stderr)) fails.push('X86_MEM=wine with MEM=tlb was not refused');
rmSync(dir, { recursive: true, force: true });
console.log('=== SUMMARY ===');
console.log('X86-WINE-MEM2 step 1 [Node] (lines as wanted: native for X86_MEM=wine, the old output for off)');
console.log('| build | run-node | lines as wanted | peak RSS MB (smaller is better) | ms |\n|---|---|---|---|---|');
console.log(rows.join('\n'));
for (const f of fails) console.log('FAIL ' + f);
console.log(`RESULT ${fails.length ? 'FAIL' : 'OK'} (${rows.length} runs, ${fails.length} failures)`);
process.exit(fails.length ? 1 : 0);
