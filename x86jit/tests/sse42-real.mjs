// X86-V2: a real x86-64-v2 program, not single instructions. tests/sse42-real.c (built here with cc -march=x86-64-v2)
// scans text with SSE4.2 string compares through intrinsics (tokenizer, substring search, ranges, masks, word
// elements, equal each), crc32 and popcnt, and calls glibc's string functions. It runs natively and under x86jit (jit,
// interp, and jit with CPUID offering x86-64-v2 so glibc picks its SSE4.2 string functions); stdout must match byte
// for byte, and each run must have executed the SSE4.2 string ops (counted with PROF).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = mkdtempSync(tmpdir() + '/sse42-real-'),
  prog = dir + '/sse42-real';
const built = !spawnSync('cc', ['-O2', '-march=x86-64-v2', '-o', prog, here + '/sse42-real.c']).status;
const RUNS = [
  ['jit', {}],
  ['interp', {}],
  ['jit, CPUID x86-64-v2', { X86_CPUID: 'v2' }],
];
let ok = 0,
  fail = 0;
if (!built) {
  fail++;
  console.log('FAIL build: cc -march=x86-64-v2 could not build tests/sse42-real.c');
} else {
  const native = spawnSync(prog, []);
  process.stdout.write(native.stdout);
  for (const [name, env] of RUNS) {
    const r = spawnSync('node', [here + '/../run-node.mjs', prog], {
      env: { ...process.env, MODE: name.split(',')[0], PROF: '1', ...env },
      timeout: 120000,
    });
    const info = (r.stderr.toString().match(/^\{.*\}$/gm) || []).pop() || '{}',
      ops = JSON.parse(info).ops || {},
      n = Object.entries(ops)
        .filter(([k]) => /pcmp[ei]str[im]/.test(k))
        .map(([k, v]) => `${k.replace('ssex:', '')} ${v}`);
    if (native.status === 0 && r.status === 0 && r.stdout.equals(native.stdout) && n.length === 4) {
      ok++;
      console.log(`OK ${name}: ${r.stdout.length} bytes, the same as native; ran ${n.join(', ')}`);
    } else {
      fail++;
      console.log(`FAIL ${name}: exit ${r.status} (native ${native.status}), ops [${n.join(', ')}], stdout:`);
      process.stdout.write(r.stdout);
      console.log(r.stderr.toString().slice(-300));
    }
  }
}
rmSync(dir, { recursive: true });
console.log('=== SUMMARY ===');
console.log(`${fail ? 'FAIL' : 'OK'} sse42-real: ${ok}/${RUNS.length} runs print what Linux prints`);
process.exit(fail ? 1 : 0);
