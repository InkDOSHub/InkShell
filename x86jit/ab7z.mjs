// SCRATCH (not for merge): X86-BRIDGE-SIG A/B. Boots the page served from $ROOT, puts 7zzs in /tmp and runs
// `x86run /tmp/7zzs b 1 -mmt1 -md18` $R times; prints "AB $LABEL rating N" per run. Ends with === SUMMARY ===.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/',
  TSK = '1x00000000000000000000BB';
const Z = process.env.X86_7Z,
  root = path.resolve(process.env.ROOT || '.'),
  L = process.env.LABEL || root,
  R = +(process.env.R || 2),
  PORT = 8197;
const T = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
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
await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&wisp=${encodeURIComponent(RELAY)}&tsk=${TSK}`);
await p.evaluate(() => { if (!window.w) document.getElementById('start')?.click(); }).catch(() => {});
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
  await p.evaluate((c) => send(c), `${cmd}; echo ${id}""-END\r`);
  const e = Date.now();
  while (Date.now() - e < ms) {
    const s = await text();
    if (s.includes(id + '-END')) return s;
    await sleep(50);
  }
  return null;
};
await p.evaluate(
  ([b64]) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    w.postMessage({ type: 'put', name: '/tmp/7zzs', file: new File([bytes], 'x') });
  },
  [fs.readFileSync(Z).toString('base64')],
);
const size = fs.statSync(Z).size;
await sh(`while [ "$(cat /tmp/7zzs 2>/dev/null | wc -c)" != ${size} ]; do sleep 1; done; chmod +x /tmp/7zzs`, 180000);
const rs = [];
for (let i = 0; i < R; i++) {
  const o = await sh('x86run /tmp/7zzs b 1 -mmt1 -md18 2>&1 | tail -3', 900000);
  const r = o && (o.match(/Tot:\s+\d+\s+\d+\s+(\d+)/) || [])[1];
  rs.push(r);
  console.log(`AB ${L} rating ${r}`);
}
await b.close();
srv.close();
console.log(`\n=== SUMMARY ===\n${rs.every(Boolean) ? 'OK' : 'FAIL'} AB ${L}: ${rs.join(' ')}`);
process.exit(0);
