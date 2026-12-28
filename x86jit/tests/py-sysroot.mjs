// X86-NUDGE-PY: makes the x86-64 Alpine sysroot x86run-py-nudge.mjs copies into the guest: x86setup's packages (musl,
// libgcc, libstdc++, gcompat) plus python3, with every dependency, from Alpine's main/x86_64 index (packages fetched
// at test time into a temporary folder, never into the repository). Writes OUT (a .tgz of the sysroot) and prints the
// package list. Ends with === SUMMARY ===.
// usage: node x86jit/tests/py-sysroot.mjs OUT.tgz [ALPINE=v3.24]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const OUT = path.resolve(process.argv[2] || 'pyroot.tgz'),
  REL = process.env.ALPINE || 'v3.24',
  URL = `https://dl-cdn.alpinelinux.org/alpine/${REL}/main/x86_64`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pyroot-')),
  rootDir = path.join(tmp, 'root');
fs.mkdirSync(rootDir);
const get = (f) => execFileSync('curl', ['-sfL', '--retry', '3', '-o', path.join(tmp, f), `${URL}/${f}`]);
get('APKINDEX.tar.gz');
execFileSync('tar', ['-xzf', 'APKINDEX.tar.gz', 'APKINDEX'], { cwd: tmp });
const idx = fs
  .readFileSync(path.join(tmp, 'APKINDEX'), 'utf8')
  .split('\n\n')
  .map((b) =>
    Object.fromEntries(
      b
        .split('\n')
        .filter(Boolean)
        .map((l) => [l[0], l.slice(2)]),
    ),
  );
const byName = new Map(),
  prov = new Map();
for (const p of idx) {
  if (!p.P) continue;
  byName.set(p.P, p);
  for (const x of (p.p || '').split(' ').filter(Boolean)) prov.set(x.replace(/=.*/, ''), p);
}
const got = new Map(),
  missing = [];
const add = (d) => {
  d = d.replace(/[<>=~].*/, '');
  if (d.startsWith('!')) return;
  const p = byName.get(d) || prov.get(d);
  if (!p) return void missing.push(d);
  if (got.has(p.P)) return;
  got.set(p.P, p);
  for (const x of (p.D || '').split(' ').filter(Boolean)) add(x);
};
for (const d of ['musl', 'libgcc', 'libstdc++', 'gcompat', 'python3']) add(d);
for (const p of got.values()) {
  const f = `${p.P}-${p.V}.apk`;
  get(f);
  // an .apk is gzip streams (signature, control, data) in a row: tar reads them all with --ignore-zeros
  execFileSync(
    'tar',
    [
      '-xzf',
      path.join(tmp, f),
      '-C',
      rootDir,
      '--ignore-zeros',
      '--exclude=.PKGINFO',
      '--exclude=.SIGN*',
      '--exclude=.pre-*',
      '--exclude=.post-*',
      '--exclude=.trigger',
    ],
    { stdio: ['ignore', 'ignore', 'ignore'] },
  );
}
execFileSync('tar', ['-czf', OUT, '-C', rootDir, '.']);
const ok = fs.existsSync(path.join(rootDir, 'usr/bin/python3')) && !missing.length;
fs.rmSync(tmp, { recursive: true, force: true });
console.log(
  `\n=== SUMMARY ===\nAlpine ${REL} x86_64 sysroot for python3 under x86run -> ${OUT} (${(fs.statSync(OUT).size / 1e6).toFixed(1)} MB)`,
);
console.log('| package | version | license |\n|---|---|---|');
for (const p of got.values()) console.log(`| ${p.P} | ${p.V} | ${p.L} |`);
if (missing.length) console.log('missing:', missing.join(' '));
console.log(ok ? 'OK' : 'FAIL');
process.exit(ok ? 0 : 1);
