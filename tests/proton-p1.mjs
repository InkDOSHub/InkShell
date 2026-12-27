// PROTON-P1 (measurement only, docs/PROTON-AUDIT.md section 6): does upstream Wine start in the InkShell page?
// Boots InkShell (unkernel) in the browser, installs Alpine's x86-64 `wine` into an x86-64 sysroot on /data with x86setup,
// then runs `wine64 cmd /c echo` two ways: on qemu-x86_64 (the page's default x86 path) and on x86run (x86jit). It records the
// time, the exit code, the last lines and how many wine processes were seen, then removes the sysroot and the prefixes.
// Report-only: every row is INFO; the run fails only when the page or the install did not work.
// Ends with === SUMMARY ===.   usage: BROWSER=chromium|webkit [MEM=3072] node tests/proton-p1.mjs   (from the repository root)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/',
  TSK = '1x00000000000000000000BB',
  MEM = process.env.MEM || '3072';
const root = process.cwd(),
  PORT = 8211;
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
  if (/x86|inkwasi|Worker|error/i.test(s)) console.log('[console]', s.slice(0, 200));
});
await p.goto(
  `http://localhost:${PORT}/index.html?engine=unkernel&mem=${MEM}&wisp=${encodeURIComponent(RELAY)}&tsk=${TSK}`,
);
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
let booted = false;
const t0 = Date.now();
while (Date.now() - t0 < 300000) {
  if (/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m.test(await text())) {
    booted = true;
    break;
  }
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
    await sleep(200);
  }
  return null;
};
const one = (s) => (s || 'hang').replace(/\s+$/, '').slice(-400).replace(/\n/g, ' / ');
const rows = [];
const row = (name, value) => {
  rows.push(`| ${name} | ${String(value).replace(/\|/g, '/')} |`);
  console.log(`INFO ${name}: ${value}`);
};
row('page booted to a prompt', booted ? `yes (${((Date.now() - t0) / 1000).toFixed(0)} s)` : 'NO');
const probe = await sh(
  'echo U=$(id -u); df -m /data /tmp 2>&1 | tail -2; free -m | head -2; ls -la /etc/kw-qemu 2>&1 | head -4; ' +
    'ls /proc/sys/fs/binfmt_misc 2>&1 | tr "\\n" " "',
  60000,
);
console.log('guest:', one(probe));
const S = /U=0\b/.test(probe || '') ? '' : 'sudo ';
const R = '/data/x86';
// the sysroot goes on /data (the disk), not in RAM: wine and its dependencies are ~700 MB
const s1 = Date.now();
// up to 3 tries: an apk download cut by the network shows as "I/O error"; the row says how many tries it took
let inst = null,
  tries = 0;
while (tries < 3 && !/C=0\b/.test(inst || '')) {
  tries++;
  inst = await sh(
    // x86setup (musl, libgcc, libstdc++, gcompat) with the guest's repositories, then wine from the same release's
    // community repository (the guest lists main only)
    `cat /etc/apk/repositories; ${S}env X86_ROOT=${R} x86setup > /tmp/inst.log 2>&1 && ` +
      `C=$(grep -m1 '/main' /etc/apk/repositories | sed 's#/main#/community#') && echo COMMUNITY=$C && ` +
      `${S}/sbin/apk --root ${R} --arch x86_64 --no-scripts -X $C add wine >> /tmp/inst.log 2>&1; echo C=$?; tail -8 /tmp/inst.log; ` +
      `echo MB=$(du -sm ${R} | cut -f1); grep -c 'I/O error' /tmp/inst.log`,
    2400000,
  );
  if (!/C=0\b/.test(inst || '')) console.log(`install try ${tries}:`, one(inst));
}
const installed = /C=0\b/.test(inst || '');
row(
  'x86setup + apk add wine into /data/x86',
  installed
    ? `yes (try ${tries} of 3), ${((Date.now() - s1) / 1000).toFixed(0)} s, ${(inst || '').match(/MB=(\d+)/)?.[1]} MB`
    : `NO: ${one(inst)}`,
);
// one way of running wine64: time, exit, last lines, the most wine processes seen at once (ps every 2 s)
const runWine = async (name, prefix, cmd, ms) => {
  const env = `-u LD_PRELOAD WINEPREFIX=/data/${prefix} WINEDEBUG=-all QEMU_LD_PREFIX=${R} X86_ROOT=${R} HOME=/tmp`;
  const s = await sh(
    `cd /tmp; (n=0; while [ ! -e /tmp/${prefix}.done ]; do c=$(ps | grep -c '[w]ine'); ` +
      `[ $c -gt $n ] && n=$c && echo $n > /tmp/${prefix}.max; sleep 2; done) & ` +
      `t=$(date +%s); env ${env} timeout ${Math.floor(ms / 1000) - 60} ${cmd} > /tmp/${prefix}.log 2>&1; ` +
      `echo C=$? S=$(( $(date +%s) - t )); touch /tmp/${prefix}.done; sleep 3; echo MAXP=$(cat /tmp/${prefix}.max 2>/dev/null || echo 0); ` +
      `echo PFX=$(du -sm /data/${prefix} 2>/dev/null | cut -f1); echo LOG""START; tail -12 /tmp/${prefix}.log`,
    ms,
  );
  const c = (s || '').match(/C=(\d+) S=(\d+)/);
  const ok = /hello-p1/.test((s || '').split('LOGSTART')[1] || '');
  row(`${name}: wine64 cmd /c echo`, `${ok ? 'OK' : 'stopped'}, exit ${c?.[1] ?? '?'}, ${c?.[2] ?? '?'} s`);
  row(`${name}: most wine processes at once (ps every 2 s)`, (s || '').match(/MAXP=(\d+)/)?.[1] ?? '?');
  row(`${name}: prefix written, MB`, (s || '').match(/PFX=(\d*)/)?.[1] || '0');
  row(`${name}: last lines`, one((s || '').split('LOGSTART')[1]?.split(/m\d+-END/)[0]));
  await sh(`pkill -f wineserver; pkill -f wine; ${S}rm -rf /data/${prefix} /tmp/${prefix}.*`, 120000);
};
if (installed) {
  // the page's default x86 path: the kernel's binfmt_misc hands an x86-64 ELF to qemu (QEMU_LD_PREFIX = the sysroot)
  // the binfmt handler the engine ships (its text in the log), then Alpine's own qemu-x86_64 with the sysroot named (-L)
  console.log('kw-qemu:', one(await sh('cat /etc/kw-qemu', 30000)));
  const qa = await sh(
    `C=$(grep -m1 '/main' /etc/apk/repositories | sed 's#/main#/community#'); ${S}apk add -X $C qemu-x86_64 > /tmp/qa.log 2>&1; ` +
      'echo C=$?; tail -2 /tmp/qa.log; echo Q=$(command -v qemu-x86_64)',
    600000,
  );
  row('apk add qemu-x86_64 (community, aarch64 guest)', one(qa).slice(-160));
  // the guest's LD_PRELOAD (/usr/lib/inksoc/libkwfast.so, aarch64) reached the x86 loader: dropped above (env -u). kw-qemu's own
  // sysroot is /usr/gnemul/qemu-x86_64: pointed at the wine sysroot, so the programs wine starts through binfmt find its libraries
  await sh(
    `${S}rm -rf /usr/gnemul/qemu-x86_64; ${S}mkdir -p /usr/gnemul; ${S}ln -s ${R} /usr/gnemul/qemu-x86_64; ${S}touch ${R}/.kw-ready`,
    60000,
  );
  await runWine('qemu-x86_64 (binfmt)', 'pfxq', `${R}/usr/bin/wine64 cmd /c echo hello-p1`, 600000);
  await runWine(
    'qemu-x86_64 -L sysroot',
    'pfxl',
    `qemu-x86_64 -L ${R} ${R}/usr/bin/wine64 cmd /c echo hello-p1`,
    1500000,
  );
  await runWine('x86run (x86jit)', 'pfxx', `x86run ${R}/usr/bin/wine64 cmd /c echo hello-p1`, 1500000);
}
const mem = await sh('free -m | head -2', 60000);
console.log('guest memory after:', one(mem));
await sh(`${S}rm -rf ${R} /tmp/inst.log`, 600000);
console.log(
  `\n=== SUMMARY ===\n${process.env.BROWSER || 'chromium'}: PROTON-P1, upstream Wine in the page (report-only)\n| row | value |\n|---|---|`,
);
for (const r of rows) console.log(r);
console.log(booted && installed ? 'RESULT INFO' : 'RESULT FAIL (page or install)');
await b.close();
srv.close();
process.exit(booted && installed ? 0 : 1);
