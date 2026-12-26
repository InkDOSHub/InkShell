// item ASLR-OFF (owner 26/12): the guest's address randomization is off by default (programs start faster); Settings > ASLR turns
// it on at once and for the next starts. Checks /proc/sys/kernel/randomize_va_space: 0 by default, 2 after ticking the box (live),
// still 2 after a reload, 0 again after unticking (live and after a reload). Prints the time of `/bin/busybox true` in both states.
// usage: BROWSER=chromium|webkit node tests/aslr-off.mjs   (repo root)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const pwm = await import(process.env.PW || 'playwright');
const pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER === 'webkit';
const TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const PORT = +process.env.PORT || 8186;
const root = process.cwd();
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
};
const server = http
  .createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, {
      'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
      'content-length': fs.statSync(p).size,
      'cache-control': 'no-store',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
    });
    fs.createReadStream(p).pipe(res);
  })
  .listen(PORT);

const lines = [];
let bad = 0;
const check = (ok, what) => {
  if (!ok) bad++;
  lines.push(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
  console.log(lines.at(-1));
};

const browser = await (WK ? pw.webkit : pw.chromium).launch();
try {
  const p = await (await browser.newContext()).newPage();
  p.on('pageerror', (e) => console.log('[page error]', e.message));
  const URL0 = `http://localhost:${PORT}/index.html?engine=unkernel&net=0&swap=0&data=0`;
  const up = () =>
    p.waitForFunction(() => !!w && bootTail === null && window.__uk?.vm && window.__uk.aslr !== undefined, null, {
      timeout: 240000,
    });
  const guest = (cmd) =>
    p.evaluate(async (c) => {
      const r = await window.__uk.vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: 120000 });
      return `${r.stdout}${r.stderr || ''}`.trim();
    }, cmd);
  // the value Linux uses; the page writes it just after the start, so wait for it a little
  const value = async (want) => {
    let v = '';
    for (let i = 0; i < 40; i++) {
      v = await guest('cat /proc/sys/kernel/randomize_va_space');
      if (v === want) break;
      await p.waitForTimeout(250);
    }
    return v;
  };
  const N = 200;
  const timing = async () => {
    await guest('i=0; while [ $i -lt 20 ]; do /bin/busybox true; i=$((i+1)); done');
    const t0 = Date.now();
    await guest(`i=0; while [ $i -lt ${N} ]; do /bin/busybox true; i=$((i+1)); done`);
    return ((Date.now() - t0) / N).toFixed(2);
  };
  const tick = () => p.evaluate(() => document.getElementById('aslr-on').click());

  await p.goto(URL0);
  await up();
  const box0 = await p.evaluate(() => document.getElementById('aslr-on').checked);
  const v0 = await value('0');
  check(v0 === '0' && !box0, `default: randomize_va_space ${v0}, Settings box ${box0 ? 'ticked' : 'not ticked'}`);
  await tick();
  const v1 = await value('2');
  check(v1 === '2', `box ticked: ${v1} at once, no restart`);
  await p.reload();
  await up();
  const v2 = await value('2');
  check(
    v2 === '2' && (await p.evaluate(() => document.getElementById('aslr-on').checked)),
    `after a reload: ${v2}, box kept`,
  );
  await tick();
  const v3 = await value('0');
  check(v3 === '0', `box unticked: ${v3} at once`);
  await p.reload();
  await up();
  const v4 = await value('0');
  check(v4 === '0', `after a reload: ${v4}`);
  // timing on the settled page (just after a start the page and Linux are still busy): off, on, off again
  await p.waitForTimeout(3000);
  const off = await timing();
  await tick();
  await value('2');
  const on = await timing();
  await tick();
  await value('0');
  const off2 = await timing();
  lines.push(`INFO /bin/busybox true, ms per run (lower = better): ASLR off ${off} / ${off2}, on ${on}`);
  console.log(lines.at(-1));
} catch (e) {
  check(false, `stopped: ${String(e?.message || e).slice(0, 300)}`);
}
await browser.close();
server.close();
const summary = ['=== SUMMARY ===', `${TAG} ASLR-OFF`, ...lines, `RESULT ${bad ? 'FAIL' : 'OK'}`].join('\n');
console.log(`\n${summary}`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${summary}\n\`\`\`\n`);
process.exit(bad ? 1 : 0);
