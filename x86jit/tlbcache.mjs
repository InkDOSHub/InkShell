// TLB page-cache before/after (spec 4.4): JIT TLB MIPS on N=1e9 with the cache off and on.
import { readFileSync } from 'node:fs';
import { makeMachine, loadElf, run, resetCaches } from './core.mjs';
const per = { sum_reg: 4, sum_mem: 5, sum_call: 10 };
console.log('| test | TLB no cache MIPS | TLB + page cache MIPS | flat MIPS |');
for (const t of ['sum_mem', 'sum_call']) {
  const r = [];
  for (const o of [{ tlb: true, tlbCache: false }, { tlb: true, tlbCache: true }, { tlb: false }]) {
    resetCaches();
    const m = makeMachine();
    loadElf(m, readFileSync(`tests/bin/${t}.1000000000`));
    const t0 = performance.now();
    run(m, { mode: 'jit', ...o });
    const ms = performance.now() - t0;
    if (m.out.join('').trim() !== '500000000500000000') throw new Error('bad output ' + t);
    r.push(((per[t] * 1e9) / ms / 1e3).toFixed(0));
  }
  console.log(`| ${t} | ${r.join(' | ')} |`);
}
