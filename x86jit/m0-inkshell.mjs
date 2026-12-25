// X86-M0 (spec section 3): the x86 -> ARM -> wasm path of today, for comparison. Boots InkShell (unkernel) in the
// browser, installs qemu-x86_64 in the guest, copies the M1 test ELFs in and times them; ends with === SUMMARY ===.
// usage: BROWSER=webkit|chromium node x86jit/m0-inkshell.mjs   (run from the repository root)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/',
  TSK = '1x00000000000000000000BB';
const root = process.cwd(),
  PORT = 8196;
const T = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
};
const srv = http
  .createServer((q, r) => {
    const p = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      r.writeHead(404);
      r.end();
      return;
    }
    r.writeHead(200, { 'content-type': T[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(p).pipe(r);
  })
  .listen(PORT);
const b = await engine.launch();
const p = await b.newPage();
p.on('pageerror', (e) => console.log('[page error]', String(e).slice(0, 160)));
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
    await sleep(200);
  }
  return null;
};
const rows = [],
  fails = [];
const ins = await sh(
  'apk update 2>&1 | tail -2; apk add -X https://dl-cdn.alpinelinux.org/alpine/v3.24/community qemu-x86_64 2>&1 | tail -4; echo Q=$(command -v qemu-x86_64)',
  600000,
);
console.log('apk:', (ins || 'hang').slice(-400));
const qemu = ins && /Q=\/\S+/.test(ins);
if (!qemu) fails.push('qemu-x86_64 install: ' + (ins || 'hang').slice(-160));
let base = 0;
for (let i = 0; i < 3; i++) {
  const a = Date.now();
  await sh('true', 30000);
  base = i ? Math.min(base, Date.now() - a) : Date.now() - a;
}
for (const t of ['sum_reg', 'sum_mem', 'sum_call']) {
  const n = '1000000000',
    f = `x86jit/tests/bin/${t}.${n}`,
    b64 = fs.readFileSync(f).toString('base64');
  // the console shell's line editor (BusyBox ash) drops lines over ~2 KB, so send the file in pieces
  await sh(`rm -f /tmp/${t}.b64`, 30000);
  for (let i = 0; i < b64.length; i += 1200) await sh(`printf %s ${b64.slice(i, i + 1200)} >> /tmp/${t}.b64`, 30000);
  await sh(`base64 -d /tmp/${t}.b64 > /tmp/${t} && chmod +x /tmp/${t}`, 60000);
  if (!qemu) continue;
  const t1 = Date.now();
  const s = await sh(`qemu-x86_64 /tmp/${t} > /tmp/${t}.out; echo R=$(cat /tmp/${t}.out) C=$?`, 900000);
  const ms = Date.now() - t1 - base; // busybox date has no %N: time it here, minus a plain command's round trip
  const m = s && /R=(\d+) C=(\d+)/.exec(s);
  if (!m || m[1] !== '500000000500000000') {
    fails.push(`${t}: ${(s || 'hang').slice(-160)}`);
    continue;
  }
  const per = { sum_reg: 4, sum_mem: 5, sum_call: 10 }[t],
    mips = (per * 1e9) / (ms * 1000);
  rows.push(`| ${t} | ${per} | ${ms} | ${mips.toFixed(1)} |`);
}
console.log(
  `\n=== SUMMARY ===\n${process.env.BROWSER || 'chromium'}: x86 -> ARM (qemu-x86_64 in the guest) -> wasm, N = 1e9 (higher MIPS = better)`,
);
console.log('| test | ins/iter | ms | MIPS |\n|---|---|---|---|\n' + rows.join('\n'));
console.log(fails.length ? 'FAIL: ' + fails.join(' / ') : 'OK');
await b.close();
srv.close();
process.exit(fails.length ? 1 : 0);
