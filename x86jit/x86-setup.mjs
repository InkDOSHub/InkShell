// X86-ROOT-SETUP: `x86setup` sets up the x86-64 sysroot x86run uses for dynamic x86-64 programs, in place of the long apk
// line. Boots InkShell (unkernel) in the browser and measures today's manual steps (time, MB), then: x86setup -> hello-dyn
// (musl PIE) and the official 7-Zip `7zz` (glibc-built, through gcompat) run from the default sysroot with no X86_ROOT,
// static 7zzs still runs, a second x86setup is a no-op (nothing written), and offline it fails clearly and keeps nothing.
// Ends with === SUMMARY ===.   usage: X86_7Z_DIR=/dir/with/7zz+7zzs BROWSER=webkit|chromium node x86jit/x86-setup.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/',
  TSK = '1x00000000000000000000BB';
const root = process.cwd(),
  PORT = 8199;
const T = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
};
// cross-origin isolated (SharedArrayBuffer), as the page's service worker makes it on a real visit
const srv = http
  .createServer((q, r) => {
    const p = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      r.writeHead(404);
      r.end();
      return;
    }
    r.writeHead(200, {
      'content-type': T[path.extname(p)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
    });
    fs.createReadStream(p).pipe(r);
  })
  .listen(PORT);
const b = await engine.launch();
const p = await b.newPage();
p.on('pageerror', (e) => console.log('[page error]', String(e).slice(0, 160)));
p.on('console', (m) => {
  const s = m.text();
  if (/x86|inkwasi|Worker/i.test(s)) console.log('[console]', s.slice(0, 200));
});
await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&wisp=${encodeURIComponent(RELAY)}&tsk=${TSK}`);
await p
  .evaluate(() => {
    if (!window.w) document.getElementById('start')?.click();
  })
  .catch(() => {});
const text = () =>
  p.evaluate(() => {
    const bb = term.buffer.active;
    let s = '';
    for (let i = 0; i < bb.length; i++) {
      const l = bb.getLine(i);
      if (l) s += (l.isWrapped ? '' : '\n') + l.translateToString(true);
    }
    return s;
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let t0 = Date.now();
while (Date.now() - t0 < 300000) {
  if (/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m.test(await text())) break;
  await sleep(1000);
}
await sleep(5000);
let k = 0;
const sh = async (cmd, ms = 600000) => {
  const id = 'm' + ++k;
  await p.evaluate(() => term.clear());
  // biome-ignore lint/correctness/noUndeclaredVariables: send is the page terminal's input function (app/terminal.js)
  await p.evaluate((c) => send(c), `${cmd}; echo ${id}""-END\r`);
  const e = Date.now();
  while (Date.now() - e < ms) {
    const s = await text();
    if (s.includes(id + '-END')) return s;
    await sleep(10);
  }
  return null;
};
const rows = [],
  fails = [];
const check = (name, s, re, extra = '') => {
  const ok = !!(s && re.test(s));
  rows.push(`| ${name} | ${ok ? 'yes' : 'NO'} | ${extra} |`);
  if (!ok) fails.push(`${name}: ${(s || 'hang').slice(-200).replace(/\n/g, ' / ')}`);
  return ok;
};
const t = (s) =>
  (s || 'hang')
    .replace(/[\s~⇒]+$/, '')
    .slice(-300)
    .replace(/\n/g, ' / ');
// wall time of a command in s (the page's poll loop around it)
const timed = async (cmd, ms) => {
  const t0 = Date.now(),
    s = await sh(cmd, ms);
  return [s, ((Date.now() - t0) / 1000).toFixed(1)];
};
const ZD = process.env.X86_7Z_DIR || '';
const put = [
  ['/tmp/hello-dyn', 'x86jit/tests/bin/hello-dyn'],
  ['/tmp/sys-glibc', 'x86jit/tests/bin/sys-glibc'],
  ['/tmp/threads-glibc', 'x86jit/tests/bin/threads-glibc'],
];
for (const z of ['7zz', '7zzs']) if (ZD && fs.existsSync(`${ZD}/${z}`)) put.push([`/tmp/${z}`, `${ZD}/${z}`]);
for (const [name, f] of put)
  await p.evaluate(
    ([name, b64]) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      // biome-ignore lint/correctness/noUndeclaredVariables: w is the page's unkernel worker
      w.postMessage({ type: 'put', name, file: new File([bytes], 'x') });
    },
    [name, fs.readFileSync(f).toString('base64')],
  );
const total = put.reduce((n, [, f]) => n + fs.statSync(f).size, 0);
await sh(
  `while [ "$(cat ${put.map((x) => x[0]).join(' ')} 2>/dev/null | wc -c)" != ${total} ]; do sleep 1; done; chmod +x ${put.map((x) => x[0]).join(' ')}`,
  300000,
);
const probe = await sh(
  'echo U=$(id -u); apk --version; cat /etc/apk/repositories; echo K64=$(ls /usr/share/apk/keys/x86_64 2>/dev/null | wc -l) K=$(ls /etc/apk/keys | wc -l)',
  60000,
);
console.log('guest:', t(probe));
const S = /U=0\b/.test(probe || '') ? '' : 'sudo ';
check('x86setup installed', await sh('echo X=$(command -v x86setup)', 30000), /X=\/\S+x86setup/);
// today: the line x86run's message gives, then the steps that really work by hand (time, MB), into roots removed after
const [today] = await timed(
  `(${S}apk --arch x86_64 --root /tmp/today add musl 2>&1; echo C=$?) | tail -4; ${S}rm -rf /tmp/today`,
  300000,
);
const manualCmd =
  `${S}mkdir -p /tmp/manual/etc/apk/keys && ${S}cp /etc/apk/repositories /tmp/manual/etc/apk/ && ` +
  `${S}cp /usr/share/apk/keys/x86_64/*.pub /etc/apk/keys/*.pub /tmp/manual/etc/apk/keys/ && ` +
  `${S}/sbin/apk --root /tmp/manual --arch x86_64 --initdb --no-scripts add musl libgcc libstdc++ gcompat 2>&1 | tail -2; ` +
  'echo MB=$(du -sm /tmp/manual | cut -f1)';
const [manual, manualS] = await timed(manualCmd, 600000);
const manualMb = (manual || '').match(/MB=(\d+)/)?.[1];
await sh(`${S}rm -rf /tmp/manual`, 120000);
// x86setup itself
const [setup, setupS] = await timed('x86setup; echo C=$?; echo MB=$(du -sm /usr/x86_64-alpine | cut -f1)', 600000);
check('x86setup: 3/3 done, exit 0', setup, /x86setup: 3\/3 done[\s\S]*\nC=0/, `${setupS} s`);
const setupMb = (setup || '').match(/MB=(\d+)/)?.[1];
// package, license and installed size, from apk's own list in the sysroot (MB per package, for the disk rule)
const db = await sh(
  `awk -F: '/^P:/{p=$2} /^L:/{l=$2} /^I:/{i=$2} /^$/{if(p)printf "PKG %s|%s|%.2f\\n",p,l,i/1048576; p=""}' /usr/x86_64-alpine/lib/apk/db/installed`,
  60000,
);
const pkgs = [...(db || '').matchAll(/^PKG ([^|\n]+)\|([^|\n]*)\|([\d.]+)/gm)].map(
  (m) => `| ${m[1]} | ${m[2]} | ${m[3]} |`,
);
check('x86setup: progress shown (1/3, 2/3, apk steps)', setup, /1\/3[\s\S]*2\/3[\s\S]*Installing/);
check(
  'hello-dyn (musl PIE) from the default sysroot, no X86_ROOT',
  await sh(`cd /tmp && x86run /tmp/hello-dyn a 'b c'; echo C=$?`, 120000),
  /hello-dyn argc=3 \[a\] \[b c\]\s*\ncwd: \/tmp\s*\nC=0/,
);
// X86-GLIBC: a small glibc-built program: argv[0] and AT_EXECFN are its own, system() runs the guest's sh without the x86 preload
// X86-GLIBC-EXE: readlink /proc/self/exe gives the program's absolute path, as on Linux (it was empty for dynamic glibc
// programs: libgcompat's realpath of /lib/ld-musl-x86_64.so.1 failed; remote.mjs). Gated again (INFO rows from 26/12 to this fix).
const g1 = await sh('cd /tmp && x86run /tmp/sys-glibc x; echo C=$?', 120000);
check(
  'glibc program (gcc, sys-glibc): argv0/AT_EXECFN/exe its own, system() -> guest sh, no x86 preload in the child',
  g1,
  /argv0=\/tmp\/sys-glibc execfn=\/tmp\/sys-glibc argc=2 exe=\/tmp\/sys-glibc\s*\nSYS-OK\s*\nchild LD_PRELOAD=\[[^\]\n]*\]\s*\nsystem=0\s*\nC=0/,
  `exe=${/exe=(\S*)/.exec(g1 || '')?.[1] || '(empty)'}`,
);
// D547 X86-RELPATH: run as ./prog from its folder: argv[0] and AT_EXECFN as typed, readlink /proc/self/exe absolute
const g2 = await sh('cd /tmp && x86run ./sys-glibc; echo C=$?', 120000);
check(
  'relative path (cd /tmp; x86run ./sys-glibc): argv0/AT_EXECFN as typed, /proc/self/exe absolute',
  g2,
  /argv0=\.\/sys-glibc execfn=\.\/sys-glibc argc=1 exe=\/tmp\/sys-glibc\s*\nSYS-OK[\s\S]*system=0\s*\nC=0/,
  `exe=${/exe=(\S*)/.exec(g2 || '')?.[1] || '(empty)'}`,
);
// X86-THREADS: the same pthread test built with glibc, through gcompat (glibc's pthread_create = musl's: clone + futex)
check(
  'glibc pthreads (threads-glibc through gcompat): mutex, __thread, condvar, detached, timedwait, MXCSR per thread',
  await sh('cd /tmp && x86run /tmp/threads-glibc; echo C=$?', 300000),
  /mutex: counter 400000 \(want 400000\)[\s\S]*timedwait: ETIMEDOUT\s*\nmxcsr: main RC 111 \(want 111\), thread RC 1222 \(want 1222\)\s*\nthreads: OK\s*\nC=0/,
);
if (put.some((x) => x[0] === '/tmp/7zzs'))
  check(
    '7zzs (static) still runs, as ./7zzs from its folder (D547)',
    await sh('cd /tmp && x86run ./7zzs i | head -3; echo C=$?', 300000),
    /7-Zip[\s\S]*C=0/,
  );
let glibc = 'not tried (no 7zz)';
if (put.some((x) => x[0] === '/tmp/7zz')) {
  // X86-GLIBC: the cause first. 7zz's PT_INTERP (read here from the ELF), then each hop of it inside the sysroot
  const z = fs.readFileSync(`${ZD}/7zz`),
    ph = Number(z.readBigUInt64LE(32)),
    pn = z.readUInt16LE(56);
  let interp = '?';
  for (let i = 0; i < pn; i++) {
    const o = ph + i * 56;
    if (z.readUInt32LE(o) === 3)
      interp = z.toString(
        'latin1',
        Number(z.readBigUInt64LE(o + 8)),
        Number(z.readBigUInt64LE(o + 8)) + Number(z.readBigUInt64LE(o + 32)) - 1,
      );
  }
  console.log('X86-GLIBC 7zz PT_INTERP:', interp);
  const hops = await sh(
    `R=/usr/x86_64-alpine; for f in $R${interp} $R/lib/ld-musl-x86_64.so.1 $R/lib/libgcompat.so.0; do ` +
      `echo "HOP $f -> $(readlink $f 2>/dev/null || echo '(file)') size=$(stat -L -c %s $f 2>/dev/null || echo missing)"; done; ` +
      'ls -l /lib/ld-musl-x86_64.so.1 2>&1',
    60000,
  );
  console.log('X86-GLIBC hops:\n' + (hops || 'hang'));
  const [s, iS] = await timed('x86run /tmp/7zz i | head -3; echo C=$?', 300000);
  glibc = /7-Zip \(z\)[\s\S]*C=0/.test(s || '') ? `yes (${iS} s)` : `NO: ${t(s).slice(-160)}`;
  check('7zz (glibc, through gcompat) i from the default sysroot', s, /7-Zip \(z\)[\s\S]*C=0/, `${iS} s`);
  // D547 X86-RELPATH: glibc's _dl_get_origin asserted on a relative /proc/self/exe
  check(
    '7zz (glibc) as ./7zz from its folder (D547)',
    await sh('cd /tmp && x86run ./7zz i | head -3; echo C=$?', 300000),
    /7-Zip \(z\)[\s\S]*C=0/,
  );
  // a/x round trip: what comes out is byte-equal to what went in (text, 1 MB of random bytes, an empty file, a subfolder)
  const [rt, rtS] = await timed(
    'rm -rf /tmp/g && mkdir -p /tmp/g/in/sub /tmp/g/out && cd /tmp/g/in && seq 1 20000 > a.txt && ' +
      'head -c 1048576 /dev/urandom > sub/r.bin && : > e && ' +
      'x86run /tmp/7zz a -bd -mmt1 /tmp/g/t.7z . > /tmp/g/a.log; echo A=$?; ' +
      'x86run /tmp/7zz x -bd -mmt1 -o/tmp/g/out /tmp/g/t.7z > /tmp/g/x.log; echo X=$?; ' +
      'cd /tmp/g && diff -r in out && echo SAME=yes; ls -l t.7z | awk \'{print "SIZE=" $5}\'; cd /tmp',
    600000,
  );
  check(
    '7zz (glibc) a + x: files byte-equal to the originals',
    rt,
    /A=0[\s\S]*X=0[\s\S]*SAME=yes/,
    `${rtS} s; ${t(rt).match(/SIZE=\d+/)?.[0]}`,
  );
}
// second run: nothing to do, nothing written (no file in the sysroot newer than the stamp)
const [again, againS] = await timed(
  'touch /tmp/stamp; sleep 1; x86setup; echo C=$?; echo NEW=$(find /usr/x86_64-alpine -newer /tmp/stamp | wc -l)',
  120000,
);
check('second x86setup: nothing to do, 0 files written', again, /nothing to do[\s\S]*C=0[\s\S]*NEW=0\b/, `${againS} s`);
// offline (apk fails): a clear message, exit 1, and the sysroot it started is gone
check(
  'offline: clear message, exit 1, nothing kept',
  await sh(
    `X86_ROOT=/tmp/offroot INKSOC_APK=false x86setup; echo C=$?; ls -d /tmp/offroot 2>/dev/null; echo L=done`,
    60000,
  ),
  /Offline\?[\s\S]*removed the unfinished[\s\S]*C=1\s*\nL=done/,
);
await sh(
  `${S}rm -rf /usr/x86_64-alpine /tmp/stamp /tmp/hello-dyn /tmp/sys-glibc /tmp/threads-glibc /tmp/7zz /tmp/7zzs /tmp/g`,
  120000,
);
console.log(
  `\n=== SUMMARY ===\n${process.env.BROWSER || 'chromium'}: X86-ROOT-SETUP, x86setup for x86run's sysroot\n| check | ok | note |\n|---|---|---|`,
);
for (const r of rows) console.log(r);
const todayRes = /C=0\b/.test(today || '')
  ? 'worked'
  : `fails: ${((today || '').match(/^.*(?:ERROR|error|unable|UNTRUSTED).*$/m) || ['?'])[0].trim().slice(0, 100)}`;
console.log(
  '\nsetting up the x86-64 sysroot (lower = better)\n| way | steps the user types | s | MB |\n|---|---|---|---|\n' +
    `| today, the line x86run suggests (\`apk --arch x86_64 --root R add musl\`) | 1 | - | ${todayRes} |\n` +
    `| today, by hand (mkdir, cp repositories, cp keys, apk --initdb --no-scripts add ...) | 4 | ${manualS} | ${manualMb ?? '?'} |\n` +
    `| x86setup | 1 | ${setupS} | ${setupMb ?? '?'} |\n| x86setup again (no-op) | 1 | ${againS} | 0 written |`,
);
console.log(
  `\nwhat x86setup installed (from apk's list; MB installed, lower = better)\n| package | license | MB |\n|---|---|---|\n${pkgs.join('\n')}`,
);
console.log(`glibc-built 7zz through gcompat: ${glibc}`);
console.log(fails.length ? 'FAIL: ' + fails.join(' / ') : 'OK');
await b.close();
srv.close();
process.exit(fails.length ? 1 : 0);
