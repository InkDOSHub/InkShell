// Item OPENAL-FAST: the catalog's openal-fast with the real apk and the real Alpine packages, in the guest on the page (Chromium, network).
// tests/openal-fast.mjs covers the wrapper's rules with a fake apk; the speed and the sound itself are tests/game-sound.mjs (alp against snd).
// usage: node tests/openal-fast-guest.mjs   (env CI_RELAY; about 5 minutes)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const root = process.cwd(), PORT = +(process.env.PORT || 8157);
const srv = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root + path.sep) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);

const entry = fs.readFileSync('overlay/etc/inksoc/wasm-catalog', 'utf8').split('\n').map((l) => l.split('\t')).find((f) => f[0] === 'openal-fast');
const SHA = entry[2], OURS = entry[5], ALP = '/usr/lib/libopenal.so.1';
let good = 0; const bad = [];
const ok = (name, pass, i = '') => { pass ? good++ : bad.push(name); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}${i ? ': ' + i : ''}`); };
let browser;
try {
  browser = await chromium.launch();
  const p = await browser.newPage();
  p.on('dialog', (d) => d.accept().catch(() => {}));
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&wisp=${encodeURIComponent(RELAY)}&tsk=${TSK_PASS}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 300000, polling: 500 });
  const sh = (cmd, ms = 60000) => p.evaluate(async ([c, t]) => {
    try { const r = await window.__uk.vm.exec('sh', ['-c', '. /etc/profile; ' + c], { user: 'root', timeout: t }); return (r.stdout + r.stderr).replace(/\r/g, '').trim(); } catch (e) { return 'EXEC ' + (e && e.message); }
  }, [cmd, ms]);
  // the page runs its own apk after the boot: while that one holds the database, try again
  const apk = async (cmd, ms = 180000) => { let r; for (let i = 0; i < 60; i++) { r = await sh(`apk ${cmd}; echo RC=$?`, ms); if (!/Unable to lock database/.test(r)) break; await p.waitForTimeout(2000); } return r; };
  const tail = (s) => s.split('\n').filter(Boolean).slice(-4).join(' | ').slice(-400);
  // a program linked to OpenAL says which file the loader picks: Alpine's openal-info (package openal-soft) is one
  const used = async () => (/libopenal\.so\.1 => (\S+)/.exec(await sh('ldd /usr/bin/openal-info')) || [])[1];
  const oursOk = async () => (await sh(`sha256sum ${OURS} 2>/dev/null`)).startsWith(SHA);
  const alpOk = async () => /^RC=0$/.test(await sh(`o=$(apk audit --system /usr/lib) && [ -e ${ALP} ]; rc=$?; echo "$o" | grep openal; echo RC=$rc`));

  let r;
  await sh('grep -q "/community" /etc/apk/repositories || echo https://dl-cdn.alpinelinux.org/alpine/v3.24/community >> /etc/apk/repositories');
  await apk('update');
  for (let i = 0; i < 4; i++) { r = await apk('add openal-soft', 300000); if (/RC=0/.test(r)) break; }
  ok('apk add openal-soft (Alpine)', /RC=0/.test(r), tail(r));
  ok('ours came with it, sha256 as in the catalog', await oursOk());
  ok('the loader picks ours', await used() === OURS, String(await used()));
  r = await sh('ALSOFT_DRIVERS=null openal-info 2>&1 | head -40; echo RC=$?');
  ok('openal-info runs with it (1.25.2)', /1\.25\.2/.test(r) && !/Error (loading|relocating)/.test(r), tail(r));
  ok("Alpine's own file is as its package has it", await alpOk());

  r = await apk('fix openal-soft-libs', 180000);
  ok('apk fix keeps ours in use', /RC=0/.test(r) && await oursOk() && await used() === OURS, tail(r));
  r = await apk('upgrade', 600000);
  ok('apk upgrade keeps ours in use', /RC=0/.test(r) && await oursOk() && await used() === OURS, tail(r));

  r = await apk('del openal-fast');
  ok("apk del openal-fast: Alpine's is used again", /RC=0/.test(r) && await used() === ALP, tail(r));
  r = await sh('ALSOFT_DRIVERS=null openal-info 2>&1 | head -40');
  ok("openal-info runs with Alpine's", /1\.25\.2/.test(r) && !/Error (loading|relocating)/.test(r), tail(r));
  await apk('fix openal-soft-libs');
  ok('it stays away after the next apk fix', await used() === ALP);
  r = await apk('add openal-fast', 180000);
  ok('apk add openal-fast brings it back', /RC=0/.test(r) && await oursOk() && await used() === OURS, tail(r));

  r = await apk(`del openal-soft; r=$?; ls ${OURS} ${ALP} 2>&1; (exit $r)`);
  ok('apk del openal-soft removes both', /RC=0/.test(r) && !new RegExp(`^(${OURS}|${ALP})$`, 'm').test(r), tail(r));
} catch (e) { bad.push('exception'); console.log('FAIL exception: ' + String(e).slice(0, 400)); }
if (browser) await browser.close().catch(() => {});
srv.close();
const sum = `=== SUMMARY ===\nOPENAL-FAST guest: OK ${good} FAIL ${bad.length}${bad.length ? '\n' + bad.map((b) => 'FAIL ' + b).join('\n') : ''}`;
console.log('\n' + sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
process.exit(bad.length || good < 12 ? 1 : 0);
