// PROTON-P1: mmap's MAP_FIXED_NOREPLACE as Linux answers it. x86jit used to give every MAP_FIXED_NOREPLACE the address
// asked and zero it, so Wine's reserve of its low area (0x10000 up, halving on each failure) wiped the program, its
// libraries and the stack, and Wine stopped with "fault at 0x0". tests/mmap-x86.c, gcc -static, must print under
// run-node what it prints natively: EEXIST on a used range (image, stack, an mmap), the range kept, ENOMEM outside
// the window, and an mmap without an address never landing on a fixed map.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = mkdtempSync(tmpdir() + '/mmap-'),
  prog = dir + '/mmap-x86';
const fails = [],
  rows = [];
const sh = (c, a) => spawnSync(c, a, { encoding: 'utf8' });
if (sh('gcc', ['-O2', '-static', '-o', prog, here + '/mmap-x86.c']).status) fails.push('gcc -static failed');
else {
  const nat = sh(prog, []),
    jit = sh('node', [here + '/../run-node.mjs', prog]);
  const a = nat.stdout.split('\n').filter(Boolean),
    b = jit.stdout.split('\n').filter((l) => l && !l.startsWith('{'));
  a.forEach((l, i) => {
    const same = l === b[i];
    rows.push(`| ${l} | ${same ? 'same' : 'GOT ' + (b[i] || '(none)')} |`);
    if (!same) fails.push(`${l} / ${b[i] || '(none)'}`);
  });
  if (a.length < 12) fails.push(`native printed ${a.length} lines, want 12`);
  if (jit.status) fails.push('run-node exit ' + jit.status + ': ' + jit.stderr.split('\n').slice(-3).join(' '));
}
rmSync(dir, { recursive: true, force: true });
console.log(
  '=== SUMMARY ===\nPROTON-P1 mmap NOREPLACE [Node]\n| native line | run-node |\n|---|---|\n' + rows.join('\n'),
);
for (const f of fails) console.log('FAIL ' + f);
console.log(`RESULT ${fails.length ? 'FAIL' : 'OK'} (${rows.length - fails.length} of ${rows.length} lines as Linux)`);
process.exit(fails.length ? 1 : 0);
