// Resolves the conflicts that a `git merge` leaves only because both sides raised "?v=" numbers (item X86-RESOLVE-V).
//
//   node tools/resolve-v.mjs        in a repository in the middle of a conflicted merge; run it again after fixing the rest
//
// 1. A conflicted file whose hunks differ only in ?v= numbers gets the higher number of each, and is staged. A file with any
//    other difference stays as git left it, for a person.
// 2. Each reference gets the higher number of the two sides, plus 1 when both sides changed it from the merge base in
//    different ways, or when the merged file is not the one that had that number (also for files that only changed because
//    a number in them was raised: the chain up to app.js).
// 3. overlay.tar and SERVED.sha256 are not merged by hand: they are made again. Then check-versions.mjs runs.
//
// Exit: 0 all resolved and check-versions OK; 1 something is left (see the summary); 2 no merge in progress.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isPageCode, REF, targetOf } from './version-refs.mjs';

const CHECK = fileURLToPath(new URL('./check-versions.mjs', import.meta.url));
const MADE = ['SERVED.sha256', 'overlay.tar']; // made from other files, never merged
const NUMBER = /\?v=(\d+)/g;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
const gitOk = (...args) => spawnSync('git', args, { stdio: 'ignore' }).status === 0;
const list = (...args) =>
  git(...args, '-z')
    .split('\0')
    .filter(Boolean);
const plain = (line) => line.replace(NUMBER, '?v=');
const numbers = (line) => [...line.matchAll(NUMBER)].map((m) => Number(m[1]));

// path -> the stages git holds for it: 1 base, 2 ours, 3 theirs
function unmerged() {
  const files = new Map();
  for (const entry of list('ls-files', '-u')) {
    const [info, file] = entry.split('\t');
    if (!files.has(file)) files.set(file, new Set());
    files.get(file).add(info.split(' ')[2]);
  }
  return files;
}

// ---- 1. The text conflicts ----

// The file as parts: plain text lines, and hunks { ours, theirs }. null: no markers, or markers that do not pair up.
function parts(text) {
  const out = [];
  let hunk = null;
  let side = null;
  for (const line of text.split('\n')) {
    if (!hunk && line.startsWith('<<<<<<< ')) {
      hunk = { ours: [], theirs: [], base: [] };
      side = hunk.ours;
    } else if (hunk && line.startsWith('||||||| ')) side = hunk.base;
    else if (hunk && line === '=======') side = hunk.theirs;
    else if (hunk && line.startsWith('>>>>>>> ')) {
      out.push(hunk);
      hunk = null;
    } else if (hunk) side.push(line);
    else out.push(line);
  }
  return hunk || out.every((p) => typeof p === 'string') ? null : out;
}

const versionOnly = ({ ours, theirs }) =>
  ours.length === theirs.length && ours.every((line, i) => plain(line) === plain(theirs[i]));

// One line of a hunk. `base`: the numbers of the same line in the merge base, for the files whose numbers step 2 does not set.
function higher(ours, theirs, base) {
  const other = numbers(theirs);
  let i = 0;
  return ours.replace(NUMBER, (_, digits) => {
    const [a, b, was] = [Number(digits), other[i], base?.[i]];
    i++;
    const both = was !== undefined && a !== was && b !== was && a !== b;
    return `?v=${Math.max(a, b) + (both ? 1 : 0)}`;
  });
}

// true: the file had only number conflicts and is now resolved and staged
function resolveText(file, stages) {
  if (!stages.has('2') || !stages.has('3')) return false; // deleted on one side
  const all = parts(fs.readFileSync(file, 'utf8'));
  if (!all || !all.every((p) => typeof p === 'string' || versionOnly(p))) return false;
  const base = new Map();
  if (!isPageCode(file) && stages.has('1'))
    for (const line of git('show', `:1:${file}`).split('\n')) base.set(plain(line), numbers(line));
  const lines = all.flatMap((p) =>
    typeof p === 'string' ? [p] : p.ours.map((line, i) => higher(line, p.theirs[i], base.get(plain(line)))),
  );
  fs.writeFileSync(file, lines.join('\n'));
  git('add', '--', file);
  return true;
}

// ---- 2. The numbers of the references ----

// target -> the highest number that the page code in `rev` gives it ('' = the working tree)
function versions(rev) {
  const files = rev ? list('ls-tree', '-r', '--name-only', rev) : list('ls-files');
  const found = new Map();
  for (const file of new Set(files.filter(isPageCode))) {
    if (!rev && !fs.existsSync(file)) continue;
    const text = rev ? git('show', `${rev}:${file}`) : fs.readFileSync(file, 'utf8');
    for (const [, name, v] of text.matchAll(REF)) {
      const target = targetOf(file, name);
      if (target !== null) found.set(target, Math.max(found.get(target) ?? 0, Number(v)));
    }
  }
  return found;
}

// Has the working tree another content than `rev` for this served file? app.js?v= is also the version of app/.
const differs = (changed, target) =>
  changed.has(target) || (target === 'app.js' && [...changed].some((f) => f.startsWith('app/')));

// The number that each reference must have; only those that are not right yet.
function wanted(sides, base) {
  const now = versions('');
  const changed = sides.map(({ rev }) => new Set(list('diff', '--name-only', rev)));
  const want = new Map();
  for (const [target, current] of now) {
    const [ours, theirs] = sides.map((s) => s.versions.get(target));
    const was = base.get(target);
    const top = Math.max(ours ?? 0, theirs ?? 0);
    let v = Math.max(current, top);
    if (ours !== undefined && theirs !== undefined && ours !== theirs && ours !== was && theirs !== was)
      v = Math.max(v, top + 1);
    if (sides.some((s, i) => s.versions.get(target) === v && differs(changed[i], target))) v++;
    want.set(target, v);
  }
  return want;
}

// Writes the wanted numbers into the page code; returns the files it changed.
function rewrite(want, skip) {
  const written = [];
  for (const file of new Set(list('ls-files').filter(isPageCode))) {
    if (skip.has(file) || !fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const next = text.replace(REF, (all, name) => {
      const v = want.get(targetOf(file, name));
      return v === undefined ? all : `${name}?v=${v}`;
    });
    if (next === text) continue;
    fs.writeFileSync(file, next);
    git('add', '--', file);
    written.push(file);
  }
  return written;
}

// Raising a number changes a file, which may need a new number itself: repeat until nothing changes.
function chain(skip) {
  const sides = ['HEAD', 'MERGE_HEAD'].map((rev) => ({ rev, versions: versions(rev) }));
  const base = versions(git('merge-base', 'HEAD', 'MERGE_HEAD').trim());
  const all = new Set();
  for (let round = 0; round < 20; round++) {
    const written = rewrite(wanted(sides, base), skip);
    if (!written.length) return all;
    for (const file of written) all.add(file);
  }
  throw new Error('the ?v= chain does not settle');
}

// ---- 3. The files that are made from others ----

// overlay.tar: the tar of the side that has the merged overlay/, else a new one. false: nothing to do.
function overlayTar(left, stages) {
  if (!fs.existsSync('overlay/build.sh') || left.some((f) => f.startsWith('overlay/'))) return false;
  const same = (rev) => gitOk('diff', '--quiet', rev, '--', 'overlay/etc', 'overlay/usr');
  if (!stages && (same('HEAD') || same('MERGE_HEAD'))) return false;
  const side = ['HEAD', 'MERGE_HEAD'].find(same);
  if (side) git('checkout', side, '--', 'overlay.tar');
  else execFileSync('sh', ['overlay/build.sh']);
  git('add', '--', 'overlay.tar');
  return true;
}

function servedList() {
  if (!fs.existsSync('SERVED.sha256')) return false;
  execFileSync(process.execPath, [CHECK, '--write-served'], { stdio: 'ignore' });
  git('add', '--', 'SERVED.sha256');
  return true;
}

// ---- The run ----

function run() {
  const stages = unmerged();
  const resolved = [];
  const left = [];
  for (const [file, has] of stages) {
    if (MADE.includes(file)) continue;
    (resolveText(file, has) ? resolved : left).push(file);
  }
  if (overlayTar(left, stages.get('overlay.tar'))) resolved.push('overlay.tar (made again)');
  else if (stages.has('overlay.tar')) left.push('overlay.tar');
  const raised = chain(new Set(left));
  // a hash of a file with conflict markers would be wrong: the list waits for the rest
  if (left.length) {
    if (stages.has('SERVED.sha256')) left.push('SERVED.sha256 (made by the next run)');
  } else if (servedList() && stages.has('SERVED.sha256')) resolved.push('SERVED.sha256 (made again)');

  const check = spawnSync(process.execPath, [CHECK], {
    encoding: 'utf8',
    env: { ...process.env, BASE: 'MERGE_HEAD' },
  });
  process.stdout.write(check.stdout + check.stderr);
  for (const file of resolved) console.log(`resolved ${file}`);
  for (const file of raised) if (!resolved.includes(file)) console.log(`?v= raised in ${file}`);
  for (const file of left) console.log(`LEFT ${file}`);
  const ok = !left.length && check.status === 0;
  console.log('=== SUMMARY ===');
  console.log(`RESOLVE-V: ${resolved.length} files resolved, ${left.length} left for a person (less is better)`);
  console.log(`RESULT ${ok ? 'OK' : 'FAIL'}: check-versions ${check.status === 0 ? 'OK' : 'FAIL'}`);
  process.exitCode = ok ? 0 : 1;
}

process.chdir(git('rev-parse', '--show-toplevel').trim());
if (gitOk('rev-parse', '-q', '--verify', 'MERGE_HEAD')) run();
else {
  console.log('No merge in progress: run it after a `git merge` that stopped on conflicts.');
  process.exitCode = 2;
}
