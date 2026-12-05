// Item STAB-SESSION (owner 5/12: "consistency and session persistence"): what ends a session and what survives, on the
// real page (unkernel, WebKit, ?net=0), one browser profile kept on disk (like Safari):
//  1. boot; write ~/keep.txt (+ sync), a marked command in the shell history, cd /tmp
//  2. reload (as the user does): boot time, keep.txt, history, current dir
//  3. the tab's web content process killed (SIGKILL, like iOS closing a tab for memory) 3 s after writing ~/k2.txt with no
//     sync: a new tab, boot time, keep.txt and k2.txt, disk warnings on screen
//  4. three more reloads: boot failures ("did not start", no prompt in 120 s) and boot times
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { webkit, chromium } from 'playwright';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const PORT = 8190;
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

const URL0 = `http://localhost:${PORT}/index.html?engine=unkernel&net=0`;
const PROMPT = /Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m;
const WARN = /did not start|I\/O error|copy in memory|NOT saved|failed/i;
let ctx = null, p = null, prof = null;
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { let s = ''; try { s = await text(); } catch (e) {} if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1200)); return null; } await p.waitForTimeout(250); } };
let k = 0;
const sh = async (cmd, ms = 60000) => {
  const id = 's' + (++k);
  await p.evaluate(() => term.clear()); await p.waitForTimeout(300);
  await p.evaluate((t) => send(t), `${cmd}; echo ${id}""-END\r`);
  const s = await until(new RegExp('(?:^|\\n)' + id + '-END\\s*\\n'), ms);
  return (key) => { const m = [...(s || '').matchAll(new RegExp(key + '=([^\\s$]\\S*)', 'g'))]; return m.length ? m[m.length - 1][1] : undefined; };
};
// boot this page; returns { ms, warn } or null (no prompt)
const boot = async (how) => {
  const t0 = Date.now();
  if (how === 'reload') await p.reload(); else await p.goto(URL0);
  await p.evaluate(() => { if (!w) $('start').click(); });
  const s = await until(PROMPT, 120000);
  const r = s ? { ms: Date.now() - t0, warn: ((s.match(new RegExp('[^\\n]*(?:' + WARN.source + ')[^\\n]*', 'gi')) || []).slice(0, 2).join(' | ')).slice(0, 160) } : null;
  if (s) await p.waitForTimeout(3000);
  return r;
};

try {
  prof = fs.mkdtempSync(path.join(os.tmpdir(), 'ssn-'));
  ctx = await (WK ? webkit : chromium).launchPersistentContext(prof, { viewport: { width: 1200, height: 800 } });
  p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  // 1
  let b = await boot('goto');
  check(!!b, `1 first boot: ${b ? (b.ms / 1000).toFixed(1) + ' s' : 'no prompt'}${b && b.warn ? ' (' + b.warn + ')' : ''}`);
  let v = await sh('echo keep-123 > ~/keep.txt; sync; echo histmark-77 > /dev/null; cd /tmp; echo PW=$(pwd)');
  // 2
  b = await boot('reload');
  check(!!b, `2 reload: boot ${b ? (b.ms / 1000).toFixed(1) + ' s' : 'no prompt'}${b && b.warn ? ' (' + b.warn + ')' : ''}`);
  v = await sh('echo KEEP=$(cat ~/keep.txt 2>/dev/null || echo none) HIST=$(grep -c histmark ~/.ash_history 2>/dev/null || echo 0) PW=$(pwd)');
  check(v('KEEP') === 'keep-123', `2 after reload: ~/keep.txt ${v('KEEP') === 'keep-123' ? 'kept' : 'LOST (' + v('KEEP') + ')'}`);
  note(`2 after reload: shell history kept: ${+v('HIST') > 0 ? 'yes' : 'no'}; current dir ${v('PW')} (was /tmp); running programs: restart from zero (no process survives a reload)`);
  // 3
  await sh('echo k2-456 > ~/k2.txt; echo W=1');
  await p.waitForTimeout(3000);
  let killed = 0;
  for (const l of execSync('ps -eo pid=,args=', { encoding: 'utf8' }).split('\n')) { const m = /^\s*(\d+)\s+(.*)$/.exec(l); if (m && !/\bnode\b/.test(m[2]) && (WK ? /WebProcess/ : /--type=renderer/).test(m[2])) { try { process.kill(+m[1], 'SIGKILL'); killed++; } catch (e) {} } }
  await new Promise((r) => setTimeout(r, 2000));
  // round 1: Playwright's WebKit closed the whole browser when its only web process died; like Safari opened again,
  // a new browser on the same profile (the saved disk, OPFS, localStorage stay in the profile folder)
  try { p = await ctx.newPage(); } catch (e) {
    note('3 the browser closed with its web process: reopened on the same profile');
    try { await ctx.close(); } catch (e2) {}
    ctx = await (WK ? webkit : chromium).launchPersistentContext(prof, { viewport: { width: 1200, height: 800 } });
    p = ctx.pages()[0] || await ctx.newPage();
  }
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  b = await boot('goto');
  check(killed > 0 && !!b, `3 tab killed (${killed} web process(es) SIGKILL), new tab: boot ${b ? (b.ms / 1000).toFixed(1) + ' s' : 'no prompt'}${b && b.warn ? ' (' + b.warn + ')' : ''}`);
  v = await sh('echo KEEP=$(cat ~/keep.txt 2>/dev/null || echo none) K2=$(cat ~/k2.txt 2>/dev/null || echo none)');
  check(v('KEEP') === 'keep-123', `3 after the kill: ~/keep.txt (synced) ${v('KEEP') === 'keep-123' ? 'kept' : 'LOST (' + v('KEEP') + ')'}`);
  note(`3 after the kill: ~/k2.txt (written 3 s before, no sync) ${v('K2') === 'k2-456' ? 'kept' : 'LOST (' + v('K2') + ')'}`);
  // 4
  const times = []; let fails = 0, warns = 0;
  for (let i = 0; i < 3; i++) { b = await boot('reload'); if (!b) fails++; else { times.push((b.ms / 1000).toFixed(1)); if (b.warn) warns++; } }
  check(fails === 0, `4 three more reloads: ${3 - fails}/3 booted (${times.join(', ')} s), ${warns} with a warning on screen [${TAG}]`);
} catch (e) { check(false, String(e && e.message || e)); }
if (ctx) await ctx.close().catch(() => {});
srv.close();
out.push(`RESULT ${ok ? 'PASS' : 'FAIL'}`);
const s = ['=== SUMMARY ===', ...out].join('\n'); say(s); fs.writeFileSync('stab-session-summary.txt', s + '\n');
process.exit(ok ? 0 : 1);
