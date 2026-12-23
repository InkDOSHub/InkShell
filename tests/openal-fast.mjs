// OPENAL-FAST: the apk wrapper keeps the catalog's faster libopenal beside Alpine's while both are the same version.
// Node + BusyBox on the host, a fake Alpine apk that installs/changes/removes a library file, a one-entry catalog; no network.
//   node tests/openal-fast.mjs        (the real packages in the guest: tests/openal-fast-guest.mjs)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
const wrapper = path.resolve(import.meta.dirname, '..') + '/overlay/usr/local/bin/apk';
if (spawnSync('busybox', ['true']).status !== 0) { console.log('FAIL busybox is not installed on this host: nothing was tested'); process.exit(1); }
let ok = 0, fail = 0;
const check = (c, name, got) => { c ? ok++ : fail++; console.log((c ? 'OK   ' : 'FAIL ') + name + (c ? '' : '\n     got: ' + JSON.stringify(got))); };
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'oalfast-')), LIB = d + '/usr-lib', OURS = d + '/local-lib/libopenal.so.1';
fs.mkdirSync(LIB);
fs.writeFileSync(d + '/fast.so', 'FAST');
const sum = (t) => crypto.createHash('sha256').update(t).digest('hex');
const cat = (h) => fs.writeFileSync(d + '/cat', `openal-fast\t${d}/fast.so\t${h}\t4\tLGPL-2.0-or-later\t${OURS}\tfaster OpenAL\n`);
cat(sum('FAST'));
// Alpine's apk: add game = libopenal $VER, del game = none, upgrade = version $VER
fs.writeFileSync(d + '/fake', `#!/bin/sh
echo "$*" >> ${d}/log
case "$*" in
  "add "*game|upgrade|"fix"*) [ -z "$RC" ] || exit "$RC"; rm -f ${LIB}/*; echo ALPINE > ${LIB}/libopenal.so.\${VER:-1.25.2}; ln -s libopenal.so.\${VER:-1.25.2} ${LIB}/libopenal.so.1; exit "\${RCEND:-0}" ;;
  "del game") rm -f ${LIB}/* ;;
esac
exit 0
`, { mode: 0o755 });
const run = (extra, ...args) => {
  const r = spawnSync('busybox', ['sh', extra.WRAPPER || wrapper, ...args], { env: { PATH: process.env.PATH, INKSOC_APK: d + '/fake', INKSOC_CATS: d + '/cat', INKSOC_WASM_DB: d + '/db', INKSOC_LIBDIR: LIB, INKSOC_LIMIT_WAIT: '0', INKSOC_RETRY_WAIT: '0', INKSOC_APK_TRIES: '0', ...extra }, encoding: 'utf8', timeout: 30000 });
  return { rc: r.status, out: r.stdout + r.stderr };
};
const apk = (...a) => run({}, ...a), ours = () => fs.existsSync(OURS), alpine = () => { try { return fs.readFileSync(LIB + '/libopenal.so.1', 'utf8').trim(); } catch { return null; } };
let r;
r = apk('add', 'other'); check(r.rc === 0 && !ours(), 'a package without OpenAL installs nothing extra', r);
r = apk('add', 'openal-fast'); check(r.rc === 0 && !ours() && /openal-soft-libs/.test(r.out), 'add openal-fast without Alpine\'s OpenAL: says what is missing', r);
r = apk('add', '--all-wasm'); check(!ours(), '--all-wasm leaves it out', r);
r = apk('add', '-s', 'game'); check(!ours(), 'a simulated add installs nothing', r);
fs.rmSync(LIB, { recursive: true }); fs.mkdirSync(LIB);
r = apk('add', 'game'); check(r.rc === 0 && ours() && alpine() === 'ALPINE', 'a package with OpenAL 1.25.2 brings ours; Alpine\'s file is untouched', r);
check(/library build/.test(r.out), 'it is called a library, not a WebAssembly program', r.out);
r = apk('add', 'game'); check(r.rc === 0 && !/library build/.test(r.out) && ours(), 'a second add does not download it again', r);
r = apk('fix'); check(r.rc === 0 && ours() && alpine() === 'ALPINE', 'apk fix keeps both', r);
r = apk('upgrade'); check(r.rc === 0 && ours(), 'apk upgrade with the same version keeps ours', r);
r = apk('info', '-e', 'openal-fast'); check(r.rc === 0, 'info -e knows it', r);
r = apk('del', 'openal-fast'); check(r.rc === 0 && !ours() && alpine() === 'ALPINE', 'del openal-fast: Alpine\'s library is used again', r);
r = apk('add', 'game'); check(!ours(), 'after del it does not come back by itself', r);
r = apk('wasm-refresh'); check(!ours(), 'nor with the page\'s refresh', r);
r = apk('add', 'openal-fast'); check(r.rc === 0 && ours(), 'add openal-fast brings it back', r);
r = run({ VER: '1.26.0' }, 'upgrade'); check(r.rc === 0 && !ours() && alpine() === 'ALPINE', 'Alpine moves to another version: ours is removed', r);
r = run({ VER: '1.26.0' }, 'add', 'game'); check(!ours(), 'and not installed for another version', r);
r = apk('upgrade'); check(ours(), 'same version again: ours is back', r);
r = apk('del', 'game'); check(r.rc === 0 && !ours(), 'OpenAL removed: ours goes too', r);
r = run({ RC: '3' }, 'add', 'game'); check(r.rc === 3 && !ours(), 'a failed add keeps its exit code', r);
// a system that had Alpine's OpenAL before this item: the library is there, ours is not and was never refused
const before = () => { apk('add', 'game'); fs.rmSync(OURS, { force: true }); fs.rmSync(d + '/db/openal-fast', { force: true }); };
before(); r = run({ RC: '3' }, 'fix'); check(r.rc === 3 && !ours() && !/library build/.test(r.out), 'after a failed command (no network) no download is tried', r);
before(); r = apk('del', 'other'); check(r.rc === 0 && !ours() && !/library build/.test(r.out), 'nor after a del', r);
before(); r = run({ INKSOC_MIRROR_ONLY: '1' }, 'wasm-refresh'); check(r.rc === 0 && ours(), 'the page\'s refresh brings it to a system that already had OpenAL', r);
r = run({ VER: '1.26.0', RCEND: '1' }, 'upgrade'); check(r.rc === 1 && !ours() && alpine() === 'ALPINE', 'an upgrade that failed but moved OpenAL still removes ours', r);
apk('del', 'game');
// wget ends with 0 and an empty (then a short) file: the download is continued, not a checksum error
fs.mkdirSync(d + '/bin');
fs.writeFileSync(d + '/bin/wget', `#!/bin/sh
echo x >> ${d}/wn; n=$(wc -l < ${d}/wn); f=; while [ $# -gt 0 ]; do [ "$1" = -O ] && f=$2; shift; done
case $n in 1) ;; 2) printf FA > "$f" ;; *) printf ST >> "$f" ;; esac
exit 0
`, { mode: 0o755 });
fs.writeFileSync(d + '/cat', `openal-fast\thttps://example.invalid/fast.so\t${sum('FAST')}\t4\tLGPL-2.0-or-later\t${OURS}\tfaster OpenAL\n`);
// BusyBox runs its own wget whatever PATH says: a copy of the wrapper calls the fake one by its path
// Three places download: the first try and its continuation (used here), and the repair of a broken apk (APK-REPAIR, not used here)
const src = fs.readFileSync(wrapper, 'utf8');
const downloads = src.split('\n').filter((l) => !/^\s*#/.test(l) && /\bwget -/.test(l));
check(downloads.length === 3 && downloads.every((l) => l.includes('wget -q ')), 'all three downloads of the wrapper use the fake wget', { downloads });
fs.writeFileSync(d + '/apk2', src.replaceAll('wget -q', d + '/bin/wget -q'));
r = run({ WRAPPER: d + '/apk2' }, 'add', 'game'); check(r.rc === 0 && ours() && fs.readFileSync(OURS, 'utf8') === 'FAST', 'an empty, then a short download that wget calls a success is continued', r);
apk('del', 'game');
cat(sum('OTHER'));
r = apk('add', 'game'); check(r.rc === 0 && !ours() && alpine() === 'ALPINE' && /Alpine's OpenAL is used/.test(r.out), 'a bad download does not fail the user\'s add and leaves no file', r);
fs.rmSync(d, { recursive: true, force: true });
console.log(`\n=== SUMMARY ===\nOPENAL-FAST wrapper: OK ${ok} FAIL ${fail}`);
process.exit(fail ? 1 : 0);
