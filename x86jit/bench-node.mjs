// Node M1 report: native (ptrace, 1e9) vs interpreter vs JIT flat vs JIT TLB.
// usage: node bench-node.mjs   (after tests/build.sh)
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { bench } from './bench.mjs';
const dir = new URL('./tests/bin/', import.meta.url).pathname;
const rows = await bench(async (n) => readFileSync(dir + n));
const MASK = 0x8d5;
let allOk = true,
  natMissing = false;
console.log('\n=== SUMMARY ===');
console.log(
  '| test | ins/iter | native ms | native MIPS | interp MIPS | JIT flat ms | JIT flat MIPS | JIT TLB ms | JIT TLB MIPS | regs = native |',
);
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const r of rows) {
  // nativeregs prints the program output on stdout and the registers (JSON) on stderr
  // native run is optional (ptrace may be denied, e.g. in some CI sandboxes): JIT rows still print
  let nat = null,
    res = r.flat.out;
  try {
    const both = execFileSync('sh', ['-c', `"${dir}nativeregs" "${dir}${r.test}.1000000000" 2>&1`], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n');
    res = both[0];
    nat = JSON.parse(both.pop());
  } catch (e) {
    natMissing = true;
    console.error(`native ${r.test}: ${String(e.message).split('\n')[0]}`);
  }
  const n9 = r.insPerIter * 1e9;
  // compare: all regs except rax (native shows -ENOSYS at exit) and rsp (stack address differs)
  const same = !nat
    ? r.tlb.regs.flags === r.flat.regs.flags
    : ['rcx', 'rdx', 'rbx', 'rbp', 'rsi', 'rdi', 'r8', 'r9', 'r10', 'r11', 'r12', 'r13', 'r14', 'r15', 'rip'].every(
        (k) => r.flat.regs[k] === nat[k] && r.tlb.regs[k] === nat[k],
      ) &&
      (parseInt(nat.flags, 16) & MASK).toString(16) === r.flat.regs.flags &&
      r.tlb.regs.flags === r.flat.regs.flags &&
      res.trim() === r.flat.out;
  const ok = r.ok && same;
  allOk &&= ok;
  const f = (x) => x.toFixed(0);
  console.log(
    `| ${r.test} | ${r.insPerIter} | ${nat ? f(nat.ms) : 'n/a'} | ${nat ? f(n9 / nat.ms / 1e3) : 'n/a'} | ${r.interp.mips.toFixed(1)} ` +
      `| ${f(r.flat.ms)} | ${f(r.flat.mips)} | ${f(r.tlb.ms)} | ${f(r.tlb.mips)} | ${!nat ? 'n/a' : same ? 'yes' : 'NO'} |`,
  );
}
console.log(
  allOk
    ? 'OK: all three print 500000000500000000; interp = JIT flat = JIT TLB registers and flags; JIT = native registers' +
        (natMissing ? ' (native run n/a: JIT-only check)' : '')
    : 'FAIL',
);
