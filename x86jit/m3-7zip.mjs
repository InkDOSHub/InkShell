// X86-7ZIP: 7-Zip's static x86-64 build (7zzs, LGPL) typed in the InkShell shell runs on x86jit via x86run, and the
// same benchmark runs on qemu-x86_64 in the guest for comparison. The workflow fetches 7zzs at test time (never in the
// repository); this script copies it into /tmp of the guest, checks i/a/x against the same binary run natively on the
// runner, and prints the `b` ratings (x86run, qemu, native). Ends with === SUMMARY ===.
// usage: X86_7Z=/path/7zzs BROWSER=webkit|chromium node x86jit/m3-7zip.mjs   (from the repository root)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { startRss } from './browser-rss.mjs';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/',
  TSK = '1x00000000000000000000BB';
const Z = process.env.X86_7Z;
if (!Z || !fs.existsSync(Z)) {
  console.log(`\n=== SUMMARY ===\nFAIL: X86_7Z (${Z}) missing`);
  process.exit(1);
}
const root = process.cwd(),
  PORT = 8197;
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
const rss = startRss(); // X86-START-MEM: the page process's peak memory, whole run and during `b -mmt1`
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
console.log('crossOriginIsolated:', await p.evaluate(() => self.crossOriginIsolated));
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
    await sleep(10); // a short poll: timings below come from this loop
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
// the native side on the runner: same binary, same input, same mtime (UTC), so a 7z archive is byte-equal
const B = ['b', '1', '-mmt1', '-md18'],
  IN = 'seq 1 50000 > in.txt && chmod 644 in.txt && TZ=UTC touch -t 202501010000.00 in.txt',
  nd = fs.mkdtempSync(path.join(os.tmpdir(), '7z-'));
const nat = (args, opt = {}) =>
  execFileSync(Z, args, { cwd: nd, env: { TZ: 'UTC', PATH: '/usr/bin:/bin' }, ...opt }).toString();
execFileSync('sh', ['-c', IN], { cwd: nd, env: { TZ: 'UTC', PATH: '/usr/bin:/bin' } });
const md5 = (s) => execFileSync('md5sum', { input: s }).toString().split(' ')[0];
const natI = md5(nat(['i']).split('\n').slice(4).join('\n'));
nat(['a', '-mmt1', 't.7z', 'in.txt']);
nat(['a', '-mmt2', 't2.7z', 'in.txt']); // X86-THREADS: 2 threads (green threads in x86run) give the same bytes
const natA2 = md5(fs.readFileSync(path.join(nd, 't2.7z')));
const natA = md5(fs.readFileSync(path.join(nd, 't.7z'))),
  natIn = md5(fs.readFileSync(path.join(nd, 'in.txt')));
const rating = (s) => s && (s.match(/Tot:\s+\d+\s+\d+\s+(\d+)/) || [])[1];
const natB = rating(nat(B));
// the guest side: 7zzs and the native archive go in through the worker's put, as m3-inkshell does
const have = await sh('echo X86RUN=$(command -v x86run)', 30000);
check('x86run installed', have, /X86RUN=\/\S+x86run/);
const put = [
  ['/tmp/7zzs', Z],
  ['/tmp/7n/t.7z', path.join(nd, 't.7z')],
];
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
  `while [ "$(cat ${put.map((x) => x[0]).join(' ')} 2>/dev/null | wc -c)" != ${total} ]; do sleep 1; done; chmod +x /tmp/7zzs`,
  180000,
);
const md5re = (h) => new RegExp(`M=${h}\\b`);
check(
  'i: same text as native (after the header)',
  await sh('x86run /tmp/7zzs i | tail -n +5 | md5sum | sed "s/^/M=/"', 300000),
  md5re(natI),
);
const a = await sh(
  `mkdir -p /tmp/7a && cd /tmp/7a && rm -f t.7z && ${IN} && x86run /tmp/7zzs a -mmt1 t.7z in.txt > a.out; echo C=$?; md5sum t.7z | sed "s/^/M=/"; cd /`,
  600000,
);
check('a: exit 0', a, /C=0\s/);
check('a: archive byte-equal to native', a, md5re(natA));
const x = await sh(
  'cd /tmp/7n && rm -rf out && x86run /tmp/7zzs x -y -oout t.7z > x.out; echo C=$?; md5sum out/in.txt | sed "s/^/M=/"; cd /',
  600000,
);
check('x: native archive, exit 0', x, /C=0\s/);
check('x: extracted bytes = input', x, md5re(natIn));
const t = await sh('cd /tmp/7a && x86run /tmp/7zzs t t.7z | grep -c "Everything is Ok" | sed "s/^/T=/"; cd /', 600000);
check('t: own archive tests OK', t, /T=1\s/);
// X86-THREADS: -mmt2 runs 7-Zip's 2 worker threads as green threads: same archive as native -mmt2, same extracted bytes
const a2 = await sh(
  'cd /tmp/7a && rm -f t2.7z && x86run /tmp/7zzs a -mmt2 t2.7z in.txt > a2.out; echo C=$?; md5sum t2.7z | sed "s/^/M=/"; cd /',
  600000,
);
check('a -mmt2: archive byte-equal to native -mmt2', a2, new RegExp(`C=0\\s+M=${natA2}\\b`));
const x2 = await sh(
  'cd /tmp/7n && rm -rf out2 && x86run /tmp/7zzs x -mmt2 -y -oout2 t.7z > x2.out; echo C=$?; md5sum out2/in.txt | sed "s/^/M=/"; cd /',
  600000,
);
check('x -mmt2: extracted bytes = input', x2, new RegExp(`C=0\\s+M=${natIn}\\b`));
const B2 = ['b', '1', '-mmt2', '-md18'],
  bJ2 = await sh(`x86run /tmp/7zzs ${B2.join(' ')} 2>&1 | tail -4`, 1500000),
  rJ2 = rating(bJ2);
check('b -mmt2: x86run rating (2 green threads share one Worker)', bJ2, /Tot:\s+\d+\s+\d+\s+\d+/, rJ2 ? `${rJ2}` : '');
rss.mark();
const bJ = await sh(`x86run /tmp/7zzs ${B.join(' ')} 2>&1 | tail -4`, 1500000),
  rJ = rating(bJ),
  rssB = rss.since(),
  avr = (bJ && bJ.match(/Avr:\s+\d+\s+\d+\s+\d+\s+(\d+)\s+\|\s+\d+\s+\d+\s+\d+\s+(\d+)/)) || [];
check('b: x86run rating', bJ, /Tot:\s+\d+\s+\d+\s+\d+/, rJ ? `${rJ}` : '');
for (const h of [50, "10g256", "10g1024", "10x64", 50, "10g256", "10g1024", "10x64", 50, "10g256", "10g1024", "10x64"]) {
  rss.mark();
  const o = await sh(`X86_HOT=${h} x86run /tmp/7zzs ${B.join(' ')} 2>&1 | tail -4`, 1500000);
  console.log(`AB X86_HOT=${h} rating ${rating(o)} rss ${rss.since()} MB`);
}
// qemu-x86_64 in the guest (today's default path for x86 files), as X86-M0 installs it
const ins = await sh(
  'apk update 2>&1 | tail -2; apk add -X https://dl-cdn.alpinelinux.org/alpine/v3.24/community qemu-x86_64 2>&1 | tail -4; echo Q=$(command -v qemu-x86_64)',
  600000,
);
let rQ = null;
if (check('qemu-x86_64 installed', ins, /Q=\/\S+/)) {
  const bQ = await sh(`qemu-x86_64 /tmp/7zzs ${B.join(' ')} 2>&1 | tail -4`, 2400000);
  rQ = rating(bQ);
  check('b: qemu rating', bQ, /Tot:\s+\d+\s+\d+\s+\d+/, rQ ? `${rQ}` : '');
}
console.log(
  `\n=== SUMMARY ===\n${process.env.BROWSER || 'chromium'}: X86-7ZIP, 7-Zip 7zzs in the InkShell shell (x86run = x86jit)`,
);
console.log('| check | ok | note |\n|---|---|---|\n' + rows.join('\n'));
const pct = (r) => (r && natB ? ` (${((100 * r) / natB).toFixed(1)}% of native)` : '');
console.log(
  `7zzs ${B.join(' ')}: total rating (MIPS, higher = better)\n| path | rating |\n|---|---|\n` +
    `| x86run (x86jit) | ${rJ ?? 'none'}${pct(rJ)} |\n| qemu-x86_64 in the guest | ${rQ ?? 'none'}${pct(rQ)} |\n` +
    `| native on the runner | ${natB} |\n| x86run / qemu | ${rJ && rQ ? (rJ / rQ).toFixed(2) + 'x' : 'none'} |`,
);
console.log(
  `x86run = ${rJ && natB ? ((100 * rJ) / natB).toFixed(1) : 'none'}% of native for the 7zz MIPS rating (higher = better; report only; goal ~50%)`,
);
console.log(
  `7zzs ${B2.join(' ')}: x86run rating ${rJ2 ?? 'none'} (threads take turns in one Worker: about the -mmt1 rating)`,
);
console.log(
  `x86run b -mmt1 ratings: compress ${avr[1] ?? 'none'}, decompress ${avr[2] ?? 'none'} (higher = better; report only)`,
);
console.log(
  `page process peak RSS: ${rssB ?? 'none'} MB during b -mmt1, ${rss.peak() ?? 'none'} MB whole run (lower = better; report only)`,
);
rss.stop();
console.log(fails.length ? 'FAIL: ' + fails.join(' / ') : 'OK');
await b.close();
srv.close();
fs.rmSync(nd, { recursive: true, force: true });
process.exit(fails.length ? 1 : 0);
