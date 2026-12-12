// Item CAT-UPGRADE (owner 10/12): a catalog update must not break installed programs.
// (1) inkwasi.js fromMirror: a stub whose sha256 left the mirror runs the catalog's newer build (one dim line, stub refreshed in the
//     background), or falls back to the release download, or says clearly that it is offline; never hangs.
// (2) apk wrapper: "apk add NAME" and "apk upgrade" move an installed WebAssembly program to the catalog's new sha256.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { stubOf, fromMirror } from '../inkwasi.js';

const root = process.cwd();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const res = [];
const check = (ok, name, extra) => { res.push([ok, name]); console.log((ok ? 'OK   ' : 'FAIL ') + name + (ok ? '' : '\n' + String(extra || '').slice(-800))); };
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

// ---- (1) inkwasi.js
const sect = (name, text) => { // wasm custom section
  const body = Buffer.concat([Buffer.from([name.length]), Buffer.from(name), Buffer.from(text)]);
  return Buffer.concat([Buffer.from([0]), Buffer.from([body.length]), body]);
};
const wasm = (tag) => Buffer.concat([Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]), sect('tag', tag)]);
const OLD = wasm('old-build'), NEW = wasm('new-build');
const stubBytes = Buffer.concat([Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]), sect('inksoc.mirror', `${sha(OLD)} ${OLD.length} prog`)]);
const stub = stubOf(new Uint8Array(stubBytes));
check(stub && stub.sha === sha(OLD) && stub.name === 'prog', 'stubOf reads the stub', JSON.stringify(stub));
const mk = (opts) => ({ mods: new Map(), mirrorGets: new Map(), stats: { mirror: 0 }, opts });
const remember = (srv) => (k, e) => srv.mods.set(k, e);
const mirror = new Map([[sha(NEW), NEW]]); // the mirror has only the new build

{ // old build still in the mirror: runs it, no note
  const m = new Map([[sha(OLD), OLD]]);
  const srv = mk({ fetchModule: async (s) => m.get(s) || null });
  const e = await fromMirror(srv, stub, remember(srv));
  check(e && e.module && !e.note, 'build still in the mirror: runs, no update line');
}
{ // CAT-NEWER: the old build is still in the mirror, but the catalog names a newer one (iPhone 11/12, sqlite after #520)
  const calls = [], both = new Map([[sha(OLD), OLD], [sha(NEW), NEW]]);
  const srv = mk({ fetchModule: async (s) => both.get(s) || null, catalogNow: (n) => n === 'prog' ? sha(NEW) : null, refreshStub: async (n, mo) => { calls.push([n, mo]); return { ok: true }; } });
  const e = await fromMirror(srv, stub, remember(srv));
  check(e && e.module && e.note === 'prog: updated to the new catalog version' && JSON.stringify(calls) === '[["prog",true]]' && srv.mods.has('sha:' + sha(NEW)) && srv.mods.get('sha:' + sha(OLD)) === srv.mods.get('sha:' + sha(NEW)),
    'old build still in the mirror, newer in the catalog: runs the catalog build, stub refresh asked once', JSON.stringify([e && e.note, calls]));
  const srv2 = mk({ fetchModule: async (s) => both.get(s) || null, catalogNow: () => null });
  const e2 = await fromMirror(srv2, stub, remember(srv2));
  check(e2 && e2.module && !e2.note, 'catalog not read yet: the stub build runs as before');
}
{ // old build gone, the catalog names the new one, the mirror has it
  const calls = [];
  const srv = mk({ fetchModule: async (s) => mirror.get(s) || null, catalogSha: async () => sha(NEW), refreshStub: async (n, mo) => { calls.push([n, mo]); return { ok: true }; } });
  const e = await fromMirror(srv, stub, remember(srv));
  check(e && e.module && e.note === 'prog: updated to the new catalog version' && JSON.stringify(calls) === '[["prog",true]]' && srv.mods.has('sha:' + sha(NEW)),
    'old sha not in the mirror: runs the catalog build, update line, stub refresh asked once (mirror only)', JSON.stringify([e && e.note, calls]));
}
{ // old build gone, no newer one in the mirror: the real file from the release URL (--no-mirror path), next run works
  const calls = [];
  const srv = mk({ fetchModule: async () => null, catalogSha: async () => sha(Buffer.from('not in mirror')), refreshStub: async (n, mo) => { calls.push([n, mo]); return { ok: true }; } });
  const err = await fromMirror(srv, stub, remember(srv)).then(() => null, (x) => x);
  check(err && /release page in the background, run the command again/.test(err.message) && JSON.stringify(calls) === '[["prog",false]]', 'no newer build in the mirror: falls back to the release download automatically', err && err.message);
}
{ // CATUP-LOOP: a slow or failing download never holds the command (it ran up to 4 min on the iPhone)
  const srv = mk({ fetchModule: async () => null, catalogSha: async () => null, refreshStub: () => new Promise(() => {}) });
  const t = Date.now();
  const err = await fromMirror(srv, stub, remember(srv)).then(() => null, (x) => x);
  check(err && /apk add --no-mirror prog/.test(err.message) && Date.now() - t < 2000, 'download in the background: clear message at once, no hang', err && err.message);
}
{ // no helpers at all (old host): the old message
  const srv = mk({ fetchModule: async () => null });
  const err = await fromMirror(srv, stub, remember(srv)).then(() => null, (x) => x);
  check(err && /does not have it now/.test(err.message), 'without page helpers: the old message stays');
}

// ---- (2) apk wrapper
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'catup-'));
fs.mkdirSync(d + '/bin');
fs.writeFileSync(d + '/fake', '#!/bin/sh\necho "FAKEAPK $*" >> ' + d + '/log\necho done\nexit 0\n', { mode: 0o755 });
const catalog = (tag) => { // one program "prog" in two versions
  fs.writeFileSync(d + '/v-' + tag, 'PROGRAM-' + tag);
  fs.writeFileSync(d + '/cat', `# test\nprog\t${d}/v-${tag}\t${sha('PROGRAM-' + tag)}\t${('PROGRAM-' + tag).length}\tMIT\t${d}/bin/prog\ttest program\n`);
};
const apk = (args, env = {}) => {
  const r = spawnSync('sh', [root + '/overlay/usr/local/bin/apk', ...args], { env: { PATH: process.env.PATH, INKSOC_APK: d + '/fake', INKSOC_CATS: d + '/cat', INKSOC_WASM_DB: d + '/db', ...env }, encoding: 'utf8', timeout: 60000 });
  return { rc: r.status, out: strip((r.stdout || '') + (r.stderr || '')) };
};
catalog('1');
let r = apk(['add', 'prog']);
check(r.rc === 0 && fs.readFileSync(d + '/bin/prog', 'utf8') === 'PROGRAM-1', 'apk add installs the first build', r.out);
r = apk(['add', 'prog']);
check(/already installed/.test(r.out), 'apk add again, same build: already installed', r.out);
catalog('2');
r = apk(['add', 'prog']);
check(r.rc === 0 && !/already installed/.test(r.out) && fs.readFileSync(d + '/bin/prog', 'utf8') === 'PROGRAM-2', 'apk add with a changed catalog sha upgrades it (no "already installed")', r.out);
catalog('3');
r = apk(['upgrade']);
check(r.rc === 0 && /upgrading/.test(r.out) && fs.readFileSync(d + '/bin/prog', 'utf8') === 'PROGRAM-3' && /FAKEAPK upgrade/.test(fs.readFileSync(d + '/log', 'utf8')), 'apk upgrade moves installed WebAssembly programs to the catalog build and still runs the real apk upgrade', r.out);
r = apk(['upgrade']);
check(r.rc === 0 && !/upgrading/.test(r.out), 'apk upgrade again: nothing to do', r.out);
catalog('4');
r = apk(['add', 'prog'], { INKSOC_MIRROR_ONLY: '1' });
check(r.rc === 1 && /not in this page's mirror/.test(r.out) && fs.readFileSync(d + '/bin/prog', 'utf8') === 'PROGRAM-3', 'background refresh (mirror only) never downloads a file', r.out);

// CAT-NEWER2: a real file (not a stub) of an old build moves to the mirror's new build with "apk wasm-refresh", mirror only
catalog('5'); const log0 = fs.readFileSync(d + '/log', 'utf8').length; fs.writeFileSync(d + '/mir', `${sha('PROGRAM-5')}\t${'PROGRAM-5'.length}\tprog.wasm\n`);
r = apk(['wasm-refresh'], { INKSOC_MIRROR_ONLY: '1', INKSOC_MIRLIST: d + '/mir' });
const b5 = fs.readFileSync(d + '/bin/prog');
check(r.rc === 0 && b5.subarray(0, 4).toString('latin1') === '\0asm' && b5.includes(Buffer.from(sha('PROGRAM-5'))) && fs.readFileSync(d + '/db/prog', 'utf8').startsWith(sha('PROGRAM-5')) && fs.readFileSync(d + '/log', 'utf8').length === log0,
  'apk wasm-refresh: real file of an old build -> stub of the mirror\'s new build, no Alpine apk run', r.out);
r = apk(['wasm-refresh'], { INKSOC_MIRROR_ONLY: '1', INKSOC_MIRLIST: d + '/mir' });
check(r.rc === 0 && !/upgrading/.test(r.out), 'apk wasm-refresh again: nothing to do', r.out);
// STALE-REFRESH: a new build the mirror lacks: a big one is only named in INKSOC_STALE (program kept), a small one is downloaded
catalog('6'); const stale = d + '/stale';
r = apk(['wasm-refresh'], { INKSOC_MIRROR_ONLY: '1', INKSOC_MIRLIST: d + '/mir', INKSOC_STALE: stale, INKSOC_REFRESH_MAX: '4' });
check(r.rc === 0 && fs.readFileSync(stale, 'utf8') === 'prog\n' && fs.readFileSync(d + '/db/prog', 'utf8').startsWith(sha('PROGRAM-5')), 'apk wasm-refresh, big new build not in the mirror: no download, named as stale, program kept', r.out);
r = apk(['wasm-refresh'], { INKSOC_MIRROR_ONLY: '1', INKSOC_MIRLIST: d + '/mir', INKSOC_STALE: stale });
check(r.rc === 0 && fs.readFileSync(d + '/bin/prog', 'utf8') === 'PROGRAM-6' && fs.readFileSync(d + '/db/prog', 'utf8').startsWith(sha('PROGRAM-6')) && fs.readFileSync(stale, 'utf8') === '' && fs.readFileSync(d + '/log', 'utf8').length === log0,
  'apk wasm-refresh, small new build not in the mirror: downloaded (real file), no Alpine apk run', r.out);
r = apk(['wasm-refresh'], { INKSOC_MIRROR_ONLY: '1', INKSOC_MIRLIST: d + '/mir', INKSOC_STALE: '/nonexistent-dir/stale' });
check(r.rc === 0 && !/upgrading|downloading/.test(r.out), 'apk wasm-refresh again (stale file not writable): nothing to do, no error', r.out);
const failed = res.filter((x) => !x[0]).map((x) => 'FAIL ' + x[1]);
const summary = ['=== SUMMARY ===', ...failed, `${res.length - failed.length}/${res.length} checks passed (${failed.length ? 'FAIL above' : 'all OK'}) [CI-Node]`].join('\n');
console.log(summary);
fs.writeFileSync('cat-upgrade-summary.txt', summary + '\n');
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + summary + '\n```\n');
process.exit(failed.length ? 1 : 0);
