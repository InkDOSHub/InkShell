// item MAC-CMDS: the macOS Terminal commands say, caffeinate and ssh on the unkernel page.
// say prints OSC 1337;InkSay=... -> app/mac-commands.js speaks it with speechSynthesis; caffeinate prints InkWake=on/off -> it holds a Wake Lock.
// ssh = Alpine openssh-client through the relay (apk add), checked against github.com (expects "Permission denied (publickey)").
// The page's speechSynthesis.speak and navigator.wakeLock.request are recorded by an init script (no audio, no screen in CI).
// usage: BROWSER=webkit node tests/mac-cmds.mjs  (NO_SSH=1 skips the network part)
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
}).listen(8136);
const checks = []; let err = '';
const ok = (name, pass, info) => { checks.push({ name, pass: !!pass, info }); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${info}`); };
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'mac-')), { viewport: { width: 1200, height: 900 } });
await ctx.addInitScript(() => {
  window.__mac = { said: [], wake: [] };
  const fake = { speaking: false, pending: false, paused: false, cancel() {}, pause() {}, resume() {}, getVoices: () => [{ name: 'Samantha', lang: 'en-US' }, { name: 'Luciana', lang: 'pt-BR' }],
    speak(u) { window.__mac.said.push({ text: u.text, rate: u.rate, voice: u.voice && u.voice.name }); setTimeout(() => { try { u.onstart && u.onstart(); } catch (e) {} try { u.onend && u.onend(); } catch (e) {} }, 10); },
    addEventListener() {}, removeEventListener() {} };
  try { Object.defineProperty(window, 'speechSynthesis', { value: fake, configurable: true }); } catch (e) {}
  window.SpeechSynthesisUtterance = function (t) { this.text = t; this.rate = 1; this.voice = null; this.lang = ''; }; // plain object: the fake voices are not SpeechSynthesisVoice
  const lock = { request: async () => { window.__mac.wake.push('on'); const s = { released: false, addEventListener() {}, release: async () => { s.released = true; window.__mac.wake.push('off'); } }; return s; } };
  try { Object.defineProperty(navigator, 'wakeLock', { value: lock, configurable: true }); } catch (e) {}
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
const mac = () => p.evaluate(() => JSON.parse(JSON.stringify(window.__mac)));
try {
  const net = process.env.NO_SSH === '1' ? '' : `&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}`;
  await p.goto(`http://localhost:8136/index.html?engine=unkernel${net}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  let r = await run('say hello from inkshell; echo RC=$?', 30000);
  await p.waitForTimeout(500);
  let m = await mac();
  ok('say TEXT', r.done && /RC=0/.test(r.out) && m.said.some((x) => x.text === 'hello from inkshell'), `rc ${(/RC=(\d+)/.exec(r.out) || [])[1]}, spoken ${JSON.stringify(m.said)}`);
  r = await run('echo piped text | say -r 350 -v Luciana; echo RC=$?', 30000);
  await p.waitForTimeout(500);
  m = await mac();
  const piped = m.said.find((x) => x.text === 'piped text') || {};
  ok('say -r -v from stdin', r.done && piped.rate === 2 && piped.voice === 'Luciana', `spoken ${JSON.stringify(piped)}`);
  r = await run('say -o x.aiff hi; echo RC=$?', 30000);
  ok('say -o refused (no audio file)', r.done && /RC=1/.test(r.out), `rc ${(/RC=(\d+)/.exec(r.out) || [])[1]}`);
  const w0 = (await mac()).wake.length;
  r = await run('caffeinate -t 2; echo RC=$?', 30000);
  await p.waitForTimeout(500);
  m = await mac();
  const wk1 = m.wake.slice(w0);
  ok('caffeinate -t 2', r.done && /RC=0/.test(r.out) && r.s >= 2 && wk1.join(',') === 'on,off', `${r.s} s, wake lock ${wk1.join(',') || 'none'}`);
  const w1 = m.wake.length;
  r = await run('caffeinate sh -c "sleep 1; exit 3"; echo RC=$?', 30000);
  await p.waitForTimeout(500);
  m = await mac();
  const wk2 = m.wake.slice(w1);
  ok('caffeinate CMD (keeps exit code)', r.done && /RC=3/.test(r.out) && wk2.join(',') === 'on,off', `rc ${(/RC=(\d+)/.exec(r.out) || [])[1]}, wake lock ${wk2.join(',') || 'none'}`);
  r = await run('echo HELP=$(man say 2>&1 | grep -c caffeinate)$(inksoc-help caffeinate 2>&1 | grep -c "say TEXT")', 30000);
  ok('man say / help caffeinate', r.done && /HELP=11/.test(r.out), (/HELP=\d*/.exec(r.out) || ['HELP=?'])[0]);
  if (!net) ok('ssh (skipped: NO_SSH=1)', true, 'skipped');
  else {
    r = await run('apk add -q openssh-client 2>&1 | tail -n 2; echo APK=$?; ssh -V 2>&1', 300000);
    const ver = (/OpenSSH_[^\s,]+/.exec(r.out) || [])[0];
    ok('apk add openssh-client', r.done && !!ver, `${r.s} s, ${ver || r.out.trim().split('\n').slice(-3).join(' | ').slice(0, 200)}`);
    // The CI relay Worker wisp-ci only reaches dl-cdn.alpinelinux.org and www.cloudflare.com (relay/README.md, ONLY_HOSTS), so here
    // ssh must fail fast and cleanly; the production relay allows port 22 (R3) and reaches github.com: checked on the owner's device.
    r = await run('ssh -T -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20 git@github.com > /tmp/ssh.out 2>&1; echo SRC=$?; tail -n 2 /tmp/ssh.out', 90000);
    const real = /Permission denied \(publickey\)/.test(r.out), src = (/SRC=(\d+)/.exec(r.out) || [])[1];
    ok(real ? 'ssh git@github.com: key exchange done, publickey refused (as on a Mac without a key)' : 'ssh git@github.com: fails fast through the CI relay (github.com not on its host list)', r.done && (real || (src === '255' && r.s < 30)), `${r.s} s, rc ${src}, ${r.out.trim().split('\n').slice(-3, -2).join('').slice(0, 120)}`);
  }
} catch (e) { err = String(e && e.stack || e).slice(0, 300); }
const good = checks.filter((c) => c.pass).length, all = !err && checks.length > 0 && good === checks.length;
const sum = ['=== SUMMARY ===', `${TAG} MAC-CMDS: say, caffeinate, ssh`, ...checks.map((c) => `${c.pass ? 'OK  ' : 'FAIL'} ${c.name}: ${c.info}`),
  `RESULT ${all ? 'OK' : 'FAIL'} ${good}/${checks.length}${err ? '; ERROR ' + err : ''}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await ctx.close(); srv.close(); process.exit(all ? 0 : 1);
