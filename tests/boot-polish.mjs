// item BOOT-POLISH: (1) BOOT-ORDER: after the boot the last visible line is the shell prompt, no welcome text (Hub commands,
// WebAssembly catalog, zram kernel line) after it; the shell still runs commands. (2) PRIV-DETECT: swapFailNotice turns the
// Safari private-tab OPFS error (UnknownError, "unknown transient reason") into the private-tab notice, other failures stay plain.
// usage: BROWSER=webkit node tests/boot-polish.mjs   (repo root; GitHub Actions only)
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8127);
const WK = process.env.BROWSER === 'webkit';
const browser = await (WK ? webkit : chromium).launch();
const tag = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
p.on('pageerror', (e) => console.log('[page error]', e.message));
p.on('dialog', (d) => d.accept());
const names = []; let bad = 0;
const check = (ok, n, extra = '') => { names.push((ok ? 'OK   ' : 'FAIL ') + n); if (!ok) { bad++; console.log('FAIL ' + n + '\n' + extra); } };
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return true; if (Date.now() - t0 > ms) { console.log('---- terminal ----\n' + s.slice(-1500)); return false; } await p.waitForTimeout(250); } };
const upMs = async (ms) => { const t0 = Date.now(); const ok = await p.waitForFunction(() => !!w && localStorage.getItem('inkshell-boot') === null, null, { timeout: ms, polling: 250 }).then(() => true, () => false); return ok ? Date.now() - t0 : -1; };
const run = async (mark, ms) => { await p.evaluate((m) => send('echo ' + m + '-$((6*7))\r'), mark); return until(new RegExp(mark + '-42'), ms); };
let up = -1, tail = '';
try {
  await p.goto('http://localhost:8127/index.html?engine=unkernel');
  await p.evaluate(() => { if (!w) $('start').click(); });
  up = await upMs(240000);
  check(up >= 0, 'boot reaches the prompt (' + up + ' ms)');
  check(await until(/· type help/, 120000), 'the welcome lines appear (system line: kernel, shell)');
  await new Promise((r) => setTimeout(r, 4000)); // late lines would come now
  const s = (await text()).replace(/\s+$/, ''); if (process.env.SHOW) console.log('---- screen ----\n' + s);
  const lines = s.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l !== '');
  tail = lines.slice(-4).join(' | ');
  const last = lines[lines.length - 1] || '';
  const idx = (re) => lines.map((l, i) => re.test(l) ? i : -1).filter((i) => i >= 0).pop();
  const pr = lines.length - 1;
  check(/[$#⇒]$/.test(last), 'BOOT-ORDER: the last visible line is the prompt', last);
  for (const [n, re] of [['system line', /· type help/]]) {
    const i = idx(re);
    check(i === undefined || i < pr, 'BOOT-ORDER: ' + n + ' is before the prompt', 'line ' + i + ' of ' + pr);
  }
  check(!/zram0: detected capacity change|Hub terminal commands|WebAssembly catalog: apk add/.test(s), 'BOOT-BANNER: no zram, Hub or catalog lines');
  check(/Started Linux \(\d+ ms\) · Machine: /.test(s) && !/Compiled the kernel|Checked browser features/.test(s), 'BOOT-BANNER: boot steps fold into one line', (s.match(/[^\n]*Started Linux[^\n]*/) || [''])[0]);
  check(await run('after', 60000), 'the shell still runs a command');
  const cmd = await p.evaluate(async () => {
    const r = await window.__uk.vm.exec('/bin/busybox', ['cat', '/proc/cmdline'], { user: 'root', timeout: 20000 });
    const o = r && r.stdout !== undefined ? r.stdout : r;
    return typeof o === 'string' ? o : new TextDecoder().decode(o);
  }).catch((e) => String(e));
  check(/(^| )kwemu\.chain=1( |$)/m.test(cmd), 'JIT2-CHAIN: kwemu.chain=1 is on the kernel command line by default', cmd);
  const n = await p.evaluate(async () => {
    const m = /import\('\.\/unkernel\.js\?v=(\d+)'\)/.exec(await (await fetch('app.js')).text());
    const mod = await import('./unkernel.js?v=' + m[1]);
    const D = '[host] data disk: not attached persistently: ';
    const PRIVR =
      'OpfsUnavailableError: the browser refused OPFS (UnknownError: The operation failed for an unknown transient reason)';
    const err = new DOMException('The operation failed for an unknown transient reason (e.g. out of memory).', 'UnknownError');
    return {
      priv: mod.swapFailNotice(err, { quotaMB: 600, persisted: false }, 320),
      privNoQuota: mod.swapFailNotice(err, { persisted: true }, 320),
      big: mod.swapFailNotice(err, { quotaMB: 20000, persisted: true }, 320),
      other: mod.swapFailNotice(new Error('every swap slot is in use by other tabs'), { quotaMB: 600, persisted: false }, 320),
      // PRIVATE-TAB-MSG: the iPhone private-tab line 2 (owner 26/12), and a normal-tab OPFS failure
      dPriv: mod.dataLostNotice(D + PRIVR, { quotaMB: 600, persisted: false }, 320, false),
      dTold: mod.dataLostNotice(D + PRIVR, { quotaMB: 600, persisted: false }, 320, true),
      dBig: mod.dataLostNotice(D + PRIVR, { quotaMB: 20000, persisted: true }, 320, false),
      dHeld: mod.dataLostNotice(D + 'OpfsUnavailableError: held by another page', { quotaMB: 600, persisted: false }, 320, false),
      dFmt: mod.dataLostNotice(D + 'DataDiskFormatError: an unfinished copy', { quotaMB: 600, persisted: false }, 320, true),
    };
  });
  check(n.priv.priv && /private tab/.test(n.priv.text) && !/transient/.test(n.priv.text) && /320 MB/.test(n.priv.text), 'PRIV-DETECT: UnknownError + small quota = private-tab notice', JSON.stringify(n.priv));
  check(n.privNoQuota.priv, 'PRIV-DETECT: UnknownError + unknown quota = private-tab notice');
  check(!n.big.priv && /transient/.test(n.big.text) && /memory limited to 320 MB/.test(n.big.text), 'PRIV-DETECT: UnknownError with a big quota and persist() ok stays a plain message', JSON.stringify(n.big));
  check(!n.other.priv && /every swap slot/.test(n.other.text), 'PRIV-DETECT: other errors stay a plain message');
  const reload = /reload this page/;
  const dp = n.dPriv;
  check(dp.priv && /^private tab\? .*open a normal tab$/.test(dp.text) && !reload.test(dp.text),
    'PRIVATE-TAB-MSG: /data refused in a private tab = the private-tab line, not "reload"', JSON.stringify(dp));
  check(n.dTold.priv && n.dTold.text === '', 'PRIVATE-TAB-MSG: private tab already told = nothing more', JSON.stringify(n.dTold));
  check(!n.dBig.priv && reload.test(n.dBig.text) && /could not be opened yet/.test(n.dBig.text),
    'PRIVATE-TAB-MSG: normal tab (big quota, persisted) keeps "close other tabs and reload"', JSON.stringify(n.dBig));
  check(!n.dHeld.priv && reload.test(n.dHeld.text), 'PRIVATE-TAB-MSG: held by another page keeps "reload"', JSON.stringify(n.dHeld));
  check(!n.dFmt.priv && /could not be read\. Nothing was deleted/.test(n.dFmt.text),
    'PRIVATE-TAB-MSG: a format error keeps its own words', JSON.stringify(n.dFmt));
} catch (e) { check(false, 'test ran', String(e && e.stack || e)); }
const summary = '=== SUMMARY ===\n' + names.join('\n') + `\n${names.length - bad}/${names.length} passed ${tag}; boot ${up} ms; tail: ${tail.slice(-200)}`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + summary + '\n```\n');
await browser.close(); srv.close();
process.exit(bad ? 1 : 0);
