// items OS-TZ + OS-SERVICES (owner 19/12: "the functions of a standard OS"): the console's own shell has the InkShell profile
// on a first boot (it starts before setup copies it), every program gets the browser's time zone without TZ (/etc/localtime),
// and an OpenRC service (apk add openrc; rc-update add crond default) runs now and starts again on the next boot (page reload).
// usage: BROWSER=webkit|chromium node tests/os-base.mjs   (browser time zone: America/Sao_Paulo, UTC-3)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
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
}).listen(8137);
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "osb-")), { viewport: { width: 1200, height: 900 }, timezoneId: "America/Sao_Paulo" });
const p = ctx.pages()[0] || await ctx.newPage();
p.on('dialog', (d) => d.accept().catch(() => {}));
const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
let n = 0;
async function run(cmd, ms) {
  const k = ++n, t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo OB${k}-$((1+1))E\r`);
  let out = '';
  for (;;) { out = await screen(); if (out.includes(`OB${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(1000); }
  return out.split('\n').map((l) => l.trimEnd()).filter((l) => l && !l.includes(`OB${k}-`)).join('\n');
}
const boot = async () => {
  await p.goto(`http://localhost:8137/index.html?engine=unkernel&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(5000); // the page restarts the idle console shell once the profile is in place (OS-TZ)
};
const checks = [], ok = (c, what) => { checks.push([!!c, what]); console.log((c ? 'OK   ' : 'FAIL ') + what); };
let err = '';
try {
  await boot();
  let o = await run('echo "CT=[$COLORTERM] TZ=[$TZ]"; type sed | head -n 1; alias ls', 60000);
  ok(/CT=\[truecolor\]/.test(o) && /TZ=\[<-03>3\]/.test(o), `console shell has the profile (COLORTERM, TZ) on a first boot: ${o.split('\n')[0]}`);
  ok(/sed is a function/.test(o) && /ls=/.test(o), 'console shell has the macOS forms (sed function) and aliases');
  o = await run('env -u TZ date +Z%z; env -u TZ sh -c "date +S%z"', 60000);
  ok(/Z-0300/.test(o) && /S-0300/.test(o), `programs without TZ get local time from /etc/localtime: ${o.replace(/\n/g, ' ')}`);
  const t0 = Date.now();
  o = await run('apk add -q openrc > /tmp/ob-apk.txt 2>&1; tail -n 2 /tmp/ob-apk.txt; rc-service crond start; rc-service crond status; pgrep crond > /dev/null && echo CROND-UP; rc-update add crond default; sync; echo X$(ls /etc/runlevels/default); hostname', 900000);
  console.log(`apk add openrc + start: ${Math.round((Date.now() - t0) / 1000)} s\n${o}`);
  ok(/status: started/.test(o) && /CROND-UP/.test(o), 'rc-service crond start: service running');
  ok(/Xcrond/.test(o), 'rc-update add crond default');
  ok(!/Remounting|hwclock|Setting hostname/.test(o) && /\nunkernel/.test(o), 'no boot-only service ran for it (rc_sys lxc): disks not remounted, host name kept');
  await boot(); // page reload: a new boot of the same saved disk
  const restored = /Continued the session saved/.test(await screen());
  o = await run('sleep 3; ls /etc/runlevels/default; cat /run/inksoc-services.log 2>/dev/null | tail -n 2; pgrep crond > /dev/null && echo CROND-UP; rc-service crond status', 60000);
  console.log(`after reload${restored ? ' (session restored from the snapshot)' : ''}:\n${o}`);
  ok(/CROND-UP/.test(o) && /status: started/.test(o), 'after a reload crond runs again (rc-update default runlevel)');
  ok(restored || /crond/.test(o.split('CROND-UP')[0]), `the boot started it (/run/inksoc-services.log)${restored ? ': not checked, session restored' : ''}`);
} catch (e) { err = String(e && e.stack || e).slice(0, 300); }
const good = checks.filter((c) => c[0]).length;
const sum = ['=== SUMMARY ===', `${TAG} OS-BASE: profile in the console shell, time zone for every program, OpenRC services across a reload`,
  ...checks.map((c) => (c[0] ? 'OK   ' : 'FAIL ') + c[1]),
  `RESULT ${!err && good === checks.length && checks.length === 8 ? 'OK' : 'FAIL'} ${good}/${checks.length}${err ? '; ERROR ' + err : ''}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await ctx.close(); srv.close(); process.exit(sum.includes('RESULT OK') ? 0 : 1);
