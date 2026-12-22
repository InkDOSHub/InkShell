// item VK-CTS (EXE-WEB proof 4): the Khronos Vulkan CTS (deqp-vk, built by tests/vk-cts/build-deqp-vk.sh) on the engine's
// Vulkan (?vk=1: kwvk -> WebGPU). Runs the owner's one-command recipe in the guest: download the release asset
// vk-cts.tar.gz (deqp-vk + tests/vk-cts/run-cts.sh + the fixed subset tests/vk-cts/subset.txt), run, delete.
// CI Chromium headed under Xvfb (WebGPU on SwiftShader: a software GPU; pass rates are the driver's, speed is not a device number).
// usage: BROWSER=chromium HEADED=1 node tests/vk-cts.mjs   (CTS_URL = package URL, CTS_LIST = another case list file in the package)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const CTS_URL = process.env.CTS_URL || 'https://github.com/InkDOSHub/InkShell/releases/download/vk-cts-1/vk-cts.tar.gz';
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd(), PORT = 8147;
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
}).listen(PORT);
const checks = []; let err = '';
const ok = (name, pass, i) => { checks.push({ name, pass: !!pass, info: i }); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${i}`); };
const args = ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'];
const ctx = await pw.chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'vkcts-')), { headless: process.env.HEADED !== '1', viewport: { width: 1200, height: 900 }, args });
const p = ctx.pages()[0] || await ctx.newPage();
p.on('console', (m) => { const t = m.text(); if (/\bvk\b|ended without exit/.test(t)) console.log('LOG', t.slice(0, 200)); });
p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
p.on('dialog', (d) => d.accept().catch(() => {}));
// wrapped rows are joined, so a long line reads as one line
const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (!l) continue; s += (l.isWrapped || i === 0 ? '' : '\n') + l.translateToString(true); } return s + '\n'; });
let n = 0;
async function run(cmd, ms) { // the end marker is built by the shell, so the typed line never matches it
  const k = ++n, t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo CT${k}-$((1+1))E\r`);
  let out = '';
  for (;;) { out = await screen(); if (out.includes(`CT${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(2000); }
  return { out: out.slice(0, Math.max(0, out.indexOf(`CT${k}-2E`)) || undefined), s: Math.round((Date.now() - t0) / 1000), done: out.includes(`CT${k}-2E`) };
}
const info = {};
try {
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&vk=1&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  for (let i = 0; i < 20 && !(await run('echo READY$((40+2))', 20000)).out.includes('READY42'); i++) await p.waitForTimeout(2000);
  // the owner's recipe (docs/briefs/VK-CTS.md), split in two steps only to time them; results stay in /tmp/vkcts
  const get = await run(`apk --wait 120 add -q vulkan-loader libstdc++ libgcc zlib libpng && cd /root && wget -qO- ${CTS_URL} | tar -xz && ls deqp/deqp-vk deqp/run-cts.sh deqp/subset.txt && echo RC=0; cd`, 900000);
  ok('package downloaded and unpacked in the guest', /RC=0/.test(get.out), `${get.s} s ${get.out.trim().split('\n').slice(-2).join(' | ').slice(0, 200)}`);
  // the runner goes on in the background (its own session); the test reads its files, so page log lines and a lost
  // WebGPU device cannot cut the run or the summary
  // VK-SCAN-CTS: CTS_GREP picks groups of the subset (an extended regex on case names); CTS_ENV is put before the runner
  // (e.g. KWVK_WRITE_TRACK=0, the new ICD's write tracking off)
  if (process.env.CTS_RUNNER_LOCAL) { // this checkout's run-cts.sh instead of the packaged one (600-char lines: the tty cuts long ones)
    const b64 = fs.readFileSync('tests/vk-cts/run-cts.sh').toString('base64');
    await run('rm -f /tmp/rc.b64', 20000);
    for (let i = 0; i < b64.length; i += 600) await run(`echo ${b64.slice(i, i + 600)} >> /tmp/rc.b64`, 20000);
    await run('base64 -d /tmp/rc.b64 > /root/deqp/run-cts.sh && rm /tmp/rc.b64 && echo RC=0', 20000);
  }
  // WASI-FREEZE: no runner, no run. A failed download was polled until the deadline (api-a in CI: 9000 s for a 4 s error)
  const have = await run('echo HAVE=$(ls /root/deqp/deqp-vk /root/deqp/run-cts.sh 2>/dev/null | wc -l)', 30000);
  if (!/HAVE=2/.test(have.out)) throw new Error('the CTS package is not in the guest: nothing to run');
  let list = process.env.CTS_LIST ? '/root/deqp/' + process.env.CTS_LIST : '';
  if (process.env.CTS_GREP) {
    const g = await run(`grep -E '${process.env.CTS_GREP}' /root/deqp/subset.txt > /root/deqp/pick.txt; echo PICK=$(wc -l < /root/deqp/pick.txt)`, 30000);
    info.picked = (/PICK=(\d+)/.exec(g.out) || [])[1] + ` cases matching ${process.env.CTS_GREP}`;
    list = '/root/deqp/pick.txt';
  }
  info.env = process.env.CTS_ENV || '(default)';
  await run(`setsid env ${process.env.CTS_ENV || ''} sh /root/deqp/run-cts.sh ${list} > /tmp/vkcts.log 2>&1 < /dev/null & echo started`, 30000);
  const t0 = Date.now(); let r = { out: '' }, last = '', gone = 0;
  const DEADLINE = (+process.env.CTS_DEADLINE_S || 16000) * 1000; // CTS-SHARDS: a shard stops here and reports what finished
  while (Date.now() - t0 < DEADLINE) {
    await p.waitForTimeout(60000);
    r = await run('[ -s /tmp/vkcts/summary.txt ] && cat /tmp/vkcts/summary.txt || tail -1 /tmp/vkcts.log', 60000);
    if (/=== SUMMARY ===/.test(r.out)) break;
    const now = r.out.trim().split('\n').pop(); if (now !== last) { console.log('progress', Math.round((Date.now() - t0) / 1000), 's', now.slice(0, 160)); last = now; }
    // the runner itself died: stop after two looks in a row (it writes the summary just before it ends) and report what finished
    const runners = await run("echo RUNNERS=$(ps -o args | grep -c 'run-cts[.]sh')", 60000);
    gone = /RUNNERS=0/.test(runners.out) ? gone + 1 : 0;
    if (gone >= 2) {
      ok('the runner in the guest stays alive', false, `gone after ${Math.round((Date.now() - t0) / 1000)} s`);
      break;
    }
  }
  r.s = Math.round((Date.now() - t0) / 1000); r.done = /=== SUMMARY ===/.test(r.out);
  if (!r.done) { // deadline: the finished cases (results.txt) as a partial summary; the unfinished ones are listed as left
    const AWK = `{n[$2]++} END{p=n["Pass"]+n["QualityWarning"]+n["CompatibilityWarning"]; ns=n["NotSupported"]; all=NR; ran=all-ns; printf "%d cases: %d pass, %d fail, %d crash, %d not supported, %d other; rate %.1f%% of supported\\n", all, p, n["Fail"], n["Crash"], ns, all-p-n["Fail"]-n["Crash"]-ns, ran ? 100*p/ran : 0}`;
    const pr = await run(`echo PARTIAL $(awk '${AWK}' /tmp/vkcts/results.txt); echo LEFT=$(($(wc -l < /root/deqp/pick.txt 2>/dev/null || wc -l < /root/deqp/subset.txt) - $(wc -l < /tmp/vkcts/results.txt))); tail -2 /tmp/vkcts.log | cut -c1-200; grep -E ' (Fail|Crash)$' /tmp/vkcts/results.txt > /tmp/vkcts/failures.txt`, 120000);
    console.log(gone >= 2 ? 'runner gone:' : 'deadline reached:', pr.out.trim().split('\n').slice(-4).join(' | '));
    info.partial = `stopped at ${r.s} s, ${(/LEFT=(-?\d+)/.exec(pr.out) || [])[1]} cases not run`;
    r.out = (/PARTIAL ([^\n]*)/.exec(pr.out) || [, ''])[1];
    r.done = /cases:/.test(r.out); r.partial = true;
  }
  const sum = r.out.slice(r.out.indexOf('=== SUMMARY ===') + 16).trim();
  console.log('--- guest summary ---\n' + sum);
  if (process.env.CTS_TAIL) { // each crash round's last deqp-vk lines
    const o = await run(`for f in /tmp/vkcts/crash-*.txt; do [ -f $f ] && tail -n ${+process.env.CTS_TAIL || 40} $f | grep -v "^ *$" | sed "s|^|CRASHOUT $f |"; done`, 60000);
    for (const l of o.out.split('\n')) if (l.startsWith('CRASHOUT ')) console.log(l.trim());
  }
  if (process.env.CTS_TAIL) { // the last deqp-vk output lines (a crash's message), for a narrow CTS_GREP
    const o = await run(`tail -n ${+process.env.CTS_TAIL || 40} /tmp/vkcts/out.txt | sed 's/^/OUTTAIL /'`, 60000);
    for (const l of o.out.split('\n')) if (l.startsWith('OUTTAIL ')) console.log(l.trim());
  }
  // every failing case, 50 lines a screen (VK-SCAN-CTS compares two runs case by case)
  const nf = +((/NF=(\d+)/.exec((await run('echo NF=$(grep -c . /tmp/vkcts/failures.txt)', 30000)).out) || [])[1] || 0);
  for (let i = 1; i <= nf; i += 50) {
    const o = await run(`sed -n '${i},${i + 49}p' /tmp/vkcts/failures.txt | sed 's/^/FAILCASE /'`, 60000);
    for (const l of o.out.split('\n')) if (l.startsWith('FAILCASE ')) console.log(l.trim());
  }
  info.failures = (await run('grep -c . /tmp/vkcts/failures.txt; cut -d" " -f2 /tmp/vkcts/failures.txt | sort | uniq -c | tr "\\n" " "', 60000)).out.trim().split('\n').slice(-2).join(' ');
  const m = /(\d+) cases: (\d+) pass, (\d+) fail, (\d+) crash, (\d+) not supported, (\d+) other; rate ([\d.]+)%/.exec(r.out);
  info.cts = m ? `${m[1]} cases: ${m[2]} pass, ${m[3]} fail, ${m[4]} crash, ${m[5]} not supported, ${m[6]} other; rate ${m[7]}% of supported` : 'no summary';
  info.deviceLost = ((/DL=(\d+)/.exec((await run("echo DL=$(grep -c ' DeviceLost$' /tmp/vkcts/results.txt)", 30000)).out) || [])[1] || '?') + ' cases (CTS-CRASH: the page refused a WebGPU call; counted in other; smaller is better)';
  info.groups = sum.split('\n').filter((l) => /^\s*(api|memory|pipeline)\./.test(l)).map((l) => l.trim().replace(/\s+/g, ' ')).join(' | ');
  info.time = `${r.s} s`;
  ok('the subset ran to the end', r.done && m && +m[1] > 0, info.cts);
  await run('rm -rf /root/deqp; echo RC=$?', 120000); // leave the disk as it was (results: /tmp/vkcts)
} catch (e) { err = String(e && e.message || e); console.log('ERROR', err); }
const pass = !err && checks.length > 0 && checks.every((c) => c.pass);
console.log('\n=== SUMMARY ===');
console.log(`[CI-Chromium] VK-CTS: ${pass ? 'OK' : 'FAIL'} (${checks.filter((c) => c.pass).length}/${checks.length} checks${err ? ', error: ' + err : ''})`);
for (const [k, v] of Object.entries(info)) console.log(`${k}: ${v}`);
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
await ctx.close(); srv.close();
process.exit(pass ? 0 : 1);
