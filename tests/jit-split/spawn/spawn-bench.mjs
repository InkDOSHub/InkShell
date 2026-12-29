// spawn-bench: boots the page per variant (in turns), runs guest commands and prints guest-measured times.
// env: BROWSER=webkit|chromium ROOT=served dir VARIANTS=a,b ROUNDS=n CMDS='name=cmd;;name=cmd' K=reps per boot PRE=command once after boot
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const { chromium, webkit } = await import(process.env.PW || 'playwright');
const H = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'cross-origin' };
const T = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const WK = process.env.BROWSER === 'webkit', root = process.env.ROOT, PORT = 8000 + (process.pid % 900);
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { ...H, 'content-type': T[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) { const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 }); fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);
const VARIANTS = process.env.VARIANTS.split(','), ROUNDS = +(process.env.ROUNDS || 3), K = +(process.env.K || 5);
const CMDS = process.env.CMDS.split(';;').map((s) => { const i = s.indexOf('='); return [s.slice(0, i), s.slice(i + 1)]; });
for (let r = 0; r < ROUNDS; r++) {
  const order = r % 2 ? [...VARIANTS].reverse() : VARIANTS;
  for (const v of order) {
    const [engine, query] = v.split('@');
    const ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-')), { headless: process.env.HEADED !== '1', viewport: { width: 1280, height: 900 }, env: { ...process.env, ...Object.fromEntries((process.env.JSCENV || '').split(',').filter(Boolean).map((x) => x.split('='))) } });
    const p = ctx.pages()[0] || await ctx.newPage();
    p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
    p.on('dialog', (d) => d.accept().catch(() => {}));
    const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (!l) continue; s += (l.isWrapped ? '' : '\n') + l.translateToString(true); } return s; });
    let n = 0;
    const run = async (cmd, ms) => { const k = ++n, t0 = Date.now(); await p.evaluate(() => term.clear()); await p.evaluate((t) => send(t), `clear; ${cmd}; echo RS${k}-$((1+1))E\r`);
      let out = ''; for (;;) { out = await screen(); if (out.includes(`RS${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(200); } return out; };
    try {
      await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&tsk=1x00000000000000000000BB${engine === 'jit2' ? '&jit2=1' : ''}${query ? '&' + query : ''}`);
      await p.evaluate(() => { if (!w) $('start').click(); });
      await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 300000, polling: 500 });
      await p.waitForTimeout(3000);
      for (let i = 0; i < 20 && !(await run('echo READY$((40+2))', 20000)).includes('READY42'); i++) await p.waitForTimeout(2000);
      const kernel = (await run('cat /proc/cmdline', 20000)).replace(/\s+/g, ' ').match(/kwemu\.\S+/g) || [];
      await p.waitForTimeout(+(process.env.QUIET || 20000));
      if (process.env.PRE) await run(process.env.PRE, 600000);
      for (let k = 0; k < K; k++) for (const [name, cmd] of CMDS) {
        const o = await run(`us(){ adjtimex | awk '/tv_sec/{s=$2}/tv_usec/{u=$2}END{printf "%d\\n", s*1000000+u}'; }; a=$(us); ${cmd} ${process.env.DBG ? "" : ">/dev/null 2>&1"}; b=$(us); echo T=$((b - a))`, 600000);
        const m = /T=(\d+)/.exec(o); if (process.env.DBG) console.log(o.trim().slice(-600)); console.log(`SB ${r} ${v} ${name} ${k} ${m ? m[1] : 'NA'} ${kernel.join(',')}`);
      }
    } catch (e) { console.log('ERR', v, String(e).slice(0, 200)); }
    await ctx.close();
  }
}
srv.close(); console.log('=== SUMMARY ===\ndone');
