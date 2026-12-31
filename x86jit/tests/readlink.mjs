// PROTON-P1: readlink as Linux gives it. x86jit used to answer the program's own path for ANY readlink, so musl's
// realpath could not resolve /usr/bin/wine64 and Wine stopped ("cannot get path to ntdll.so"). Two paths:
// 1. run-node (local backend, os/syscalls.mjs): tests/readlink-x86.c, gcc -static, must print what it prints natively;
// 2. the page (remote.mjs): /proc/<own pid>/exe (what realpath of /proc/self/exe asks) stays the program's path, other
//    pids and paths go to the guest. Checked with a fake stub that answers /proc/self like a guest.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeMachine } from '../core.mjs?v=45';
import { lin } from '../x86.mjs?v=39';
import { remoteBackend } from '../remote.mjs?v=38';

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = mkdtempSync(tmpdir() + '/readlink-'),
  prog = dir + '/readlink-x86',
  data = dir + '/d';
const fails = [],
  rows = [];
const sh = (c, a) => spawnSync(c, a, { encoding: 'utf8' });
spawnSync('mkdir', [data]);
writeFileSync(data + '/file', 'hi\n');
symlinkSync('file', data + '/link');
if (sh('gcc', ['-O2', '-static', '-o', prog, here + '/readlink-x86.c']).status) fails.push('gcc -static failed');
else {
  const nat = sh(prog, [data]),
    jit = sh('node', [here + '/../run-node.mjs', prog, data]);
  const a = nat.stdout.split('\n').filter(Boolean),
    b = jit.stdout.split('\n').filter((l) => l && !l.startsWith('{'));
  a.forEach((l, i) => {
    const same = l === b[i];
    rows.push(
      `| run-node | ${l.replaceAll(dir, '$D')} | ${same ? 'same' : 'GOT ' + (b[i] || '(none)').replaceAll(dir, '$D')} |`,
    );
    if (!same) fails.push(`run-node: ${l} / ${b[i]}`);
  });
  if (a.length < 8) fails.push(`native printed ${a.length} lines, want 8`);
}
{
  const asked = [];
  const stub = (nr, a, d, outLen) => {
    const p = Buffer.from(d.subarray(Number(a[1]) - 0x7f000000))
      .toString('latin1')
      .split('\0')[0];
    asked.push(p);
    if (p === '/proc/self') return { r: 4, out: Buffer.from('4321') };
    return { r: -22, out: null };
  };
  const BASE = 0x7f000000,
    r = remoteBackend(stub, BASE, 1 << 20),
    mm = makeMachine({}),
    P = 0x410000n,
    B = 0x420000n;
  const ask = (s) => {
    mm.u8.set(Buffer.from(s + '\0'), lin(P));
    return r(mm, 89, [P, B, 4096n]);
  };
  const cases = [
    ['/proc/self/exe', undefined],
    ['/proc/thread-self/exe', undefined],
    ['/proc/4321/exe', undefined],
    ['/proc/99/exe', -22],
    ['/usr/bin/wine64', -22],
  ];
  for (const [p, want] of cases) {
    const got = ask(p),
      same = got === want;
    rows.push(
      `| page (fake guest, pid 4321) | ${p} | ${same ? (want === undefined ? "program's path" : 'asked of the guest') : 'GOT ' + got} |`,
    );
    if (!same) fails.push(`page: ${p} gave ${got}`);
  }
  const wantAsked = ['/proc/self', '/proc/99/exe', '/usr/bin/wine64'];
  if (JSON.stringify(asked) !== JSON.stringify(wantAsked)) fails.push('guest asked ' + JSON.stringify(asked));
}
rmSync(dir, { recursive: true, force: true });
console.log('=== SUMMARY ===\nPROTON-P1 readlink [Node]\n| path | case | result |\n|---|---|---|\n' + rows.join('\n'));
for (const f of fails) console.log('FAIL ' + f);
console.log(`RESULT ${fails.length ? 'FAIL' : 'OK'} (${rows.length - fails.length} of ${rows.length} cases as Linux)`);
process.exit(fails.length ? 1 : 0);
