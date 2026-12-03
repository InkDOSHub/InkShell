// Item SEC3 (light, CI Chromium): ?wisp= accepts only wss://; a non-default relay shows a banner (textContent) + a terminal note.
// No boot to a prompt is needed: the relay check runs at the start of the unkernel boot. usage: node tests/sec3-wisp.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(p).pipe(res);
}).listen(8125);

const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const rows = [];
const check = (ok, name) => { rows.push((ok ? 'OK   ' : 'FAIL ') + name); console.log((ok ? 'PASS ' : 'FAIL ') + name); };
const browser = await chromium.launch();
const note = /Network goes through a custom relay: /;
async function visit(q, waitRe) {
  const p = await browser.newPage();
  await p.goto('http://localhost:8125/index.html?mem=384&' + q);
  let s = '', banner = null;
  for (let i = 0; i < 300; i++) { // up to 60 s
    s = await p.evaluate(() => { try { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; } catch (e) { return ''; } }).then(strip);
    banner = await p.evaluate(() => { const e = document.getElementById('uk-relay-banner'); return e ? e.textContent : null; });
    if (waitRe.test(s)) break;
    await p.waitForTimeout(200);
  }
  await p.close();
  return { s, banner };
}
try {
  const d = await visit('', /\[ \.\. \] Machine:/);
  check(/Machine:/.test(d.s) && d.banner === null && !/custom relay|ignored/.test(d.s), 'default relay: no banner, no note');
  const c = await visit('wisp=' + encodeURIComponent('wss://example.invalid/'), /custom relay example\.invalid/);
  check(!!c.banner && c.banner.includes('Network goes through a custom relay: example.invalid'), 'wss://example.invalid/: banner with host');
  check(/custom relay example\.invalid/.test(c.s), 'wss://example.invalid/: terminal note');
  for (const bad of ['ws://x', 'javascript:alert(1)', 'https://example.invalid/', 'data:text/html,x']) {
    const r = await visit('wisp=' + encodeURIComponent(bad), /ignored/);
    check(/only wss:\/\/ relays are accepted/.test(r.s) && r.banner === null, bad + ': rejected, default relay, note, no banner');
  }
  const n = await visit('net=0&wisp=' + encodeURIComponent('wss://example.invalid/'), /Machine:/);
  check(n.banner === null && !/custom relay/.test(n.s), '?net=0: no relay, no banner');
} catch (e) { check(false, 'test crashed: ' + e.message); }
await browser.close(); srv.close();
const bad = rows.filter((r) => r.startsWith('FAIL')).length;
const sum = ['=== SUMMARY ===', ...rows, `${rows.length - bad}/${rows.length} OK [CI-Chromium]`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
process.exit(bad ? 1 : 0);
