// Node runner of the 7-Zip suite (same code as 7zip.html). usage: [MODES=tlb,flat] [BENCH=0] node tests/7zip-node.mjs
import { readFileSync } from 'node:fs';
import { suite, table } from '../sevenzip.mjs';
const here = new URL('.', import.meta.url).pathname;
const t0 = performance.now();
const r = await suite({
  bin: new Uint8Array(readFileSync(here + '../third_party/7zip/7zzs')),
  nativeI: readFileSync(here + '7zip/native-i.txt', 'utf8'), nativeA: readFileSync(here + '7zip/native-a.txt', 'utf8'),
  log: (s) => console.log(s), modes: (process.env.MODES || 'tlb,flat').split(','), bench: process.env.BENCH !== '0',
});
console.log(table(r.rows));
console.log(`=== SUMMARY ===\n${r.ok ? 'OK' : 'FAIL'} 7zzs i/a/x${process.env.BENCH !== '0' ? '/b' : ''} in ${r.rows.map((x) => x.mode).join('+')}, ${r.rows.reduce((n, x) => n + x.checks.length, 0)} checks, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
process.exitCode = r.ok ? 0 : 1;
