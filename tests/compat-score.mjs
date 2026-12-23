// item COMPAT-SCORE (owner 19/12, "medir"): how close the terminal is to Linux and to the macOS Terminal, measured.
// Puts tests/compat/compat.sh into the guest and runs it twice: out of the box, then with --install (apk add of the missing
// packages, through the CI relay, which reaches dl-cdn.alpinelinux.org). Each line: OK / FAIL / MISS (apk:PKG).
// usage: BROWSER=webkit node tests/compat-score.mjs   (INSTALL=0: only the first run)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REAL_HEADERS, mustBeIsolated } from './real-headers.mjs';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { ...REAL_HEADERS, 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8137);
let err = '', out1 = '', out2 = '';
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'compat-')), { viewport: { width: 1200, height: 900 } });
const p = ctx.pages()[0] || await ctx.newPage();
p.on('dialog', (d) => d.accept().catch(() => {}));
const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
const KEPT = ['~/.local/share/node', '~/.compat-node.*', '/tmp/compat.[0-9]*', '/usr/local/bin/cc', '/sbin/rc-service'];
for (const x of ['python3', 'zsh', 'rsync', 'htop', 'ssh']) KEPT.push('/usr/bin/' + x);
const LEFT = `echo LEFT=$(ls -d ${KEPT.join(' ')} 2>/dev/null | wc -l)`;
let n = 0;
async function run(cmd, ms) {
  const k = ++n, t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo CS${k}-$((1+1))E\r`);
  let out = '';
  for (;;) { out = await screen(); if (out.includes(`CS${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(1000); }
  return { out, s: Math.round((Date.now() - t0) / 1000), done: out.includes(`CS${k}-2E`) };
}
const grab = async (f) => (await run(`cat ${f}`, 60000)).out.split('\n').filter((l) => /^(linux|mac|os|first) |^COMPAT|^--- |^(OK|ERROR|WARNING|apk|clang|wget)[: ]|failed|retrying|^(df|tar|gzip)[: ]|space|error/i.test(l)).join('\n');
try {
  await p.goto(`http://localhost:8137/index.html?engine=unkernel&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await mustBeIsolated(p);
  await p.waitForTimeout(3000);
  const sh = fs.readFileSync(path.join(root, process.env.GUEST || 'tests/compat/compat.sh'), 'utf8');
  await p.evaluate((t) => w.postMessage({ type: 'put', name: '/tmp/compat.sh', file: new File([t], 'compat.sh') }), sh);
  await p.waitForTimeout(3000);
  if (process.env.GUEST) { // another script of tests/compat instead of the score, right after the start
    const s = await run('sh /tmp/compat.sh', 900000), m = /^FIRST-USE (\d+) of (\d+)$/m.exec(s.out);
    console.log(s.out.split('\n').filter((l) => /^(OK|FAIL|=== |FIRST-USE)/.test(l)).join('\n') + `\n${TAG} RESULT ${m && m[1] === m[2] ? 'OK' : 'FAIL'}`);
    await ctx.close(); process.exit(m && m[1] === m[2] ? 0 : 1);
  }
  if (process.env.DEBUG_CMD) { const d = await run(process.env.DEBUG_CMD, +(process.env.DEBUG_MS || 120000)); console.log('DEBUG:\n' + d.out.trim()); throw new Error('debug only'); }
  console.log((await run('df -m /tmp /root; free -m', 60000)).out.trim());
  // out of the box = with the programs of PREINSTALL, which the page adds once the terminal has been quiet for 4 s. Without
  // this wait the test raced it, and the same page gave 102 to 113 of 122
  const t0 = Date.now(), WANT = 10;
  let ready = 0;
  while (ready < WANT && Date.now() - t0 < 180000) {
    await p.waitForTimeout(8000);
    const seen = await run('echo READY=$(cat /var/lib/inksoc-wasm/.preinstalled 2>/dev/null | wc -l)', 60000);
    ready = +(/READY=(\d+)/.exec(seen.out)?.[1] || 0);
  }
  console.log(`${ready >= WANT ? 'OK  ' : 'WARN'} ${ready}/${WANT} everyday programs ready after ${Math.round((Date.now() - t0) / 1000)} s`);
  let r = await run('sh /tmp/compat.sh > /tmp/c1.txt 2>&1; tail -n 1 /tmp/c1.txt', 600000);
  console.log(`plain run ${r.s} s`); out1 = await grab('/tmp/c1.txt');
  // a test must not fill somebody's disk: no Node.js (232 MB) in the home folder, no program that installed itself, no work folder
  const left = /LEFT=(\d+)/.exec((await run(LEFT, 60000)).out);
  const clean = left && left[1] === '0';
  console.log(`${clean ? 'OK  ' : 'FAIL'} the plain run left nothing on the disk: ${left ? left[1] : '?'} files or folders`);
  if (!clean) err = 'the plain run left files on the disk';
  if (process.env.INSTALL !== '0') { r = await run('sh /tmp/compat.sh --install > /tmp/c2.txt 2>&1; tail -n 1 /tmp/c2.txt', 2700000); console.log(`install run ${r.s} s`); out2 = await grab('/tmp/c2.txt'); }
} catch (e) { err = String(e && e.stack || e).slice(0, 300); }
const s1 = (/^COMPAT.*$/m.exec(out1) || [''])[0], s2 = (out2.match(/^COMPAT.*$/gm) || []).pop() || '';
const sum = ['=== SUMMARY ===', `${TAG} COMPAT-SCORE: everyday Linux and macOS Terminal commands, each run and its result checked (tests/compat/compat.sh)`,
  out1, out2 ? '--- with --install (apk add of the missing packages) ---\n' + ((/--- apk add[^]*?(?=--- after apk add)/.exec(out2) || [''])[0]) + out2.split('--- after apk add')[1] : '',
  `out of the box: ${s1 || 'missing'}`, out2 ? `after apk add: ${s2 || 'missing'}` : '',
  `RESULT ${!err && s1 && (process.env.INSTALL === '0' || s2) ? 'OK (measure)' : 'FAIL'}${err ? '; ERROR ' + err : ''}`].filter(Boolean).join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await ctx.close(); srv.close(); process.exit(sum.includes('RESULT OK') ? 0 : 1);
