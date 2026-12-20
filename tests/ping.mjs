// item PING-TCP: ping on the unkernel page (a browser has no ICMP: HTTP round trips on port 80 through the relay).
// usage: BROWSER=webkit node tests/ping.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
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
}).listen(8139);
const checks = []; let err = '';
const ok = (name, pass, info) => { checks.push({ name, pass: !!pass, info }); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${info}`); };
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'ping-')), { viewport: { width: 1200, height: 900 } });
const p = ctx.pages()[0] || await ctx.newPage();
p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
p.on('dialog', (d) => d.accept().catch(() => {}));
const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
let n = 0;
async function run(cmd, ms) { // the end marker is built by the shell, so the typed line never matches it
  const k = ++n, t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo MC${k}-$((1+1))E\r`);
  let out = '';
  for (;;) { out = await screen(); if (out.includes(`MC${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
  return { out, s: Math.round((Date.now() - t0) / 100) / 10, done: out.includes(`MC${k}-2E`) };
}
const rc = (r, tag = 'RC') => (new RegExp(tag + '=(\\d+)').exec(r.out) || [])[1];
const tail = (r) => r.out.trim().split('\n').slice(-4).join(' | ').slice(0, 220);
try {
  const net = `&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}`;
  await p.goto(`http://localhost:8139/index.html?engine=unkernel${net}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  // a browser has no ICMP: ping times HTTP round trips on port 80 through the relay (CI relay: dl-cdn and www.cloudflare.com)
  let r = await run('ping -c 3 dl-cdn.alpinelinux.org; echo RC=$?', 90000);
  const times = [...r.out.matchAll(/reply from dl-cdn\.alpinelinux\.org: seq=\d time=([\d.]+) ms/g)].map((m) => +m[1]);
  ok('ping -c 3 HOST: 3 replies + Linux statistics', r.done && times.length === 3 && /3 packets transmitted, 3 received, 0% packet loss/.test(r.out) && /rtt min\/avg\/max\/mdev = [\d.]+\/[\d.]+\/[\d.]+\/[\d.]+ ms/.test(r.out) && /RC=0/.test(r.out), `${r.s} s, times ${times.join(' / ')} ms`);
  r = await run('ping -c 1 -W 5 dl-cdn.alpinelinux.org >/dev/null 2>&1; echo RC=$?', 60000);
  ok('ping -c 1 -W 5 (COMPAT form) exit 0', r.done && /RC=0/.test(r.out), tail(r));
  r = await run('ping -c 1 -W 2 nonexistent.invalid; echo RC=$?', 60000);
  ok('no answer: 100% loss, hint, exit 1', r.done && /1 packets transmitted, 0 received, 100% packet loss/.test(r.out) && /no HTTP answer/.test(r.out) && /RC=1/.test(r.out) && r.s < 15, `${r.s} s, ${tail(r)}`);
  r = await run('ping; echo RA=$?; ping -i 0.1 -c 1 x; echo RB=$?; ping --help | head -n 1', 30000);
  ok('usage errors exit 2, --help', r.done && /RA=2/.test(r.out) && /RB=2/.test(r.out) && /minimal interval/.test(r.out) && /usage: ping/.test(r.out), tail(r));
  // Ctrl-C ends it with the statistics, as on Linux
  await p.evaluate(() => term.clear());
  await p.evaluate(() => send('clear; ping www.cloudflare.com\r'));
  await p.waitForTimeout(6000);
  await p.evaluate(() => send('\x03'));
  await p.waitForTimeout(3000);
  const sc = await screen();
  r = await run('echo after', 20000);
  ok('Ctrl-C: statistics, prompt back', r.done && /--- www\.cloudflare\.com ping statistics ---/.test(sc + r.out) && /packets transmitted, [1-9]\d* received/.test(sc + r.out), (/(\d+ packets transmitted.*)/.exec(sc + r.out) || ['none'])[1]);
  r = await run('echo H=$(inksoc-help ping | grep -c "ping HOST")$(man ping 2>&1 | grep -c "ping HOST")', 30000);
  ok('help ping / man ping', r.done && /H=11/.test(r.out), (/H=\d*/.exec(r.out) || ['H=?'])[0]);
} catch (e) { err = String(e && e.stack || e).slice(0, 300); }
const good = checks.filter((c) => c.pass).length, all = !err && checks.length > 0 && good === checks.length;
const sum = ['=== SUMMARY ===', `${TAG} PING-TCP: ping HOST, statistics, no answer, Ctrl-C, help`, ...checks.map((c) => `${c.pass ? 'OK  ' : 'FAIL'} ${c.name}: ${c.info}`),
  `RESULT ${all ? 'OK' : 'FAIL'} ${good}/${checks.length}${err ? '; ERROR ' + err : ''}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await ctx.close(); srv.close(); process.exit(all ? 0 : 1);
