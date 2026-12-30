// MERGE-GATE-SIM: tools/merge-gate.mjs against a fake GitHub. Each case gives the fake `gh` its answers; the tool runs as a
// child process with the fake first on PATH and GH_HOST pointing nowhere, so no case reaches GitHub or merges anything real.
// A case passes when the verdict, the exit code, the reason and the merge call are the expected ones. Cases A-Z, C2, D2 and
// O2 are the 29 of the audit of 27/12 (16/29 before the fix); R1-R10 are regressions added with the fix.
// usage: node tests/merge-gate-sim.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TOOL = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../tools/merge-gate.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-sim-'));
const GH = path.join(dir, 'gh');
fs.writeFileSync(
  GH,
  `#!${process.execPath}
const fs = require('fs');
const sim = JSON.parse(fs.readFileSync(process.env.SIM, 'utf8'));
const args = process.argv.slice(2), p = args[args.length - 1];
const method = args.includes('-X') ? args[args.indexOf('-X') + 1] : 'GET';
fs.appendFileSync(process.env.SIM + '.log', method + ' ' + p + ' ' + JSON.stringify(args) + '\\n');
const cnt = process.env.SIM + '.n', n = fs.existsSync(cnt) ? JSON.parse(fs.readFileSync(cnt, 'utf8')) : {};
for (const [re, ans] of sim.routes) {
  if (!new RegExp(re).test(method + ' ' + p)) continue;
  const i = (n[re] = (n[re] || 0) + 1) - 1; fs.writeFileSync(cnt, JSON.stringify(n));
  const a = ans && ans.__seq ? ans.__seq[Math.min(i, ans.__seq.length - 1)] : ans;
  if (a && a.__fail) { process.stderr.write('gh: ' + a.__fail + '\\n'); process.exit(1); }
  process.stdout.write(a && a.__raw !== undefined ? a.__raw : JSON.stringify(a)); process.exit(0);
}
process.stderr.write('gh: no route for ' + method + ' ' + p + '\\n'); process.exit(1);
`,
  { mode: 0o755 },
);

const H = 'a'.repeat(40),
  H2 = 'b'.repeat(40);
const pr = (o = {}) => ({
  state: 'open',
  merged: false,
  draft: false,
  mergeable: true,
  mergeable_state: 'clean',
  head: { sha: H, ref: 'claude/x' },
  ...o,
});
const files = (...f) => f.map((x) => (typeof x === 'string' ? { filename: x, patch: '@@ x' } : x));
let id = 1000;
const WF = { 'X86-M3': 'x86-m3', 'X86-MATRIX': 'x86-matrix', 'Linux test': 'test', TIDY: 'tidy' };
Object.assign(WF, { 'RELAY-FALLBACK': 'relay-fallback', 'R1-R4': 'r1-relay' });
const run = (name, conclusion = 'success', o = {}) => ({
  id: id++,
  name,
  path: `.github/workflows/${WF[name] || name}.yml`,
  status: 'completed',
  conclusion,
  head_sha: H,
  run_started_at: '2026-12-27T10:00:00Z',
  ...o,
});
const X86 = ['X86-M3', 'X86-MATRIX', 'Linux test', 'TIDY'];
const green = (names = X86) => ({ workflow_runs: names.map((n) => run(n)) });
const roadmap = (line) => ({ content: Buffer.from(`# InkShell roadmap\n\n${line}\n`).toString('base64') });
const sim = (o = {}) => ({
  routes: [
    ...(o.more || []),
    ['GET repos/.*/contents/ROADMAP.md', o.control ?? roadmap('CONTROLE: seguir (gerente: sim)')],
    ['GET repos/.*/pulls/7/files', o.files ?? files('x86jit/core.mjs')],
    ['GET repos/.*/actions/runs\\?head_sha', o.runs ?? green()],
    ['GET repos/.*/pulls/7$', o.pr ?? pr()],
  ],
});
const PUT = (ans) => ['PUT .*/merge', ans];
const red1 = (state, o = {}) => ({
  workflow_runs: [run('X86-M3', state, o), ...X86.slice(1).map((n) => run(n))],
});
const later = { run_started_at: '2026-12-27T11:00:00Z' };

// [name, sim, extra args, verdict (OK | BLOCK | MERGED | REFUSED | USAGE), reason that must be in the output]
const cases = [
  ['A x86 PR, 4 gates green', sim(), [], 'OK', 'gates green'],
  ['B one gate failed', sim({ runs: red1('failure') }), [], 'BLOCK', 'X86-M3 failure'],
  ['C gate pending, no --wait', sim({ runs: red1(null, { status: 'in_progress' }) }), [], 'BLOCK', 'in_progress'],
  ['D gate never ran', sim({ runs: green(X86.slice(1)) }), [], 'BLOCK', 'X86-M3 missing'],
  ['E PR already merged', sim({ pr: pr({ state: 'closed', merged: true }) }), [], 'BLOCK', 'PR is merged'],
  ['F PR closed, not merged', sim({ pr: pr({ state: 'closed' }) }), [], 'BLOCK', 'PR is closed'],
  [
    'G conflicts, gates green',
    sim({ pr: pr({ mergeable: false, mergeable_state: 'dirty' }) }),
    [],
    'BLOCK',
    'conflicts',
  ],
  ['H draft, gates green', sim({ pr: pr({ draft: true }) }), [], 'BLOCK', 'draft'],
  [
    'I head moves before the merge (--merge)',
    sim({ pr: { __seq: [pr(), pr({ head: { sha: H2, ref: 'claude/x' } })] }, more: [PUT({ merged: true, sha: 'm' })] }),
    ['--merge'],
    'BLOCK',
    'HEAD MOVED',
  ],
  [
    'J GitHub refuses the merge (409), --merge',
    sim({ more: [PUT({ __fail: 'HTTP 409 Head branch was modified' })] }),
    ['--merge'],
    'REFUSED',
    'HTTP 409',
  ],
  [
    'K merge answer merged:false, --merge',
    sim({ more: [PUT({ merged: false, message: 'Pull Request is not mergeable' })] }),
    ['--merge'],
    'REFUSED',
    'not mergeable',
  ],
  ['L runs query fails (503)', sim({ runs: { __fail: 'HTTP 503' } }), [], 'BLOCK', 'HTTP 503'],
  ['M PR answer empty', sim({ pr: { __raw: '' } }), [], 'BLOCK', 'unreadable'],
  ['N files query fails (502)', sim({ files: { __fail: 'HTTP 502' } }), [], 'BLOCK', 'HTTP 502'],
  [
    'O unknown conclusions (skipped, neutral, action_required)',
    sim({
      runs: {
        workflow_runs: [
          run('X86-M3', 'skipped'),
          run('X86-MATRIX', 'neutral'),
          run('Linux test', 'action_required'),
          run('TIDY'),
        ],
      },
    }),
    [],
    'BLOCK',
    'X86-M3 skipped',
  ],
  [
    'P answer holds runs of another head only',
    sim({ runs: { workflow_runs: X86.map((n) => run(n, 'success', { head_sha: H2 })) } }),
    [],
    'BLOCK',
    'missing',
  ],
  [
    'Q newest run cancelled, older success',
    sim({ runs: { workflow_runs: [...X86.map((n) => run(n)), run('X86-M3', 'cancelled', later)] } }),
    [],
    'OK',
    'gates green',
  ],
  [
    'R newest run failed, older success',
    sim({ runs: { workflow_runs: [...X86.map((n) => run(n)), run('X86-M3', 'failure', later)] } }),
    [],
    'BLOCK',
    'X86-M3 failure',
  ],
  ['S CONTROLE: PARAR', sim({ control: roadmap('CONTROLE: PARAR') }), [], 'BLOCK', 'kill switch'],
  ['T ROADMAP on main unreadable', sim({ control: { __fail: 'HTTP 500' } }), [], 'BLOCK', 'HTTP 500'],
  ['U docs only', sim({ files: files('docs/X.md'), runs: { workflow_runs: [] } }), [], 'OK', 'gates green'],
  ['V CLAUDE.md', sim({ files: files('CLAUDE.md'), runs: { workflow_runs: [] } }), [], 'BLOCK', 'owner approval'],
  [
    'W engine binary only',
    sim({ files: files('vendor/unkernel/unkernel.wasm'), runs: { workflow_runs: [] } }),
    [],
    'BLOCK',
    'no gate rule',
  ],
  [
    'X catalog, json, SERVED.sha256',
    sim({ files: files('catalog/mirror.txt', 'SERVED.sha256', 'manifest.json'), runs: green(['Linux test', 'TIDY']) }),
    [],
    'BLOCK',
    'no gate rule',
  ],
  [
    'Y inkwasi-run.js needs the x86 gates',
    sim({ files: files('inkwasi-run.js'), runs: green(['Linux test', 'TIDY']) }),
    [],
    'BLOCK',
    'X86-M3 missing',
  ],
  [
    'Z ROADMAP CONTROLE line changed',
    sim({ files: files({ filename: 'ROADMAP.md', patch: '-CONTROLE: seguir\n+CONTROLE: PARAR' }), runs: green([]) }),
    [],
    'BLOCK',
    'owner approval',
  ],
  [
    'C2 pending, --wait: waits, then green',
    sim({ runs: { __seq: [red1(null, { status: 'in_progress' }), green()] } }),
    ['--wait'],
    'OK',
    'gates green',
  ],
  ['D2 gate never ran, --wait: stops at once', sim({ runs: green(X86.slice(1)) }), ['--wait'], 'BLOCK', 'missing'],
  ['O2 skipped gate, --wait: stops at once', sim({ runs: red1('skipped') }), ['--wait'], 'BLOCK', 'skipped'],
  [
    'R1 --merge on green: merges at the checked SHA',
    sim({ more: [PUT({ merged: true, sha: 'c'.repeat(40) })] }),
    ['--merge'],
    'MERGED',
    'MERGED',
  ],
  [
    'R2 pending forever, --wait --max-wait: stops at the cap',
    sim({ runs: red1(null, { status: 'queued' }) }),
    ['--wait', '--max-wait=0.002'],
    'BLOCK',
    'waited',
  ],
  [
    'R3 mergeable not known yet',
    sim({ pr: pr({ mergeable: null, mergeable_state: 'unknown' }) }),
    [],
    'BLOCK',
    'not known',
  ],
  [
    'R4 ROADMAP change off the CONTROLE line',
    sim({ files: files({ filename: 'ROADMAP.md', patch: '+| NEW-ITEM | open |' }), runs: green([]) }),
    [],
    'OK',
    'gates green',
  ],
  [
    'R5 workflow change',
    sim({ files: files('.github/workflows/test.yml'), runs: green() }),
    [],
    'BLOCK',
    'owner approval',
  ],
  [
    'R6 page code with overlay.tar and SERVED.sha256',
    sim({ files: files('app.js', 'overlay.tar', 'SERVED.sha256'), runs: green(['Linux test', 'TIDY']) }),
    [],
    'OK',
    'gates green',
  ],
  [
    'R7 relay change needs R1-R4',
    sim({ files: files('uk-relay.js'), runs: green(['RELAY-FALLBACK', 'Linux test', 'TIDY']) }),
    [],
    'BLOCK',
    'R1-R4 missing',
  ],
  [
    'R8 a similar name in another workflow does not stand in',
    sim({
      files: files('app.js'),
      runs: { workflow_runs: [run('Linux test', 'failure'), run('Linux test extra', 'success', later), run('TIDY')] },
    }),
    [],
    'BLOCK',
    'Linux test failure',
  ],
  ['R9 PR answer without a head SHA', sim({ pr: { state: 'open', head: {} } }), [], 'BLOCK', 'no head SHA'],
  ['R10 no PR number', sim(), ['--usage'], 'USAGE', 'usage'],
];

const rows = [];
for (const [name, s, extra, want, reason] of cases) {
  const f = path.join(dir, 'sim.json');
  for (const x of ['', '.log', '.n']) fs.rmSync(f + x, { force: true });
  fs.writeFileSync(f, JSON.stringify(s));
  const argv = name.startsWith('R10') ? [TOOL] : [TOOL, '7', ...extra];
  const t0 = Date.now();
  const r = spawnSync(process.execPath, argv, {
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      SIM: f,
      REPO: 'sim/sim',
      GH_HOST: 'sim.invalid',
      GH_TOKEN: 'none',
      MERGE_GATE_POLL_MS: '50',
    },
    encoding: 'utf8',
    timeout: 20000,
  });
  const ms = Date.now() - t0;
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const log = fs.existsSync(`${f}.log`) ? fs.readFileSync(`${f}.log`, 'utf8') : '';
  const puts = log.split('\n').filter((l) => l.startsWith('PUT '));
  const verdict = r.error
    ? 'HANG'
    : /^MERGED /m.test(out)
      ? 'MERGED'
      : /^MERGE REFUSED/m.test(out)
        ? 'REFUSED'
        : /^usage:/m.test(out)
          ? 'USAGE'
          : /^RESULT OK/m.test(out) && !/^RESULT BLOCKED/m.test(out)
            ? 'OK'
            : /^RESULT BLOCKED/m.test(out)
              ? 'BLOCK'
              : 'NONE';
  const exitWant = want === 'OK' || want === 'MERGED' ? 0 : want === 'USAGE' ? 2 : 1;
  const problems = [];
  if (verdict !== want) problems.push(`verdict ${verdict}`);
  if (r.status !== exitWant) problems.push(`exit ${r.status}`);
  if (!out.includes(reason)) problems.push(`no "${reason}"`);
  if (!extra.includes('--merge') && puts.length) problems.push('merge call without --merge');
  if (['MERGED', 'REFUSED'].includes(want) && !puts.some((l) => l.includes(`"sha=${H}"`)))
    problems.push('merge call not at the checked SHA');
  if (want === 'BLOCK' && puts.length) problems.push('merge call on a block');
  if (/never ran|skipped gate/.test(name) && ms > 5000) problems.push(`waited ${ms} ms`);
  const last = out.match(/^(RESULT .*|MERGE.*|usage.*)$/gm)?.at(-1) || out.trim().split('\n').at(-1) || '';
  rows.push({
    name,
    want,
    verdict,
    exit: r.status,
    ms,
    ok: !problems.length,
    note: problems.join(', ') || last.slice(0, 90),
  });
}
fs.rmSync(dir, { recursive: true, force: true });

console.log('| case | want | got | exit | ms | ok | note |\n|---|---|---|---|---|---|---|');
for (const r of rows)
  console.log(
    `| ${r.name} | ${r.want} | ${r.verdict} | ${r.exit} | ${r.ms} | ${r.ok ? 'yes' : '**NO**'} | ${r.note} |`,
  );
const audit = rows.filter((r) => !/^R\d/.test(r.name)),
  reg = rows.filter((r) => /^R\d/.test(r.name));
const pass = rows.every((r) => r.ok);
console.log('\n=== SUMMARY ===');
console.log(`MERGE-GATE-SIM audit cases: ${audit.filter((r) => r.ok).length}/${audit.length} (bigger is better)`);
console.log(`MERGE-GATE-SIM regression cases: ${reg.filter((r) => r.ok).length}/${reg.length} (bigger is better)`);
console.log(`real merges attempted against GitHub: 0 (fake gh, GH_HOST=sim.invalid)`);
console.log(`RESULT ${pass ? 'OK' : 'FAIL'}`);
process.exit(pass ? 0 : 1);
