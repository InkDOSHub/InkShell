// X86-BRIDGE-SHM: x86jit's shared maps in Node (one process: run-node.mjs X86_MEM=wine X86_SHM=1 gives it a pool).
// tests/bin/shm-x86 (source shm-x86.c) maps MAP_SHARED|MAP_ANONYMOUS in area H and at 0x7ffe0000 in area L, which
// moves the JIT's fast windows; its heap, a private map and both shared maps must give the reference answers under
// the JIT and the interpreter. Then the cost per loop step (2 loads + 1 store) in each place, without and with the
// shared maps (ns, lower = better; one run each, so ballpark). The page side (two processes, memfd, fork, SCM_RIGHTS)
// is in tests/procipc-page.mjs (WINE=1). Ends with === SUMMARY ===.
//   usage (from x86jit/): node tests/shm.mjs [N]
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname),
  N = process.argv[2] || '1000000';
const runOne = (env, args) => {
  const r = spawnSync('node', [path.join(here, '../run-node.mjs'), path.join(here, 'bin/shm-x86'), ...args], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 600000,
  });
  return r.stdout + r.stderr;
};
const rows = [],
  fails = [];
const check = (name, out) => {
  const ok = /^T shm OK/m.test(out);
  if (!ok) fails.push(name);
  rows.push(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ': ' + out.slice(0, 300).replace(/\s+/g, ' ')}`);
  return out;
};
const wine = { X86_MEM: 'wine', X86_SHM: '1' };
check('jit, shared maps in H and L', runOne({ ...wine, MODE: 'jit' }, ['map', '200000']));
check('interpreter, shared maps in H and L', runOne({ ...wine, MODE: 'interp' }, ['map', '20000']));
check('jit, flat layout (no pool, no shared map)', runOne({ MODE: 'jit' }, ['nomap', '200000']));
const cost = (out) => out.match(/COST n=\d+ ns\/iter heap ([\d.]+) shared ([\d.]+) private ([\d.]+)/)?.slice(1) || [];
const a = cost(check('jit cost, Wine mode, no shared map', runOne({ ...wine, MODE: 'jit' }, ['costnomap', N])));
const b = cost(check('jit cost, Wine mode, shared maps', runOne({ ...wine, MODE: 'jit' }, ['cost', N])));
console.log('\n=== SUMMARY ===');
console.log(rows.join('\n'));
console.log(`ns per loop step (2 loads + 1 store), N=${N}, lower = better [Node]
| where | no shared map | with shared maps |
|---|---|---|
| heap (area L, fast window) | ${a[0] ?? '?'} | ${b[0] ?? '?'} |
| private map (area H, below the shared one: inline slow path) | ${a[2] ?? '?'} | ${b[2] ?? '?'} |
| MAP_SHARED anonymous map (pool, shAcc) | - | ${b[1] ?? '?'} |`);
console.log(fails.length ? `FAIL: ${fails.join(' / ')}` : 'OK');
process.exit(fails.length ? 1 : 0);
