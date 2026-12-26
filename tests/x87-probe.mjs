// PROBE (branch only, not for main): which x87 ops Valve's linux64 steamcmd reaches under x86jit, counted.
// Static: x87 instructions in each loaded ELF (objdump). Dynamic: X87LOG=1 run-node (x87 with f64, logging each op).
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
const repo = process.cwd(),
  W = '/tmp/x87p',
  MS = 'https://media.steampowered.com/client/';
const IN = [
  ['steamcmd_linux.zip', MS + 'steamcmd_linux.zip.9efb1d41936da6a3e1b38382f55779c7f4254862', '2018eba0bc1e63ef86e1b7860bd9f278f9b3a5c0450886b7f859ba8167927826'],
  ['steamcmd_bins_linux.zip', MS + 'steamcmd_bins_linux.zip.436e41ab00db49835f88d53b537b00c3fc2856fd', 'd9ecd48d7943dbeaafcfafbdef3307a57e4f31188885c371a2e817a6b708620f'],
];
const sh = (c, a, o = {}) => execFileSync(c, a, { encoding: 'utf8', maxBuffer: 1 << 28, ...o });
mkdirSync(W, { recursive: true });
for (const [n, u, h] of IN) {
  sh('curl', ['-fsSL', '--retry', '3', '-m', '300', '-o', W + '/' + n, u]);
  const got = createHash('sha256').update(readFileSync(W + '/' + n)).digest('hex');
  if (got !== h) throw new Error('sha256 ' + n);
}
const sc = W + '/sc';
rmSync(sc, { recursive: true, force: true });
for (const [n] of IN) sh('unzip', ['-oq', W + '/' + n, '-d', sc]);
sh('chmod', ['-R', '+x', sc + '/linux64']);
const prog = sc + '/linux64/steamcmd';
console.log('== ldd\n' + spawnSync('ldd', [prog], { encoding: 'utf8', env: { LD_LIBRARY_PATH: sc + '/linux64' } }).stdout);
const libs = sh('sh', ['-c', `LD_LIBRARY_PATH=${sc}/linux64 ldd ${prog} | grep -o '/[^ ]*' | sort -u`]).trim().split('\n');
console.log('== static x87 counts\n' + sh('sh', [repo + '/tests/x87count.sh', prog, ...libs]));
const C7RE = 'cmpxchg16b|cmpxchg8b|rdrand|rdseed|rdpid|vmptrld|xrstors|xsavec|xsaves';
for (const L of [prog, ...libs]) // 0f c7 (group 9) forms, static
  console.log('C7STATIC ' + L.split('/').pop() + ': ' + sh('sh', ['-c', `objdump -d --no-show-raw-insn ${L} | grep -oE '\\b(${C7RE})\\b' | sort | uniq -c | tr '\\n' ' '; true`]));
for (const [tag, extra] of [['jit', { MODE: 'jit' }], ['interp', { MODE: 'interp' }]]) {
  const t0 = Date.now();
  const r = spawnSync('timeout', ['600', 'node', repo + '/x86jit/run-node.mjs', prog, '+quit'], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    env: { ...process.env, ...extra, X87LOG: '1', GUEST_LD_LIBRARY_PATH: sc + '/linux64', GUEST_HOME: W, GUEST_PATH: '/usr/bin:/bin' },
  });
  const err = r.stderr || '';
  console.log(`== dynamic (${tag}), ${((Date.now() - t0) / 1000).toFixed(1)} s, status ${r.status}`);
  console.log('stdout tail:\n' + (r.stdout || '').split('\n').slice(-15).join('\n'));
  console.log('stderr (no JSON):\n' + err.split('\n').filter((l) => !l.startsWith('{"mode"')).slice(-25).join('\n'));
  if (tag === 'interp') break;
}
console.log('=== SUMMARY ===\nRESULT INFO x87 probe done');
