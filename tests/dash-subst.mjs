// item DASH-SUBST (from IPAD-BIGFILE): on iPad Safari, x=$( {loop} | sha256sum | cut ) under the WebAssembly dash took 2x the same
// pipeline without $( ) (2210 vs 1210 ms for 200 MB); BusyBox sh and XeOS: 1200. Same script under dash and busybox sh, isolated page.
// usage: BROWSER=webkit node tests/dash-subst.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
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
}).listen(8141);
const checks = []; let err = '';
const check = (ok, what) => { checks.push({ ok: !!ok, what }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`); };
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'pp-')), { viewport: { width: 1200, height: 900 } });
const p = ctx.pages()[0] || await ctx.newPage();
p.on('dialog', (d) => d.accept().catch(() => {}));
const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
let n = 0;
async function run(cmd, ms = 60000) { // the end marker is built by the shell, so the typed line never matches it
  const k = ++n, t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo IN${k}-$((1+1))E\r`);
  let out = '';
  for (;;) { out = await screen(); if (out.includes(`IN${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
  return out.slice(0, out.indexOf(`IN${k}-2E`) < 0 ? undefined : out.indexOf(`IN${k}-2E`)); // 'clear' wiped the typed line: what is left before the marker is the output
}


const SCRIPT = "T=/tmp/pp; mkdir -p $T; [ -s $T/b10 ] || head -c 10485760 /dev/urandom > $T/b10\nnow() { u=$(cut -d' ' -f1 /proc/uptime); echo ${u%.*}${u#*.}0; }\ns=$(now); { i=0; while [ $i -lt 20 ]; do cat $T/b10; i=$((i+1)); done; } | sha256sum >/dev/null; e=$(now); echo \"B=$((e-s))\"\ns=$(now); x=$({ i=0; while [ $i -lt 20 ]; do cat $T/b10; i=$((i+1)); done; } | sha256sum | cut -c1-8); e=$(now); echo \"A1=$((e-s))\"\ns=$(now); x=$({ i=0; while [ $i -lt 20 ]; do cat $T/b10; i=$((i+1)); done; } | sha256sum | cut -c1-8); e=$(now); echo \"A2=$((e-s))\"\ns=$(now); x=$({ i=0; while [ $i -lt 20 ]; do cat $T/b10; i=$((i+1)); done; } | sha256sum); e=$(now); echo \"AN=$((e-s))\"\ns=$(now); x=$(cat $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 $T/b10 | sha256sum | cut -c1-8); e=$(now); echo \"F=$((e-s))\"\n";
const rows = [];
try {
  await p.goto(`http://localhost:8141/index.html?engine=unkernel&net=0`);
  const boot = async () => { await p.evaluate(() => { if (!w) $('start').click(); }); await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 }); await p.waitForTimeout(8000); };
  await boot();
  for (let i = 0; i < 3 && !(await p.evaluate(() => self.crossOriginIsolated)); i++) { await p.reload(); await boot(); }
  const coi = await p.evaluate(() => self.crossOriginIsolated);
  const b64 = Buffer.from(SCRIPT).toString('base64');
  const sh = (await run(`echo ${b64} | base64 -d > /tmp/t.sh; cat /run/inksoc-sh; head -c 4 /usr/lib/inksoc/shx | od -An -c | tr -d ' ' | grep -q asm || inksh dash 2>&1 | tail -n 1; cat /run/inksoc-sh; head -c 4 /usr/lib/inksoc/shx | od -An -c | tr -d ' '`)).trim().replace(/\s+/g, ' ');
  check(true, `page isolated ${coi}; /bin/sh: ${sh}`);
  for (let r = 1; r <= 3; r++) for (const s of ['sh', 'busybox sh']) {
    const o = await run(`${s} /tmp/t.sh | tr '\\n' ' '`, 300000);
    const v = Object.fromEntries([...o.matchAll(/(\w+)=(\d+)/g)].map((m) => [m[1], +m[2]]));
    rows.push(`${s.padEnd(10)} run ${r}: B ${v.B} | A1 ${v.A1} | A2 ${v.A2} | A no cut ${v.AN} | F cat-in-subst ${v.F}`);
    console.log(rows[rows.length - 1]);
    if (!v.B || !v.A2) check(false, `${s} run ${r}: ${o.trim().slice(0, 120)}`);
  }
} catch (e) { err = String(e).slice(0, 300); }
const ok = !err && checks.every((c) => c.ok) && rows.length === 6;
const sum = ['=== SUMMARY ===', `${ok ? 'OK  ' : 'FAIL'} DASH-SUBST ${TAG} ms for 200 MB, smaller is better (A = x=$( {loop} | sha256sum | cut ), B = same without $( ))`, ...checks.map((c) => `${c.ok ? 'OK  ' : 'FAIL'} ${c.what}`), ...rows, ...(err ? ['FAIL error: ' + err] : [])].join('\n');
console.log(sum); fs.writeFileSync('dash-subst-summary.txt', sum + '\n');
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum + '\n');
await ctx.close(); srv.close(); process.exit(ok ? 0 : 1);
