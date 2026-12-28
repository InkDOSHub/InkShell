// x86-64 -> WebAssembly front end (MIT): run() is the entry point (interpreter first, hot blocks compiled by the JIT).
// The rest of the API is re-exported from its modules, so older importers keep working. Map: README.md.
//   cpu/* = machine, loader, decoder, interpreter;  os/* = files, fork, syscalls;  jit/* = the compiler
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { RNAMES } from './cpu/consts.mjs?v=2';
import { rflags } from './cpu/flags.mjs?v=2';
import { getIns, interpBlock } from './cpu/interp.mjs?v=18';
import { jitable, setM1Only } from './jit/ops.mjs?v=1';
import { compileRegion, setCountJit } from './jit/region.mjs?v=19';
import { doSyscall, sayErr } from './os/syscalls.mjs?v=18';
import { preempt } from './os/threads.mjs?v=17';
import { sigCheck } from './os/signals.mjs?v=9';
export { exportFiles } from './os/files.mjs?v=6';
export { forkSnapshot, forkBytes, restoreFork } from './os/fork.mjs?v=7';
export { BASE } from './cpu/consts.mjs?v=2';
export { makeMachine } from './cpu/machine.mjs?v=4';
export { wineLayout } from './cpu/mem2.mjs?v=1'; // X86-WINE-PAGE: x86-worker.js picks it with X86_MEM=wine
export { loadElf, elfInterp } from './cpu/elf.mjs?v=18';
export { decode } from './cpu/decode.mjs?v=10';
export { resetCaches, interpBlock } from './cpu/interp.mjs?v=18';
export { doSyscall } from './os/syscalls.mjs?v=18';
export { rflags, flagsOf } from './cpu/flags.mjs?v=2';
export { setM1Only, jitable } from './jit/ops.mjs?v=1';
export { PROF_AT, PROF_N, jitProfile, JCOUNT, setCountJit, compileRegion } from './jit/region.mjs?v=19';

// ---------------------------------------------------------------- driver
// mode: 'interp' | 'jit'. When a block is entered HOT times, the not-yet-compiled blocks seen at least twice
// (up to MAXB, hottest first) are compiled into a new region. Jumps between regions go through this loop.
// Regions that hand control to each other often (MERGE times along one edge) are recompiled as one region of up to
// MAXMERGE blocks, so hot loops that span them stay inside wasm.
// X86-START-MEM: a merge is also capped by wasm bytes (MERGE_BYTES; MAXMB in the environment). V8's optimizing tier
// (TurboFan, Node 24) took 300-700 MB of compiler memory per 160-310 KB region function, several at once on its worker
// threads. Measured 26/12, Node 24 (PR body of X86-START-MEM), peak RSS and 7-Zip `b -mmt1 -md18` ratings:
//   cap     steamcmd   7z peak   7z compress   7z decompress
//   none    4277 MB    ~1550 MB  ~1185         ~1650
//   256 KB  2117 MB    ~1480 MB  ~1065         ~1685
//   192 KB  1267 MB    ~1010 MB  ~1130         ~1713
//   128 KB   964 MB     ~650 MB   ~930         ~1800
// 192 KB keeps most of the memory gain for ~5% of 7-Zip compression. Plain regions (MAXB blocks) stay under ~115 KB.
export const MERGE_BYTES = 192 << 10;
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
    maxMergeBytes = +(globalThis.process?.env?.MAXMB ?? MERGE_BYTES),
    log = () => {},
    watch = null, // X86-STEAM-RIP: called with each block start; 'exit' stops the run (run-node MAXRSS)
  } = {},
) {
  setM1Only(jitOps === 'm1');
  setCountJit(count);
  const q = m.q,
    SF = m.sigF, // X86-BRIDGE-SIG: the signal flags, read at each region exit (os/signals.mjs)
    counts = new Map(),
    where = new Map();
  let compiles = 0,
    jitMs = 0;
  const stats = m.runStats;
  let reason0 = null; // optional counters: region entries, region changes, interpreted blocks
  const edges = new Map();
  let prev = null,
    nextId = 1;
  // cap: a merged region over it is dropped before it is installed (its blocks stay in the two smaller regions), so no
  // merged function can reach the optimizer above the cap even when the size estimate below was low
  const compile = (starts, cap = Infinity) => {
    const t0 = performance.now();
    const reg = compileRegion(m, starts, tlb, tlbCache);
    compiles++;
    jitMs += performance.now() - t0;
    const kind = cap === Infinity ? 'compiled' : 'merged';
    if (reg.size > cap) {
      log(`dropped merge: ${starts.length} blocks, ${reg.size} bytes > ${cap}`);
      return null;
    }
    reg.starts = starts;
    reg.id = nextId++;
    for (const r of starts) where.set(r, reg);
    log(
      `${kind} region #${compiles}: ${starts.length} blocks, ${reg.size} bytes, ${(performance.now() - t0).toFixed(1)} ms`,
    );
    return reg;
  };
  let shmGen = 0;
  while (m.exited === null) {
    // X86-BRIDGE-SHM: a shared map moved the JIT's fast windows (os/shm.mjs): the compiled regions go
    if (m.shm && m.shm.gen !== shmGen) {
      shmGen = m.shm.gen;
      where.clear();
      edges.clear();
      prev = null;
    }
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
          // the merged function is about the sum of the two (each module also has ~1 KB of fixed parts)
          if (starts.length <= maxMerge && prev.size + region.size <= maxMergeBytes && compile(starts, maxMergeBytes)) {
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
      } else if (reason === 1) {
        if (doSyscall(m) === 'exit') break;
        continue;
      }
      // X86-BRIDGE-SIG: a signal while computing, at a region exit (budget exits included: reason 2, and 0 on a loop's back edge)
      if ((SF[0] | SF[1]) !== 0 && sigCheck(m) === 'exit') break;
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
    if ((SF[0] | SF[1]) !== 0 && sigCheck(m) === 'exit') break;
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
