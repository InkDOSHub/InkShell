// X86-STD-DF: tests/df-x86.c (memmove that overlaps upward, DF in a signal handler and after rt_sigreturn, DF per
// thread) must print under run-node, JIT and interpreter, what it prints natively. Before X86-STD-DF run-node stopped at
// musl memmove's std ("opcode fd not decoded"). usage: node x86jit/tests/df.mjs   Ends with === SUMMARY ===.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname),
  prog = here + '/bin/df-x86';
const nat = spawnSync(prog, { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
const fails = [],
  rows = [];
for (const mode of ['jit', 'interp']) {
  const r = spawnSync('node', [here + '/../run-node.mjs', prog], {
    encoding: 'utf8',
    env: { ...process.env, MODE: mode },
  });
  const got = r.stdout.split('\n').filter((l) => l && !l.startsWith('{'));
  const same = nat.length === 3 && JSON.stringify(got) === JSON.stringify(nat) && !/ERROR/.test(r.stderr);
  rows.push(`| ${mode} | ${same ? '3/3 lines as Linux' : 'GOT ' + JSON.stringify(got) + ' ' + r.stderr.slice(-160)} |`);
  if (!same) fails.push(mode);
}
console.log(
  '=== SUMMARY ===\nX86-STD-DF [Node]: ' + nat.join('; ') + '\n| run | output |\n|---|---|\n' + rows.join('\n'),
);
console.log(`RESULT ${fails.length ? 'FAIL' : 'OK'} (${rows.length} runs, ${fails.length} failed)`);
process.exit(fails.length ? 1 : 0);
