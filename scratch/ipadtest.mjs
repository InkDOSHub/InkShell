import http from 'http'; import fs from 'fs'; import path from 'path'; import os from 'os';
const { webkit } = await import(process.env.PW);
const root = process.env.ROOT, cmd = fs.readFileSync(process.env.CMD, 'utf8').trim();
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.wasm': 'application/wasm', '.css': 'text/css', '.json': 'application/json' };
const srv = http.createServer((req, res) => { let u = decodeURIComponent(req.url.split('?')[0]); if (!u.startsWith('/jit2-trial/')) { res.writeHead(404); return res.end(); }
  const p = path.join(root, u.slice('/jit2-trial/'.length) || 'index.html'); if (!fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(res); }).listen(8137);
for (const q of ['', '&kwemu=edges=1.seats=12']) {
  const ctx = await webkit.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'ip-')), { headless: true });
  const p = ctx.pages()[0] || await ctx.newPage(); p.on('dialog', (d) => d.accept().catch(() => {}));
  const t0 = Date.now();
  await p.goto(`http://localhost:8137/jit2-trial/index.html?engine=unkernel&data=0&jit2=1&jittail=0${q}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 300000, polling: 500 });
  await p.waitForTimeout(5000);
  await p.evaluate((t) => send(t), cmd + '\r');
  const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (l) s += (l.isWrapped ? '' : '\n') + l.translateToString(true); } return s; });
  let out = ''; for (;;) { out = await screen(); if (/spawn after loop ms: \d/.test(out) || Date.now() - t0 > 900000) break; await p.waitForTimeout(1000); }
  console.log('VARIANT', q || 'base', ((Date.now() - t0) / 1000) | 0, 's'); console.log(out.split('\n').filter((l) => /SUMMARY|spawn alone/.test(l)).slice(-2).join('\n'));
  await ctx.close();
}
srv.close(); console.log('=== SUMMARY ===');
