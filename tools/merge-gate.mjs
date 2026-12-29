// MERGE-GATE (docs/WORKFLOW.md, next levers 1): the merge rule as a script, not by hand. Reads which gates a PR needs from
// the files it changes, checks those gates' runs at the PR's exact head (by workflow file and head_sha; cancelled runs
// ignored, the newest run per gate counts), names every other red run, and says OK only when every gate is green, the PR
// is open, not a draft, has no conflict, the head did not move, and main's ROADMAP CONTROLE line is not PARAR.
// Anything it cannot read or does not know blocks: an error, an empty answer, an unknown state, a file with no rule.
// Files only the owner approves (docs/WORKFLOW.md "Owner-only") always block, gates green or not.
// --wait polls until the gates finish (at most --max-wait minutes, default 120); a gate that never started, was skipped or
// ended red stops the wait at once. --dispatch starts X86-M3 at the head when an x86 PR has no run of it.
// --merge squash-merges at the checked SHA (GitHub refuses it if the head moved). The owner decides when --merge is used.
// usage: node tools/merge-gate.mjs PR [--wait] [--max-wait=MIN] [--dispatch] [--merge]   (needs `gh`; REPO=owner/name)
// test: node tests/merge-gate-sim.mjs (a fake GitHub, no network, never merges anything real)
import { execFileSync } from 'node:child_process';

const REPO = process.env.REPO || 'Inkterminal/InkShell';
const POLL_MS = Number(process.env.MERGE_GATE_POLL_MS) || 60000; // the simulation shortens it
const args = process.argv.slice(2);
const pr = Number(args.find((a) => /^\d+$/.test(a)));
const want = (f) => args.includes(f);
const maxWaitMin = Number(args.find((a) => a.startsWith('--max-wait='))?.split('=')[1]) || 120;
if (!pr) {
  console.log('usage: node tools/merge-gate.mjs PR [--wait] [--max-wait=MIN] [--dispatch] [--merge]');
  process.exit(2);
}

class Blocked extends Error {}
const gh = (path, extra = []) => {
  let out;
  try {
    out = execFileSync('gh', ['api', ...extra, path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    throw new Blocked(
      `GitHub query failed (${path}): ${
        String(e.stderr || e.message)
          .trim()
          .split('\n')[0]
      }`,
    );
  }
  try {
    const v = JSON.parse(out);
    if (v === null || typeof v !== 'object') throw new Error('not an object');
    return v;
  } catch {
    throw new Blocked(`GitHub answer unreadable (${path}): ${JSON.stringify(out.slice(0, 80))}`);
  }
};

// Gates by workflow file (a run's `path`), so two workflows with similar names never stand in for each other.
const G = {
  test: ['Linux test', 'test.yml'],
  tidy: ['TIDY', 'tidy.yml'],
  m3: ['X86-M3', 'x86-m3.yml'],
  matrix: ['X86-MATRIX', 'x86-matrix.yml'],
  fallback: ['RELAY-FALLBACK', 'relay-fallback.yml'],
  r14: ['R1-R4', 'r1-relay.yml'],
  cut: ['DISK-CUT', 'disk-cut.yml'],
  opfs: ['DATA-OPFS', 'data-opfs.yml'],
  safe: ['DISK-SAFE', 'disk-safe.yml'],
  parts: ['START-PARTS', 'start-parts.yml'],
};
// Which gates a change needs (merge rule, docs/WORKFLOW.md and docs/PARTS.md). A PR gets the gates of every kind it touches.
// x86 includes the files that start the x86 Worker (inkwasi-run.js, inkwasi.js: docs/PARTS.md "x86 programs").
const KINDS = [
  {
    kind: 'x86',
    files: /^(x86jit\/|x86-worker\.js$|inkwasi-run\.js$|inkwasi\.js$)/,
    gates: [G.m3, G.matrix, G.test, G.tidy],
  },
  { kind: 'relay', files: /^(relay\/|uk-relay\.js$|relaymux\.js$)/, gates: [G.fallback, G.r14, G.test, G.tidy] },
  {
    kind: 'disk',
    files:
      /^(uk-disk\.js|uk-files\.js|uk-session\.js|datamove-worker\.js|mnt-[a-z-]+\.js|tools\/patch-unkernel-opfs\.mjs)$/,
    gates: [G.cut, G.opfs, G.safe, G.parts, G.test, G.tidy],
  },
  // other own code, tests and guest scripts, and the two generated files every served change carries (check-versions
  // in Linux test checks both): the general suite and style
  {
    kind: 'code',
    files:
      /^([\w.-]+\.(m?js|html|css)|(app|hub|inktools|x86jit|relay|tests|tools|bench|overlay)\/.+|overlay\.tar|SERVED\.sha256)$/,
    gates: [G.test, G.tidy],
  },
];
// Only the owner approves these (docs/WORKFLOW.md "Owner-only": CLAUDE.md safety rules, the kill switch, gates and CI).
const OWNER = [
  [/^CLAUDE\.md$/, 'CLAUDE.md'],
  [/^docs\/DECISIONS\.md$/, 'owner decisions'],
  [/^\.github\//, 'CI workflows'],
  [/^tools\/(merge-gate\.mjs|check-[\w-]+\.(mjs|sh)|style\.mjs)$/, 'a gate or check'],
];
const DOCS = /^(docs\/.+|[\w.-]+\.md)$/; // documentation: may merge without CI (CLAUDE.md), unless OWNER says otherwise

function classify(fileObjs) {
  const owner = [],
    unknown = [],
    kinds = new Set();
  for (const f of fileObjs) {
    const n = f.filename;
    if (typeof n !== 'string') throw new Blocked('a changed file has no name in the answer');
    const o = OWNER.find(([re]) => re.test(n));
    if (o) {
      owner.push(`${n} (${o[1]})`);
      continue;
    }
    if (n === 'ROADMAP.md') {
      // the kill switch is the owner's; a patch GitHub does not show (large file) counts as touching it
      if (typeof f.patch !== 'string' || /^[+-]CONTROLE:/m.test(f.patch)) owner.push('ROADMAP.md (CONTROLE line)');
      continue;
    }
    const k = KINDS.filter((x) => x.files.test(n));
    if (k.length) for (const x of k) kinds.add(x);
    else if (!DOCS.test(n)) unknown.push(n);
  }
  return { owner, unknown, kinds: [...kinds] };
}

function listFiles() {
  const out = [];
  for (let page = 1; page <= 30; page++) {
    const batch = gh(`repos/${REPO}/pulls/${pr}/files?per_page=100&page=${page}`);
    if (!Array.isArray(batch)) throw new Blocked('file list is not a list');
    out.push(...batch);
    if (batch.length < 100) return out;
  }
  throw new Blocked('more than 3000 files: check by hand');
}

function runsAt(sha) {
  const runs = [];
  for (let page = 1; page <= 10; page++) {
    const r = gh(`repos/${REPO}/actions/runs?head_sha=${sha}&per_page=100&page=${page}`).workflow_runs;
    if (!Array.isArray(r)) throw new Blocked('run list is not a list');
    // the query filters by head_sha; a run of another head in the answer is never counted
    runs.push(...r.filter((x) => x && x.head_sha === sha && x.conclusion !== 'cancelled'));
    if (r.length < 100) return runs;
  }
  throw new Blocked('more than 1000 runs at this head: check by hand');
}

const fileOf = (r) => String(r.path || '').replace(/^\.github\/workflows\//, '');
const newest = (runs, file) =>
  runs
    .filter((r) => fileOf(r) === file)
    .sort((a, b) => String(b.run_started_at).localeCompare(String(a.run_started_at)))[0];

const WAITING = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending']);
function check(sha, gates) {
  const runs = runsAt(sha);
  const rows = gates.map(([name, file]) => {
    const r = newest(runs, file);
    const state = !r ? 'missing' : r.status === 'completed' ? String(r.conclusion) : String(r.status);
    return { gate: name, state, id: r?.id };
  });
  const gateIds = new Set(rows.map((r) => r.id));
  const otherRed = runs.filter((r) => r.status === 'completed' && r.conclusion !== 'success' && !gateIds.has(r.id));
  return { rows, otherRed };
}

function control() {
  const c = gh(`repos/${REPO}/contents/ROADMAP.md?ref=main`);
  if (typeof c.content !== 'string') throw new Blocked('ROADMAP.md on main unreadable');
  const line = Buffer.from(c.content, 'base64')
    .toString('utf8')
    .match(/^CONTROLE:.*$/m)?.[0];
  if (!line) throw new Blocked('no CONTROLE line in ROADMAP.md on main');
  return line;
}

const readPr = () => {
  const p = gh(`repos/${REPO}/pulls/${pr}`);
  if (typeof p.head?.sha !== 'string' || !/^[0-9a-f]{40}$/.test(p.head.sha) || typeof p.state !== 'string')
    throw new Blocked('PR answer has no head SHA or state');
  return p;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const why = [];
  let p = readPr();
  const sha = p.head.sha;
  console.log(`=== SUMMARY ===\nPR #${pr} head ${sha.slice(0, 7)}`);
  if (p.state !== 'open') {
    console.log(`RESULT BLOCKED: PR is ${p.merged ? 'merged' : p.state}: nothing to merge`);
    return 1;
  }
  const files = listFiles();
  const { owner, unknown, kinds } = classify(files);
  const gates = [...new Map(kinds.flatMap((k) => k.gates).map((g) => [g[1], g])).values()];
  console.log(`kinds: ${kinds.map((k) => k.kind).join(', ') || 'docs'} | ${files.length} files`);
  if (want('--dispatch') && kinds.some((k) => k.kind === 'x86') && !newest(runsAt(sha), G.m3[1])) {
    gh(`repos/${REPO}/actions/workflows/x86-m3.yml/dispatches`, ['-X', 'POST', '-f', `ref=${p.head.ref}`]);
    console.log('dispatched X86-M3 at', p.head.ref);
  }
  let res = check(sha, gates);
  const t0 = Date.now(),
    dispatched = want('--dispatch');
  // wait only while a gate is really running (or was just dispatched); red, skipped, unknown or never started: stop now
  const waitable = (r) => WAITING.has(r.state) || (r.state === 'missing' && dispatched && Date.now() - t0 < 10 * 60000);
  while (want('--wait') && res.rows.some(waitable) && res.rows.every((r) => r.state === 'success' || waitable(r))) {
    if (Date.now() - t0 > maxWaitMin * 60000) {
      why.push(`waited ${maxWaitMin} min`);
      break;
    }
    await sleep(POLL_MS);
    if (readPr().head.sha !== sha) break; // a new push: this head is no longer the one to merge
    res = check(sha, gates);
  }
  p = readPr();
  console.log('| gate | state | run |\n|---|---|---|');
  for (const r of res.rows) console.log(`| ${r.gate} | ${r.state} | ${r.id ?? '-'} |`);
  for (const r of res.otherRed)
    console.log(`OTHER RED (not a gate of this PR; name it in the merge note): ${r.name} ${r.conclusion} ${r.id}`);
  for (const r of res.rows) if (r.state !== 'success') why.push(`${r.gate} ${r.state}`);
  if (owner.length) why.push(`owner approval needed: ${owner.join(', ')}`);
  if (unknown.length) why.push(`no gate rule for: ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? '...' : ''}`);
  if (p.head.sha !== sha) why.push(`HEAD MOVED to ${p.head.sha.slice(0, 7)}: run again on the new head`);
  if (p.state !== 'open') why.push(`PR is ${p.merged ? 'merged' : p.state}`);
  if (p.draft !== false) why.push(p.draft ? 'PR is a draft' : 'draft state unknown');
  if (p.mergeable !== true)
    why.push(p.mergeable === false ? 'PR has conflicts' : 'mergeable not known yet (GitHub computing)');
  if (p.mergeable_state === 'dirty') why.push('PR has conflicts (dirty)');
  const ctl = control();
  if (!/^CONTROLE:\s*seguir\b/.test(ctl)) why.push(`kill switch: ${ctl}`);
  if (why.length) {
    console.log(`RESULT BLOCKED: ${[...new Set(why)].join('; ')}`);
    return 1;
  }
  console.log('RESULT OK gates green at the exact head');
  if (!want('--merge')) return 0;
  let m;
  try {
    m = gh(`repos/${REPO}/pulls/${pr}/merge`, ['-X', 'PUT', '-f', 'merge_method=squash', '-f', `sha=${sha}`]);
  } catch (e) {
    console.log(`MERGE REFUSED: ${e.message}`);
    return 1;
  }
  if (m.merged === true) {
    console.log(`MERGED ${m.sha}`);
    return 0;
  }
  console.log(`MERGE REFUSED: ${m.message || 'GitHub did not merge'}`);
  return 1;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.log(`RESULT BLOCKED: ${e instanceof Blocked ? e.message : `error ${e.message}`}`);
    process.exit(1);
  },
);
