// M1 bench, shared by Node (bench-node.mjs) and the browser page (page.html).
// For each test: interpreter on N=1e7, JIT flat and JIT TLB on N=1e7 and N=1e9.
// Guest instruction counts come from the interpreter (exact on 1e3 and 1e7, linear for 1e9).
import { makeMachine, loadElf, run, regsOf, resetCaches } from './core.mjs?v=10';
export const TESTS = ['sum_reg', 'sum_mem', 'sum_call'];
const MASK = 0x8d5; // CF PF AF ZF SF OF

export function runOne(bytes, mode, tlb) {
  resetCaches();
  const m = makeMachine();
  loadElf(m, bytes);
  const t0 = performance.now();
  const st = run(m, { mode, tlb });
  const ms = performance.now() - t0;
  const regs = regsOf(m);
  regs.flags = (parseInt(regs.flags, 16) & MASK).toString(16);
  return { out: m.out.join(''), exit: m.exited, ms, icount: m.icount, regs, compiles: st.compiles, jitMs: st.jitMs };
}

export async function bench(fetchBytes, log = console.log, { big = true } = {}) {
  const rows = [];
  for (const t of TESTS) {
    const small = await fetchBytes(`${t}.1000`),
      mid = await fetchBytes(`${t}.10000000`);
    const i1 = runOne(small, 'interp'),
      i7 = runOne(mid, 'interp');
    const per = (i7.icount - i1.icount) / (1e7 - 1e3),
      fixed = i1.icount - per * 1e3;
    const n9 = Math.round(fixed + per * 1e9);
    const row = {
      test: t,
      out: i7.out.trim(),
      insPerIter: +per.toFixed(3),
      interp: { ms: i7.ms, mips: i7.icount / i7.ms / 1e3 },
    };
    const ref = JSON.stringify(i7.regs),
      ok = [];
    for (const [name, tlb] of [
      ['flat', false],
      ['tlb', true],
    ]) {
      const j7 = runOne(mid, 'jit', tlb);
      ok.push(JSON.stringify(j7.regs) === ref && j7.out === i7.out);
      if (JSON.stringify(j7.regs) !== ref)
        log(`${t} ${name} regs differ:\n interp ${ref}\n jit    ${JSON.stringify(j7.regs)}`);
      row[name + '7'] = { ms: j7.ms, mips: i7.icount / j7.ms / 1e3 };
      if (big) {
        const j9 = runOne(await fetchBytes(`${t}.1000000000`), 'jit', tlb);
        row[name] = { ms: j9.ms, mips: n9 / j9.ms / 1e3, out: j9.out.trim(), regs: j9.regs };
        ok.push(j9.out.trim() === '500000000500000000');
      }
    }
    row.ok = ok.every(Boolean);
    rows.push(row);
    log(
      `${t}: ${row.ok ? 'OK' : 'FAIL'} interp ${row.interp.mips.toFixed(1)} MIPS` +
        (big
          ? `, jit flat ${row.flat.mips.toFixed(0)} MIPS (${row.flat.ms.toFixed(0)} ms), jit tlb ${row.tlb.mips.toFixed(0)} MIPS (${row.tlb.ms.toFixed(0)} ms)`
          : ''),
    );
  }
  return rows;
}
