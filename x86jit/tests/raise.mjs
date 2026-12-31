// PROTON-P1: raise and abort as Linux answers them. x86jit had no tkill/tgkill (ENOSYS), so abort() fell through to
// musl's crash instruction and run-node stopped with "ERROR hlt" (Wine's failed assert ended so). tests/raise-x86.c,
// gcc -static, must print under run-node what it prints natively, and end the same: killed by the signal natively,
// exit 128 + signal under run-node (134 for abort, 143 for SIGTERM), in both JIT and interpreter.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { constants } from 'node:os';

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = mkdtempSync(tmpdir() + '/raise-'),
  prog = dir + '/raise-x86';
const fails = [],
  rows = [];
const sh = (c, a, env) => spawnSync(c, a, { encoding: 'utf8', env: { ...process.env, ...env } });
if (sh('gcc', ['-O2', '-static', '-o', prog, here + '/raise-x86.c']).status) fails.push('gcc -static failed');
else
  for (const [args, mode] of [
    [[], 'jit'],
    [[], 'interp'],
    [['term'], 'jit'],
  ]) {
    const nat = sh(prog, args),
      jit = sh('node', [here + '/../run-node.mjs', prog, ...args], { MODE: mode });
    const a = nat.stdout.split('\n').filter(Boolean),
      b = jit.stdout.split('\n').filter((l) => l && !l.startsWith('{'));
    const info = JSON.parse(jit.stderr.split('\n').find((l) => l.startsWith('{')) || '{}');
    const natEnd = nat.signal ? 128 + constants.signals[nat.signal] : nat.status;
    const same = JSON.stringify(a) === JSON.stringify(b) && a.length === 4,
      sameEnd = info.exit === natEnd && !/ERROR/.test(jit.stderr);
    const out = same ? '4/4 lines same' : 'GOT ' + JSON.stringify(b),
      end = `${info.exit}${sameEnd ? '' : ' MISMATCH'}`;
    rows.push(`| ${mode} ${args.join(' ') || '(abort)'} | ${out} | ${nat.signal || nat.status} | ${end} |`);
    if (!same) fails.push(`${mode} ${args}: lines ${JSON.stringify(a)} / ${JSON.stringify(b)}`);
    if (!sameEnd) fails.push(`${mode} ${args}: end native ${natEnd}, run-node ${info.exit} ${jit.stderr.slice(-200)}`);
  }
rmSync(dir, { recursive: true, force: true });
console.log(
  '=== SUMMARY ===\nPROTON-P1 raise/abort [Node]\n| run | output | native end | run-node exit |\n|---|---|---|---|\n' +
    rows.join('\n'),
);
for (const f of fails) console.log('FAIL ' + f);
console.log(`RESULT ${fails.length ? 'FAIL' : 'OK'} (${rows.length} runs, ${fails.length} problems)`);
process.exit(fails.length ? 1 : 0);
