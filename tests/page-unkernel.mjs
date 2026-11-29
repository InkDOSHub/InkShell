// Browser test (CI, Chromium with JSPI): index.html?engine=unkernel boots Alpine on unkernel (item M2) in the
// page's own xterm; `uname -m` says aarch64. Measures page load -> first shell prompt (1 rep).
// usage: node tests/page-unkernel.mjs   (from the repo root; serves it on :8124 with Range support)
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else {
    res.writeHead(200, { ...h, 'content-length': size });
    fs.createReadStream(p).pipe(res);
  }
}).listen(8124);

const browser = await chromium.launch();
console.log('Chromium', browser.version());
const p = await browser.newPage();
p.on('pageerror', (e) => console.log('[page error]', e.message));
p.on('console', (m) => { if (/error|warn/i.test(m.type())) console.log('[console]', m.text().slice(0, 300)); });
const results = [];
const check = (ok, name, extra = '') => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n' + extra)); };
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
const send = (t) => p.evaluate((t) => send(t), t);
async function until(re, ms) {
  const t0 = Date.now();
  for (;;) {
    const s = await text();
    if (re.test(s)) return true;
    if (Date.now() - t0 > ms) { console.log('---- terminal ----\n' + s.slice(-2000)); return false; }
    await p.waitForTimeout(200);
  }
}
let promptMs = -1;
try {
  const t0 = Date.now();
  await p.goto('http://localhost:8124/index.html?engine=unkernel&mem=384');
  await p.evaluate(() => { if (!w) $('start').click(); });
  // the prompt (the console is a shell, no login): Alpine on unkernel prints "~ ⇒ "; also accept $ and #; the Hub hint (M7) is printed after it, so the prompt need not be the last text
  const ok = await until({ test: (s) => /Welcome to Alpine Linux[\s\S]*[$#⇒]/.test(s) }, 180000);
  promptMs = Date.now() - t0;
  check(ok, 'Alpine boots on unkernel to a shell prompt');
  console.log('unkernel stages + user space (ms since boot()):', JSON.stringify(await p.evaluate(() => window.__uk && [window.__uk.stages, window.__uk.userspace])));
  await send('uname -m; echo ok-unkernel\r');
  const lines = () => text().then((s) => s.split('\n').map((l) => l.trim()));
  let got = false;
  for (let i = 0; i < 150 && !got; i++) { const l = await lines(); got = l.includes('aarch64') && l.includes('ok-unkernel'); if (!got) await p.waitForTimeout(200); }
  check(got, 'uname -m = aarch64, echo ok-unkernel', (await text()).slice(-1500));
  check(await p.evaluate(() => !document.getElementById('uk-nosupport')), 'no "browser cannot run" notice');
  // item M5: the ☰ Monitor page shows numbers (CPU, memory, disk, network, processes)
  await p.evaluate(() => document.getElementById('mon-btn').click());
  let mon = null;
  for (let i = 0; i < 60 && !(mon && mon.ok); i++) {
    await p.waitForTimeout(1000);
    mon = await p.evaluate(() => {
      const g = (n) => (document.querySelector(`[data-mon="${n}"]`) || {}).textContent || '';
      const o = { cpu: g('cpu'), mem: g('mem'), disk: g('disk-root'), rx: g('rx'), procs: g('procs'), rows: document.querySelectorAll('#mon-ps tr').length, shown: !document.getElementById('mon').hidden };
      o.ok = o.shown && /\d+ %/.test(o.cpu) && /\d.* of .*\d/.test(o.mem) && /\d.* of .*\d/.test(o.disk) && /\d/.test(o.rx) && +o.procs > 0 && o.rows > 0;
      return o;
    });
  }
  console.log('monitor:', JSON.stringify(mon));
  check(!!(mon && mon.ok), 'Monitor page (☰) shows CPU, memory, disk, network and processes', JSON.stringify(mon));
  await p.evaluate(() => document.getElementById('mon-x').click());
  check(await p.evaluate(() => document.getElementById('mon').hidden), 'Monitor page closes');
} catch (e) {
  check(false, 'test ran', String(e && e.stack || e));
}
console.log(`page load -> shell prompt (unkernel, Chromium, 1 rep): ${promptMs} ms`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `| unkernel page (Chromium ${browser.version()}) | page load -> shell prompt | ${promptMs} ms |\n`);
await browser.close();
srv.close();
const pass = results.filter(Boolean).length;
console.log(`${pass}/${results.length} passed`);
process.exit(pass === results.length && results.length ? 0 : 1);
