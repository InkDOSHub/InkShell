// Item CATUP-LOOP: page-level reproduction of the iPhone hang (see the comment below).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { webkit, chromium } from 'playwright';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const PORT = 8191;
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


// CATUP-PAGE: the owner's iPhone state on the real page: coreutils = mirror stub naming the old build 0d009bcc (left mirror.txt
// with LS-LR), catalog new; AWK=wasm also installs onetrue-awk (WebAssembly) as awk, as on the iPhone. Every command has a
// guest timeout, so a hang shows up as exit 143. Page console lines ([inkwasi], CAT-UPGRADE hooks) go to the log.
const OLD = '0d009bcc14807606d26e5c6516147620edd5122dfd81eab25f47dfc3f226def4', OLDSZ = 9197139;
const AWK = process.env.AWK || 'busybox', CODE = process.env.CODE || 'pr';
const cons = [];
try {
  prof = fs.mkdtempSync(path.join(os.tmpdir(), 'cup-'));
  ctx = await (WK ? webkit : chromium).launchPersistentContext(prof, { viewport: { width: 1200, height: 800 } });
  p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  p.on('console', (m) => { const t = m.text(); if (/inkwasi|catalog|stub|mirror/i.test(t)) { cons.push(t.slice(0, 200)); say('[console] ' + t.slice(0, 200)); } });
  const b = await boot('goto');
  check(!!b, `boot ${b ? (b.ms / 1000).toFixed(1) + ' s' : 'no prompt'} [${TAG}]`);
  if (AWK === 'wasm') {
    const a = await run('apk add onetrue-awk 2>&1 | tail -n 2; ls -l /usr/local/bin/awk', 180000);
    check(!!a && /onetrue-awk installed/.test(a), 'onetrue-awk installed as awk (WebAssembly)');
  }
  const c = await run('apk add coreutils 2>&1 | tail -n 2', 180000);
  check(!!c && /coreutils installed/.test(c), 'coreutils installed from the page mirror');
  const st = await run(`OLD=${OLD}; t="$OLD ${OLDSZ} coreutils"; n=$((\${#t} + 14)); { printf '\\000asm\\001\\000\\000\\000\\000'; printf "\\\\$(printf %03o $((n % 128 + 128)))\\\\$(printf %03o $((n / 128)))"; printf '\\015inksoc.mirror%s' "$t"; } > /usr/local/bin/coreutils && busybox sed -i "1s/.*/$OLD/" /var/lib/inksoc-wasm/coreutils && busybox grep -ao '[0-9a-f]\\{64\\}' /usr/local/bin/coreutils | busybox head -n 1`, 30000);
  check(!!st && st.includes(OLD), 'state: coreutils stub names the old build (as on the iPhone)');
  const t0 = Date.now();
  const w = await run('timeout 60 coreutils wc -c /etc/passwd; echo "saiu: $?"', 90000);
  const sec = ((Date.now() - t0) / 1000).toFixed(1), m = /saiu: (\d+)/.exec(w || '');
  check(!!m && m[1] === '0', `coreutils wc (old stub): saiu ${m ? m[1] : 'none'} in ${sec} s (143 = hung, killed by timeout 60) [${TAG}]`);
  const w2 = await run('timeout 60 coreutils wc -c /etc/passwd; echo "saiu: $?"; busybox grep -ao "[0-9a-f]\\{64\\}" /usr/local/bin/coreutils | busybox head -n 1 | busybox cut -c1-8', 90000);
  const m2 = /saiu: (\d+)/.exec(w2 || '');
  check(!!m2 && m2[1] === '0', `second run: saiu ${m2 ? m2[1] : 'none'}; stub now ${((w2 || '').match(/\n([0-9a-f]{8})\n/) || [])[1] || '?'}`);
  for (const l of cons.slice(-6)) note('console: ' + l.slice(0, 150));
} catch (e) { check(false, 'error: ' + (e && e.message || e)); }
const summary = ['=== SUMMARY ===', `code: ${CODE}, awk: ${AWK}, kernel: ${(process.env.SWAPDISK || '1') === '1' ? 'Web Worker (swapdisk=1)' : 'page (swapdisk=0)'}`, ...out, ok ? 'RESULT: all OK' : 'RESULT: FAIL'].join('\n');
say(summary); fs.writeFileSync('catup-page-summary.txt', summary + '\n');
try { await ctx.close(); } catch (e) {}
srv.close();
process.exit(ok ? 0 : 1);
