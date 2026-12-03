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
let ISO = false; // cross-origin isolated (COOP/COEP) like hub.inkdos.workers.dev: the program Worker uses the SharedArrayBuffer channel, no service worker
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<!doctype html><title>blank</title>'); return; }
  const h = { ...(ISO ? { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' } : {}), 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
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
const R = { checks: [], modes: {} };
const check = (name, ok, extra = '') => { R.checks.push({ name, ok }); say(`${ok ? 'OK  ' : 'FAIL'} ${name}${extra ? ' (' + extra + ')' : ''}`); };

const browser = await (WK ? webkit : chromium).launch();
const ver = browser.version();
let seq = 0;
async function runMode(mode, iso, control, flag = '') {
  ISO = iso;
  const M = (R.modes[mode] = {});
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  try {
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
    // PSS of a command: sampler around it
    async function withPss(fn) {
      const base = webPss(); let peak = base, stop = false;
      const sampler = (async () => { while (!stop) { peak = Math.max(peak, webPss()); await new Promise((x) => setTimeout(x, 400)); } })();
      const v = await fn(); stop = true; await sampler;
      return { v, base, peak, after: webPss(), d: peak - base };
    }
    await p.goto(BASE + '?engine=unkernel&mem=384');
    await p.evaluate(() => { if (!w) $('start').click(); });
    if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#\u21d2](?: |$)/m, 180000))) throw new Error('no prompt');
    const ready = await p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
    M.isolated = await p.evaluate(() => !!self.crossOriginIsolated);
    check(`[${mode}] catalog ready, crossOriginIsolated ${M.isolated}`, ready && (await p.evaluate(() => window.__uk.wasi)) === 'ready' && M.isolated === iso);
    await p.waitForTimeout(8000);
    let r;
    if (control) { // negative cases and the control (no bridge: the guest writes the same number of bytes itself)
      r = await sh('dl https://dl-cdn.alpinelinux.org/alpine/x.apk /tmp/x');
      check('dl refuses a host without CORS, rc 2, suggests wget', r.rc === 2 && /not on the list[\s\S]*wget/.test(r.out || ''), (r.out || '').trim().replace(/\s+/g, ' ').slice(0, 80));
      r = await sh('dl; echo; test -e /tmp/x || echo nofile');
      check('dl without arguments prints usage', /usage: dl \[-s\] URL/.test(r.out || '') && /nofile/.test(r.out || ''));
      await p.waitForTimeout(3000);
      const c = await withPss(() => sh(`dd if=/dev/urandom of=/tmp/ctl.bin bs=1M count=${Math.round((SIZE || 35e6) / 1048576)} 2>&1 | tail -1; rm -f /tmp/ctl.bin`, 200000));
      M.ctl = c; say(`[${TAG}] control (guest dd of the same size, no bridge): PSS ${c.base} -> peak ${c.peak} (+${c.d}) -> after ${c.after}`);
      await p.waitForTimeout(3000);
    }
    const t0 = Date.now();
    const m1 = await withPss(() => sh(`cd /tmp && dl ${flag} ${URL1} w.whl`, 280000));
    r = m1.v; M.pss = { base: m1.base, peak: m1.peak, after: m1.after, d: m1.d };
    const flat = (r.out || '').replace(/\s+/g, ' ');
    const m = /dl: \S+: (\d+) bytes \(([\d.]+) MB\) in ([\d.]+) s = ([\d.]+) MB\/s \(guest writes ([\d.]+) s, chunk (\d+) KB, (\w+)\)/.exec(flat);
    M.dl = m ? { bytes: +m[1], mb: +m[2], s: +m[3], mbs: +m[4], wr: +m[5], chunk: +m[6], how: m[7] } : null;
    say(`[${TAG}] [${mode}] dl output: ${flat.slice(-300)}`);
    check(`[${mode}] dl rc 0 and final line`, r.rc === 0 && !!M.dl, 'rc ' + r.rc);
    const sz = await sh('stat -c %s /tmp/w.whl; sha256sum /tmp/w.whl', 280000);
    M.gsha = (/\b([0-9a-f]{64})\b/.exec(sz.out || '') || [])[1];
    M.gsz = +(/^\s*(\d+)\s*$/m.exec(sz.out || '') || [0, 0])[1];
    check(`[${mode}] sha256 guest == runner`, M.gsha === SHA, (M.gsha || 'none').slice(0, 12) + ' vs ' + SHA.slice(0, 12));
    check(`[${mode}] size guest == runner`, !SIZE || M.gsz === SIZE, M.gsz + ' vs ' + SIZE);
    M.deliv = M.dl && M.dl.wr > 0 ? +(M.dl.mb / M.dl.wr).toFixed(1) : 0;
    check(`[${mode}] proof: end to end >= 3 MB/s`, !!M.dl && M.dl.mbs >= 3, (M.dl ? M.dl.mbs : 0) + ' MB/s');
    say(`[${TAG}] [${mode}] wall ${((Date.now() - t0) / 1000).toFixed(1)} s, PSS ${M.pss.base} -> peak ${M.pss.peak} -> after ${M.pss.after} MB`);
  } catch (e) { say(`ERROR [${mode}] ` + (e && e.stack || e)); M.err = String(e && e.message || e); }
  await ctx.close().catch(() => {});
}
await runMode('plain', false, true);   // like every other CI page test: no COOP/COEP, program calls through the service worker; 2 MB range requests
await runMode('plain-stream', false, false, '-s'); // one streamed request (round 2 behaviour)
await runMode('isolated', true, false); // like the real site (hub.inkdos.workers.dev): SharedArrayBuffer channel
await browser.close().catch(() => {});

const sum = ['=== SUMMARY ===', `D2 dl [${TAG} ${WK ? ver : ver}] ${URL1.split('/').pop().slice(0, 40)} ${(SIZE / 1048576).toFixed(1)} MB; sha256 runner ${SHA.slice(0, 12)}`];
for (const [k, M] of Object.entries(R.modes)) {
  if (M.dl) sum.push(`${k}: ${M.dl.mbs} MB/s end to end (${M.dl.s} s), guest writes ${M.dl.wr} s = ${M.deliv} MB/s, chunk ${M.dl.chunk} KB ${M.dl.how}; sha ${M.gsha ? M.gsha.slice(0, 12) : 'none'}`);
  else sum.push(`${k}: no final line ${M.err || ''}`.slice(0, 120));
  if (M.pss) sum.push(`${k}: web PSS ${M.pss.base} -> peak ${M.pss.peak} (+${M.pss.d} MB, ${(M.pss.d / (SIZE / 1048576)).toFixed(1)} B/B) -> after ${M.pss.after}${M.ctl ? '; control guest dd: +' + M.ctl.d : ''}`);
}
for (const c of R.checks.filter((c) => !c.ok)) sum.push('FAIL ' + c.name);
sum.push(`${R.checks.filter((c) => c.ok).length}/${R.checks.length} checks OK`);
const out = sum.slice(0, 15).join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### D2 dl\n```\n' + out + '\n```\n');
srv.close();
process.exit(R.checks.length && R.checks.every((c) => c.ok) ? 0 : 1);
