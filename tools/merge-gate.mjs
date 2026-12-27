// MERGE-GATE (docs/WORKFLOW.md, next levers 1): the merge rule as a script, not by hand. Reads which gates a PR needs from
// the files it changes, checks those gates' runs at the PR's exact head (cancelled runs ignored, the newest run per gate
// counts), names every other red run, and with --merge squash-merges at that exact SHA only when every gate is green, the
// head did not move and ROADMAP's CONTROLE line is not PARAR. --wait polls every 60 s until the gates finish. --dispatch
// starts X86-M3 at the head when an x86 PR has no run of it (it runs on dispatch only).
// usage: node tools/merge-gate.mjs PR [--wait] [--dispatch] [--merge]   (needs `gh`; REPO=owner/name, default below)
import { execFileSync } from 'node:child_process';

const REPO = process.env.REPO || 'Inkterminal/InkShell';
const args = process.argv.slice(2);
const pr = Number(args.find((a) => /^\d+$/.test(a)));
const want = (f) => args.includes(f);
if (!pr) {
  console.log('usage: node tools/merge-gate.mjs PR [--wait] [--dispatch] [--merge]');
  process.exit(2);
}
const gh = (path, extra = []) =>
  JSON.parse(execFileSync('gh', ['api', ...extra, path], { encoding: 'utf8' }) || 'null');

// Which gates a change needs (HANDOFF merge rule, 27/12). A PR gets the gates of every kind its files touch.
const KINDS = [
  { kind: 'x86', files: /^(x86jit\/|x86-worker\.js$)/, gates: ['X86-M3', 'X86-MATRIX', 'Linux test', 'TIDY'] },
  { kind: 'relay', files: /^(relay\/|uk-relay\.js$)/, gates: ['RELAY-FALLBACK', 'R1-R4', 'Linux test', 'TIDY'] },
  {
    kind: 'disk',
    files: /^(uk-disk\.js|uk-files\.js|uk-session\.js)$/,
    gates: ['DISK-CUT', 'DATA-OPFS', 'DISK-SAFE', 'START-PARTS', 'Linux test', 'TIDY'],
  },
  // any other code (served or test): the general suite and style
  { kind: 'code', files: /\.(m?js|html|css|sh|yml|c|rs)$|^overlay/, gates: ['Linux test', 'TIDY'] },
];

function kindsOf(files) {
  const kinds = KINDS.filter((k) => files.some((f) => k.files.test(f)));
  return kinds.length ? kinds : [{ kind: 'docs', gates: [] }]; // docs/UI text only: may merge without CI (CLAUDE.md)
}

function listFiles() {
  const out = [];
  for (let page = 1; page < 30; page++) {
    const batch = gh(`repos/${REPO}/pulls/${pr}/files?per_page=100&page=${page}`);
    out.push(...batch.map((f) => f.filename));
    if (batch.length < 100) return out;
  }
  return out;
}

function runsAt(sha) {
  const runs = [];
  for (let page = 1; page < 10; page++) {
    const r = gh(`repos/${REPO}/actions/runs?head_sha=${sha}&per_page=100&page=${page}`).workflow_runs;
    runs.push(...r.filter((x) => x.conclusion !== 'cancelled'));
    if (r.length < 100) return runs;
  }
  return runs;
}

// the newest run whose workflow name starts with the gate's name
const newest = (runs, gate) =>
  runs.filter((r) => r.name.startsWith(gate)).sort((a, b) => b.run_started_at.localeCompare(a.run_started_at))[0];

function check(sha, gates) {
  const runs = runsAt(sha);
  const rows = gates.map((g) => {
    const r = newest(runs, g);
    return { gate: g, state: r ? (r.status === 'completed' ? r.conclusion : r.status) : 'missing', id: r?.id };
  });
  const gateIds = new Set(rows.map((r) => r.id));
  const otherRed = runs.filter((r) => r.status === 'completed' && r.conclusion !== 'success' && !gateIds.has(r.id));
  return { rows, otherRed };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const head = () => gh(`repos/${REPO}/pulls/${pr}`);

let p = head();
const sha = p.head.sha,
  files = listFiles(),
  kinds = kindsOf(files),
  gates = [...new Set(kinds.flatMap((k) => k.gates))];
if (want('--dispatch') && kinds.some((k) => k.kind === 'x86') && !newest(runsAt(sha), 'X86-M3')) {
  gh(`repos/${REPO}/actions/workflows/x86-m3.yml/dispatches`, ['-X', 'POST', '-f', `ref=${p.head.ref}`]);
  console.log('dispatched X86-M3 at', p.head.ref);
}
let res = check(sha, gates);
const pending = (rows) => rows.some((r) => r.state !== 'success' && r.state !== 'failure' && r.state !== 'timed_out');
while (want('--wait') && pending(res.rows)) {
  await sleep(60000);
  if (head().head.sha !== sha) break; // a new push: this head is no longer the one to merge
  res = check(sha, gates);
}
p = head();
const moved = p.head.sha !== sha;
const green = res.rows.every((r) => r.state === 'success');
const control =
  execFileSync('git', ['show', 'origin/main:ROADMAP.md'], { encoding: 'utf8' }).match(/^CONTROLE:.*$/m)?.[0] || '';
console.log(
  `=== SUMMARY ===\nPR #${pr} head ${sha.slice(0, 7)} | kinds: ${kinds.map((k) => k.kind).join(', ')} | ${files.length} files`,
);
console.log('| gate | state | run |\n|---|---|---|');
for (const r of res.rows) console.log(`| ${r.gate} | ${r.state} | ${r.id ?? '-'} |`);
for (const r of res.otherRed)
  console.log(`OTHER RED (not a gate of this PR; name it in the merge note): ${r.name} ${r.conclusion} ${r.id}`);
if (moved) console.log(`HEAD MOVED to ${p.head.sha.slice(0, 7)}: run again on the new head`);
if (/PARAR/.test(control)) console.log('CONTROLE is PARAR: no merge');
if (p.state !== 'open') console.log(`PR is ${p.merged ? 'merged' : p.state}: nothing to merge`);
const ok = green && !moved && !/PARAR/.test(control) && p.state === 'open';
console.log(`RESULT ${ok ? 'OK gates green at the exact head' : 'NOT READY'}`);
if (ok && want('--merge')) {
  const m = gh(`repos/${REPO}/pulls/${pr}/merge`, ['-X', 'PUT', '-f', 'merge_method=squash', '-f', `sha=${sha}`]);
  console.log(m.merged ? `MERGED ${m.sha}` : `merge refused: ${m.message}`);
}
process.exit(ok ? 0 : 1);
