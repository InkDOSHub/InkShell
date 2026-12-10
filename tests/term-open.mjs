// Item TERM-OPEN: open / get / pbcopy / pbpaste on the real page (the escape sequences, the #ask button, the Files panel).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { webkit, chromium } from 'playwright';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const PORT = 8193;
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
  const s = await until(PROMPT, 120000) && await until(/WebAssembly catalog:[^\n]*\n/, 30000); // CATUP-LOOP: the last welcome line, then type (a command typed earlier was lost)
  const r = s ? { ms: Date.now() - t0, warn: ((s.match(new RegExp('[^\\n]*(?:' + WARN.source + ')[^\\n]*', 'gi')) || []).slice(0, 2).join(' | ')).slice(0, 160) } : null;
  if (s) await p.waitForTimeout(3000);
  return r;
};


try {
  prof = fs.mkdtempSync(path.join(os.tmpdir(), 'top-'));
  ctx = await (WK ? webkit : chromium).launchPersistentContext(prof, { viewport: { width: 1200, height: 800 } });
  p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const b = await boot('goto');
  check(!!b, `boot ${b ? (b.ms / 1000).toFixed(1) + ' s' : 'no prompt'} [${TAG}]`);
  const askText = () => p.evaluate(() => { const a = document.getElementById('ask'); return a && !a.hidden ? a.textContent : ''; });
  const waitFor = async (fn, ms) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await p.waitForTimeout(250); } };
  // the clipboard of this "device": a page-side fake (headless browsers refuse the real one without a tap)
  await p.evaluate(() => { window.__clip = 'from the iPad\nline 2'; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { window.__copied = t; return Promise.resolve(); }, readText: () => Promise.resolve(window.__clip) } }); });

  // 1. pbcopy: OSC 52 -> the clipboard (here at once; in Safari after the Copy tap)
  const c = await run("printf 'héllo\\nworld' | pbcopy", 20000);
  const copied = await waitFor(() => p.evaluate(() => window.__copied), 5000);
  check(!!c && copied === 'héllo\nworld', `pbcopy copied ${JSON.stringify(copied)}`);
  if (copied !== 'héllo\nworld') note((c || lastScr || '').replace(/\s+$/, '').split('\n').slice(-5).join(' | ').slice(-400));
  // without a working clipboard the Copy button shows, and its tap copies
  await p.evaluate(() => { window.__copied = null; window.__deny = true; const wt = (t) => window.__deny ? Promise.reject(new Error('NotAllowed')) : (window.__copied = t, Promise.resolve()); navigator.clipboard.writeText = wt; });
  await run("echo second | pbcopy", 20000);
  const at = await waitFor(askText, 5000);
  check(!!at && /Copy/.test(at), `no clipboard without a tap: button "${(at || '').slice(0, 60)}"`);
  await p.evaluate(() => { window.__deny = false; }); await p.click('#ask button:not(.x)');
  const c2 = await waitFor(() => p.evaluate(() => window.__copied), 5000);
  check(c2 === 'second\n', `Copy tap copied ${JSON.stringify(c2)}`);

  // 2. pbpaste: the Paste tap -> the clipboard text on stdout
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), 'cd; pbpaste > got.txt; echo "rc=$?"; cat got.txt; echo; echo pp""-END\r');
  const pa = await waitFor(askText, 15000);
  check(!!pa && /Paste/.test(pa), `pbpaste button "${(pa || '').slice(0, 60)}"`);
  if (pa) await p.click('#ask button:not(.x)');
  const ps = await until(/(?:^|\n)pp-END\s*\n/, 20000);
  check(!!ps && /rc=0/.test(ps) && /from the iPad\nline 2/.test(ps), 'pbpaste printed the clipboard (rc=0)');
  if (!ok) note((ps || lastScr || '').replace(/\s+$/, '').split('\n').slice(-6).join(' | ').slice(-400));

  // 3. open FILE: the Files panel with the file ready (Save / Save to Files / Share)
  await run('cd; printf abc > note.txt; open note.txt', 20000);
  const acts = await waitFor(() => p.evaluate(() => { const d = document.getElementById('dl'), a = document.getElementById('dl-acts'); return !d.hidden && !a.hidden && /Save/.test(a.textContent) ? a.textContent : ''; }), 30000);
  check(!!acts && /note\.txt/.test(acts), `open FILE: Files panel ready "${(acts || '').slice(0, 60)}"`);
  await p.evaluate(() => { $('dl').hidden = true; });

  // 4. open . : the Files panel at this folder
  await run('mkdir -p ~/proj && cd ~/proj && touch a1.txt && open .', 20000);
  const dp = await waitFor(() => p.evaluate(() => !$('dl').hidden && /proj/.test($('dl-path').textContent) && /a1\.txt/.test($('dl-list').textContent) ? $('dl-path').textContent : ''), 30000);
  check(!!dp, `open . shows the folder "${dp || ''}"`);
  await p.evaluate(() => { $('dl').hidden = true; });

  // 5. get: Choose files -> the files in the current folder, their paths typed at the prompt
  await run('cd ~/proj && get', 20000);
  const ga = await waitFor(askText, 10000);
  check(!!ga && /proj/.test(ga), `get button "${(ga || '').slice(0, 60)}"`);
  if (ga) {
    const [fc] = await Promise.all([p.waitForEvent('filechooser', { timeout: 10000 }), p.click('#ask button:not(.x)')]);
    await fc.setFiles([{ name: 'pic one.txt', mimeType: 'text/plain', buffer: Buffer.from('from device') }]);
  }
  const typed = await until(/pic one\.txt'/, 20000); // the path is typed at the prompt (no Enter)
  check(!!typed, 'get typed the path at the prompt');
  await p.evaluate(() => send('\x15')); // Ctrl-U: clear that line
  const g2 = await run('cat ~/proj/"pic one.txt"; echo', 15000);
  check(!!g2 && /from device/.test(g2), 'get put the file in the current folder');
  if (!(g2 && /from device/.test(g2))) note((g2 || lastScr || '').replace(/\s+$/, '').split('\n').slice(-6).join(' | ').slice(-400));

  // 6. a sequence asking to write outside the user's folders is ignored
  await run("printf '\\033]1337;InkGet=%s\\a' $(printf /etc | busybox base64)", 10000);
  const bad = await askText();
  check(!bad || !/etc/.test(bad), 'get into /etc refused');
} catch (e) { check(false, 'error: ' + (e && e.stack || e)); }
finally {
  const sum = ['=== SUMMARY ===', `${ok ? 'OK' : 'FAIL'} term-open [${TAG}] ${out.filter((l) => l.startsWith('OK')).length}/${out.filter((l) => /^(OK|FAIL)/.test(l)).length}`, ...out].join('\n');
  say(sum); try { fs.writeFileSync('term-open-summary.txt', sum + '\n'); } catch (e) {}
  try { await ctx?.close(); } catch (e) {}
  srv.close(); process.exit(ok ? 0 : 1);
}
