// Run an x86-64 static ELF under the interpreter or JIT in Node, with read-only host files.
// usage: [MODE=interp|jit] [MEM=flat|tlb] [PROF=1] node run-node.mjs PROG [args...]
import { readFileSync, statSync, readdirSync } from 'node:fs';
import { makeMachine, loadElf, run, regsOf, resetCaches } from './core.mjs';
const [prog, ...args] = process.argv.slice(2);
const mode = process.env.MODE || 'jit', mem = process.env.MEM || 'flat';
const toStat = (st) => ({ mode: st.mode, size: st.size, ino: st.ino, mtime: Math.floor(st.mtimeMs / 1000) });
const host = {
  stat(path) { try { return toStat(statSync(path)); } catch { return null; } },
  open(path) {
    try {
      const st = statSync(path);
      if (st.isDirectory()) {
        const entries = [['.', 4], ['..', 4], ...readdirSync(path, { withFileTypes: true }).map((d) => [d.name, d.isDirectory() ? 4 : d.isSymbolicLink() ? 10 : 8])];
        return { dir: true, entries, stat: toStat(st) };
      }
      return { data: new Uint8Array(readFileSync(path)), stat: toStat(st) };
    } catch { return null; }
  },
};
resetCaches();
const m = makeMachine(host);
m.exe = (await import('node:path')).resolve(prog); m.cwd = process.cwd(); m.prof = !!process.env.PROF; if (process.env.TRACE) m.trace = []; if (process.env.STEPLOG) m.steplog = { n: +process.env.STEPLOG, out: [] }; if (process.env.SYSLOG) m.syslog = (s) => console.error(s);
loadElf(m, readFileSync(prog), [prog, ...args], []);
const t0 = performance.now();
let st = {}, err = null;
try { st = run(m, { mode, tlb: mem === 'tlb', log: (s) => process.env.LOG && console.error(s) }); } catch (e) { err = e; }
const ms = performance.now() - t0;
if (m.steplog) { (await import('node:fs')).writeFileSync(process.env.STEPOUT || 'emu.trace', m.steplog.out.join('\n') + '\n'); }
process.stdout.write(m.out.join(''));
process.stderr.write(m.err.join(''));
const info = { mode, mem, ms: +ms.toFixed(1), icount: m.icount, exit: m.exited, ...st, regs: regsOf(m) };
if (m.unknownSys) info.unknownSys = Object.fromEntries(m.unknownSys);
if (m.prof) info.ops = Object.fromEntries([...m.ops].sort((a, b) => b[1] - a[1]));
if (process.env.SYS) info.sys = Object.fromEntries(m.sys || []);
console.error(JSON.stringify(info));
if (err) {
  console.error('ERROR', err.message);
  if (m.trace) console.error('TRACE ' + m.trace.slice(-+process.env.TRACE).map((x) => x.toString(16)).join(' '));
  process.exitCode = 1;
}
