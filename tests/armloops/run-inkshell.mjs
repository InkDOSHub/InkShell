// ARM-LOOPS: the aarch64 twins of x86jit/tests/sum_*.s run natively in InkShell's guest (unkernel, JIT2), for a fair
// ARM-vs-x86 comparison. Boots the page, copies the static ELFs in (base64 in 1200-char pieces: BusyBox ash drops lines
// over ~2 KB), checks the N=1000 output, then times N=1e9 three times (median). Ends with === SUMMARY ===.
// usage: BROWSER=webkit|chromium node tests/armloops/run-inkshell.mjs   (from the repository root)
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const root = process.cwd(), PORT = 8197, RUNS = +(process.env.RUNS || 3);
const T = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const srv = http.createServer((q, r) => { const p = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { r.writeHead(404); r.end(); return; }
  r.writeHead(200, { 'content-type': T[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' }); fs.createReadStream(p).pipe(r); }).listen(PORT);
const b = await engine.launch(); const p = await b.newPage();
p.on('pageerror', (e) => console.log('[page error]', String(e).slice(0, 160)));
await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&net=0`);
await p.evaluate(() => { if (!window.w) document.getElementById('start')?.click(); }).catch(() => {});
const text = () => p.evaluate(() => { const bb = term.buffer.active; let s = ''; for (let i = 0; i < bb.length; i++) { const l = bb.getLine(i); if (l) s += (l.isWrapped ? '' : '\n') + l.translateToString(true); } return s; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tb = Date.now(); let booted = false;
while (Date.now() - tb < 300000) { if (/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m.test(await text())) { booted = true; break; } await sleep(1000); }
console.log(`boot: ${booted ? 'ok' : 'TIMEOUT'} ${Date.now() - tb} ms`);
await sleep(5000);
let k = 0;
const sh = async (cmd, ms = 600000, poll = 200) => { const id = 'm' + (++k); await p.evaluate(() => term.clear()); await p.evaluate((c) => send(c), `${cmd}; echo ${id}""-END\r`);
  const e = Date.now(); while (Date.now() - e < ms) { const s = await text(); if (s.includes(id + '-END')) return s; await sleep(poll); } return null; };
const rows = [], fails = [];
console.log('uname:', (/aarch64|x86_64|\w+64/.exec((await sh('uname -m', 30000)) || '') || ['?'])[0]);
let base = 0; for (let i = 0; i < 5; i++) { const a = Date.now(); await sh('true', 30000); base = i ? Math.min(base, Date.now() - a) : Date.now() - a; }
for (let i = 0; i < 5; i++) { const a = Date.now(); await sh('true', 30000, 10); base = Math.min(base, Date.now() - a); }
console.log(`true round trip: ${base} ms`);
const put = async (src, dst) => { const b64 = fs.readFileSync(src).toString('base64');
  await sh(`rm -f ${dst}.b64`, 30000);
  for (let i = 0; i < b64.length; i += 1200) await sh(`printf %s ${b64.slice(i, i + 1200)} >> ${dst}.b64`, 30000);
  await sh(`base64 -d ${dst}.b64 > ${dst} && chmod +x ${dst}`, 60000); };
const PER = { sum_reg: 4, sum_mem: 10, sum_call: 10 }, X86PER = { sum_reg: 4, sum_mem: 5, sum_call: 10 };
for (const t of ['sum_reg', 'sum_mem', 'sum_call']) {
  await put(`tests/armloops/bin/${t}.1000`, `/tmp/${t}.1000`);
  const c = await sh(`/tmp/${t}.1000; echo C=$?`, 60000);
  if (!c || !/500500\s+C=0/.test(c)) { fails.push(`${t} N=1000: ${(c || 'hang').slice(-160)}`); continue; }
  await put(`tests/armloops/bin/${t}.1000000000`, `/tmp/${t}`);
  const ms = [];
  for (let r = 0; r < RUNS; r++) {
    const t1 = Date.now(); const s = await sh(`/tmp/${t} > /tmp/${t}.out; echo R=$(cat /tmp/${t}.out) C=$?`, 900000, 10); // 10 ms poll: the timing resolution
    const d = Date.now() - t1 - base; // busybox date has no %N: time it here, minus a plain command's round trip
    const m = s && /R=(\d+) C=(\d+)/.exec(s);
    if (!m || m[1] !== '500000000500000000') { fails.push(`${t} run ${r}: ${(s || 'hang').slice(-160)}`); break; }
    ms.push(d); console.log(`${t} run ${r}: ${d} ms`);
  }
  if (ms.length < RUNS) continue;
  const med = ms.slice().sort((a, b) => a - b)[RUNS >> 1];
  rows.push(`| ${t} | ${PER[t]} | ${ms.join(' / ')} | ${med} | ${(PER[t] * 1e9 / (med * 1000)).toFixed(1)} | ${(X86PER[t] * 1e9 / (med * 1000)).toFixed(1)} |`);
}
console.log(`\n=== SUMMARY ===\n${process.env.BROWSER || 'chromium'}: aarch64 loops natively in the InkShell guest (unkernel JIT2), N = 1e9, median of ${RUNS} (lower ms / higher MIPS = better)`);
console.log('| test | arm ins/iter | ms runs | ms median | ARM MIPS | x86-equiv MIPS |\n|---|---|---|---|---|---|\n' + rows.join('\n'));
console.log(fails.length ? 'FAIL: ' + fails.join(' / ') : 'OK'); await b.close(); srv.close(); process.exit(fails.length ? 1 : 0);
