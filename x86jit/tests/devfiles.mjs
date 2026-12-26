// X86-DEVFILES: character devices in run-node. steamcmd opens /dev/urandom; run-node used to read the whole file at open,
// and an endless device never ends (RSS ~270 MB/s inside one openat, 12 GB on CI). tests/devfiles.s reads /dev/urandom,
// /dev/null and /dev/zero and exits 0 natively; under x86jit it must exit 0 too, quickly, in jit and interp.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = mkdtempSync(tmpdir() + '/devfiles-'),
  prog = dir + '/devfiles';
const sh = (c, a) => spawnSync(c, a, { encoding: 'utf8' });
const built =
  !sh('as', ['-o', prog + '.o', here + '/devfiles.s']).status && !sh('ld', ['-static', '-o', prog, prog + '.o']).status;
let ok = 0,
  fail = 0;
const check = (name, r, s) => {
  if (r.status === 0) {
    ok++;
    console.log(`OK ${name}: exit 0 in ${s} s`);
  } else {
    fail++;
    const why = r.error ? r.error.code : `exit ${r.status} signal ${r.signal}`;
    console.log(
      `FAIL ${name}: ${why} after ${s} s (1-5 = failing step in devfiles.s): ${(r.stderr || '').slice(-200)}`,
    );
  }
};
if (!built) {
  fail++;
  console.log('FAIL build: as/ld could not build tests/devfiles.s');
} else {
  check('native', sh(prog, []), '-');
  for (const mode of ['jit', 'interp']) {
    const t0 = Date.now();
    const r = spawnSync('node', [here + '/../run-node.mjs', prog], {
      env: { ...process.env, MODE: mode },
      encoding: 'utf8',
      timeout: 10000, // before the fix the run never ends and grows ~270 MB/s; 10 s keeps that under 3 GB
    });
    check(mode, r, ((Date.now() - t0) / 1000).toFixed(1));
  }
}
rmSync(dir, { recursive: true });
console.log('=== SUMMARY ===');
console.log(`${fail ? 'FAIL' : 'OK'} devfiles: ${ok}/3 runs exit 0 (native, jit, interp)`);
process.exit(fail ? 1 : 0);
