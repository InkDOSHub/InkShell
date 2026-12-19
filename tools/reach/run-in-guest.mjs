// harness: boot InkShell (local checkout) in Chromium, run commands from a file, print output
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { chromium, webkit } from 'playwright';
const root = process.env.ROOT || process.cwd(), PORT = +(process.env.PORT || 8199);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); let p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' };
  const size = fs.statSync(p).size, m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) { const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 }); fs.createReadStream(p, { start: a, end: b }).pipe(res); }
  else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);
const Q = process.env.Q ?? 'net=0';
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'h-'));
const ctx = await (process.env.WK ? webkit : chromium).launchPersistentContext(prof, { viewport: { width: 1400, height: 900 } });
const p = ctx.pages()[0] || await ctx.newPage();
p.on('pageerror', (e) => console.log('[page error] ' + e.message));
if (process.env.CONSOLE) p.on('console', (m) => console.log('[console] ' + m.text()));
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { let s = ''; try { s = await text(); } catch (e) {} if (re.test(s)) return s; if (Date.now() - t0 > ms) return null; await p.waitForTimeout(250); } };
const t0 = Date.now();
await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&${Q}`);
await p.evaluate(() => { if (!w) $('start').click(); });
const b = await until(/· type help[^\n]*\n/, 180000);
console.log('BOOT', b ? ((Date.now() - t0) / 1000).toFixed(1) + ' s' : 'FAIL'); if (!b) { console.log((await text()).slice(-2000)); process.exit(1); }
await p.waitForTimeout(2000);
// run a script: written to guest via base64 chunks, then run, output to file, then cat with markers
const script = fs.readFileSync(process.argv[2], 'utf8');
const send = (s) => p.evaluate((t) => send(t), s);
const b64 = Buffer.from(script).toString('base64');
await send('rm -f /tmp/s.b64\r');
for (let i = 0; i < b64.length; i += 2000) { await send(`printf %s '${b64.slice(i, i + 2000)}' >> /tmp/s.b64\r`); await p.waitForTimeout(60); }
await p.evaluate(() => term.clear());
await send(`base64 -d /tmp/s.b64 > /tmp/s.sh; ${process.env.RUNSH || 'sh'} /tmp/s.sh > /tmp/out.txt 2>&1; echo DONE""-MARK\r`);
const ms = +(process.env.MS || 600000);
const r = await until(/(?:^|\n)DONE-MARK\s*\n/, ms);
if (r && process.env.SHOT) { await p.waitForTimeout(1500); await p.screenshot({ path: process.env.SHOT }); }
if (!r) { console.log('TIMEOUT'); await send('\x03'); await p.waitForTimeout(1000); await send('\x03\r'); await p.waitForTimeout(1000); }
// read output via a page-side file read is hard; cat in chunks with clear
await p.evaluate(() => term.clear());
await send(`wc -l < /tmp/out.txt; echo L""-MARK\r`);
const lr = await until(/\n(\d+)\s*\nL-MARK/, 30000); const n = lr ? +/\n(\d+)\s*\nL-MARK/.exec(lr)[1] : 0;
let all = '';
for (let i = 1; i <= n; i += 300) {
  await p.evaluate(() => term.clear()); await p.waitForTimeout(100);
  await send(`clear; echo B""-MARK; sed -n '${i},${i + 299}p' /tmp/out.txt; echo E""-MARK\r`);
  const s = await until(/\nE-MARK\s*\n/, 60000) || '';
  const m = /B-MARK\n([\s\S]*?)\nE-MARK/.exec(s); all += (m ? m[1] : '[chunk lost]') + '\n';
}
fs.writeFileSync(process.env.OUT || 'out.txt', all); console.log(all.slice(-4000));
await ctx.close(); srv.close(); process.exit(0);
