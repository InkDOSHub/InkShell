// item CLEANUP-VER: the ?v= of served files (CLAUDE.md: "a served file changed: raise its ?v=").
// 1. Every served file is referenced with ONE ?v= across the page code (two versions = a stale cached copy can run:
//    probe-worker.js was loaded as ?v=1 and ?v=2).
// 2. With BASE (a git ref, e.g. origin/main): every served file that changed since BASE has a new ?v= (a changed file
//    under the old ?v= is served from the browser's cache, sw.js keeps ?v= URLs cache-first); a change under overlay/
//    needs overlay.tar rebuilt and bumped too.
// 3. A change in app/ also raises app.js?v=: that number is the version Settings > Update compares (app/update.js).
// 4. Every program in catalog/ is the one catalog/mirror.txt names, or its command stops with "checksum mismatch".
// 5. SEC-INVENTORY: SERVED.sha256 (sha256sum format) lists every served file and relay/worker.js; a served file that changes,
//    appears or goes away without the list changing fails. `node tools/check-versions.mjs --write-served` rewrites the list.
// usage: node tools/check-versions.mjs            (checks 1 and 2 against origin/main when that ref exists)
//        BASE=origin/x node tools/check-versions.mjs   (another base); BASE= node tools/check-versions.mjs  (check 1 only)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 64 << 20 });
const SKIP = /^(vendor|tests|tools|docs|\.github|catalog|overlay)\//; // not page code (vendor files are scanned as targets only)
const CODE = /\.(js|mjs|html|css|json|webmanifest)$/;
const REF = /([A-Za-z0-9_./-]+\.(?:js|mjs|css|tar|wasm|json|html|png|svg|webmanifest))\?v=(\d+)/g;

const BUILT = /\}[\w.-]*\.(?:m?js|css|tar|wasm)\?v=\d/;
const built = [];

// SEC-INVENTORY: what GitHub Pages serves to the page (overlay/ ships inside overlay.tar) plus the Cloudflare relay script
const SERVED_SKIP = /^(vendor\/unkernel\/\.|tests|tools|docs|\.github|bench|x86jit|relay|overlay)\/|^biome\.json$/;
const SERVED_EXT = /\.(js|mjs|wasm|tar|gz|html|css|json|webmanifest)$/;
function servedList() {
  const files = git('ls-files')
    .split('\n')
    .filter((f) => f && SERVED_EXT.test(f) && !SERVED_SKIP.test(f));
  files.push('relay/worker.js');
  const sha = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  return [...new Set(files)]
    .filter((f) => fs.existsSync(f))
    .sort()
    .map((f) => `${sha(f)}  ${f}`);
}
const SERVED_HEAD =
  '# SEC-INVENTORY: SHA-256 of every served file (check: sha256sum -c SERVED.sha256). Rewrite: node tools/check-versions.mjs --write-served\n' +
  '# relay/worker.js is deployed to Cloudflare, not GitHub Pages: compare its line with the deployed script';
if (process.argv.includes('--write-served')) {
  const l = servedList();
  fs.writeFileSync('SERVED.sha256', SERVED_HEAD + '\n' + l.join('\n') + '\n');
  console.log(`SERVED.sha256: ${l.length} files`);
  process.exit(0);
}

// served file -> Map(version -> [where]) as seen in the tree at REV ('' = the working tree)
function scan(rev) {
  const files = (rev ? git('ls-tree', '-r', '--name-only', rev) : git('ls-files'))
    .split('\n')
    .filter((f) => f && CODE.test(f) && !SKIP.test(f));
  const refs = new Map();
  for (const f of files) {
    let text;
    try {
      text = rev ? git('show', `${rev}:${f}`) : fs.readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    text.split('\n').forEach((line, i) => {
      // a name put together from pieces: nobody who looks for the file finds its number (TIDY-2: mnt-${f}.js stayed behind)
      if (!rev && BUILT.test(line)) built.push(`${f}:${i + 1}`);
      for (const m of line.matchAll(REF)) {
        if (m[1].startsWith('/')) continue; // /assets/...: files of the Hub site, not of this repository
        // app/*.js are plain scripts: the browser reads the paths in them from the page, not from their folder
        const folder = f.startsWith('app/') ? '.' : path.posix.dirname(f);
        const target = path.posix.normalize(path.posix.join(folder, m[1]));
        if (!refs.has(target)) refs.set(target, new Map());
        const v = refs.get(target);
        if (!v.has(m[2])) v.set(m[2], []);
        v.get(m[2]).push(`${f}:${i + 1}`);
      }
    });
  }
  return refs;
}

// CHECK-VER-BASE (W5 22/12: without BASE a same-number collision with main passed): origin/main is the default base
const hasRef = (r) => {
  try {
    git('rev-parse', '--verify', '-q', r + '^{commit}');
    return true;
  } catch {
    return false;
  }
};
const BASE = process.env.BASE !== undefined ? process.env.BASE : hasRef('origin/main') ? 'origin/main' : '';
const bad = [];
const now = scan('');
for (const [t, vs] of now) {
  if (vs.size > 1)
    bad.push(
      `${t} is referenced with ${vs.size} versions: ` + [...vs].map(([v, w]) => `?v=${v} (${w.join(', ')})`).join('; '),
    );
}
for (const at of built) bad.push(`${at}: write the whole file name before ?v=, not a name put together from pieces`);
for (const line of fs.readFileSync('catalog/mirror.txt', 'utf8').split('\n')) {
  if (!line || line.startsWith('#')) continue;
  const [sha, , name] = line.split('\t');
  const file = `catalog/${name.split('?')[0]}`;
  const has = fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : 'no file';
  if (has !== sha)
    bad.push(`${file} is not the program of catalog/mirror.txt (has ${has.slice(0, 8)}, wanted ${sha.slice(0, 8)})`);
}
// 5. SEC-INVENTORY: the list and the tree agree, file by file
const listed = new Map(),
  actual = new Map();
const parseLine = (l) => {
  const m = /^([0-9a-f]{64})  (\S+)/.exec(l);
  if (m) return [m[2], m[1]];
};
for (const l of (fs.existsSync('SERVED.sha256') ? fs.readFileSync('SERVED.sha256', 'utf8') : '').split('\n')) {
  const e = parseLine(l);
  if (e) listed.set(...e);
}
for (const l of servedList()) actual.set(...parseLine(l));
const differ = [];
for (const [f, h] of actual)
  if (listed.get(f) !== h) differ.push(listed.has(f) ? `${f} (changed)` : `${f} (not listed)`);
for (const f of listed.keys()) if (!actual.has(f)) differ.push(`${f} (listed, no such served file)`);
const names = differ.slice(0, 20).join(', ') + (differ.length > 20 ? ', ...' : '');
if (differ.length)
  bad.push(
    `SERVED.sha256 is out of date for ${differ.length} file(s): ${names}; run: node tools/check-versions.mjs --write-served`,
  );
let changedN = 0;
if (BASE) {
  const base = git('merge-base', BASE, 'HEAD').trim();
  const changed = new Set(git('diff', '--name-only', base, 'HEAD').split('\n').filter(Boolean));
  for (const f of git('diff', '--name-only', 'HEAD').split('\n').filter(Boolean)) changed.add(f); // uncommitted too (local runs)
  const old = scan(base);
  const vset = (m, t) => [...(m.get(t) || new Map()).keys()].sort().join(',');
  if ([...changed].some((f) => f.startsWith('overlay/')) && !changed.has('overlay.tar'))
    bad.push('overlay/ changed but overlay.tar was not rebuilt (sh overlay/build.sh)');
  if ([...changed].some((f) => f.startsWith('app/')) && vset(old, 'app.js') === vset(now, 'app.js')) {
    bad.push(`app/ changed but app.js?v= did not (${vset(now, 'app.js')}): Settings > Update would not offer it`);
  }
  for (const t of now.keys()) {
    if (!changed.has(t)) continue;
    changedN++;
    if (old.has(t) && vset(old, t) === vset(now, t))
      bad.push(`${t} changed since ${BASE} but its ?v= did not (${vset(now, t)})`);
  }
}
console.log('=== SUMMARY ===');
const since = BASE ? `, ${changedN} of them changed since ${BASE}` : '';
console.log(
  `CLEANUP-VER: ${now.size} served files with ?v=${since}; SERVED.sha256: ${actual.size} files, ${differ.length} differ`,
);
for (const b of bad) console.log('FAIL ' + b);
console.log(`RESULT ${bad.length ? 'FAIL' : 'OK'} ${bad.length} problem${bad.length === 1 ? '' : 's'}`);
process.exit(bad.length ? 1 : 0);
