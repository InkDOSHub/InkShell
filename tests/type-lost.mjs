// Item TYPE-LOST: does a line typed right after a command ends arrive whole? Types LINES numbered 600-character lines, each one
// the moment the previous command's end marker is on the screen, then compares what the guest's file holds.
// MODE=append: `echo <600> >> file` (the case RAW-SET found); every lost line is printed with the screen after it, which shows
// what the shell did get. LOAD=N keeps N busy Workers running in the page's browser.
// usage: BROWSER=chromium LINES=100 LOAD=0 node tests/type-lost.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const pw = await import(process.env.PW || 'playwright'), { chromium, webkit } = pw.default || pw;
const WK = process.env.BROWSER === 'webkit', LINES = +(process.env.LINES || 100), LOAD = +(process.env.LOAD || 0), LEN = +(process.env.LEN || 600);
const TAG = `[${WK ? 'WebKit' : 'Chromium'} ${os.arch()} load ${LOAD}]`;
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
}).listen(0);
await new Promise((r) => srv.once('listening', r));
const PORT = srv.address().port;
let err = '', lost = [], timeouts = 0, got = 0;
const ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'tl-')), { headless: process.env.HEADED !== '1', viewport: { width: 1280, height: 900 } });
try {
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('dialog', (d) => d.accept().catch(() => {}));
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0${process.env.Q || ''}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (!l) continue; s += (l.isWrapped ? '' : '\n') + l.translateToString(true); } return s; });
  let n = 0;
  const run = async (cmd, ms = 15000) => {
    const k = ++n, t0 = Date.now(); let out = '';
    await p.evaluate(() => term.clear());
    await p.evaluate((t) => send(t), `clear; ${cmd}; echo TL${k}-$((1+1))E\r`);
    for (;;) { out = await screen(); if (out.includes(`TL${k}-2E`)) return { ok: true, out }; if (Date.now() - t0 > ms) return { ok: false, out }; await p.waitForTimeout(+(process.env.POLL || 20)); }
  };
  for (let i = 0; i < 20 && !(await run('echo READY$((40+2))')).out.includes('READY42'); i++) await p.waitForTimeout(2000);
  await p.waitForTimeout(8000); // the page's own work after the boot
  if (LOAD) await p.evaluate((k) => { self.__busy = []; for (let i = 0; i < k; i++) self.__busy.push(new Worker(URL.createObjectURL(new Blob(['for(;;);'])))); }, LOAD);
  await run('rm -f /tmp/tl');
  const pad = (i) => (`L${i}_` + 'abcdefghij'.repeat(LEN / 10 + 1)).slice(0, LEN);
  for (let i = 1; i <= LINES; i++) { const r = await run(`echo ${pad(i)} >> /tmp/tl`); if (!r.ok) timeouts++; lost.push({ i, s: r.out.trim().slice(-700), ok: r.ok }); }
  const o = (await run('awk \'{ split($0, a, "_"); print "G" a[1] ":" length($0) ";" }\' /tmp/tl | tr -d "\\n"', 30000)).out;
  const have = new Map([...o.matchAll(/GL(\d+):(\d+);/g)].map((m) => [+m[1], +m[2]]));
  got = [...have].filter(([i, len]) => len === LEN).length;
  lost = lost.filter((x) => have.get(x.i) !== LEN);
  for (const x of lost.slice(0, 5)) console.log(`LOST line ${x.i} (end marker ${x.ok ? 'seen' : 'never seen'}); the screen after it:\n${x.s}\n--`);
} catch (e) { err = String(e && e.message || e); console.log('ERROR', err); }
const pass = !err && got === LINES && !timeouts;
console.log('\n=== SUMMARY ===');
console.log(`${TAG} TYPE-LOST: ${pass ? 'OK' : 'FAIL'}: ${got} of ${LINES} typed lines arrived whole (bigger is better), ${timeouts} without an end marker${err ? ', error: ' + err : ''}`);
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
await ctx.close(); srv.close(); process.exit(pass ? 0 : 1);
