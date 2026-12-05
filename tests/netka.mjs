// item NET-KA (measure, owner 5/12: free plan only, "the limit must go"): the own relay session dies after ~240 MB (NET-AFTER2/NET-FIX,
// iPhone 184-247 MB). Does a tiny packet from the page every 256 KB received (gcprobe.js ?ukka=256, KB; RELAY-DO: the relay session in a Durable Object) keep it alive? Two fresh pages
// through the CI Worker `wisp-ci`, rotation off (?ukrot=0): "off" (no keepalive) and "ka" (keepalive 1 MB); each runs 3 full 240 MB
// downloads in a row (~720 MB in one session). Gain wanted: "ka" 3/3 ok on 1 socket while "off" dies. usage: BROWSER=webkit node tests/netka.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
const ISO = 'http://dl-cdn.alpinelinux.org/alpine/v3.21/releases/x86_64/alpine-standard-3.21.0-x86_64.iso';
const IDX = 'http://dl-cdn.alpinelinux.org/alpine/v3.21/main/x86_64/APKINDEX.tar.gz';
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
}).listen(8134);
const out = {}; let err = '';
async function variant(name, extra) {
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'ka-')), { viewport: { width: 1200, height: 900 } });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('dialog', (d) => d.accept().catch(() => {}));
  const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
  const res = []; let n = 0;
  try {
    await p.goto(`http://localhost:8134/index.html?engine=unkernel&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}&ukrot=0${extra}`);
    await p.evaluate(() => { if (!w) $('start').click(); });
    await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
    await p.waitForTimeout(3000);
    for (let i = 1; i <= 3; i++) {
      const k = ++n, t0 = Date.now();
      await p.evaluate(() => term.clear());
      await p.evaluate((t) => send(t), `clear; timeout 300 wget -O /dev/null ${ISO} 2>/tmp/wg; echo RC=$?; echo NK${k}-$((1+1))E\r`);
      let o = '';
      for (;;) { o = await screen(); if (o.includes(`NK${k}-2E`) || Date.now() - t0 > 320000) break; await p.waitForTimeout(1000); }
      const st = await p.evaluate(() => ((window.__uk || {}).gc || {}).stats || {});
      const m = /RC=(\d+)/.exec(o);
      res.push({ rc: m ? +m[1] : null, s: Math.round((Date.now() - t0) / 1000), rxMB: st.rxMB, sockets: st.sockets, ka: st.ka, closes: (st.closes || []).map((c) => (c.ws != null ? 'ws ' + c.ws : 'wisp ' + c.wisp) + '@' + Math.round(c.rxKB / 1024)).join(' ') });
      console.log(name + ' ' + i + ' ' + JSON.stringify(res[res.length - 1]));
    }
  } catch (e) { err += name + ': ' + String(e && e.message || e).slice(0, 150) + '; '; }
  out[name] = res;
  await ctx.close();
}
await variant('off', '&ukka=0');
await variant('ka', '&ukka=256'); // RELAY-DO: 256 KB
const line = (nm) => { const r = out[nm] || []; return `${nm.padEnd(3)}: ` + r.map((x, i) => `#${i + 1} rc ${x.rc} ${x.s}s rx ${x.rxMB} MB sockets ${x.sockets}${nm === 'ka' ? ' ka ' + x.ka : ''}`).join(' | ') + (r.length ? ' | closes ' + (r[r.length - 1].closes || 'none') : ' not run'); };
const ok = (nm) => (out[nm] || []).length === 3 && out[nm].every((x) => x.rc === 0) && out[nm][2].sockets === 1;
const sum = ['=== SUMMARY ===', `${TAG} NET-KA: 3 x 240 MB in one relay session (wisp-ci), rotation off; gain wanted: ka 3/3 on 1 socket, off dies`,
  line('off'), line('ka'),
  `RESULT ${ok('ka') && !ok('off') ? 'GAIN: keepalive keeps the session alive' : ok('ka') && ok('off') ? 'NO VERDICT: off did not die either' : 'NO GAIN: ka died too'}${err ? '; ERROR ' + err : ''}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
srv.close(); process.exit(0);
