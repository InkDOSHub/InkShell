#!/usr/bin/env node
// Small deterministic checks of the agent documents (AGENTS.md cycle, step 6). Report-only: it changes nothing.
// usage: node tools/check-agent-docs.mjs [--root DIR] [--base origin/main] [--today YYYY-MM-DD]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const root = path.resolve(opt('--root', '.'));
const base = opt('--base', 'origin/main');
const today = opt('--today', new Date().toISOString().slice(0, 10));
// briefs first written on or after this day must have every field; older ones are only counted (not invented)
const BRIEF_RULE_FROM = '2026-12-27';
const STALE_DAYS = 7;
const STATE_STATUS = ['active', 'waiting for review', 'blocked', 'paused', 'to confirm'];

const errors = [];
const warnings = [];
const notes = [];
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const exists = (f) => fs.existsSync(path.join(root, f));
const git = (...a) => {
  try {
    return execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

// 1. references to files that do not exist, in the documents agents start from
const ENTRY = [
  'AGENTS.md',
  'CLAUDE.md',
  'docs/STATE.md',
  'docs/WORKFLOW.md',
  'docs/briefs/TEMPLATE.md',
  'docs/INDEX.md',
];
const PATHLIKE =
  /^(?:\.?[\w.-]+\/)*[\w.-]+\.(?:md|mjs|js|json|yml|yaml|sh|py|html|css|tar|txt)$|^(?:\.?[\w.-]+\/)+(?:\*\*)?$/;
for (const f of ENTRY.filter(exists)) {
  read(f)
    .split('\n')
    .forEach((line, i) => {
      for (const m of line.matchAll(/`([^`\s]+)`/g)) {
        let p = m[1].replace(/\/\*\*$/, '/');
        if (!PATHLIKE.test(p) || p.includes('<') || /^(ITEM|path$)/.test(path.basename(p))) continue;
        if (exists(p)) continue;
        const pending = /once merged|until then|\(#\d+|PR #\d+|\| #\d+ \||\(this branch\)|\(branch `[^`]+`/i.test(line);
        (pending ? notes : errors).push(
          `${f}:${i + 1} \`${p}\` does not exist${pending ? ' (marked as pending a PR)' : ''}`,
        );
      }
    });
}

// 2. briefs: goal, tests and a done-when criterion
const briefDir = 'docs/briefs';
let briefsOk = 0;
// docs/briefs/STATUS.md classifies the old briefs without rewriting them: Brief | Status | Evidence
const BRIEF_STATES = ['active', 'done', 'blocked', 'cancelled', 'history', 'to confirm'];
const briefStatus = new Map();
if (exists(`${briefDir}/STATUS.md`))
  for (const l of read(`${briefDir}/STATUS.md`)
    .split('\n')
    .filter((x) => /^\| [A-Z0-9]/.test(x) && !x.startsWith('| Brief'))) {
    const [, name, state, ev] = l.split('|').map((x) => x.trim());
    briefStatus.set(name, state);
    if (!BRIEF_STATES.includes(state))
      errors.push(`${briefDir}/STATUS.md ${name}: status "${state}" not one of ${BRIEF_STATES.join(', ')}`);
    if (!ev) errors.push(`${briefDir}/STATUS.md ${name}: no evidence`);
    if (!exists(`${briefDir}/${name}.md`)) errors.push(`${briefDir}/STATUS.md ${name}: no such brief`);
  }
let briefsOld = 0;
for (const b of exists(briefDir) ? fs.readdirSync(path.join(root, briefDir)).filter((x) => x.endsWith('.md')) : []) {
  if (b === 'TEMPLATE.md' || b === 'STATUS.md') continue;
  if (!briefStatus.has(b.replace(/\.md$/, '')) && !/^status:/im.test(read(`${briefDir}/${b}`)))
    warnings.push(`${briefDir}/${b}: no status (own Status: line or a row in STATUS.md)`);
  const f = `${briefDir}/${b}`;
  const t = read(f);
  const miss = [];
  if (!/^##\s*(goal|objective)\b/im.test(t)) miss.push('a "## Goal" section');
  if (!/^##\s*done when\b/im.test(t)) miss.push('a "## Done when" section');
  if (!/^##\s*tests?\b/im.test(t)) miss.push('a "## Tests" section');
  if (!/^status:/im.test(t) && !briefStatus.has(b.replace(/\.md$/, ''))) miss.push('a "Status:" line');
  if (!miss.length) {
    briefsOk++;
    continue;
  }
  const born = git('log', '--diff-filter=A', '--format=%cs', '--', f)?.split('\n').at(-1) || today; // untracked = new
  if (born >= BRIEF_RULE_FROM) errors.push(`${f}: missing ${miss.join(', ')} (template: docs/briefs/TEMPLATE.md)`);
  else briefsOld++;
}
if (briefsOld)
  warnings.push(
    `${briefsOld} briefs older than ${BRIEF_RULE_FROM} miss template sections Goal/Tests/Done when (their status is in docs/briefs/STATUS.md; not rewritten)`,
  );

// 3. docs/STATE.md: every row has who, next action and a date; file overlaps between rows; the table is not stale
const rows = [];
if (exists('docs/STATE.md')) {
  const t = read('docs/STATE.md');
  const up = /^Updated:\s*(\d{4}-\d{2}-\d{2})/m.exec(t)?.[1];
  if (!up) errors.push('docs/STATE.md: no "Updated: YYYY-MM-DD" line');
  else if (days(up, today) > STALE_DAYS)
    warnings.push(`docs/STATE.md updated ${up}, ${days(up, today)} days ago (stale)`);
  const items = t.split(/^## /m).find((s) => s.startsWith('Items')) || '';
  const lines = items.split('\n').filter((l) => l.startsWith('|'));
  const head = (lines[0] || '').split('|').map((c) => c.trim().toLowerCase());
  const col = (name) => head.indexOf(name);
  for (const l of lines.slice(2)) {
    const c = l.split('|').map((x) => x.trim());
    const r = { item: c[col('item')], who: c[col('who')], pr: c[col('pr')], next: c[col('next action')] };
    r.status = c[col('status')];
    r.date = c[col('last update')];
    r.evidence = c[col('last evidence')] || '';
    r.files = [...(c[col('files')] || '').matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    rows.push(r);
    for (const [k, v] of Object.entries({ who: r.who, 'next action': r.next, pr: r.pr }))
      if (!v || v === '-') errors.push(`docs/STATE.md row ${r.item}: no ${k}`);
    if (!STATE_STATUS.includes(r.status))
      errors.push(`docs/STATE.md row ${r.item}: status "${r.status}" not one of ${STATE_STATUS.join(', ')}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date || ''))
      errors.push(`docs/STATE.md row ${r.item}: last update is not a date`);
    else if (days(r.date, today) > STALE_DAYS)
      warnings.push(`docs/STATE.md row ${r.item}: row not updated since ${r.date} (look; not proof of abandonment)`);
    const ev = /^(\d{4}-\d{2}-\d{2}):/.exec(r.evidence)?.[1];
    if (!ev && !/^none\b/.test(r.evidence))
      errors.push(`docs/STATE.md row ${r.item}: last evidence must start with "YYYY-MM-DD:" or "none"`);
    else if (ev && r.status === 'active' && days(ev, today) > STALE_DAYS)
      warnings.push(
        `docs/STATE.md row ${r.item}: active, but no evidence of progress since ${ev} (look; not proof of abandonment)`,
      );
  }
  for (let i = 0; i < rows.length; i++)
    for (let j = i + 1; j < rows.length; j++) {
      const both = rows[i].files.filter((x) => rows[j].files.includes(x));
      if (both.length)
        warnings.push(`shared file(s) ${both.join(', ')}: ${rows[i].item} and ${rows[j].item} (serialize the merges)`);
    }
}

// 4. decisions: each row of a table with a Status column has a known status and a source
const STATUS = /^(active|superseded|to confirm)\b/i;
if (exists('docs/DECISIONS.md')) {
  let head = null;
  read('docs/DECISIONS.md')
    .split('\n')
    .forEach((l, i) => {
      if (!l.startsWith('|')) return (head = null);
      const c = l.split('|').map((x) => x.trim());
      if (!head) return (head = c.map((x) => x.toLowerCase()));
      if (/^-+$/.test(c[1].replace(/:/g, ''))) return;
      const s = head.indexOf('status');
      const src = head.findIndex((h) => /source|evidence/.test(h));
      if (s < 0) return;
      if (!STATUS.test(c[s] || ''))
        errors.push(`docs/DECISIONS.md:${i + 1} status "${c[s]}" is not active/superseded/to confirm`);
      if (src >= 0 && !c[src]) errors.push(`docs/DECISIONS.md:${i + 1} no source`);
    });
} else notes.push('docs/DECISIONS.md not on this branch (PR #1032): decision checks skipped');

// 5. changes on this branch that need the owner's approval (owner-only list, AGENTS.md)
const OWNER = [
  /^CLAUDE\.md$/,
  /^AGENTS\.md$/,
  /^docs\/DECISIONS\.md$/,
  /^docs\/SECURITY\.md$/,
  /^\.github\//,
  /^tools\/(merge-gate|check-|style)/,
];
const changed = new Set(
  [
    git('diff', '--name-only', `${base}...HEAD`),
    git('diff', '--name-only', 'HEAD'),
    git('ls-files', '--others', '--exclude-standard'),
  ]
    .filter(Boolean)
    .flatMap((s) => s.split('\n'))
    .filter(Boolean),
);
const owner = [...changed].filter((f) => OWNER.some((re) => re.test(f)));
if (owner.length) notes.push(`needs the owner's approval before merge: ${owner.join(', ')}`);

for (const n of notes) console.log(`NOTE ${n}`);
for (const w of warnings) console.log(`WARN ${w}`);
for (const e of errors) console.log(`FAIL ${e}`);
console.log('=== SUMMARY ===');
console.log(`briefs with every template field: ${briefsOk} (bigger is better)`);
console.log(`STATE rows: ${rows.length}; errors ${errors.length}, warnings ${warnings.length} (smaller is better)`);
console.log(`RESULT ${errors.length ? 'FAIL' : 'OK'}`);
process.exitCode = errors.length ? 1 : 0;
