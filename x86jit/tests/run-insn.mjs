// Build tests/insn.s, run it natively, under the interpreter and under the JIT (hot = 1), and compare every case;
// the JIT again on the same cases linked at 0x10000.
// usage: node tests/run-insn.mjs     (x86-64 host with binutils)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { makeMachine, loadElf, run, resetCaches } from '../core.mjs';
const dir = new URL('.', import.meta.url).pathname;
execFileSync('node', [dir + 'gen-insn.mjs'], { stdio: 'inherit' });
execFileSync('as', ['-o', dir + 'bin/insn.o', dir + 'insn.s']);
execFileSync('ld', ['-static', '-o', dir + 'bin/insn', dir + 'bin/insn.o']);
// the same cases linked at 0x10000 (Linux's lowest mmap address; x86jit's BASE): a low static program must load and run
execFileSync('ld', ['-static', '-Ttext-segment=0x10000', '-o', dir + 'bin/insn-low', dir + 'bin/insn.o']);
const cases = JSON.parse(readFileSync(dir + 'insn-cases.json', 'utf8'));
const NATIVE = {
  insn: execFileSync(dir + 'bin/insn', { maxBuffer: 1 << 26 }),
  'insn-low': execFileSync(dir + 'bin/insn-low', { maxBuffer: 1 << 26 }),
};
const emu = (mode) => {
  resetCaches();
  const m = makeMachine();
  loadElf(m, readFileSync(dir + 'bin/insn'));
  const t0 = performance.now();
  run(m, { mode, hot: 1 });
  return { out: Buffer.from(m.out.join(''), 'latin1'), ms: performance.now() - t0, m };
};
// output is binary: collect raw bytes instead of text
const FIELDS = [
  'rax',
  'rbx',
  'rcx',
  'rdx',
  'rsi',
  'rdi',
  'flags',
  'mem0',
  'mem16',
  'xmm0lo',
  'xmm0hi',
  'xmm1lo',
  'xmm1hi',
];
let allOk = true;
for (const mname of ['interp', 'jit', 'jit-tlb', 'jit-low']) {
  const mode = mname === 'interp' ? 'interp' : 'jit',
    tlb = mname === 'jit-tlb',
    bin = mname === 'jit-low' ? 'insn-low' : 'insn',
    native = NATIVE[bin];
  resetCaches();
  const m = makeMachine();
  try {
    loadElf(m, readFileSync(dir + 'bin/' + bin));
  } catch (e) {
    console.log(`${mname}: ${bin} does not load: ${e.message}`);
    allOk = false;
    continue;
  }
  const raw = [];
  m.rawOut = raw;
  m.jitStats = new Map();
  const t0 = performance.now();
  run(m, { mode, tlb, tlbCache: false, hot: 1 });
  const ms = performance.now() - t0;
  const out = Buffer.concat(raw);
  let bad = 0;
  const fam = new Map();
  for (let i = 0; i < cases.length; i++) {
    const a = native.subarray(i * 104, i * 104 + 104),
      b = out.subarray(i * 104, i * 104 + 104);
    if (a.equals(b)) continue;
    bad++;
    const f = cases[i].split(' ')[0];
    fam.set(f, (fam.get(f) || 0) + 1);
    if (bad <= 8) {
      const diffs = FIELDS.filter((_, k) => !a.subarray(k * 8, k * 8 + 8).equals(b.subarray(k * 8, k * 8 + 8))).map(
        (n) => {
          const k = FIELDS.indexOf(n);
          return `${n} native ${a.readBigUInt64LE(k * 8).toString(16)} emu ${b.length >= k * 8 + 8 ? b.readBigUInt64LE(k * 8).toString(16) : '-'}`;
        },
      );
      console.log(`${mname} case ${i} [${cases[i]}]: ${diffs.join('; ')}`);
    }
  }
  allOk &&= bad === 0 && out.length === native.length;
  if (mname === 'jit')
    console.log(`jit compiled ${m.jitStats.size} op kinds: ${[...m.jitStats.keys()].sort().join(' ')}`);
  console.log(
    `${mname}: ${cases.length - bad}/${cases.length} cases match (${ms.toFixed(0)} ms)${bad ? ' failing: ' + JSON.stringify(Object.fromEntries(fam)) : ''}`,
  );
}
console.log(
  '=== SUMMARY ===\n' +
    (allOk ? 'OK' : 'FAIL') +
    ` ${cases.length} single-instruction cases, native = interpreter = JIT (and JIT linked at 0x10000)`,
);
process.exit(allOk ? 0 : 1); // x86-m3.yml runs this under pipefail: a mismatch fails the step
