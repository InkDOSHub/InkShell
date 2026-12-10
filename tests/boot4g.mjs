// Items BOOT-4G/BOOT-INSTALLED: the start does not wait for the network. Same page, slow network (every same-site request +400 ms, Turnstile and the
// relays hang): time to "Started Linux" on the second visit, OLD (origin/main in ./old) vs NEW (this branch). Then NEW: a deploy of
// index.html is NOT picked up by a plain reload (installed copy) but is by Settings > UPDATE (item BOOT-INSTALLED).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { webkit, chromium } from 'playwright';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const DELAY = 400;
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const out = []; let ok = true;
const note = (m) => out.push(`     ${m}`);
const check = (c, m) => { out.push(`${c ? 'OK  ' : 'FAIL'} ${m}`); if (!c) ok = false; };

function serve(root, port) {
  const state = { marker: '', delay: 0, hits: 0, paths: [] };
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname));
    state.hits++; state.paths.push(u.pathname);
    setTimeout(() => {
      if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
      const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' };
      if (state.marker && p.endsWith('index.html')) { const b = Buffer.from(fs.readFileSync(p, 'utf8').replace('</body>', state.marker + '</body>')); res.writeHead(200, { ...h, 'content-length': b.length }); res.end(b); return; }
      const size = fs.statSync(p).size, m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (m) {
        const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
        res.writeHead(206, { ...h, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
        fs.createReadStream(p, { start: a, end: b }).pipe(res);
      } else { res.writeHead(200, { ...h, 'accept-ranges': 'bytes', 'content-length': size }); fs.createReadStream(p).pipe(res); }
    }, state.delay);
  }).listen(port);
  return { srv, state };
}

async function scenario(root, port, label, withUpdate) {
  const { srv, state } = serve(root, port);
  const ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'b4g-')), { viewport: { width: 1200, height: 800 } });
  const p = ctx.pages()[0] || await ctx.newPage();
  // relays and Turnstile hang (a slow 4G): same-site stays reachable
  await ctx.route((u) => /^https?:/.test(u.protocol) && u.hostname !== 'localhost', async (r) => { await new Promise((x) => setTimeout(x, 15000)); r.abort().catch(() => {}); });
  await p.routeWebSocket(/^wss?:\/\/(?!localhost)/, () => {});
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const boot = async (q = '') => {
    const t0 = Date.now();
    await p.goto(`http://localhost:${port}/index.html?engine=unkernel${q}`);
    await p.evaluate(() => { if (!w) $('start').click(); });
    for (;;) {
      const s = await text().catch(() => '');
      const m = /Started Linux \((\d+) ms\)/.exec(s);
      if (m) return { wall: Date.now() - t0, linux: +m[1] };
      if (Date.now() - t0 > 240000) throw new Error(label + ': no Started Linux\n' + s.slice(-1200));
      await p.waitForTimeout(100);
    }
  };
  try {
    const a = await boot('&net=0'); // first visit: fills the caches (no relays)
    await p.waitForTimeout(8000);
    await p.goto('about:blank'); await p.waitForTimeout(1500);
    state.delay = DELAY; state.hits = 0;
    const b = await boot(); // second visit under the slow network
    note(`${label}: first visit ${a.linux} ms; second visit (+${DELAY} ms per request, relays hang) Started Linux ${b.linux} ms, page-to-Linux ${b.wall} ms, ${state.hits} same-site requests`);
    if (withUpdate) { // item BOOT-INSTALLED: a deploy changes index.html; a plain reload keeps the installed copy; Settings > UPDATE brings the new one
      state.delay = 0; state.marker = '\n<!-- boot4g v2 -->';
      const url = `http://localhost:${port}/index.html?engine=unkernel&net=0`;
      for (let k = 1; k <= 2; k++) {
        await p.goto('about:blank'); await p.waitForTimeout(500);
        state.paths = [];
        await p.goto(url); await p.waitForTimeout(k === 1 ? 4000 : 1500);
        check(!/boot4g v2/.test(await p.content()), `${label}: after a deploy, plain reload ${k} still serves the installed (old) copy`);
        const dl = state.paths.filter((x) => !/\/sw\.js$|^\/assets\//.test(x));
        check(dl.length === 0, `${label}: plain reload ${k} downloaded nothing (${dl.length} same-site requests${dl.length ? ': ' + dl.slice(0, 4).join(' ') : ''})`);
      }
      check(!(await p.evaluate(() => !!document.getElementById('new-version'))), `${label}: no "new version" popup`);
      const ver = await p.evaluate(() => (document.getElementById('upd-ver') || {}).textContent || '');
      check(/Installed version: \d+/.test(ver), `${label}: Settings > UPDATE shows "${ver}"`);
      await p.evaluate(() => document.getElementById('upd-btn').click());
      await p.waitForTimeout(1500); note(`UPDATE: note "${await p.evaluate(() => (document.getElementById('upd-note') || {}).textContent || '').catch(() => 'page reloaded')}", last ${await p.evaluate(() => sessionStorage.getItem('upd-last')).catch(() => '?')}`);
      let fresh = false;
      for (let i = 0; i < 100 && !fresh; i++) { await p.waitForTimeout(300); fresh = await p.content().then((t) => /boot4g v2/.test(t), () => false); }
      note(`UPDATE: cached index has the new copy: ${await p.evaluate(async () => { try { const c = await caches.open('inkshell-files-1'); const r = await c.match(location.origin + location.pathname); return r ? /boot4g v2/.test(await r.text()) : 'no entry'; } catch (e) { return 'error ' + e.message; } }).catch(() => '?')}`);
      check(fresh, `${label}: UPDATE serves the new copy after its reload`);
      await p.goto('about:blank'); await p.waitForTimeout(500); await p.goto(url);
      check(/boot4g v2/.test(await p.content()), `${label}: the next plain reload keeps the updated copy`);
    }
    return { ms: b.linux };
  } finally { await ctx.close().catch(() => {}); srv.close(); }
}

try {
  const o = await scenario(path.resolve('old'), 8182, 'OLD (main)', false);
  const n = await scenario(process.cwd(), 8183, 'NEW (branch)', true);
  // main has BOOT-INSTALLED too (#467), so both boot from the installed copy: NEW must not be clearly slower than main
  // (CI runners vary by about 1.5 s); before BOOT-INSTALLED this boot took about 20 s
  check(n.ms <= o.ms * 1.5 + 1000, `NEW not slower than OLD under the slow network: ${n.ms} ms vs ${o.ms} ms [${TAG}]`);
  check(n.ms <= 5000, `NEW Started Linux <= 5000 ms under the slow network (${n.ms} ms) [${TAG}]`);
} catch (e) { check(false, String(e && e.message || e).slice(-1400)); }
out.push(`RESULT ${ok ? 'PASS' : 'FAIL'} [${TAG}]`);
const s = ['=== SUMMARY ===', ...out].join('\n'); console.log(s); fs.writeFileSync('boot4g-summary.txt', s + '\n');
process.exit(ok ? 0 : 1);
