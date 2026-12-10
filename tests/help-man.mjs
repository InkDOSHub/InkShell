// Item HELP-MAN: help (the commands of this terminal) and man (offline: the fallback to --help) on the real page.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { webkit, chromium } from 'playwright';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const PORT = 8194;
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const out = []; let ok = true;
const check = (c, msg) => { out.push(`${c ? 'OK  ' : 'FAIL'} ${msg}`); if (!c) ok = false; };
const note = (msg) => out.push(`     ${msg}`);

const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' };
  const size = fs.statSync(p).size, m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'accept-ranges': 'bytes', 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);

const URL0 = `http://localhost:${PORT}/index.html?engine=unkernel&net=0&swapdisk=${process.env.SWAPDISK || '1'}`; // swapdisk=1: kernel in a Web Worker (WebKit default, as the iPhone); 0: kernel in the page
const PROMPT = /Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m;
const WARN = /did not start|I\/O error|copy in memory|NOT saved|failed/i;
let ctx = null, p = null, prof = null;
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
let lastScr = '';
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { let s = ''; try { s = await text(); } catch (e) {} if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1200)); lastScr = s; return null; } await p.waitForTimeout(250); } };
let k = 0;
// run a command in the guest terminal, return its screen text (up to the end marker) or null
const run = async (cmd, ms) => {
  const id = 'e' + (++k);
  await p.evaluate(() => term.clear()); await p.waitForTimeout(300);
  await p.evaluate((t) => send(t), `${cmd}; echo ${id}""-END\r`);
  return await until(new RegExp('(?:^|\\n)' + id + '-END\\s*\\n'), ms);
};
const rows = (s) => [...(s || '').matchAll(/^\[\s*(\d+)\]\s+(OK|FAIL|SKIP)\s+(.+?)\s+(\d+) ms\s+(.*)$/gm)].map((m) => ({ n: +m[1], st: m[2], name: m[3], ms: +m[4], why: m[5].trim() }));
const score = (s) => { const m = /SCORE: (\d+)\/(\d+) OK \((\d+)%\)/.exec(s || ''); return m ? { ok: +m[1], of: +m[2], pct: +m[3] } : null; };
// boot this page; returns { ms, warn } or null (no prompt)
const boot = async (how) => {
  const t0 = Date.now();
  if (how === 'reload') await p.reload(); else await p.goto(URL0);
  await p.evaluate(() => { if (!w) $('start').click(); });
  const s = await until(PROMPT, 120000) && await until(/· type help[^\n]*\n/, 30000); // CATUP-LOOP / BOOT-BANNER: the last welcome line, then type (a command typed earlier was lost)
  const r = s ? { ms: Date.now() - t0, warn: ((s.match(new RegExp('[^\\n]*(?:' + WARN.source + ')[^\\n]*', 'gi')) || []).slice(0, 2).join(' | ')).slice(0, 160) } : null;
  if (s) await p.waitForTimeout(3000);
  return r;
};


try {
  prof = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-'));
  ctx = await (WK ? webkit : chromium).launchPersistentContext(prof, { viewport: { width: 1200, height: 800 } });
  p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const b = await boot('goto');
  check(!!b, `boot ${b ? (b.ms / 1000).toFixed(1) + ' s' : 'no prompt'} [${TAG}]`);
  // a fresh disk: the console shell started before the set-up copied /etc/profile.d/inksoc.sh (alias help=inksoc-help);
  // every later boot's shell has it. Load it here as a new login shell would.
  await run('. /etc/profile.d/inksoc.sh; type help', 20000);
  const h = await run('help | head -n 40', 20000);
  check(!!h && /Alpine Linux in this browser/.test(h) && /Files of this device/.test(h) && /open FILE/.test(h), 'help lists the topics');
  const hf = await run('help files', 20000);
  check(!!hf && /get \[FOLDER\]/.test(hf) && !/Packages \(apk\)/.test(hf), 'help files shows only that topic');
  const hl = await run('help ls | tail -n 3', 20000);
  check(!!hl && /full manual: man ls/.test(hl), 'help CMD falls back to CMD --help');
  const mo = await run('man pbcopy', 20000);
  check(!!mo && /pbcopy/.test(mo) && /Clipboard/.test(mo), 'man pbcopy shows the help topic');
  const ml = await run('man ls > /tmp/m 2>&1; echo "rc=$?"; head -n 4 /tmp/m', 120000);
  check(!!ml && /rc=16/.test(ml) && /no manual page for ls/.test(ml) && /Usage: ls|usage: ls|BusyBox/i.test(ml), 'man ls offline: clear message + ls --help, exit 16');
  if (!(ml && /no manual page for ls/.test(ml))) note((ml || lastScr || '').split('\n').slice(-6).join(' | ').slice(-400));
  const cf = await run('head -n 2 /usr/local/bin/curl | tail -n 1; curl -sI http://x.invalid; echo "rc=$?"', 60000);
  check(!!cf && /curl on first use/.test(cf) && /could not install it/.test(cf) && /rc=2/.test(cf), 'CURL-FIRST: unkernel\'s curl script replaced; offline it says why, exit 2');
  const hx = await run('help nosuchthing; echo "rc=$?"', 20000);
  check(!!hx && /rc=1/.test(hx) && /no topic or command/.test(hx), 'help of an unknown name: message, exit 1');
} catch (e) { check(false, 'error: ' + (e && e.stack || e)); }
finally {
  const sum = ['=== SUMMARY ===', `${ok ? 'OK' : 'FAIL'} help-man [${TAG}] ${out.filter((l) => l.startsWith('OK')).length}/${out.filter((l) => /^(OK|FAIL)/.test(l)).length}`, ...out].join('\n');
  say(sum); try { fs.writeFileSync('help-man-summary.txt', sum + '\n'); } catch (e) {}
  try { await ctx?.close(); } catch (e) {}
  srv.close(); process.exit(ok ? 0 : 1);
}
