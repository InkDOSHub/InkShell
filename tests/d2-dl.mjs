// (round 1)
// Item D2: the guest command `dl URL OUT` (browser fetch streamed into a guest file in ~1 MB chunks) on the booted terminal page.
// Checks: MB/s end to end (proof step: < 3 MB/s = travado), sha256 in the guest == the runner's (d2-sha.txt), web-process PSS peak
// while it runs, a host that is not allowlisted gets a clear error. Numbers [CI-WebKit]. usage: BROWSER=webkit node tests/d2-dl.mjs
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const PORT = 8129;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<!doctype html><title>blank</title>'); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const size = fs.statSync(p).size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);
const BASE = `http://localhost:${PORT}/index.html`;
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const rd = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) { return ''; } };
const URL1 = rd('d2-url.txt'), SHA = rd('d2-sha.txt').split(/\s+/)[0], SIZE = +rd('d2-size.txt') || 0;
if (!URL1 || !SHA) { say('FAIL: d2-url.txt / d2-sha.txt missing (the workflow step before this one makes them)'); process.exit(1); }

function webPss() { // MB, web content process(es)
  let kb = 0;
  try {
    for (const l of execSync('ps -eo pid=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(l);
      if (!m || /\bnode\b/.test(m[2]) || !/WebProcess|--type=renderer/.test(m[2]) || /^(bwrap|xdg-dbus-proxy)/.test(m[2])) continue;
      try { kb += +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + m[1] + '/smaps_rollup', 'utf8')) || [0, 0])[1]; } catch (e) {}
    }
  } catch (e) {}
  return Math.round(kb / 1024);
}
const R = { checks: [] };
const check = (name, ok, extra = '') => { R.checks.push({ name, ok }); say(`${ok ? 'OK  ' : 'FAIL'} ${name}${extra ? ' (' + extra + ')' : ''}`); };

const browser = await (WK ? webkit : chromium).launch();
const ver = browser.version();
let seq = 0;
try {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-2500)); return null; } await p.waitForTimeout(500); } };
  const send = (t) => p.evaluate((t) => send(t), t);
  async function sh(cmd, ms = 300000) { // one shell line: its output between markers + exit code
    const id = 'q' + (++seq);
    await p.evaluate(() => term.clear());
    await send(`echo ${id}-a; ${cmd}; echo ${id}-rc=$?\r`);
    const s = await until(new RegExp(id + '-rc=\\d+\\s*\\n'), ms);
    if (!s) return { out: null, rc: -1 };
    const a = s.lastIndexOf(id + '-a\n'), b = s.lastIndexOf(id + '-rc=');
    return { out: s.slice(a >= 0 ? a + id.length + 3 : 0, b), rc: +(/-rc=(\d+)/.exec(s.slice(b)) || [0, -1])[1] };
  }
  await p.goto(BASE + '?engine=unkernel&mem=384');
  await p.evaluate(() => { if (!w) $('start').click(); });
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000))) throw new Error('no prompt');
  const ready = await p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
  check('catalog ready', ready && (await p.evaluate(() => window.__uk.wasi)) === 'ready');
  await p.waitForTimeout(8000);

  // negative cases first (cheap)
  let r = await sh('dl https://dl-cdn.alpinelinux.org/alpine/x.apk /tmp/x');
  check('dl refuses a host without CORS, rc 2, suggests wget', r.rc === 2 && /not on the list[\s\S]*wget/.test(r.out || ''), (r.out || '').trim().replace(/\s+/g, ' ').slice(0, 80));
  r = await sh('dl; echo; test -e /tmp/x || echo nofile');
  check('dl without arguments prints usage', /usage: dl URL/.test(r.out || '') && /nofile/.test(r.out || ''));

  // the main run, with a PSS sampler
  await p.waitForTimeout(3000);
  const base = webPss();
  let peak = base, stop = false;
  const sampler = (async () => { while (!stop) { peak = Math.max(peak, webPss()); await new Promise((x) => setTimeout(x, 400)); } })();
  const t0 = Date.now();
  r = await sh(`cd /tmp && dl ${URL1} w.whl`, 280000);
  const wall = (Date.now() - t0) / 1000;
  stop = true; await sampler;
  const after = webPss();
  const flat = (r.out || '').replace(/\s+/g, ' ');
  const m = /dl: \S+: (\d+) bytes \(([\d.]+) MB\) in ([\d.]+) s = ([\d.]+) MB\/s \(guest writes ([\d.]+) s, chunk (\d+) KB\)/.exec(flat);
  R.dl = m ? { bytes: +m[1], mb: +m[2], s: +m[3], mbs: +m[4], wr: +m[5], chunk: +m[6] } : null;
  say(`[${TAG}] dl output: ${flat.slice(-400)}`);
  check('dl rc 0 and final line', r.rc === 0 && !!R.dl, 'rc ' + r.rc);
  const sz = await sh('stat -c %s /tmp/w.whl; sha256sum /tmp/w.whl', 280000);
  const gsha = (/\b([0-9a-f]{64})\b/.exec(sz.out || '') || [])[1];
  const gsz = +(/^\s*(\d+)\s*$/m.exec(sz.out || '') || [0, 0])[1];
  R.gsha = gsha; R.gsz = gsz;
  check('sha256 in the guest == runner curl', gsha === SHA, (gsha || 'none').slice(0, 12) + ' vs ' + SHA.slice(0, 12));
  check('size in the guest == runner', !SIZE || gsz === SIZE, gsz + ' vs ' + SIZE);
  R.pss = { base, peak, after, d: peak - base };
  const dlMbs = R.dl ? R.dl.mbs : 0, deliv = R.dl && R.dl.wr > 0 ? +(R.dl.mb / R.dl.wr).toFixed(1) : 0;
  R.deliv = deliv;
  check('proof: end-to-end >= 3 MB/s', dlMbs >= 3, dlMbs + ' MB/s');
  check('PSS peak delta < half the file (not buffered)', R.dl ? R.pss.d < R.dl.mb / 2 : false, '+' + R.pss.d + ' MB');
  say(`[${TAG}] wall ${wall.toFixed(1)} s, PSS ${base} -> peak ${peak} -> after ${after} MB`);
  await ctx.close();
} catch (e) { say('ERROR ' + (e && e.stack || e)); R.err = String(e && e.message || e); }
await browser.close().catch(() => {});

const sum = ['=== SUMMARY ==='];
sum.push(`D2 dl [${TAG} ${ver}] ${URL1.split('/').pop().slice(0, 50)}`);
if (R.dl) sum.push(`dl end to end: ${R.dl.mbs} MB/s (${R.dl.mb} MB in ${R.dl.s} s); guest writes ${R.dl.wr} s = ${R.deliv} MB/s delivery; chunk ${R.dl.chunk} KB`);
else sum.push('dl: no final line');
sum.push(`sha256 guest ${R.gsha ? R.gsha.slice(0, 16) : 'none'} / runner ${SHA.slice(0, 16)}; size ${R.gsz} / ${SIZE}`);
if (R.pss) sum.push(`web PSS: ${R.pss.base} -> peak ${R.pss.peak} (+${R.pss.d} MB) -> after ${R.pss.after} MB [target +<= ${R.dl ? 2 * R.dl.chunk / 1024 : 2} MB]`);
for (const c of R.checks) sum.push(`${c.ok ? 'OK  ' : 'FAIL'} ${c.name}`);
if (R.err) sum.push('ERROR ' + R.err.slice(0, 150));
const out = sum.slice(0, 15).join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### D2 dl\n```\n' + out + '\n```\n');
srv.close();
process.exit(R.checks.length && R.checks.every((c) => c.ok) && !R.err ? 0 : 1);
