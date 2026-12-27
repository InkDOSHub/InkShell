// X86-START-MEM: merged JIT regions are capped by wasm bytes. V8's optimizing tier (Node 24) needed 300-700 MB of
// compiler memory per 280-310 KB region function, several at once, so steamcmd peaked at 2.5 GB. This runs sys-glibc
// with MERGE=2 (regions that hand control to each other twice are merged, so merges happen in a short program) and
// checks, for a 96 KB cap and for the default cap (MERGE_BYTES, 192 KB):
//  - no region over MAXB (128) blocks or from a merge is bigger than the cap (before the cap: a 256-block, 215 KB one);
//  - at least one merge still happens (the cap does not switch merging off);
//  - stdout and the exit code match a run without merges.
// Ends with === SUMMARY ===.   usage: node tests/region-cap.mjs   (from x86jit/)
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { MERGE_BYTES } from '../core.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const runNode = path.join(here, '..', 'run-node.mjs'),
  prog = path.join(here, 'bin', 'sys-glibc');
const MAXB = 128;
let ok = 0,
  fail = 0;
const check = (cond, what) => {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${what}`);
  cond ? ok++ : fail++;
};

function go(extra) {
  const env = { ...process.env, MODE: 'jit', LOG: '1' };
  delete env.MAXMB; // the default cap unless the case sets one
  delete env.MERGE;
  const r = spawnSync(process.execPath, [runNode, prog], {
    env: { ...env, ...extra },
    encoding: 'utf8',
    timeout: 120000,
  });
  const regions = [...r.stderr.matchAll(/^(compiled|merged) region #\d+: (\d+) blocks, (\d+) bytes/gm)].map((x) => ({
    kind: x[1],
    blocks: +x[2],
    bytes: +x[3],
  }));
  return { out: r.stdout, status: r.status, regions };
}

const base = go({ MERGE: '0' });
check(base.regions.length > 0, `no merges: ${base.regions.length} regions, exit ${base.status}`);
for (const [name, capEnv, cap] of [
  ['96 KB cap', '98304', 98304],
  ['default cap', undefined, MERGE_BYTES],
]) {
  const r = go(capEnv ? { MERGE: '2', MAXMB: capEnv } : { MERGE: '2' });
  const big = r.regions.filter((x) => x.kind === 'merged' || x.blocks > MAXB);
  const over = big.filter((x) => x.bytes > cap);
  const largest = Math.max(0, ...big.map((x) => x.bytes));
  check(
    over.length === 0,
    `${name}: merged regions ≤ ${cap} bytes (largest ${largest}; over: ${over.map((x) => `${x.blocks}b/${x.bytes}`).join(' ') || 'none'})`,
  );
  check(
    r.regions.some((x) => x.kind === 'merged'),
    `${name}: merges still happen (${r.regions.filter((x) => x.kind === 'merged').length})`,
  );
  check(
    r.out === base.out && r.status === base.status,
    `${name}: stdout and exit ${r.status} match the run without merges`,
  );
}
console.log('=== SUMMARY ===');
console.log(`${fail ? 'FAIL' : 'OK'} region-cap: ${ok} ok, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
