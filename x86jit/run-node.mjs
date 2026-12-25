// Run an x86-64 static ELF under the M1 interpreter or JIT in Node.
// usage: node run-node.mjs PROG [interp|jit] [flat|tlb]
import { readFileSync } from 'node:fs';
import { makeMachine, loadElf, run, regsOf, resetCaches } from './core.mjs';
const [prog, mode = 'jit', mem = 'flat'] = process.argv.slice(2);
resetCaches();
const m = makeMachine();
loadElf(m, readFileSync(prog));
const t0 = performance.now();
const st = run(m, { mode, tlb: mem === 'tlb', log: (s) => console.error(s) });
const ms = performance.now() - t0;
process.stdout.write(m.out.join(''));
console.error(JSON.stringify({ mode, mem, ms: +ms.toFixed(1), icount: m.icount, exit: m.exited, ...st, regs: regsOf(m) }));
