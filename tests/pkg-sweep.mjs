// Item PKG-SWEEP: which unmodified Alpine packages install and work in the terminal, and why the others do not.
// List: tests/pkg-sweep/packages.txt (one line per test: a small real use with a checked output). tests/pkg-sweep/sweep.sh runs
// each line in a clean Alpine root, first in a native Alpine container, then in the page's Linux. A line that also fails
// natively is "not judged" (our test is wrong or the package is). Both sides get the packages from a small caching mirror of
// dl-cdn here (host mirror.test over a local Wisp relay), so the public relay is not loaded and a download failure is told apart.
// Failures of the first pass are tried again after a page reload with a new root (3 times the time if it was busy at the limit).
// usage: SHARD=1/8 [ONLY=jq,git] [BROWSER=chromium|webkit] [NATIVE=0] [DOCKER_ARGS='--privileged'] node tests/pkg-sweep.mjs
//        node tests/pkg-sweep.mjs --merge DIR   (all pkg-sweep-*.json in DIR -> totals and tables, Markdown)
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const DIR = 'tests/pkg-sweep', REPO = 'https://dl-cdn.alpinelinux.org/alpine/v3.24', MIR = +(process.env.PORT0 || 8171), PORT = MIR + 1, RELAY = MIR + 2;
const list = fs.readFileSync(`${DIR}/packages.txt`, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l, i) => { const [cat, pk, want] = l.split('|'); return { n: i + 1, cat, name: pk.split(' ')[0], pk, want }; });

// ---- why it failed (first rule that fits)
const SIG = { 132: 'SIGILL', 133: 'SIGTRAP', 134: 'SIGABRT', 135: 'SIGBUS', 136: 'SIGFPE', 137: 'SIGKILL', 139: 'SIGSEGV' };
function judge(r) { // r: { irc, rc, match, ev, hang }
  const e = (r.ev || []).join('\n');
  if (r.hang) return ['fail', 'terminal stopped answering'];
  if (r.irc !== 0) {
    if (/no such package|unable to select/i.test(e)) return ['norepo', 'not in the repository'];
    if (/No space left/i.test(e)) return ['fail', 'disk full during install'];
    if (/temporary error|network|I\/O error|connection|Host is|timed out|BAD signature|unexpected end of file|UNTRUSTED/i.test(e)) return ['net', 'download failed'];
    return ['fail', r.irc === 143 || r.irc === 124 || r.irc === 137 ? 'install timeout' : 'install error'];
  }
  if (r.rc === 0 && r.match) return ['ok', ''];
  const s = SIG[r.rc] || Object.entries({ SIGSEGV: /Segmentation fault|signal 11|SIGSEGV/i, SIGILL: /Illegal instruction|SIGILL/i, SIGABRT: /\bAborted\b|SIGABRT/, SIGBUS: /Bus error|SIGBUS/i, SIGTRAP: /Trace\/breakpoint trap/i }).find(([, x]) => x.test(e))?.[0];
  if (/out of memory|cannot allocate|ENOMEM|oom-kill|Killed process/i.test(e)) return ['fail', 'memory'];
  if (s && r.rc !== 137) return ['fail', `crash (${s})`];
  if (r.rc === 124 || r.rc === 143 || r.rc === 137) return ['fail', r.cpu == null || r.ts == null ? 'timeout' : r.cpu > r.ts * 0.6 ? 'timeout, busy (too slow or a loop)' : 'timeout, idle (stuck waiting)'];
  if (/No space left/i.test(e)) return ['fail', 'disk full'];
  if (/not implemented|ENOSYS|not supported|unsupported|not permitted|EPERM|EINVAL|Invalid argument|No such device|Protocol not available/i.test(e)) return ['fail', 'missing syscall or feature'];
  return ['fail', r.match ? 'exit code' : 'wrong output'];
}
const parse = (t, n) => {
  const m = new RegExp(`^PSW ${n} (\\d+) ([\\d.]+) (\\S+) (\\S+) (\\S+) (\\d+)(?: (\\d+))?`, 'm').exec(t); if (!m) return null;
  return { irc: +m[1], is: +m[2], rc: m[3] === '-' ? null : +m[3], ts: m[4] === '-' ? null : +m[4], match: m[5] === 'yes', free: +m[6], cpu: m[7] ? +m[7] : null, ev: t.split('\n').filter((l) => l.startsWith('EV ')).map((l) => l.slice(3)) };
};

if (process.argv[2] === '--merge') {
  const all = fs.readdirSync(process.argv[3], { recursive: true }).filter((f) => /pkg-sweep-.*\.json$/.test(f)).flatMap((f) => JSON.parse(fs.readFileSync(path.join(process.argv[3], f), 'utf8'))).sort((a, b) => a.n - b.n);
  const by = (s) => all.filter((r) => r.state === s), esc = (s) => String(s).replace(/\|/g, '\\|').replace(/`/g, "'");
  console.log(`tests ${all.length} of ${list.length}; ok ${by('ok').length} (${by('ok').filter((r) => r.retried).length} only on the second try); failed ${by('fail').length}; not judged ${by('native').length}; download ${by('net').length}; not in the repository ${by('norepo').length}; no result ${by('none').length}`);
  const c = {}; for (const r of by('fail')) (c[r.why] ||= []).push(r);
  console.log('\n| Cause | Packages | Which |\n|---|---|---|');
  const cs = Object.entries(c).sort((a, b) => b[1].length - a[1].length); for (const [k, v] of cs) console.log(`| ${k} | ${v.length} | ${v.map((r) => r.name).join(', ')} |`);
  for (const [k, v] of cs) { console.log(`\n### ${k} (${v.length})\n\n| Package | rc | Test s | Native s | Evidence |\n|---|---|---|---|---|`); for (const r of v) console.log(`| ${r.name} | ${r.rc ?? 'install ' + r.irc} | ${r.ts ?? '-'} | ${r.native?.ts ?? '-'} | ${esc((r.ev || []).slice(-4).join(' / ').slice(0, 400))} |`); }
  for (const s of ['native', 'net', 'norepo', 'none']) if (by(s).length) { console.log(`\n### ${s}\n`); for (const r of by(s)) console.log(`- ${r.name}: ${esc((r.native?.ev || r.ev || []).slice(-3).join(' / ').slice(0, 300))}`); }
  process.exit(0);
}

const [SH, OF] = (process.env.SHARD || '1/1').split('/').map(Number), only = (process.env.ONLY || '').split(',').filter(Boolean);
const mine = list.filter((r) => only.length ? only.includes(r.name) : (r.n - 1) % OF === SH - 1);
const WK = process.env.BROWSER === 'webkit', TAG = `[${WK ? 'CI-WebKit' : 'CI-Chromium'} ${process.arch}]`;
const TMO = +(process.env.TMO || 300), ITMO = +(process.env.ITMO || 900), LIMIT = +(process.env.LIMIT_MIN || 100) * 60000, T0 = Date.now(), OUT = `${process.env.OUT || "."}/pkg-sweep-${SH}.json`;
const save = () => fs.writeFileSync(OUT, JSON.stringify(mine, null, 1));

// ---- caching mirror (plain http; apk checks the signatures) and the page's own files
const CACHE = process.env.CACHE || fs.mkdtempSync(path.join(os.tmpdir(), 'psw-')), busy = new Map(), badUrls = new Set();
const get = (u) => {
  const f = path.join(CACHE, u.replace(/\W+/g, '_')); if (fs.existsSync(f)) return Promise.resolve(f);
  if (!busy.has(u)) busy.set(u, (async () => {
    for (let k = 1; ; k++) {
      try { const r = await fetch(REPO + u, { signal: AbortSignal.timeout(300000) }); if (r.status === 404) return null; if (!r.ok) throw new Error('HTTP ' + r.status); fs.writeFileSync(f + '.t', Buffer.from(await r.arrayBuffer())); fs.renameSync(f + '.t', f); return f; }
      catch (e) { console.log(`MIRROR ${u} try ${k}: ${String(e).slice(0, 100)}`); if (k >= 4) { badUrls.add(u); return null; } await new Promise((r) => setTimeout(r, 3000 * k)); }
    }
  })().finally(() => busy.delete(u)));
  return busy.get(u);
};
const mir = http.createServer(async (q, s) => { const u = decodeURIComponent(q.url).replace(/^\/alpine\/v3\.24/, ''); const f = /^\/[\w./+~%-]+$/.test(u) && !u.includes('..') ? await get(u) : null; if (!f) { s.writeHead(badUrls.has(u) ? 502 : 404); s.end(); return; } s.writeHead(200, { 'content-length': fs.statSync(f).size }); fs.createReadStream(f).pipe(s); }).listen(MIR, '127.0.0.1');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' }, root = process.cwd();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store', 'accept-ranges': 'bytes' };
  if (u.pathname === '/uk-relay.js') { // test only: let the page use the local ws:// relay (as tests/netresume.mjs)
    const a = "u.protocol !== 'wss:' || !u.hostname", s = fs.readFileSync(p, 'utf8'); if (s.split(a).length !== 2) throw new Error('uk-relay.js relay check not found');
    const o = s.replace(a, () => "(u.protocol !== 'wss:' && !(u.protocol === 'ws:' && u.hostname === 'localhost')) || !u.hostname");
    res.writeHead(200, { ...h, 'content-length': Buffer.byteLength(o) }); res.end(o); return;
  }
  const size = fs.statSync(p).size, m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) { const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1; res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 }); fs.createReadStream(p, { start: a, end: b }).pipe(res); }
  else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);

// ---- native side: a new container per line, 4 at a time (packages are fetched here once, the guest reads the cache)
if (!/^(0|mirror)$/.test(process.env.NATIVE || '')) {
  const args = (process.env.DOCKER_ARGS || '').split(' ').filter(Boolean), q = [...mine];
  const nat = (r) => new Promise((done) => execFile('docker', ['run', '--rm', '--init', '--network', 'host', ...args, '-v', `${root}/${DIR}:/sweep:ro`, 'alpine:3.24', 'sh', '-c',
    `printf 'http://127.0.0.1:${MIR}/main\\nhttp://127.0.0.1:${MIR}/community\\n' > /etc/apk/repositories; apk add -q busybox-extras util-linux-misc >/dev/null 2>&1; export TERM=xterm USER=root HOME=/root LANG=C.UTF-8; sh /sweep/sweep.sh one ${r.n} 120`], { timeout: 1200000, maxBuffer: 1 << 24 }, (e, so, se) => done(parse(so, r.n) || { irc: -1, ev: [String(se || e).slice(-300)] })));
  // --network host: two lines that open the same port must not run together, so lines with a server run alone
  const servers = q.filter((r) => /^(net|db|devops)$/.test(r.cat) || /requests/.test(r.name)), rest = q.filter((r) => !servers.includes(r));
  const step = async (r) => { r.native = await nat(r); if (judge(r.native)[0] === 'net') r.native = await nat(r); const j = judge(r.native); if (j[0] !== 'ok') console.log(`NATIVE ${r.n} ${r.name}: ${j.join(' ')} rc ${r.native.rc} | ${r.native.ev.slice(-3).join(' / ')}`); };
  await Promise.all([servers, rest, rest, rest].map(async (a) => { while (a.length) await step(a.shift()); }));
  console.log(`native: ${mine.filter((r) => judge(r.native)[0] === 'ok').length}/${mine.length} OK, ${Math.round((Date.now() - T0) / 1000)} s`); save();
}
if (process.env.NATIVE === 'mirror') await new Promise(() => {}); // only the mirror, to try lines by hand
if (process.env.NATIVE === 'only') { mir.close(); srv.close(); process.exit(0); }

// ---- the page's Linux
const { WebSocketServer } = await import('ws'), pw = await import(process.env.PW || 'playwright');
new WebSocketServer({ port: RELAY }).on('connection', (ws) => { // Wisp v1: mirror.test:80 = the mirror above, everything else refused
  const pk = (t, id, body) => { const b = Buffer.alloc(5 + body.length); b[0] = t; b.writeUInt32LE(id, 1); Buffer.from(body).copy(b, 5); if (ws.readyState === 1) ws.send(b); }, st = new Map();
  const cont = (id) => { const c = Buffer.alloc(4); c.writeUInt32LE(1024); pk(3, id, c); }; cont(0);
  ws.on('message', (d) => {
    const b = Buffer.from(d); if (b.length < 5) return; const id = b.readUInt32LE(1);
    if (b[0] === 1) {
      if (b[5] !== 1 || b.subarray(8).toString() !== 'mirror.test') { pk(4, id, [0x42]); return; }
      const s = net.connect(MIR, '127.0.0.1'); st.set(id, s); s.n = 0;
      s.on('data', (x) => { for (let i = 0; i < x.length; i += 16384) pk(2, id, x.subarray(i, i + 16384)); if (ws.bufferedAmount > 4 << 20) { s.pause(); const t = setInterval(() => { if (ws.bufferedAmount < 1 << 20) { clearInterval(t); s.resume(); } }, 5); } });
      s.on('error', () => {}); s.on('close', () => { if (st.delete(id)) pk(4, id, [2]); });
    } else if (b[0] === 2 && st.has(id)) { const s = st.get(id); s.write(b.subarray(5)); if (++s.n % 256 === 0) cont(id); } else if (b[0] === 4) { const s = st.get(id); st.delete(id); s?.destroy(); }
  });
  ws.on('close', () => { for (const s of st.values()) s.destroy(); });
});
let ctx = null, p = null, n = 0, guest = '', err = '';
const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (!l) continue; const t = l.translateToString(true); s += (l.isWrapped ? '' : '\n') + t; } return s; });
async function run(cmd, ms) {
  const k = ++n, t0 = Date.now(); let out = '';
  await p.evaluate(() => term.clear()); await p.evaluate((t) => send(t), `clear; ${cmd}; echo SW${k}-$((1+1))E\r`);
  for (;;) { out = await screen(); if (out.includes(`SW${k}-2E`)) return { out, done: true }; if (Date.now() - t0 > ms) return { out, done: false }; await p.waitForTimeout(300); }
}
async function boot() {
  if (ctx) await ctx.close().catch(() => {});
  ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'ps-')), { headless: process.env.HEADED !== '1', viewport: { width: 1200, height: 900 } });
  p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200))); p.on('dialog', (d) => d.accept().catch(() => {}));
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&wisp=${encodeURIComponent(`ws://localhost:${RELAY}/`)}${process.env.QUERY || ''}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 300000, polling: 500 }); await p.waitForTimeout(3000);
  for (let i = 0; i < 20 && !(await run('echo READY$((40+2))', 20000)).out.includes('READY42'); i++) await p.waitForTimeout(2000);
  if (process.env.DEBUG_CMD) { console.log((await run(process.env.DEBUG_CMD, 300000)).out); }
  await run('mkdir -p /sweep', 20000);
  for (const f of ['sweep.sh', 'lib.sh', 'packages.txt']) await p.evaluate(([t, f]) => w.postMessage({ type: 'put', name: '/sweep/' + f, file: new File([t], f) }), [fs.readFileSync(`${DIR}/${f}`, 'utf8'), f]);
  await p.waitForTimeout(2000);
  const r = await run(`sh /sweep/sweep.sh root http://mirror.test/alpine/v3.24`, 600000), m = /PSWROOT ok (.*)/.exec(r.out);
  if (!m) throw new Error('no clean root: ' + r.out.trim().slice(-400)); guest = m[1].trim(); console.log('guest root:', guest);
}
async function guestRun(r, tmo) {
  const o = await run(`ITMO=${ITMO} sh /sweep/sweep.sh guest ${r.n} ${tmo} > /tmp/res.txt 2>&1; cat /tmp/res.txt`, (ITMO + tmo + 120) * 1000), g = parse(o.out, r.n);
  if (o.done && g) return g;
  console.log('NO ANSWER ' + r.name + ' done=' + o.done + ' ' + o.out.trim().slice(-300)); await boot(); return { hang: !o.done, irc: 0, ev: o.out.trim().split('\n').slice(-6) };
}
const put = (r, g) => { [r.state, r.why] = judge(g); const { irc, is, rc, ts, free, cpu, ev, hang } = g; Object.assign(r, { irc, is, rc, ts, free, cpu, ev, hang }); };
try {
  await boot();
  const todo = mine.filter((r) => { if (!r.native || judge(r.native)[0] === 'ok') return true; const j = judge(r.native)[0]; r.state = j === 'norepo' || j === 'net' ? j : 'native'; return false; });
  for (const pass of [1, 2]) {
    const a = pass === 1 ? todo : todo.filter((r) => r.state === 'fail' || r.state === 'net');
    if (pass === 2 && a.length) await boot();
    for (const r of a) {
      if (Date.now() - T0 > LIMIT) { if (!r.state) r.state = 'none'; continue; }
      const old = pass === 2 ? { state: r.state, why: r.why, rc: r.rc, ev: r.ev } : null; put(r, await guestRun(r, pass === 2 && /^timeout, busy/.test(r.why) ? TMO * 3 : TMO)); if (old) { r.first = old; r.retried = true; }
      console.log(`${pass}: ${r.n} ${r.name}: ${r.state} ${r.why} | install ${r.is} s, test ${r.ts} s (native ${r.native?.ts ?? '-'}), cpu ${r.cpu} s, rc ${r.rc}, ${r.free} MB free${r.state === 'ok' ? '' : '\n   ' + r.ev.join('\n   ')}`); save();
    }
  }
} catch (e) { err = String(e && e.stack || e).slice(0, 400); console.log('ERROR', err); }
for (const r of mine) r.state ||= 'none';
save();
const c = (s) => mine.filter((r) => r.state === s);
console.log(`\n=== SUMMARY ===\n${TAG} PKG-SWEEP shard ${SH}/${OF}, guest ${guest}, ${Math.round((Date.now() - T0) / 60000)} min`);
console.log(`tests ${mine.length}: ok ${c('ok').length}, failed ${c('fail').length}, not judged (fails natively too) ${c('native').length}, download ${c('net').length}, not in the repository ${c('norepo').length}, no result ${c('none').length}`);
for (const r of c('fail')) console.log(`FAIL ${r.name}: ${r.why}; ${(r.ev || []).slice(-2).join(' / ').slice(0, 250)}`);
for (const s of ['native', 'net', 'norepo', 'none']) if (c(s).length) console.log(`${s}: ${c(s).map((r) => r.name).join(' ')}`);
console.log(err ? `RESULT FAIL; ERROR ${err}` : 'RESULT OK (measure)'); // a failing package is a finding, not a red job
if (ctx) await ctx.close().catch(() => {});
process.exit(err ? 1 : 0);
