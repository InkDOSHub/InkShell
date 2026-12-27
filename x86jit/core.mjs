// x86-64 -> WebAssembly front end (MIT): run() is the entry point (interpreter first, hot blocks compiled by the JIT).
// The rest of the API is re-exported from its modules, so older importers keep working. Map: README.md.
//   cpu/* = machine, loader, decoder, interpreter;  os/* = files, fork, syscalls;  jit/* = the compiler
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { RNAMES } from './cpu/consts.mjs?v=2';
import { rflags } from './cpu/flags.mjs?v=2';
import { getIns, interpBlock } from './cpu/interp.mjs?v=11';
import { jitable, setM1Only } from './jit/ops.mjs?v=1';
import { compileRegion, setCountJit } from './jit/region.mjs?v=11';
import { doSyscall, sayErr } from './os/syscalls.mjs?v=11';
import { preempt } from './os/threads.mjs?v=10';
export { exportFiles } from './os/files.mjs?v=3';
export { forkSnapshot, forkBytes, restoreFork } from './os/fork.mjs?v=3';
export { BASE } from './cpu/consts.mjs?v=2';
export { makeMachine } from './cpu/machine.mjs?v=2';
export { loadElf, elfInterp } from './cpu/elf.mjs?v=11';
export { decode } from './cpu/decode.mjs?v=5';
export { resetCaches, interpBlock } from './cpu/interp.mjs?v=11';
export { doSyscall } from './os/syscalls.mjs?v=11';
export { rflags, flagsOf } from './cpu/flags.mjs?v=2';
export { setM1Only, jitable } from './jit/ops.mjs?v=1';
export { PROF_AT, PROF_N, jitProfile, JCOUNT, setCountJit, compileRegion } from './jit/region.mjs?v=11';

// ---------------------------------------------------------------- driver
// mode: 'interp' | 'jit'. When a block is entered HOT times, the not-yet-compiled blocks seen at least twice
// (up to MAXB, hottest first) are compiled into a new region. Jumps between regions go through this loop.
// Regions that hand control to each other often (MERGE times along one edge) are recompiled as one region of up to
// MAXMERGE blocks, so hot loops that span them stay inside wasm.
export function run(
  m,
  {
    mode = 'jit',
    tlb = false,
    tlbCache = 'auto',
    hot = 50,
    maxBlocks = 128,
    jitOps = 'all',
    count = false,
    merge = +(globalThis.process?.env?.MERGE ?? 4096),
    maxMerge = +(globalThis.process?.env?.MAXM ?? 256),
    log = () => {},
    watch = null, // X86-STEAM-RIP: called with each block start; 'exit' stops the run (run-node MAXRSS)
  } = {},
) {
  setM1Only(jitOps === 'm1');
  setCountJit(count);
  const q = m.q,
    counts = new Map(),
    where = new Map();
  let compiles = 0,
    jitMs = 0;
  const stats = m.runStats;
  let reason0 = null; // optional counters: region entries, region changes, interpreted blocks
  const edges = new Map();
  let prev = null,
    nextId = 1;
  const compile = (starts) => {
    const t0 = performance.now();
    const reg = compileRegion(m, starts, tlb, tlbCache);
    compiles++;
    reg.starts = starts;
    reg.id = nextId++;
    for (const r of starts) where.set(r, reg);
    jitMs += performance.now() - t0;
    log(
      `compiled region #${compiles}: ${starts.length} blocks, ${reg.size} bytes, ${(performance.now() - t0).toFixed(1)} ms`,
    );
    return reg;
  };
  while (m.exited === null) {
    const rip = q[16],
      region = where.get(rip);
    if (watch && watch(rip) === 'exit') break;
    if (region) {
      if (stats) {
        stats.entries++;
        if (reason0 !== region) stats.switches++;
        reason0 = region;
      }
      if (merge && prev && prev !== region) {
        const key = prev.id * 1048576 + region.id,
          n = (edges.get(key) || 0) + 1;
        edges.set(key, n);
        if (n === merge) {
          const starts = [...new Set([...prev.starts, ...region.starts])];
          if (starts.length <= maxMerge) {
            compile(starts);
            prev = null;
            continue;
          }
        }
      }
      prev = region;
      const reason = region.run(region.index.get(rip));
      if (reason === 2) {
        q[16] = region.order[Number(q[16])];
        if (m.threads && preempt(m, (t) => sayErr(m, t)) === 'exit') break; // X86-THREADS: a spinning thread yields
      } else if (reason === 1 && doSyscall(m) === 'exit') break;
      continue;
    }
    if (mode === 'jit') {
      const n = (counts.get(rip) || 0) + 1;
      counts.set(rip, n);
      if (n === hot && jitable(getIns(m, rip))) {
        const cand = [...counts.entries()]
          .filter(([r, c]) => c >= 2 && r !== rip && !where.has(r) && jitable(getIns(m, r)))
          .sort((x, y) => y[1] - x[1])
          .slice(0, maxBlocks - 1)
          .map(([r]) => r);
        compile([rip, ...cand]);
        prev = null;
        continue;
      }
    }
    if (stats) stats.interpBlocks++;
    prev = null;
    if (m.blockProf) m.blockProf.set(rip, (m.blockProf.get(rip) || 0) + 1);
    if (interpBlock(m) === 'exit') break;
    if (m.threads && preempt(m, (t) => sayErr(m, t)) === 'exit') break;
  }
  return { compiles, jitMs, ...(count ? { jitInsns: Number(q[24]) } : {}) };
}

export function regsOf(m) {
  const o = {};
  RNAMES.forEach((n, i) => {
    o[n] = m.q[i].toString(16);
  });
  o.rip = m.q[16].toString(16);
  o.flags = rflags(m).toString(16);
  return o;
}
