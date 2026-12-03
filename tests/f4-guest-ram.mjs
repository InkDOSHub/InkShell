// Item F4: guest RAM cap A/B in WebKit. The MEM1 sequence (boot, apk add python3, ~60 MB wget, apk add nodejs, rest) + `memtest 820M`
// (the s3 D program) on the same runner with ?mem=384 (current default) vs ?mem=256 (and 320 once), reps interleaved. Per run: whole-sequence peak PSS
// (stages 1-5, without memtest), anon at that peak, sequence time, memtest rc + peak PSS + time. Gain rule: mean peak(384) - mean peak(256) >= 80 MB,
// every 256 run memtest rc 0, sequence time(256) <= 1.5x time(384). usage: BROWSER=webkit node tests/f4-guest-ram.mjs   [CI-WebKit]
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const pw = await import(process.env.PW || 'playwright');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8133);
const BASE = 'http://localhost:8133/index.html';
const ver0 = process.env.BROWSER || 'webkit';
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const T0 = Date.now(), say = (s) => console.log(`[${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

function classOf(args) {
  if (/^(bwrap|xdg-dbus-proxy|Xvfb|xvfb)/.test(args)) return null;
  if (WK) { if (/WebProcess/.test(args)) return 'web'; if (/NetworkProcess/.test(args)) return 'net'; if (/GPUProcess/.test(args)) return 'gpu'; return 'ui'; }
  const t = /--type=([\w-]+)/.exec(args);
  if (!t) return 'ui';
  if (t[1] === 'renderer') return 'web';
  if (t[1] === 'gpu-process') return 'gpu';
  if (t[1] === 'utility' && /network/i.test(args)) return 'net';
  return 'other';
}
// one sample: PSS by process class (smaps_rollup) + the web process(es) by mapping kind (smaps)
function sample() {
  const o = { ui: 0, web: 0, net: 0, gpu: 0, other: 0, total: 0, big: 0, code: 0, anon: 0, file: 0, bigList: [], topAnon: [] };
  let pids = [];
  try {
    for (const l of execSync('ps -eo pid=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(l);
      if (!m || !/chrom|headless_shell|WebKit|MiniBrowser|pw_run/i.test(m[2]) || /\bnode\b/.test(m[2])) continue;
      const c = classOf(m[2]);
      if (!c) continue;
      let kb = 0;
      try { kb = +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + m[1] + '/smaps_rollup', 'utf8')) || [0, 0])[1]; } catch (e) { continue; }
      o[c] += kb / 1024; o.total += kb / 1024;
      if (c === 'web') pids.push(m[1]);
    }
  } catch (e) {}
  for (const pid of pids) {
    try {
      let cur = null;
      const flush = () => {
        if (!cur) return; const mb = cur.pss / 1024;
        if (cur.anon && cur.size >= 256 * 1048576) { o.big += mb; if (mb >= 1) o.bigList.push(`${(cur.size / 1073741824).toFixed(1)}G:${Math.round(mb)}`); }
        else if (cur.anon && /x/.test(cur.perm)) o.code += mb;
        else if (cur.anon) { o.anon += mb; if (mb >= 8) o.topAnon.push(Math.round(mb)); }
        else o.file += mb;
      };
      for (const ln of fs.readFileSync('/proc/' + pid + '/smaps', 'utf8').split('\n')) {
        const h = /^([0-9a-f]+)-([0-9a-f]+)\s+(\S+)\s+\S+\s+\S+\s+(\d+)\s*(.*)$/.exec(ln);
        if (h) { flush(); cur = { size: Number(BigInt('0x' + h[2]) - BigInt('0x' + h[1])), perm: h[3], anon: h[4] === '0' && !/^\//.test(h[5]), pss: 0 }; continue; }
        const p = /^Pss:\s+(\d+)/.exec(ln); if (p && cur) cur.pss = +p[1];
      }
      flush();
    } catch (e) {}
  }
  for (const k of ['ui', 'web', 'net', 'gpu', 'other', 'total', 'big', 'code', 'anon', 'file']) o[k] = Math.round(o[k]);
  o.topAnon = o.topAnon.sort((a, b) => b - a).slice(0, 4);
  return o;
}


let isoUrl = null;
try {
  const idx = await (await fetch('http://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/')).text();
  const f = (/href="(alpine-virt-[\d.]+-x86_64\.iso)"/.exec(idx) || [])[1];
  if (f) isoUrl = `http://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/${f}`;
} catch (e) { say('public listing failed: ' + e.message); }

const lim = (pr, ms, what) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('page did not answer in ' + ms + ' ms: ' + what)), ms))]);
const MT = process.env.F4_MEMTEST || '820M';
const ORDER = (process.env.F4_ORDER || (process.env.F4_SEQ === '0' ? '384,256,320,384,256' : '384,256,384,256,320')).split(',').map(Number);
const DEADLINE = +(process.env.F4_DEADLINE_MIN || 100) * 60000; // do not start a run after this
const SEQ = process.env.F4_SEQ !== '0'; // F4_SEQ=0: memtest only, fresh boot per run (round 2: the sequence data is in)
const results = [];

async function runOnce(mem, rep) {
  const r = { mem, rep, err: '', seqMs: 0, boot: 0, peak: 0, peakStage: '-', anonAtPeak: 0, bigAtPeak: 0, mtRc: null, mtOk: false, mtPeak: 0, mtMs: 0, mtOut: '', stages: [] };
  const tl = []; let stage = 'boot';
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'f4-')), { viewport: { width: 1400, height: 900 } });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  p.on('crash', () => { r.err += 'page crashed; '; say('[page crash]'); });
  const text = () => lim(p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }), 30000, 'read the terminal').then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1200)); return null; } await p.waitForTimeout(250); } };
  let seq = 0;
  const sh = async (cmd, ms = 60000) => {
    const id = ++seq; await p.evaluate(() => term.clear());
    await p.evaluate((t) => send(t), `${cmd}; echo F4E${id}$((1+1))\r`);
    const s = await until(new RegExp(`^F4E${id}2\\s*$`, 'm'), ms);
    return s == null ? null : s.slice(0, s.search(new RegExp(`^F4E${id}2`, 'm'))).replace(/\s+/g, ' ');
  };
  const timer = setInterval(() => { try { const s = sample(); s.t = Math.round((Date.now() - T0) / 1000); s.stage = stage; tl.push(s); } catch (e) {} }, 2000);
  const peakOf = (a) => a.reduce((x, s) => (s.total > x.total ? s : x), { total: 0, anon: 0, big: 0, stage: '-' });
  async function stg(name, fn) {
    stage = name; const t0 = Date.now(), i0 = tl.length; let out = '';
    try { out = (await fn()) || ''; } catch (e) { out = 'ERR ' + (e && e.message || e); r.err += `${name}: ${out}; `; }
    const ms = Date.now() - t0; await p.waitForTimeout(2500);
    const pk = peakOf(tl.slice(i0)); r.stages.push({ name, ms, peak: pk.total });
    say(`[${TAG}] mem=${mem} rep${rep} ${name}: ${ms} ms; peak PSS ${pk.total} (Memory ${pk.big}, anon ${pk.anon}); ${out.slice(-90)}`);
    return ms;
  }
  const dog = setTimeout(() => { r.err += 'watchdog; '; say('WATCHDOG'); ctx.close().catch(() => {}); }, (SEQ ? 28 : 16) * 60000);
  try {
    const t0 = Date.now();
    await lim(p.goto(BASE + '?engine=unkernel&mem=' + mem), 60000, 'load');
    await lim(p.evaluate(() => { if (!w) $('start').click(); }), 30000, 'start');
    if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#\u21d2](?: |$)/m, 240000))) throw new Error('no prompt');
    r.boot = Date.now() - t0;
    await stg('1 boot + 10 s idle', async () => { await p.waitForTimeout(10000); return await sh('echo MT=$(awk \'/^MemTotal/ {print int($2/1024)}\' /proc/meminfo); cat /run/inksoc-swap /run/inksoc-zram 2>/dev/null | tr "\\n" " "', 30000); });
    if (SEQ) r.seqMs += await stg('2 apk add python3', () => sh('timeout 300 apk add --no-mirror python3 2>&1 | tail -n 1; echo rc=$?', 330000));
    if (SEQ && isoUrl) r.seqMs += await stg('3 wget ~60 MB', () => sh(`timeout 300 wget -q -O /dev/null ${isoUrl}; echo rc=$?`, 330000));
    if (SEQ) r.seqMs += await stg('4 apk add nodejs', () => sh('timeout 300 apk add --native nodejs 2>&1 | tail -n 1; echo rc=$?', 330000));
    if (SEQ) await stg('5 rest 20 s', async () => { await p.waitForTimeout(20000); });
    const pk = peakOf(tl); r.peak = SEQ ? pk.total : 0; r.idle = pk.total; r.peakStage = pk.stage; r.anonAtPeak = pk.anon; r.bigAtPeak = pk.big;
    // memtest 820M (the s3 D program): rc and its own peak PSS
    const i1 = tl.length; stage = 'memtest'; const t1 = Date.now();
    const o = await sh(`memtest ${MT} > /tmp/mt.log 2>&1; echo rc=$?; tail -n 2 /tmp/mt.log; dmesg 2>/dev/null | grep -iE 'oom|killed process' | tail -n 2; echo MA=$(awk '/^MemAvailable/ {print int($2/1024)}' /proc/meminfo)`, SEQ ? 1500000 : 720000);
    r.mtMs = Date.now() - t1; r.mtOut = (o || 'no answer').slice(-320);
    r.mtRc = (/rc=(\d+)/.exec(o || '') || [])[1] ?? null; r.mtOk = r.mtRc === '0' && /memtest OK/.test(o || '');
    r.mtPeak = peakOf(tl.slice(i1)).total;
    say(`[${TAG}] mem=${mem} rep${rep} memtest ${MT}: rc ${r.mtRc} ${r.mtOk ? 'OK' : 'FAIL'} ${Math.round(r.mtMs / 1000)} s peak PSS ${r.mtPeak}; ${r.mtOut.slice(-120)}`);
  } catch (e) { r.err += String(e && e.message || e); say('ERROR ' + (e && e.stack || e)); }
  clearInterval(timer); clearTimeout(dog);
  await ctx.close().catch(() => {});
  results.push(r);
}

const dog2 = setTimeout(() => { say('GLOBAL WATCHDOG'); finish(); }, 118 * 60000);
const rep = {};
for (const mem of ORDER) {
  if (Date.now() - T0 > DEADLINE) { say(`skip mem=${mem}: past the ${DEADLINE / 60000} min budget`); continue; }
  rep[mem] = (rep[mem] || 0) + 1;
  say(`=== run mem=${mem} rep${rep[mem]} ===`);
  try { await runOnce(mem, rep[mem]); } catch (e) { say('run failed: ' + e.message); }
}
clearTimeout(dog2);
finish();
function finish() {
  const by = (m) => results.filter((r) => r.mem === m && (SEQ ? r.peak > 0 : true));
  const mean = (a, k) => (a.length ? Math.round(a.reduce((s, r) => s + r[k], 0) / a.length) : null);
  const m384 = by(384), m256 = by(256);
  const gain = mean(m384, 'peak') != null && mean(m256, 'peak') != null ? mean(m384, 'peak') - mean(m256, 'peak') : null;
  const t384 = mean(m384, 'seqMs'), t256 = mean(m256, 'seqMs'), ratio = t384 && t256 ? +(t256 / t384).toFixed(2) : null;
  const mtAll = m256.length > 0 && m256.every((r) => r.mtOk);
  const win = SEQ && gain != null && gain >= 80 && mtAll && ratio != null && ratio <= 1.5;
  const sum = [
    `[${TAG}] ${SEQ ? (win ? 'GAIN' : 'NO GAIN') : 'MEMTEST-ONLY'} F4 guest RAM 256 vs 384 (${ver0}): whole-sequence peak PSS ${mean(m384, 'peak')} -> ${mean(m256, 'peak')} MB (gain ${gain} MB, rule >= 80); memtest ${MT} on 256: ${m256.length ? '' : 'no run '}${mtAll ? 'rc 0 all' : 'FAIL'}; seq time ${ratio}x (rule <= 1.5)`,
    ...results.map((r) => `[${TAG}] mem=${r.mem} rep${r.rep}: peak PSS ${r.peak} (${r.peakStage.slice(0, 14)}, anon ${r.anonAtPeak}, Memory ${r.bigAtPeak}); boot ${Math.round(r.boot / 1000)} s, seq ${Math.round(r.seqMs / 1000)} s; memtest rc ${r.mtRc} ${Math.round(r.mtMs / 1000)} s peak ${r.mtPeak} ${r.mtOk ? '' : r.mtOut.slice(-150)}${r.err ? ' ERR ' + r.err.slice(0, 80) : ''}`),
  ].join('\n');
  fs.writeFileSync('f4-summary.txt', sum + '\n');
  fs.writeFileSync('f4-results.json', JSON.stringify(results));
  say('=== SUMMARY ===\n' + sum);
  srv.close();
  process.exit(results.length ? 0 : 1);
}
