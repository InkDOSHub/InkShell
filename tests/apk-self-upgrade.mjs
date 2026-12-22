// Item APK-SELF-UPGRADE: apk upgrades itself as two packages (program, library). A download cut between them left a program that does not
// start with the old library, and no apk command worked any more. The wrapper (overlay/usr/local/bin/apk) puts the pair back and tries again.
// The fake apk here behaves like the real one: version 2 needs library 2. usage: node tests/apk-self-upgrade.mjs   (busybox on the host)
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'asu-')), at = (n) => path.join(T, n), W = path.resolve('overlay/usr/local/bin/apk');
const APK = at('apk'), LIB = at('lib'), read = (n) => fs.existsSync(at(n)) ? fs.readFileSync(at(n), 'utf8') : '';
// CUT = how many times the library download still fails; db = the apk-tools version the database has
const fake = (v) => `#!/bin/sh
V=${v}; T='${T}'
[ $V -le $(cat $T/lib) ] || { echo "Error relocating /sbin/apk: apk_db_cancel: symbol not found" >&2; exit 127; }
[ "$1" = --version ] && exit 0
echo "$*" >> $T/log
swap() { cp $T/apk2 $T/n && mv $T/n $T/apk; echo 2 > $T/db; }
n=$(cat $T/cut)
case "$1" in
  upgrade) [ "$(cat $T/db)" = 2 ] || swap
    if [ $n -gt 0 ]; then echo $((n - 1)) > $T/cut; echo "$(cat $T/msg)" >&2; $T/apk --version || exit 127; exit 1; fi
    echo 2 > $T/lib ;;
  fix) case "$*" in *apk-tools*) [ -e $T/nofix ] && { echo "ERROR: network error" >&2; exit 1; }; swap ;; esac ;;
  add) [ $n -gt 0 ] && { echo "ERROR: no such package" >&2; exit 1; } ;;
esac
exit 0
`;
fs.writeFileSync(at('apk2'), fake(2), { mode: 0o755 });
const start = (cut, msg = 'ERROR: libapk-2: TLS: unspecified error') => { for (const f of ['log', 'nofix', 'keep.fix']) fs.rmSync(at(f), { force: true }); fs.rmSync(at('keep'), { recursive: true, force: true });
  fs.writeFileSync(APK, fake(1), { mode: 0o755 }); fs.writeFileSync(LIB, '1\n'); fs.writeFileSync(at('db'), '1\n'); fs.writeFileSync(at('cut'), `${cut}\n`); fs.writeFileSync(at('msg'), msg + '\n'); };
const run = (args, env = {}) => { const r = spawnSync('busybox', ['sh', W, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, INKSOC_APK: APK, INKSOC_APK_LIB: LIB, INKSOC_APK_KEEP: at('keep'), INKSOC_CATS: at('none'), INKSOC_WASM_DB: at('db-wasm'), INKSOC_MIRLIST: at('none'), INKSOC_RETRY_WAIT: '0', INKSOC_LIMIT_WAIT: '0', ...env } }); return { rc: r.status, out: r.stdout + r.stderr }; };
const ver = () => (/^V=(\d)/m.exec(read('apk')) || [])[1] + '/' + read('lib').trim(), starts = () => spawnSync(APK, ['--version']).status === 0;
let good = 0, bad = 0; const ok = (n, v, i = '') => { v ? good++ : bad++; console.log(`${v ? 'OK  ' : 'FAIL'} ${n}${v ? '' : ': ' + String(i).slice(-600)}`); };
let r;
start(0); r = run(['upgrade']); ok('no cut: upgraded, nothing said, no extra fix', r.rc === 0 && ver() === '2/2' && !/its own upgrade/.test(r.out) && !/fix/.test(read('log')), r.out);
start(1); r = run(['upgrade']); ok('library cut once (the TLS error seen in CI): the retry finishes it, both new', r.rc === 0 && ver() === '2/2' && /version before is back/.test(r.out), ver() + r.out);
ok('the program came again with "fix apk-tools"', /^fix apk-tools$/m.test(read('log')), read('log'));
start(1, 'a message nobody knows'); r = run(['upgrade']); ok('the same with an unknown message: apk not starting is enough', r.rc === 0 && ver() === '2/2', ver() + r.out);
start(9); r = run(['upgrade'], { INKSOC_APK_TRIES: '2' }); ok('never gets through: fails, but apk still starts', r.rc !== 0 && starts() && ver() === '1/1', ver() + r.out);
fs.writeFileSync(at('cut'), '0\n'); r = run(['upgrade']); ok('the next upgrade finishes it, the program too', r.rc === 0 && ver() === '2/2', ver() + r.out);
start(1); fs.writeFileSync(at('nofix'), ''); r = run(['upgrade']); ok('the program cannot be fetched again: apk works with the one put back', r.rc === 0 && starts() && ver() === '1/2', ver() + r.out);
fs.rmSync(at('nofix')); r = run(['upgrade']); ok('and the next upgrade gets it', r.rc === 0 && ver() === '2/2', ver() + r.out);
start(0); run(['upgrade']); start(0); run(['add', 'x']); fs.copyFileSync(at('apk2'), APK); r = run(['add', 'x']); ok('killed between the two packages: the next command repairs it', r.rc === 0 && starts(), ver() + r.out);
start(1); r = run(['add', 'nope']); ok('another failure is not retried', r.rc === 1 && (read('log').match(/^add/gm) || []).length === 1 && ver() === '1/1', read('log') + r.out);
start(0); r = run(['upgrade', '--simulate']); ok('a simulation keeps nothing', !fs.existsSync(at('keep')), r.out);
fs.rmSync(T, { recursive: true, force: true });
console.log(`=== SUMMARY ===\nAPK-SELF-UPGRADE: OK ${good} FAIL ${bad}`); process.exit(bad ? 1 : 0);
