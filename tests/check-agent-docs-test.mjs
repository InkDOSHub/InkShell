#!/usr/bin/env node
// Planted-fault test of tools/check-agent-docs.mjs: a clean tree passes, each planted mistake is caught by its own line.
// usage: node tests/check-agent-docs-test.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tool = path.resolve('tools/check-agent-docs.mjs');
const results = [];
const check = (name, ok, info = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${info ? `: ${info}` : ''}`);
};

const goodBrief = `# X: goal\n\nStatus: open\n\n## Goal\ng\n\n## Tests\n\`tests/a.mjs\`\n\n## Done when\nn\n`;
const STATE_HEAD = [
  '| Item | Who | PR | Files | Last activity | Last evidence | Blocked by | Next action | Resume |',
  '|---|---|---|---|---|---|---|---|---|',
];
const goodState = (rows) => `# s\n\nUpdated: 2026-12-27\n\n## Items\n\n${[...STATE_HEAD, ...rows].join('\n')}\n`;
const row = (item, who, files, date = '2026-12-27', next = 'review') =>
  `| ${item} | ${who} | #1 | ${files.map((f) => `\`${f}\``).join(', ')} | ${date} | e | - | ${next} | r |`;
const goodDecisions = '# D\n\n| Decision | Date | Source | Status |\n|---|---|---|---|\n| a | 26/12 | msg | active |\n';

// a small repository; `edit` plants one mistake into it (null = clean)
function repo(edit) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-docs-'));
  const w = (f, t) => {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    fs.writeFileSync(path.join(d, f), t);
  };
  w('tests/a.mjs', '');
  w('AGENTS.md', '# Start\nRead `docs/STATE.md` and `tests/a.mjs`.\n');
  w('docs/briefs/OLD.md', '# old brief without fields\n');
  w('docs/STATE.md', goodState([row('A', 'agent 1', ['tests/a.mjs'])]));
  w('docs/DECISIONS.md', goodDecisions);
  // the base commit is dated 1/12, so its brief is "old"; the planted edit stays uncommitted ("new", changed on the branch)
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@t',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@t',
  };
  const g = (...a) =>
    execFileSync('git', ['-C', d, ...a], {
      stdio: 'ignore',
      env: { ...env, GIT_COMMITTER_DATE: '2026-12-01T00:00:00' },
    });
  g('init', '-q', '-b', 'main');
  g('commit', '-q', '--allow-empty', '-m', 'base');
  g('add', '-A');
  g('commit', '-q', '-m', 'docs');
  if (edit) edit(w);
  const r = spawnSync(process.execPath, [tool, '--root', d, '--base', 'HEAD', '--today', '2026-12-27'], {
    encoding: 'utf8',
  });
  fs.rmSync(d, { recursive: true, force: true });
  return { code: r.status, out: r.stdout };
}

const clean = repo(null);
check(
  'clean tree: RESULT OK, old brief only warned',
  clean.code === 0 && /WARN 1 briefs older/.test(clean.out) && !/owner's approval/.test(clean.out),
  clean.out.split('\n').at(-2),
);

const cases = [
  [
    'missing file referenced from AGENTS.md',
    (w) => w('AGENTS.md', 'See `tools/gone.mjs`.\n'),
    /FAIL AGENTS\.md:1 `tools\/gone\.mjs` does not exist/,
    1,
  ],
  [
    'reference marked as pending a PR is only a note',
    (w) => w('AGENTS.md', 'See `tools/gone.mjs` (PR #12).\n'),
    /NOTE AGENTS\.md:1 `tools\/gone\.mjs`/,
    0,
  ],
  [
    'new brief without done-when',
    (w) => w('docs/briefs/NEW.md', goodBrief.replace('## Done when\nn\n', '')),
    /FAIL docs\/briefs\/NEW\.md: missing a "## Done when" section/,
    1,
  ],
  [
    'new brief without status',
    (w) => w('docs/briefs/NEW.md', goodBrief.replace('Status: open\n', '')),
    /missing a "Status:" line/,
    1,
  ],
  [
    'STATE row without owner',
    (w) => w('docs/STATE.md', goodState([row('B', '', ['tests/a.mjs'])])),
    /FAIL docs\/STATE\.md row B: no who/,
    1,
  ],
  [
    'STATE row without next action',
    (w) => w('docs/STATE.md', goodState([row('B', 'x', ['tests/a.mjs'], '2026-12-27', '')])),
    /row B: no next action/,
    1,
  ],
  [
    'STATE row with no date',
    (w) => w('docs/STATE.md', goodState([row('B', 'x', ['tests/a.mjs'], 'soon')])),
    /row B: last activity is not a date/,
    1,
  ],
  [
    'STATE stale',
    (w) =>
      w(
        'docs/STATE.md',
        goodState([row('B', 'x', ['tests/a.mjs'])]).replace('2026-12-27\n\n## Items', '2026-12-01\n\n## Items'),
      ),
    /WARN docs\/STATE\.md updated 2026-12-01, 26 days ago/,
    0,
  ],
  [
    'two items share a file',
    (w) => w('docs/STATE.md', goodState([row('A', 'x', ['tests/a.mjs']), row('B', 'y', ['tests/a.mjs'])])),
    /WARN shared file\(s\) tests\/a\.mjs: A and B/,
    0,
  ],
  [
    'decision without status',
    (w) => w('docs/DECISIONS.md', goodDecisions.replace('| active |', '| maybe |')),
    /status "maybe" is not active/,
    1,
  ],
  [
    'decision without source',
    (w) => w('docs/DECISIONS.md', goodDecisions.replace('| msg |', '|  |')),
    /DECISIONS\.md:5 no source/,
    1,
  ],
  [
    'owner-only file changed',
    (w) => w('CLAUDE.md', 'x\n'),
    /NOTE needs the owner's approval before merge: CLAUDE\.md$/m,
    0,
  ],
];
let caught = 0;
for (const [name, edit, re, code] of cases) {
  const r = repo(edit);
  const ok = re.test(r.out) && r.code === code;
  if (ok) caught++;
  check(name, ok, ok ? '' : r.out.replace(/\n/g, ' | ').slice(0, 300));
}

console.log('=== SUMMARY ===');
console.log(`planted mistakes caught: ${caught}/${cases.length} (bigger is better)`);
console.log(`RESULT ${results.every((r) => r.ok) ? 'OK' : 'FAIL'}`);
process.exitCode = results.every((r) => r.ok) ? 0 : 1;
