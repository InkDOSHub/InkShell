// Item APK-SELF-UPGRADE: apk upgrades itself as two packages (program, library). A download cut between them left a program that does not
// start with the old library, and no apk command worked any more. The wrapper (overlay/usr/local/bin/apk) puts the pair back and tries again.
// The fake apk here behaves like the real one: version 2 needs library 2. usage: node tests/apk-self-upgrade.mjs   (busybox on the host)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'asu-')),
  at = (n) => path.join(T, n),
  W = path.resolve('overlay/usr/local/bin/apk');
const APK = at('apk'),
  LIB = at('lib'),
  read = (n) => (fs.existsSync(at(n)) ? fs.readFileSync(at(n), 'utf8') : '');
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
const start = (cut, msg = 'ERROR: libapk-2: TLS: unspecified error') => {
  for (const f of ['log', 'nofix', 'keep.fix']) fs.rmSync(at(f), { force: true });
  fs.rmSync(at('keep'), { recursive: true, force: true });
  fs.writeFileSync(APK, fake(1), { mode: 0o755 });
  fs.writeFileSync(LIB, '1\n');
  fs.writeFileSync(at('db'), '1\n');
  fs.writeFileSync(at('cut'), `${cut}\n`);
  fs.writeFileSync(at('msg'), msg + '\n');
};
const run = (args, env = {}) => {
  const r = spawnSync('busybox', ['sh', W, ...args], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      INKSOC_APK_IDX: at('idx'),
      INKSOC_APK_REPOS: at('repos'),
      INKSOC_APK_ARCH: at('arch'),
      INKSOC_APK: APK,
      INKSOC_APK_LIB: LIB,
      INKSOC_APK_KEEP: at('keep'),
      INKSOC_CATS: at('none'),
      INKSOC_WASM_DB: at('db-wasm'),
      INKSOC_MIRLIST: at('none'),
      INKSOC_RETRY_WAIT: '0',
      INKSOC_LIMIT_WAIT: '0',
      ...env,
    },
  });
  return { rc: r.status, out: r.stdout + r.stderr };
};
const ver = () => (/^V=(\d)/m.exec(read('apk')) || [])[1] + '/' + read('lib').trim(),
  starts = () => spawnSync(APK, ['--version']).status === 0;
let good = 0,
  bad = 0;
const ok = (n, v, i = '') => {
  v ? good++ : bad++;
  console.log(`${v ? 'OK  ' : 'FAIL'} ${n}${v ? '' : ': ' + String(i).slice(-600)}`);
};
let r;
start(0);
r = run(['upgrade']);
ok(
  'no cut: upgraded, nothing said, no extra fix',
  r.rc === 0 && ver() === '2/2' && !/its own upgrade/.test(r.out) && !/fix/.test(read('log')),
  r.out,
);
start(1);
r = run(['upgrade']);
ok(
  'library cut once (the TLS error seen in CI): the retry finishes it, both new',
  r.rc === 0 && ver() === '2/2' && /version before is back/.test(r.out),
  ver() + r.out,
);
ok('the program came again with "fix apk-tools"', /^fix apk-tools$/m.test(read('log')), read('log'));
start(1, 'a message nobody knows');
r = run(['upgrade']);
ok('the same with an unknown message: apk not starting is enough', r.rc === 0 && ver() === '2/2', ver() + r.out);
start(9);
r = run(['upgrade'], { INKSOC_APK_TRIES: '2' });
ok('never gets through: fails, but apk still starts', r.rc !== 0 && starts() && ver() === '1/1', ver() + r.out);
fs.writeFileSync(at('cut'), '0\n');
r = run(['upgrade']);
ok('the next upgrade finishes it, the program too', r.rc === 0 && ver() === '2/2', ver() + r.out);
start(1);
fs.writeFileSync(at('nofix'), '');
r = run(['upgrade']);
ok(
  'the program cannot be fetched again: apk works with the one put back',
  r.rc === 0 && starts() && ver() === '1/2',
  ver() + r.out,
);
fs.rmSync(at('nofix'));
r = run(['upgrade']);
ok('and the next upgrade gets it', r.rc === 0 && ver() === '2/2', ver() + r.out);
start(0);
run(['upgrade']);
start(0);
run(['add', 'x']);
fs.copyFileSync(at('apk2'), APK);
r = run(['add', 'x']);
ok('killed between the two packages: the next command repairs it', r.rc === 0 && starts(), ver() + r.out);
for (const a of [['update'], ['del', 'x'], ['info'], ['search', 'x']]) {
  start(0);
  run(['add', 'x']);
  fs.copyFileSync(at('apk2'), APK);
  r = run(a);
  ok(
    `killed between the two packages, then apk ${a[0]}: repaired, the command runs`,
    r.rc === 0 && starts() && new RegExp(`^${a.join(' ')}`, 'm').test(read('log')),
    ver() + r.out + read('log'),
  );
}
start(1);
r = run(['add', 'nope']);
ok(
  'another failure is not retried',
  r.rc === 1 && (read('log').match(/^add/gm) || []).length === 1 && ver() === '1/1',
  read('log') + r.out,
);
start(0);
r = run(['upgrade', '--simulate']);
ok('a simulation keeps nothing', !fs.existsSync(at('keep')), r.out);
// already broken, no copy: the library comes from the package, checked against the index in the cache
const sum = (h, b, e) => createHash(h).update(b).digest(e),
  tar = (n, b) => {
    fs.mkdirSync(path.dirname(at('t/' + n)), { recursive: true });
    fs.writeFileSync(at('t/' + n), b);
    const r = spawnSync('tar', ['cf', '-', '-C', at('t'), n]).stdout;
    return gzipSync(r);
  };
const LIBN = 'usr/lib/libapk.so.3.0.0',
  data = tar(LIBN, '2\n'),
  ctl = tar('.PKGINFO', `pkgname = libapk\ndatahash = ${sum('sha256', data, 'hex')}\n`),
  sig = tar('.SIGN.RSA.x', 'sig'),
  pkg = Buffer.concat([sig, ctl, data]);
fs.mkdirSync(at('idx'));
fs.writeFileSync(at('arch'), 'aarch64\n');
const index = (c) =>
  fs.writeFileSync(
    at('idx/APKINDEX.0.tar.gz'),
    tar('APKINDEX', `C:Q1AAAA\nP:musl\nV:9\n\nC:Q1${c}\nP:libapk\nV:2-r0\nA:aarch64\n\n`),
  );
// the repository: a server of its own process (the wrapper runs synchronously here); /a has the package, /b answers 404, or a bad package when ${T}/pkgb exists
const srv = spawn(
  process.execPath,
  [
    '-e',
    `const fs=require('fs');require('http').createServer((q,r)=>{fs.appendFileSync('${T}/urls',q.url+'\\n');if(q.url==='/a/aarch64/libapk-2-r0.apk')r.end(fs.readFileSync('${T}/pkg'));else if(q.url[1]==='b'&&fs.existsSync('${T}/pkgb'))r.end(fs.readFileSync('${T}/pkgb'));else{r.statusCode=404;r.end()}}).listen(0,'127.0.0.1',function(){console.log(this.address().port)})`,
  ],
  { stdio: ['ignore', 'pipe', 'inherit'] },
);
const port = await new Promise((r) => srv.stdout.once('data', (d) => r(String(d).trim())));
fs.writeFileSync(
  at('repos'),
  `#http://127.0.0.1:${port}/off\n/local\n@edge http://127.0.0.1:${port}/b\nhttp://127.0.0.1:${port}/a\n`,
);
const broken = (p, c) => {
    start(0);
    fs.copyFileSync(at('apk2'), APK);
    fs.writeFileSync(at('pkg'), p);
    fs.rmSync(at('urls'), { force: true });
    index(c);
  },
  C = sum('sha1', ctl, 'base64');
broken(pkg, C);
r = run(['upgrade']);
ok(
  'already broken: the library is fetched and checked, the upgrade goes on',
  r.rc === 0 && ver() === '2/2' && /apk works again/.test(r.out),
  ver() + r.out + read('urls'),
);
ok(
  'only the repositories of the system are asked, no commented or local one',
  read('urls') === '/b/aarch64/libapk-2-r0.apk\n/a/aarch64/libapk-2-r0.apk\n',
  read('urls'),
);
const flip = (b, i) => {
  const x = Buffer.from(b);
  x[i] ^= 1;
  return x;
};
for (const [n, p, c] of [
  ['data changed', flip(pkg, pkg.length - 12), C],
  ['control part changed', flip(pkg, sig.length + 20), C],
  ['package cut', pkg.subarray(0, pkg.length - 9), C],
  ['another package than the index has', pkg, sum('sha1', data, 'base64')],
  ['not a package', Buffer.from('<html>'), C],
]) {
  broken(p, c);
  r = run(['upgrade'], { INKSOC_APK_TRIES: '0' });
  ok(
    `refused, nothing replaced: ${n}`,
    r.rc !== 0 && ver() === '2/1' && /did not work/.test(r.out) && !fs.existsSync(at('keep.net')),
    ver() + r.out,
  );
}
// a bad copy in the first repository (/b) must not stop the good one in the second (/a)
broken(pkg, C);
fs.writeFileSync(at('pkgb'), flip(pkg, pkg.length - 12));
r = run(['upgrade']);
ok(
  'a bad package in the first repository: the next one is tried',
  r.rc === 0 && ver() === '2/2' && /apk works again/.test(r.out),
  ver() + r.out + read('urls'),
);
srv.kill();
fs.rmSync(T, { recursive: true, force: true });
console.log(`=== SUMMARY ===\nAPK-SELF-UPGRADE: OK ${good} FAIL ${bad}`);
process.exit(bad ? 1 : 0);
