// item MAC-CMDS2: more macOS Terminal commands on the unkernel page (the ones with a meaning in a browser):
// defaults, plutil, textutil, afplay (page audio via OSC 1337 InkPlay), pmset, softwareupdate -l, xattr, sips, networkQuality.
// The page's Audio.play is recorded by an init script (no sound in CI). The CI relay reaches only dl-cdn.alpinelinux.org and
// www.cloudflare.com, so networkQuality is checked to end cleanly there. usage: BROWSER=webkit node tests/mac-cmds2.mjs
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
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'mac-')), { viewport: { width: 1200, height: 900 } });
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
const DOCX = 'UEsDBBQAAAAAANIMlF0I2eeHigAAAIoAAAARAAAAd29yZC9kb2N1bWVudC54bWw8dzpkb2N1bWVudD48dzpib2R5Pjx3OnA+PHc6cj48dzp0PlByaW1laXJvIHBhcjwvdzp0PjwvdzpyPjwvdzpwPjx3OnA+PHc6cj48dzp0PlNlZ3VuZG8gJmFtcDsgbWFpczwvdzp0PjwvdzpyPjwvdzpwPjwvdzpib2R5Pjwvdzpkb2N1bWVudD5QSwECFAMUAAAAAADSDJRdCNnnh4oAAACKAAAAEQAAAAAAAAAAAAAAgAEAAAAAd29yZC9kb2N1bWVudC54bWxQSwUGAAAAAAEAAQA/AAAAuQAAAAAA';
try {
  const net = `&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}`;
  await p.goto(`http://localhost:8137/index.html?engine=unkernel${net}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  await run('mkdir -p /tmp/m2 && cd /tmp/m2', 20000);
  // defaults: a plist in ~/Library/Preferences, read back as on a Mac
  let r = await run('defaults write com.ink.t Name -string "Ana & Bia"; defaults write com.ink.t N -int 42; defaults write com.ink.t On -bool YES; echo V=$(defaults read com.ink.t Name)/$(defaults read com.ink.t N)/$(defaults read-type com.ink.t On); defaults delete com.ink.t N; defaults read com.ink.t N; echo RC=$?; grep -c "<key>" ~/Library/Preferences/com.ink.t.plist', 30000);
  ok('defaults write/read/delete', r.done && /V=Ana & Bia\/42\/Type is boolean/.test(r.out) && rc(r) === '1', tail(r));
  // plutil without python3: the flat plist of defaults
  r = await run('plutil -lint ~/Library/Preferences/com.ink.t.plist; plutil -convert json -o - ~/Library/Preferences/com.ink.t.plist; echo; echo RC=$?; plutil -help >/dev/null; echo H=$?', 30000);
  ok('plutil -lint / -convert json', r.done && /: OK/.test(r.out) && /\{"Name":"Ana & Bia","On":true\}/.test(r.out) && /H=0/.test(r.out), tail(r));
  // textutil: txt -> html -> txt, docx -> txt
  r = await run(`printf 'Ola & <mundo>\\nlinha 2\\n' > a.txt; textutil -convert html a.txt && grep -c '<p>' a.html; textutil -convert txt -stdout a.html | head -n 1; echo ${DOCX} | base64 -d > d.docx; textutil -convert txt d.docx; echo RC=$?; cat d.txt`, 30000);
  ok('textutil txt/html/docx', r.done && /Ola & <mundo>/.test(r.out) && /Segundo & mais/.test(r.out) && rc(r) === '0', tail(r));
  // afplay: the page reads the file and plays it (Audio.play recorded)
  r = await run('printf "RIFF0000WAVE" > s.wav; afplay -v 0.5 s.wav; echo RC=$?', 30000);
  await p.waitForTimeout(3000);
  const pl = (await p.evaluate(() => window.__mac.played))[0] || {};
  ok('afplay FILE (page plays it)', r.done && rc(r) === '0' && /^blob:/.test(pl.src || '') && pl.volume === 0.5, `rc ${rc(r)}, played ${JSON.stringify(pl)}`);
  r = await run('afplay nothere.mp3; echo RC=$?', 20000);
  ok('afplay missing file', r.done && rc(r) === '1' && /AudioFileOpen failed/.test(r.out), tail(r));
  // pmset: no power information in a browser, said plainly
  r = await run('pmset -g >/dev/null; echo G=$?; pmset -g batt', 20000);
  ok('pmset -g / -g batt', r.done && /G=0/.test(r.out) && /not available/.test(r.out), tail(r));
  // softwareupdate -l: lists, exit 0 (was FAIL in COMPAT-SCORE)
  r = await run('softwareupdate -l; echo RC=$?', 120000);
  ok('softwareupdate -l', r.done && rc(r) === '0' && /No new software|found the following/.test(r.out), `${r.s} s, ${tail(r)}`);
  // xattr: adds the attr package once, then a macOS name round trip
  r = await run('echo hi > x; xattr -w com.apple.quarantine "0081;ink" x; echo W=$?; xattr x; xattr -p com.apple.quarantine x; xattr -d com.apple.quarantine x; echo N=$(xattr x | wc -l)', 180000);
  ok('xattr -w/-p/-d', r.done && /W=0/.test(r.out) && /0081;ink/.test(r.out) && /N=0/.test(r.out), `${r.s} s, ${tail(r)}`);
  // sips: ImageMagick from the catalog, added on first use
  r = await run('sips -h >/dev/null; echo H=$?; apk add -q imagemagick >/dev/null 2>&1; magick -size 400x300 xc:red a.png; sips -Z 100 a.png >/dev/null; sips -g pixelWidth -g pixelHeight a.png; sips -s format jpeg a.png --out b >/dev/null; sips -g format b.jpg; echo RC=$?', 300000);
  ok('sips -Z / -g / -s format', r.done && /H=0/.test(r.out) && /pixelWidth: 100/.test(r.out) && /pixelHeight: 75/.test(r.out) && /format: jpeg/.test(r.out), `${r.s} s, ${tail(r)}`);
  // networkQuality: the CI relay only reaches two hosts, so here it must end cleanly (speed shown where the relay allows)
  r = await run('networkQuality -h >/dev/null; echo H=$?; networkQuality -d; echo NQ=$?', 120000);
  const nq = /Downlink capacity: [0-9.]+ Mbps/.test(r.out);
  ok(nq ? 'networkQuality (speed measured)' : 'networkQuality: ends cleanly through the CI relay', r.done && /H=0/.test(r.out) && (nq || (/no answer/.test(r.out) && r.s < 75)), `${r.s} s, ${tail(r)}`);
  r = await run('echo HELP=$(inksoc-help mac 2>&1 | grep -c "sips\\|textutil\\|afplay\\|defaults\\|xattr")$(man plutil 2>&1 | grep -c plutil)', 30000);
  ok('help mac / man plutil', r.done && /HELP=[1-9][1-9]/.test(r.out), (/HELP=\d*/.exec(r.out) || ['HELP=?'])[0]);
  await run('cd /; rm -rf /tmp/m2; defaults delete com.ink.t', 20000);
} catch (e) { err = String(e && e.stack || e).slice(0, 300); }
const good = checks.filter((c) => c.pass).length, all = !err && checks.length > 0 && good === checks.length;
const sum = ['=== SUMMARY ===', `${TAG} MAC-CMDS2: defaults, plutil, textutil, afplay, pmset, softwareupdate, xattr, sips, networkQuality`, ...checks.map((c) => `${c.pass ? 'OK  ' : 'FAIL'} ${c.name}: ${c.info}`),
  `RESULT ${all ? 'OK' : 'FAIL'} ${good}/${checks.length}${err ? '; ERROR ' + err : ''}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await ctx.close(); srv.close(); process.exit(all ? 0 : 1);
