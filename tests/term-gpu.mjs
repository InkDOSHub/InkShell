// TERM-GPU (owner 16/12: "does the Linux terminal use the graphics chip too? measure"): how much of a command's wall time is the
// screen. The same output-heavy commands run to the terminal and to /dev/null (Linux only); the difference is the page's
// transport + xterm parsing + drawing. Then the same with xterm's WebGL renderer (xterm-addon-webgl 0.16.0, MIT, the match
// of the vendored xterm 5.3.0, loaded by the test only) instead of the default DOM renderer. CI GL may be software
// (no GPU on the runner): the WebGL row is a hint; the device decides. Wall time per command (ms, smaller is better).
// node tests/term-gpu.mjs   (repo root served; BROWSER=webkit|chromium; WEBGL_JS=path of xterm-addon-webgl.js)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.txt': 'text/plain' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); let p = path.join(root, decodeURIComponent(u.pathname));
  if (u.pathname === '/__webgl.js') p = process.env.WEBGL_JS || '';
  if (!p || (!p.startsWith(root) && u.pathname !== '/__webgl.js') || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) { const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1; res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 }); fs.createReadStream(p, { start: a, end: b }).pipe(res); }
  else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8141);
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium', REPS = +(process.env.REPS || 3);
const say = (s) => console.log(s);
const b = await (WK ? pw.webkit : pw.chromium).launch();
const lines = [], fails = [];
async function session(renderer) {
  const p = await b.newPage({ viewport: { width: 1200, height: 800 } });
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  await p.goto('http://localhost:8141/index.html?engine=unkernel&mem=320&swap=0');
  await p.evaluate(() => { if (!w) $('start').click(); });
  const txt = () => p.evaluate(() => { const bb = term.buffer.active; let s = ''; for (let i = Math.max(0, bb.length - 60); i < bb.length; i++) s += bb.getLine(i).translateToString(true) + '\n'; return s; });
  let up = false; for (let i = 0; i < 240 && !(up = /⇒ $/m.test(await txt())); i++) await p.waitForTimeout(1000);
  if (!up) { fails.push(renderer + ': no prompt'); await p.close(); return; }
  await p.waitForTimeout(8000); // the boot's own background work (inksh auto, mawk) settles
  let gl = 'dom';
  if (renderer === 'webgl') {
    gl = await p.evaluate(() => new Promise((ok) => { const s = document.createElement('script'); s.src = '/__webgl.js'; s.onload = () => {
      try { const a = new WebglAddon.WebglAddon(); a.onContextLoss(() => {}); term.loadAddon(a); ok('webgl'); } catch (e) { ok('webgl failed: ' + e.message); } };
      s.onerror = () => ok('webgl script missing'); document.head.appendChild(s); }));
    if (gl !== 'webgl') { fails.push(gl); await p.close(); return; }
  }
  // end marker: the time xterm finished parsing the chunk that carries it (write callback), on the page clock
  await p.evaluate(() => { const ow = term.write.bind(term); term.write = (d, cb) => ow(d, () => { if (typeof d === 'string' && d.indexOf('ZQEND') >= 0) window.__end = performance.now(); if (cb) cb(); }); });
  const run = async (cmd) => {
    const t = await p.evaluate((c) => { window.__end = 0; window.__t0 = performance.now(); send(c + "; echo ZQ''END\r"); return window.__t0; }, cmd);
    for (let i = 0; i < 1200; i++) { const e = await p.evaluate(() => window.__end); if (e) return Math.round(e - t); await p.waitForTimeout(100); }
    return -1;
  };
  await run('seq 1 300000 > /tmp/s.txt; ls -lR / > /tmp/l.txt 2>/dev/null; wc -c /tmp/s.txt /tmp/l.txt | tr "\\n" " "; clear');
  const cases = [['seq 300k lines', 'seq 1 300000'], ['cat 2 MB file', 'cat /tmp/s.txt'], ['ls -lR / listing', 'cat /tmp/l.txt']];
  for (const [name, cmd] of cases) {
    const scr = [], nul = [];
    for (let r = 0; r < REPS; r++) { nul.push(await run(cmd + ' > /dev/null')); await run('clear'); scr.push(await run(cmd)); await run('clear'); }
    const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
    const ms = med(scr), mn = med(nul), share = ms > 0 ? Math.round(100 * (ms - mn) / ms) : -1;
    const l = `[${TAG}] ${renderer.padEnd(5)} ${name.padEnd(15)} screen ${String(ms).padStart(6)} ms, /dev/null ${String(mn).padStart(6)} ms -> screen share ${share}% (runs ${scr.join('/')} | ${nul.join('/')})`;
    say(l); lines.push({ renderer, name, ms, mn, share, l });
  }
  // the same 2 MB written straight into xterm by the page (no Linux, no transport): xterm's own parse + draw cost
  const direct = [];
  for (let r = 0; r < REPS; r++) {
    direct.push(await p.evaluate(() => new Promise((ok) => { let s = ''; for (let i = 1; i <= 300000; i++) s += i + '\n'; const t = performance.now(); term.write(s, () => ok(Math.round(performance.now() - t))); })));
    await run('clear');
  }
  const dm = direct.slice().sort((x, y) => x - y)[direct.length >> 1];
  const l = `[${TAG}] ${renderer.padEnd(5)} xterm alone 2 MB (page writes it, no Linux) ${dm} ms (runs ${direct.join('/')})`;
  say(l); lines.push({ renderer, name: 'xterm alone', ms: dm, mn: 0, share: 100, l });
  await p.close();
}
for (const r of (process.env.RENDERERS || 'dom,webgl').split(',')) await session(r);
await b.close(); srv.close();
say('\n=== SUMMARY ===');
for (const x of lines) say(x.l);
for (const n of [...new Set(lines.map((x) => x.name))]) {
  const d = lines.find((x) => x.name === n && x.renderer === 'dom'), g = lines.find((x) => x.name === n && x.renderer === 'webgl');
  if (d && g) say(`[${TAG}] ${n}: webgl/dom screen time ${(g.ms / Math.max(1, d.ms)).toFixed(2)}x (smaller is better)`);
}
say((fails.length || !lines.length ? 'FAIL ' : 'OK ') + lines.length + ' rows' + (fails.length ? '; ' + fails.join('; ') : ''));
process.exit(fails.length || !lines.length ? 1 : 0);
