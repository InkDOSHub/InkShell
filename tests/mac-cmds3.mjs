// item MAC-CMDS3: the last macOS Terminal commands of COMPAT-SCORE: osascript (AppleScript basics, -l JavaScript), screencapture
// (a PNG of the terminal's screen drawn by the page: OSC 1337 InkShot), qlmanage -p (Files panel), diskutil list/info,
// networksetup. usage: BROWSER=webkit node tests/mac-cmds3.mjs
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
}).listen(8137);
const checks = []; let err = '';
const ok = (name, pass, info) => { checks.push({ name, pass: !!pass, info }); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${info}`); };
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'mac3-')), { viewport: { width: 1200, height: 900 } });
await ctx.addInitScript(() => {
  window.__mac = { played: [] };
  HTMLMediaElement.prototype.play = function () { window.__mac.played.push({ src: this.src, volume: this.volume, rate: this.playbackRate }); return Promise.resolve(); };
});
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
  await p.goto(`http://localhost:8137/index.html?engine=unkernel${net}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  await run('mkdir -p /tmp/m3 && cd /tmp/m3', 20000);
  // osascript: values, variables, strings, shell, errors as on a Mac
  let r = await run(`echo A=$(osascript -e '1')/$(osascript -e '2 + 3 * 4')/$(osascript -e 'return "a" & "b" & 7')/$(osascript -e 'set x to 6' -e 'x * 7')/$(osascript -e '10 div 3')/$(osascript -e '"12" as number + 1')/$(osascript -e 'do shell script "echo sh"')/$(osascript -e '5 > 3')`, 30000);
  ok('osascript values', r.done && /A=1\/14\/ab7\/42\/3\/13\/sh\/true/.test(r.out), tail(r));
  r = await run(`osascript -e 'tell application "Finder" to activate'; echo T=$?; osascript -e '1 +'; echo S=$?; printf 'set n to 4\\n-- comment\\nreturn n * n\\n' > s.scpt; echo F=$(osascript s.scpt); echo 'log "hi"' | osascript; echo J=$(osascript -l JavaScript -e 'console.log(6*7)')`, 30000);
  ok('osascript errors, file, stdin, JavaScript', r.done && /no Mac applications[\s\S]*T=1/.test(r.out) && /-2741\)[\s\S]*S=1/.test(r.out) && /F=16/.test(r.out) && /\(\*hi\*\)/.test(r.out) && /J=42/.test(r.out), tail(r));
  r = await run(`osascript -e 'display notification "Done" with title "Build"'; echo N=$?`, 20000);
  ok('osascript display notification', r.done && /\[Build: Done\][\s\S]*N=0/.test(r.out), tail(r));
  // screencapture: the page draws the screen and writes a PNG
  r = await run(`printf '\\033[31mred\\033[0m shot\\n'; screencapture -x shot.png; echo SC=$?; head -c 8 shot.png | od -An -c | tr -d ' '; echo; echo SZ=$(wc -c < shot.png)`, 40000);
  const sz = +((/SZ=(\d+)/.exec(r.out) || [])[1] || 0);
  ok('screencapture FILE.png', r.done && /SC=0/.test(r.out) && /211PNG/.test(r.out) && sz > 5000, `${sz} bytes, ${tail(r)}`);
  r = await run('screencapture -c; echo C=$?; screencapture; echo U=$?', 20000);
  ok('screencapture -c / no file', r.done && /C=1/.test(r.out) && /U=1/.test(r.out), tail(r));
  // qlmanage -p: the Files panel opens with the file
  r = await run('qlmanage -h >/dev/null 2>&1; echo H=$?; echo hi > q.txt; qlmanage -p q.txt; echo P=$?', 20000);
  await p.waitForTimeout(1500);
  const dl = await p.evaluate(() => !$('dl').hidden);
  ok('qlmanage -h / -p FILE', r.done && /H=0/.test(r.out) && /P=0/.test(r.out) && dl, `panel ${dl}, ${tail(r)}`);
  await p.evaluate(() => { $('dl').hidden = true; });
  // diskutil and networksetup
  r = await run('diskutil list; echo L=$?; diskutil info / | grep -c "Mount Point:"; diskutil eraseDisk x; echo E=$?', 20000);
  ok('diskutil list / info / erase refused', r.done && /\/dev\/disk\d \(wdb, virtual\)/.test(r.out) && /Linux disk/.test(r.out) && /L=0/.test(r.out) && /E=1/.test(r.out), tail(r));
  r = await run('networksetup -listallnetworkservices; networksetup -getinfo "Browser network" | grep "IP address"; networksetup -getdnsservers Wi-Fi; networksetup -setdnsservers Wi-Fi 1.1.1.1; echo D=$?', 20000);
  ok('networksetup list / getinfo / dns / set refused', r.done && /Browser network/.test(r.out) && /IP address: \d+\.\d+\.\d+\.\d+/.test(r.out) && /D=1/.test(r.out), tail(r));
  r = await run('echo HELP=$(inksoc-help mac 2>&1 | grep -c "osascript\\|screencapture\\|diskutil")', 30000);
  ok('help mac', r.done && /HELP=[3-9]/.test(r.out), (/HELP=\d*/.exec(r.out) || ['HELP=?'])[0]);
  await run('cd /; rm -rf /tmp/m3', 20000);
} catch (e) { err = String(e && e.stack || e).slice(0, 300); }
const good = checks.filter((c) => c.pass).length, all = !err && checks.length > 0 && good === checks.length;
const sum = ['=== SUMMARY ===', `${TAG} MAC-CMDS3: osascript, screencapture, qlmanage, diskutil, networksetup`, ...checks.map((c) => `${c.pass ? 'OK  ' : 'FAIL'} ${c.name}: ${c.info}`),
  `RESULT ${all ? 'OK' : 'FAIL'} ${good}/${checks.length}${err ? '; ERROR ' + err : ''}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await ctx.close(); srv.close(); process.exit(all ? 0 : 1);
