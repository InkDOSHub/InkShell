// x86-64 -> WebAssembly front end (MIT): run() is the entry point (interpreter first, hot blocks compiled by the JIT).
// The rest of the API is re-exported from its modules, so older importers keep working. Map: README.md.
//   cpu/* = machine, loader, decoder, interpreter;  os/* = files, fork, syscalls;  jit/* = the compiler
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { RNAMES } from './cpu/consts.mjs?v=3';
import { rflags } from './cpu/flags.mjs?v=3';
import { getIns, interpBlock } from './cpu/interp.mjs?v=28';
import { jitable, setM1Only } from './jit/ops.mjs?v=5';
import { compileRegion, setCountJit } from './jit/region.mjs?v=31';
import { SAMPLE, makeChain } from './jit/chain.mjs?v=1';
import { doSyscall, sayErr } from './os/syscalls.mjs?v=28';
import { sigCheck } from './os/signals.mjs?v=12';
import { preempt } from './os/threads.mjs?v=27';
export { exportFiles } from './os/files.mjs?v=7';
export { forkSnapshot, forkBytes, restoreFork } from './os/fork.mjs?v=11';
export { BASE } from './cpu/consts.mjs?v=3';
export { makeMachine } from './cpu/machine.mjs?v=5';
export { wineLayout } from './cpu/mem2.mjs?v=3'; // X86-WINE-PAGE: x86-worker.js picks it with X86_MEM=wine
export { loadElf, elfInterp } from './cpu/elf.mjs?v=28';
export { decode } from './cpu/decode.mjs?v=12';
export { resetCaches, interpBlock, setRepBulk } from './cpu/interp.mjs?v=28';
export { doSyscall } from './os/syscalls.mjs?v=28';
export { rflags, flagsOf } from './cpu/flags.mjs?v=3';
export { setM1Only, jitable } from './jit/ops.mjs?v=5';
export { PROF_AT, PROF_N, jitProfile, JCOUNT, setCountJit, compileRegion } from './jit/region.mjs?v=31';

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
// X86-WEBKIT-MEM: JavaScriptCore counts a Worker's wasm memory as live heap and lets garbage grow to about that size
// before it collects (and keeps that memory resident after). One 256 MB machine left 270 MB of BigInt garbage in a
// container WebKit Worker (V8: ~10 MB). Allocating and dropping an untouched 32 MB ArrayBuffer every nudgeMs
// counts toward JSC's allocation budget, so it collects sooner; untouched, it costs no resident memory. No effect on
// the program's results. Off by default (owner 28/12: an optimization not yet measured on every program stays off; python3
// in WebKit is not measured yet). Useful only under JavaScriptCore: V8 needs no nudge and paid for it (container
// Chromium 7-Zip rating -6%, RSS +38 MB). A number turns it on (run-node NUDGE=ms, x86run X86_GC_NUDGE=ms, 50 measured).
const ua = globalThis.navigator?.userAgent || '';
export const JSC = /AppleWebKit/.test(ua) && !/Chrome\//.test(ua);
let sink = null;
export function gcNudge(mb) {
  sink = new ArrayBuffer(mb << 20);
  sink = null;
}
// a function for the driver loop: every 1,024 calls, a nudge if ms have passed since the last (null when ms = 0)
function nudger(ms, mb) {
  if (!ms) return null;
  let spins = 0,
    at = performance.now();
  return () => {
    if (++spins < 1024) return;
    spins = 0;
    const t = performance.now();
    if (t - at >= ms) {
      at = t;
      gcNudge(mb);
    }
  };
}
// X86-WARMUP: entries before a block is compiled. Switch: HOT in run-node's environment, X86_HOT in the guest environment
// of an x86 program on the page (x86-worker.js). Measured 28/12 (docs/briefs/X86-SWEEP.md "Warm-up"): a plain 10 makes
// python3 start-up ~9% and json/re/hashlib ~16% faster [Node] but the 7zzs rating ~3% lower in both CI browsers.
export const HOT = 50;
// X86-WARMUP2: run's `hot` may also be 'LxN' (threshold L for the first N compiles, then HOT) or 'LgG': threshold L for
// a block whose L entries were spread over more than G*L interpreted blocks (start-up code run now and then), HOT for
// one that got there in a quick run (a loop: waiting lets its side paths warm up, so it is compiled once in a fuller
// region instead of a small one and again in a merge). Default 10g256, measured 28/12 (X86-SWEEP.md "Warm-up 2"):
// Ubuntu python3 -11..-13% and steamcmd -4..-6% [CI-Node], 7zzs rating within +-1% of HOT 50 in 3 paired runs in
// [CI-Chromium] and [CI-WebKit]. Off: HOT=50 / X86_HOT=50 (a plain number is that threshold for every block).
export const WARMUP = '10g256';
const warmup = (hot) => {
  const g = String(hot).split('g').map(Number);
  if (g.length === 2 && g[0] > 0 && g[1] > 0) return { low: g[0], upto: 0, gap: g[1], hot: HOT, ib: 0 };
  const [l, n] = String(hot).split('x').map(Number);
  return n > 0 && l > 0 ? { low: l, upto: n, hot: HOT, ib: 0 } : { low: +hot || HOT, upto: 0, hot: +hot || HOT, ib: 0 };
};
// whether a block (counts entry e) is to be compiled now; hw.ib = blocks interpreted so far, counted here (e.t: hw.ib when
// e was first seen). X86-JIT-SEG: e keeps jitable (j) and the BigInt rip (r), worked out once: picking candidates looked
// up and decoded every counted block at each compile (python3: ~1 s of 6 [Node]); seq = first-seen order
const due = (hw, e, compiles) => {
  const ib = ++hw.ib;
  return hw.gap
    ? e.n === hw.hot || (e.n === hw.low && ib - e.t > hw.gap * hw.low)
    : e.n === (compiles < hw.upto ? hw.low : hw.hot);
};
export function run(
  m,
  {
    mode = 'jit',
    tlb = false,
    tlbCache = 'auto',
    hot = WARMUP,
    maxBlocks = 128,
    jitOps = 'all',
    count = false,
    merge = +(globalThis.process?.env?.MERGE ?? 4096),
    maxMerge = +(globalThis.process?.env?.MAXM ?? 256),
    maxMergeBytes = +(globalThis.process?.env?.MAXMB ?? MERGE_BYTES),
    log = () => {},
    watch = null, // X86-STEAM-RIP: called with each block start; 'exit' stops the run (run-node MAXRSS)
    chain = !globalThis.process?.env?.NOCHAIN, // X86-RUNLOOP: region-to-region jumps stay in wasm (jit/chain.mjs)
    nudgeMs = +(globalThis.process?.env?.NUDGE ?? 0),
  } = {},
) {
  setM1Only(jitOps === 'm1');
  setCountJit(count);
  const q = m.q,
    SF = m.sigF, // X86-BRIDGE-SIG: the signal flags, read at each region exit (os/signals.mjs)
    counts = new Map(),
    warm = new Map(), // the entries of counts with n >= 2
    where = new Map(),
    stats = m.runStats, // optional counters: region entries, region changes, interpreted blocks, chained hops
    edges = new Map();
  let seq = 0,
    hw = warmup(hot),
    compiles = 0,
    jitMs = 0,
    reason0 = null,
    prev = null,
    nextId = 1,
    weight = 1; // how many hops the edge count of this entry stands for (SAMPLE after a sampled hop)
  const byId = [],
    ch = mode === 'jit' && chain && !watch ? makeChain(m) : null, // X86-RUNLOOP: with a watch every block start must come back here, so no chaining then
    tick = loopTick(m, ch, where, edges, nudgeMs); // m.shm is attached before run (x86-worker.js, run-node.mjs)
  const compile = (starts, cap = Infinity) => {
    // cap: a merged region over it is dropped before install (its blocks stay where they were): none reaches the optimizer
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
    byId[reg.id] = reg;
    if (ch) ch.add(reg.id, reg.run);
    for (const r of starts) {
      const k = reg.index.get(r);
      where.set(Number(r), { reg, k }); // X86-RUNLOOP: Number keys (exact below 2^53), BigInt keys hash slowly
      warm.delete(Number(r));
      counts.delete(Number(r)); // X86-JIT-SEG: a compiled start is never counted again nor a candidate
      if (ch) ch.put(r, reg.id, k); // a merge overwrites the entries of its starts
    }
    log(
      `${kind} region #${compiles}: ${starts.length} blocks, ${reg.size} bytes, ${(performance.now() - t0).toFixed(1)} ms`,
    );
    return reg;
  };
  // count control going from region a to b (weight = hops it stands for); at MERGE, recompile them as one region
  const mergeEdge = (a, b) => {
    const key = a.id * 1048576 + b.id,
      n0 = edges.get(key) || 0,
      n = n0 + weight;
    edges.set(key, n);
    if (n0 >= merge || n < merge) return false;
    const starts = [...new Set([...a.starts, ...b.starts])];
    // the merged function is about the sum of the two (each module also has ~1 KB of fixed parts)
    return starts.length <= maxMerge && a.size + b.size <= maxMergeBytes && !!compile(starts, maxMergeBytes);
  };
  while (m.exited === null) {
    if (tick && tick()) prev = null;
    const rip = q[16],
      key = Number(rip),
      at = where.get(key);
    if (watch && watch(rip) === 'exit') break;
    if (at) {
      const region = at.reg;
      if (stats) {
        stats.entries++;
        if (reason0 !== region) stats.switches++;
        reason0 = region;
      }
      if (merge && prev && prev !== region && mergeEdge(prev, region)) {
        prev = null;
        continue;
      }
      // X86-RUNLOOP: disp() runs the region and the regions it jumps to; it returns the reason and the last region
      if (ch) ch.put(rip, region.id, at.k); // the next jump here stays in wasm
      const r = ch ? ch.disp(region.id, at.k) : region.run(at.k) | (region.id << 2),
        reason = r & 3,
        last = byId[r >>> 2];
      prev = last;
      weight = 1;
      if (reason === 3)
        weight = SAMPLE; // a sampled hop between two regions: q[16] holds the target
      else if (reason === 2) {
        q[16] = last.order[Number(q[16])];
        if (m.threads && preempt(m, (t) => sayErr(m, t)) === 'exit') break; // X86-THREADS: a spinning thread yields
      } else if (reason === 1) {
        if (doSyscall(m) === 'exit') break;
        continue;
      }
      if ((SF[0] | SF[1]) !== 0 && sigCheck(m) === 'exit') break; // X86-BRIDGE-SIG: at a region exit (budget ones too)
      continue;
    }
    if (mode === 'jit') {
      // X86-JIT-SEG: counts holds { n, j, r, seq, t } (j = jitable once, r = BigInt rip, seq = order, t: see due)
      let e = counts.get(key);
      if (!e) counts.set(key, (e = { n: 0, j: undefined, r: rip, seq: seq++, t: hw.ib }));
      if (++e.n === 2) warm.set(key, e);
      if (due(hw, e, compiles) && (e.j ??= jitable(getIns(m, rip)))) {
        const cand = pick(m, warm, rip, maxBlocks - 1);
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
  if (stats && ch) stats.chained = ch.hops();
  return { compiles, jitMs, ...(count ? { jitInsns: Number(q[24]) } : {}) };
}

// what the driver loop calls at each pass (null when neither is on): X86-WEBKIT-MEM's GC nudge (nudgeMs), and
// X86-BRIDGE-SHM's watch (true: the caller forgets the region it came from)
function loopTick(m, ch, where, edges, nudgeMs) {
  const moved = m.shm ? shmWatch(m, ch, where, edges) : null,
    nudge = nudger(nudgeMs, 32);
  if (!nudge) return moved;
  return moved ? () => (nudge(), moved()) : () => (nudge(), false);
}

// X86-BRIDGE-SHM: true when a shared map moved the JIT's fast windows (os/shm.mjs) since the last call: the compiled
// regions are dropped, with their chain entries (jit/chain.mjs), which would jump back into them.
function shmWatch(m, ch, where, edges) {
  let gen = 0;
  return () => {
    if (!m.shm || m.shm.gen === gen) return false;
    gen = m.shm.gen;
    where.clear();
    edges.clear();
    if (ch) ch.clear();
    return true;
  };
}
// X86-RUNLOOP: compile candidates come from warm (blocks seen twice or more), not from every block ever seen; sorted by
// count, then first-seen order (seq), they are the same list in the same order as a scan of counts gave
function pick(m, warm, rip, max) {
  const cand = [];
  for (const [k, x] of warm)
    if (x.r !== rip)
      if ((x.j ??= jitable(getIns(m, x.r)))) cand.push(x);
      else warm.delete(k); // never a candidate
  cand.sort((x, y) => y.n - x.n || x.seq - y.seq);
  cand.length = Math.min(cand.length, max);
  return cand.map((x) => x.r);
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
