// X86-SWEEP: run-node's file calls against Linux. tests/sweep-fds.c (built here with cc) runs natively and under x86jit
// (jit and interp) in a temporary directory with a file, a symlink to it and a subdirectory; stdout must match byte
// for byte: raw (non-UTF-8) stdout bytes through write and writev, lstat / fstatat(AT_SYMLINK_NOFOLLOW) of a link, the
// host's nlink and st_blocks, dup / dup2 / dup3 / F_DUPFD sharing one offset, F_GETFD of a closed fd, dup of stdout.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = mkdtempSync(tmpdir() + '/sweep-fds-'),
  prog = dir + '/sweep-fds';
writeFileSync(dir + '/file', '0123456789ab');
symlinkSync('file', dir + '/link');
mkdirSync(dir + '/sub');
const built = !spawnSync('cc', ['-O1', '-o', prog, here + '/sweep-fds.c']).status;
let ok = 0,
  fail = 0;
if (!built) {
  fail++;
  console.log('FAIL build: cc could not build tests/sweep-fds.c');
} else {
  const native = spawnSync(prog, [], { cwd: dir });
  console.log(native.stdout.toString('latin1').replace(/[^\n -~]/g, '.'));
  for (const mode of ['jit', 'interp']) {
    const r = spawnSync('node', [here + '/../run-node.mjs', prog], {
      cwd: dir,
      env: { ...process.env, MODE: mode },
      timeout: 60000,
    });
    if (native.status === 0 && r.status === 0 && r.stdout.equals(native.stdout)) {
      ok++;
      console.log(`OK ${mode}: ${r.stdout.length} bytes, the same as native`);
    } else {
      fail++;
      console.log(`FAIL ${mode}: exit ${r.status} (native ${native.status}), stdout:`);
      console.log(r.stdout.toString('latin1').replace(/[^\n -~]/g, '.'));
      console.log(r.stderr.toString().slice(-300));
    }
  }
}
rmSync(dir, { recursive: true });
console.log('=== SUMMARY ===');
console.log(`${fail ? 'FAIL' : 'OK'} sweep-fds: ${ok}/2 runs (jit, interp) print what Linux prints`);
process.exit(fail ? 1 : 0);
