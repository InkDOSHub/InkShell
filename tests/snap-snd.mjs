// item GAME-SOUND + TERM-SNAP: a saved session continues whatever ?snd= says now. The engine refuses a snapshot whose devices differ,
// so a session saved without ?snd=1 and opened with it (or the other way round) was lost. snap.json keeps `snd`, as mem and cpus.
// Five cases (saved -> opened): 0->0, 1->1, 0->1, 1->0, and an old snap.json with no `snd` opened with ?snd=1 (= no sound). In each,
// the shell variable, the /tmp file and the background program go on; the sound card is the saved one; one line says so when it differs.
// usage: BROWSER=chromium|webkit node tests/snap-snd.mjs   (CASES=0-1,old-1: only these)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pwm = await import(process.env.PW || 'playwright'), pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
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
}).listen(8147);
const checks = [];
const check = (ok, what) => { checks.push({ ok: !!ok, what }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`); };
const NOTE = /the sound change \(\?snd\) applies at the next fresh start/;

async function one(name) {
  const [from, to] = name.split('-'), old = from === 'old', had = from === '1', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snd-'));
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(dir, { viewport: { width: 1200, height: 900 } });
  try {
    const p = ctx.pages()[0] || await ctx.newPage();
    p.on('dialog', (d) => d.accept().catch(() => {}));
    const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
    let n = 0;
    const run = async (cmd, ms = 60000) => { // the end marker is built by the shell, so the typed line never matches it
      const k = `${name}${++n}`, t0 = Date.now(); let out = '', at = -1;
      await p.evaluate((t) => send(t), `clear; ${cmd}; echo IN${k}-$((1+1))E\r`);
      while (at < 0 && Date.now() - t0 < ms) { await p.waitForTimeout(300); out = await screen(); at = out.indexOf(`IN${k}-2E`); }
      return at < 0 ? '(no answer) ' + out.trim().slice(-200) : out.slice(0, at);
    };
    const open = async (snd, extra) => {
      await p.goto(`http://localhost:8147/index.html?engine=unkernel&net=0&swap=0${snd ? '&snd=1' : ''}${extra}`);
      await p.evaluate(() => { if (!w) $('start').click(); });
    };
    await open(had, '&ukhold=1');
    await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
    await p.waitForTimeout(3000);
    await run('cd /tmp; export SNAPX=abc123; echo kept > /tmp/f; (i=0; while :; do i=$((i+1)); echo $i > /tmp/cnt; sleep 1; done) >/dev/null 2>&1 & true');
    const c1 = +(await run('sleep 2; cat /tmp/cnt')).trim().split(/\s+/).pop();
    // the page leaves the screen: saved and held there, then the page is loaded again
    const meta = await p.evaluate(async (strip) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      const t = performance.now(); __uk.snapSave();
      while (!__uk.snapHeld && typeof __uk.snap !== 'string' && performance.now() - t < 120000) await new Promise((r) => setTimeout(r, 50));
      if (!__uk.snapHeld) throw new Error('not saved: ' + JSON.stringify(__uk.snap));
      const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('inkshell-snap'), f = await d.getFileHandle('snap.json');
      const m = JSON.parse(await (await f.getFile()).text());
      if (strip) { delete m.snd; const o = await f.createWritable(); await o.write(JSON.stringify(m)); await o.close(); }
      return m;
    }, old);
    await open(to === '1', '&ukrestore=1');
    let ended = ''; // the page that cannot continue says so and loads itself again after 2.5 s
    for (const t0 = Date.now(); !ended && Date.now() - t0 < 240000; await p.waitForTimeout(200)) {
      const s = await p.evaluate(() => ({ up: !!window.__uk && window.__uk.bootStep === 'kernel up' && !!window.__uk.restoring && ukBooted })).catch(() => ({})), txt = await screen().catch(() => '');
      if (/could not be (continued|read)/.test(txt)) ended = (/\[[^[]*could not be (continued|read)[^\]]*/.exec(txt.replace(/\n/g, '')) || ['lost'])[0]; else if (s.up) ended = 'up';
    }
    if (ended !== 'up') { check(false, `${name}: the session is lost: ${ended || 'no prompt in 240 s'}`); return; }
    await p.waitForTimeout(1500);
    const note = NOTE.test((await screen()).replace(/\n/g, ''));
    // one echo, so the welcome line of the page cannot come between the values
    const a = await run('a=$(cat /tmp/cnt); sleep 2; [ -e /dev/snd/pcmC0D0p ] && c=1 || c=0; echo "X=$SNAPX $PWD $(cat /tmp/f) $a $(cat /tmp/cnt) CARD=$c"');
    const m = /X=abc123 \/tmp kept (\d+) (\d+) CARD=(\d)/.exec(a);
    check(m && +m[1] >= c1 && +m[2] > +m[1], `${name}: the session goes on (variable, folder, /tmp file, background count ${c1} -> ${m ? m[1] + ' -> ' + m[2] : JSON.stringify(a.trim().slice(0, 160))})`);
    check(m && (m[3] === '1') === had, `${name}: sound card as saved (${had ? 'yes' : 'no'}): ${m ? (m[3] === '1' ? 'yes' : 'no') : '?'}`);
    check(note === (had !== (to === '1')), `${name}: the line about the sound change is ${note ? 'shown' : 'not shown'}`);
    // the next save must say what this machine has, not what the address says
    const again = await p.evaluate(async () => { const r = await __uk.snapSave(); const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('inkshell-snap'); return { r, snd: JSON.parse(await (await (await d.getFileHandle('snap.json')).getFile()).text()).snd }; });
    check(again.r === 'saved' && again.snd === had && meta.snd === (old ? undefined : had), `${name}: snap.json says snd ${meta.snd} at the first save, ${again.snd} at the next (${again.r})`);
  } catch (e) { check(false, `${name}: error ${String(e && e.message || e).slice(0, 200)}`); } finally { await ctx.close().catch(() => {}); fs.rmSync(dir, { recursive: true, force: true }); }
}
const CASES = (process.env.CASES || '0-0,1-1,0-1,1-0,old-1').split(',');
for (const c of CASES) await one(c);
const good = checks.filter((c) => c.ok).length, all = good === checks.length && checks.length === 4 * CASES.length;
const sum = ['=== SUMMARY ===', `${TAG} SNAP-SND: a saved session continues with and without ?snd=1 (saved -> opened)`, ...checks.map((c) => `${c.ok ? 'OK  ' : 'FAIL'} ${c.what}`), `RESULT ${all ? 'OK' : 'FAIL'} ${good}/${checks.length}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
srv.close(); process.exit(all ? 0 : 1);
