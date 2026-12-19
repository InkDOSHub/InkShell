// item NODE-WEBKIT (measure first, owner 19/12): COMPAT-SCORE found `node -e "console.log(6*7)"` OK in Chromium, FAIL in WebKit.
// Boots the page, runs `apk add nodejs` (Alpine aarch64 Node.js, through the CI relay) and prints what node does: version,
// `node -e` with its exit code and output, the same with --jitless and with a small heap, the guest memory and the kernel log.
// One boot per RAM size in MEMS (default "320,1024": the WebKit default RAM and the Chromium desktop one) to test the memory idea.
// usage: BROWSER=webkit node tests/node-webkit.mjs   (BROWSER=chromium for the reference; MEMS=320 for one boot)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
const MEMS = (process.env.MEMS || '320,1024').split(',').map(Number);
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
}).listen(8138);

// each step writes its own output to a file, so the screen (and its wrapping) never cuts it
const STEPS = [
  // the COMPAT-SCORE way: node is not installed, the command-not-found installer (/etc/kw-apk-install) adds nodejs at first use,
  // inside $( ); stdout and stderr kept apart to see what the check compares with 42
  ['node -e at first use (auto-install)', 'node -e "console.log(6*7)" > /tmp/fu.out 2> /tmp/fu.err; echo "rc=$?"; echo "stdout:"; head -c 600 /tmp/fu.out; echo "stderr:"; tail -c 800 /tmp/fu.err', 600],
  ['the check as compat.sh runs it', '[ "$(node -e "console.log(6*7)")" = 42 ] && echo CHECK-OK || echo CHECK-FAIL', 200],
  ['apk add nodejs', 'apk add -q nodejs', 600],
  ['which node', 'command -v node; ls -lL "$(command -v node)"; file "$(command -v node)" 2>/dev/null; head -c 4 "$(command -v node)" | od -c | head -1'],
  ['node --version', 'timeout 120 node --version'],
  ['node -e (the COMPAT-SCORE check)', 'timeout 180 node -e "console.log(6*7)"', 200],
  ['node --jitless -e', 'timeout 180 node --jitless -e "console.log(6*7)"', 200],
  ['node small heap -e', 'timeout 180 node --max-old-space-size=64 --max-semi-space-size=1 -e "console.log(6*7)"', 200],
  ['node -p process.memoryUsage', 'timeout 180 node -p "JSON.stringify(process.memoryUsage())"', 200],
  ['memory', 'free -m; ulimit -a 2>&1 | grep -iE "virtual|data|stack"; cat /proc/sys/vm/overcommit_memory'],
  ['kernel log (tail)', 'dmesg | grep -iE "node|oom|killed|segfault|fault|unhandled" | tail -n 15'],
];

let n = 0;
async function run(p, cmd, ms) {
  const k = ++n, t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo NW${k}-$((1+1))E\r`);
  const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
  let out = '';
  for (;;) { out = await screen(); if (out.includes(`NW${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
  return { out, ms: Date.now() - t0, done: out.includes(`NW${k}-2E`) };
}

const report = [], verdict = {}, first = [];
for (const mem of MEMS) {
  let err = '';
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'nodewk-')), { viewport: { width: 1200, height: 900 } });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('dialog', (d) => d.accept().catch(() => {}));
  report.push(`##### RAM ${mem} MB`);
  try {
    await p.goto(`http://localhost:8138/index.html?engine=unkernel&mem=${mem}&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}`);
    await p.evaluate(() => { if (!w) $('start').click(); });
    await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
    await p.waitForTimeout(3000);
    for (const [name, cmd, sec = 60] of STEPS) {
      const f = `/tmp/nw${n + 1}.txt`;
      const t0 = Date.now();
      const r = await run(p, `( ${cmd} ) > ${f} 2>&1; echo "rc=$?" >> ${f}`, (sec + 30) * 1000);
      const wall = Date.now() - t0;
      const body = r.done ? (await run(p, `tail -n 25 ${f} | cut -c1-200`, 30000)).out.split('\n')
        .filter((l) => l.trim() && !/NW\d+-|^clear|tail -n 25/.test(l)).join('\n') : '(step did not finish: timeout of the test)';
      report.push(`--- ${name} (${(wall / 1000).toFixed(1)} s)\n${body}`);
      if (name.startsWith('node -e at first')) first.push(`${mem} MB ${/rc=0/.test(body) && /stdout:\n42/.test(body) ? 'OK' : 'FAIL'}`);
      if (name.startsWith('node -e (')) verdict[mem] = /^42$/m.test(body) && /rc=0/.test(body) ? 'OK' : 'FAIL';
      if (!r.done) break;
    }
  } catch (e) { err = String(e && e.stack || e).slice(0, 300); report.push('ERROR ' + err); }
  await ctx.close();
}
const sum = ['=== SUMMARY ===', `${TAG} NODE-WEBKIT measure: apk add nodejs, then node -e "console.log(6*7)"`, ...report,
  `node -e at first use (auto-install), per boot: ${first.join(', ') || 'not reached'}`,
  `node -e by RAM: ${MEMS.map((m) => `${m} MB ${verdict[m] || 'not reached'}`).join(', ')}`,
  `RESULT ${MEMS.every((m) => verdict[m]) ? 'OK (measure)' : 'FAIL (a boot did not reach node -e)'}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
srv.close(); process.exit(sum.includes('RESULT OK') ? 0 : 1);
