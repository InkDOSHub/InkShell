// Browser test (CI, Chromium with JSPI): index.html (default engine = unkernel since item M6) boots Alpine on
// unkernel (item M2) in the page's own xterm; `uname -m` says aarch64. Item M6: `apk add jq` from the WebAssembly
// catalog (InkShell's bridge inkwasi.js through the service worker), ☰ Store installs sed, inkvideo info (WebCodecs),
// folders at /mnt (a file list = the folder input, an OPFS handle = showDirectoryPicker) read in slices.
// Catalog files come from the test's own /mnt/cat (no download in the guest): tests/jq.wasm, tests/sed.wasm.
// Measures page load -> first shell prompt (1 rep), WebAssembly set-up, apk add jq.
// usage: node tests/page-unkernel.mjs   (from the repo root; serves it on :8124 with Range support)
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
let etagTurn = 0;
const kernels = { jit1: 0, jit2: 0 }; // downloads of each engine's kernel, counted by the server (a Worker's too)
const srv = http.createServer((req, res) => {
  const kernel = /\/vendor\/unkernel(-jit2)?\/unkernel\.wasm/.exec(req.url); if (kernel) kernels[kernel[1] ? 'jit2' : 'jit1']++;
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  if (p.endsWith('.erofs.gz')) h.etag = `"server${etagTurn++ % 2}"`; // ETAG-BOOT: as GitHub Pages, the same bytes with another ETag per server
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else {
    res.writeHead(200, { ...h, 'content-length': size });
    fs.createReadStream(p).pipe(res);
  }
}).listen(8124);

const browser = await chromium.launch();
console.log('Chromium', browser.version());
const p = await browser.newPage();
p.on('pageerror', (e) => console.log('[page error]', e.message));
p.on('console', (m) => { if (/error|warn/i.test(m.type())) console.log('[console]', m.text().slice(0, 300)); });
const results = [], names = [];
const check = (ok, name, extra = '') => { results.push(ok); names.push((ok ? 'OK   ' : 'FAIL ') + name); console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n' + extra)); };
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
let benchLines = [];
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
const send = (t) => p.evaluate((t) => send(t), t);
async function until(re, ms) {
  const t0 = Date.now();
  for (;;) {
    const s = await text();
    if (re.test(s)) return true;
    if (Date.now() - t0 > ms) { console.log('---- terminal ----\n' + s.slice(-2000)); return false; }
    await p.waitForTimeout(200);
  }
}
// item B3: shell-level unit of the overlay apk wrapper with a fake real apk (no network): "--native" accepted by fix,
// a cut download ("I/O error") is retried once via "apk fix <names>", other errors are not retried, timing line once.
{
  const { spawnSync } = await import('node:child_process');
  const os = await import('node:os');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'b3-'));
  fs.writeFileSync(d + '/fake', `#!/bin/sh
echo "ARGS: $*" >> ${d}/log
case "$1" in --native*|*" --native"*) echo "ERROR: command line: unrecognized option 'native'" >&2; exit 99 ;; esac
if [ -n "$FAKE_ALWAYS" ]; then echo "ERROR: unsatisfiable constraints" >&2; exit 1; fi
if [ ! -e ${d}/once ] && [ "$1" = add ]; then : > ${d}/once; echo "ERROR: python3-3.14: failed to extract usr/lib/libpython3.so: I/O error" >&2; exit 1; fi
echo done; exit 0
`, { mode: 0o755 });
  const run = (args, env = {}) => { try { fs.unlinkSync(d + '/log'); } catch {} try { fs.unlinkSync(d + '/once'); } catch {} const r = spawnSync('sh', [root + '/overlay/usr/local/bin/apk', ...args], { env: { PATH: process.env.PATH, INKSOC_APK: d + '/fake', INKSOC_RETRY_WAIT: '0', INKSOC_PROGRESS: '1', ...env }, encoding: 'utf8' }); let log = ''; try { log = fs.readFileSync(d + '/log', 'utf8'); } catch {} return { rc: r.status, out: r.stdout + r.stderr, log }; };
  let r = run(['fix', '--native', '--no-cache', 'tree']);
  check(r.rc === 0 && !/unrecognized/.test(r.out) && /ARGS: fix --no-cache tree/.test(r.log), 'B3 unit: apk fix --native is accepted (stripped before the real apk)', r.out + r.log);
  r = run(['add', '--native', '--no-cache', 'python3']);
  check(r.rc === 0 && /continuing with what is missing \(1\/10\)/.test(r.out) && /ARGS: add --no-cache python3\nARGS: fix --no-cache python3/.test(r.log) && (r.out.match(/^apk: (download [0-9]|no download)/gm) || []).length === 1, 'B3 unit: add cut with I/O error -> apk fix <same names>, rc 0, one timing line', r.out + r.log);
  r = run(['add', 'python3'], { FAKE_ALWAYS: '1' });
  check(r.rc === 1 && !/retrying/.test(r.out) && r.log.trim().split('\n').length === 1, 'B3 unit: other errors (unsatisfiable) are not retried, rc kept', r.out + r.log);
  // item APK-RESUME: two quick failures in a row (refused/reset connects) -> the wrapper waits INKSOC_LIMIT_WAIT, then retries and succeeds; bounded by the tries
  fs.writeFileSync(d + '/fake2', `#!/bin/sh
echo "ARGS: $*" >> ${d}/log
n=$(cat ${d}/n 2>/dev/null || echo 0); echo $((n + 1)) > ${d}/n
if [ "$1" = add ] && [ $n -lt 2 ]; then echo "ERROR: x: failed to extract usr/y: I/O error" >&2; exit 1; fi
if [ "$1" = fix ] && [ $n -lt 2 ]; then echo "ERROR: network error (check Internet connection and firewall)" >&2; exit 1; fi
echo done; exit 0
`, { mode: 0o755 });
  try { fs.unlinkSync(d + '/n'); } catch {}
  const t0w = Date.now();
  r = run(['add', 'python3'], { INKSOC_APK: d + '/fake2', INKSOC_LIMIT_WAIT: '2' });
  check(r.rc === 0 && /connections keep failing \(relay limit\?\), waiting 2 s/.test(r.out) && Date.now() - t0w >= 2000 && r.log.trim().split('\n').length === 3,
    'APK-RESUME unit: after 2 quick failures apk waits (limit wait) and the retry succeeds, rc 0', r.out + r.log);
  try { fs.unlinkSync(d + '/n'); } catch {}
  r = run(['add', 'python3'], { INKSOC_APK: d + '/fake2', INKSOC_LIMIT_WAIT: '0', INKSOC_APK_TRIES: '1' });
  check(r.rc === 1 && r.log.trim().split('\n').length === 2, 'APK-RESUME unit: retries stay bounded (INKSOC_APK_TRIES=1 -> 2 runs, rc 1)', r.out + r.log);
  // item ALLWASM: "apk add --all-wasm" installs every catalog name once (local files), a bad one does not stop the rest, the real apk is not called
  const crypto = await import('node:crypto');
  const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
  fs.writeFileSync(d + '/a', 'AAA'); fs.writeFileSync(d + '/b', 'BBB');
  fs.writeFileSync(d + '/cat', ['# test catalog', `one\t${d}/a\t${sha('AAA')}\t3\tMIT\t${d}/bin/one,${d}/bin/uno\tone`, `bad\t${d}/b\t${sha('AAA')}\t3\tMIT\t${d}/bin/bad\tbad`,
    `two\t${d}/b\t${sha('BBB')}\t3\tMIT\t${d}/bin/two\ttwo`, `one\t${d}/b\tx\t3\tMIT\t${d}/bin/one2\tsame name again`].join('\n') + '\n');
  r = run(['add', '--all-wasm'], { INKSOC_CATS: d + '/cat', INKSOC_WASM_DB: d + '/db' });
  check(r.rc === 1 && /--all-wasm: 2 of 3 WebAssembly programs installed; failed: bad/.test(r.out) && fs.existsSync(d + '/bin/two') && fs.existsSync(d + '/bin/uno') && !fs.existsSync(d + '/bin/one2') && r.log === '',
    'ALLWASM unit: apk add --all-wasm installs every catalog name once, goes on after a failed one, says which failed', r.out + r.log);
}
let timing = 'n/a', promptMs = -1, wasiMs = -1, jqMs = -1, storeMs = -1;
const has = (re) => text().then((s) => re.test(s));
async function untilAll(re, ms) { // re matched after the last marker typed
  const t0 = Date.now();
  for (;;) {
    if (await has(re)) return true;
    if (Date.now() - t0 > ms) { console.log('---- terminal ----\n' + (await text()).slice(-2500)); return false; }
    await p.waitForTimeout(250);
  }
}
try {
  const t0 = Date.now();
  // item BOOT-LOAD: the first import of unkernel.js fails (as in WebKit right after an update): the page must reload once by itself
  let ukLoads = 0, navs = 0;
  const onNav = (f) => { if (f === p.mainFrame()) navs++; };
  p.on('framenavigated', onNav);
  await p.route(/\/unkernel\.js\?v=/, (r) => (ukLoads++ === 0 ? r.abort() : r.continue()));
  const flag = /jit2=([01])/.exec(process.env.PAGE_Q || ''), engine = flag ? (flag[1] === '1' ? 'jit2' : 'jit1') : /DEFAULT_ENGINE = '(\w+)'/.exec(fs.readFileSync('uk-env.js', 'utf8'))[1], other = engine === 'jit2' ? 'jit1' : 'jit2';
  await p.goto('http://localhost:8124/index.html?mem=384' + (process.env.PAGE_Q || '')); // PAGE_Q=&jit2=1: the same test on the JIT2 kernel
  for (let i = 0; i < 120 && navs < 2; i++) await p.waitForTimeout(250); // the reload (a service worker may fetch the module itself)
  p.off('framenavigated', onNav); await p.unroute(/\/unkernel\.js\?v=/);
  await p.waitForLoadState('load').catch(() => {});
  await p.evaluate(() => { if (!w) $('start').click(); }).catch(() => {});
  // the prompt (the console is a shell, no login): Alpine on unkernel prints "~ ⇒ "; also accept $ and #
  const ok = await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000); // a line ending in the prompt (a notice may follow it)
  if (engine === 'jit2') await p.waitForFunction(() => window.__uk && window.__uk.jit2, null, { timeout: 60000 }).catch(() => {});
  const k = await p.evaluate(() => (window.__uk && window.__uk.jit2) || '');
  check(ok && /\+\d+p /.test(k) === (engine === 'jit2') && kernels[engine] > 0 && !kernels[other], `the engine that ran is ${engine}, and the other kernel is not downloaded`, `requests ${JSON.stringify(kernels)}, window.__uk.jit2 '${k}'`);
  promptMs = Date.now() - t0;
  check(ok, 'default page (no ?engine) boots Alpine on unkernel to a shell prompt');
  check(ukLoads >= 1 && navs === 2 && !/did not load/.test(await text()), `BOOT-LOAD: a failed module import reloads the page once, then boots (aborted ${ukLoads}, page loads ${navs})`);
  check(await p.evaluate(() => !!window.__uk), 'the engine is unkernel');
  { const bt = await text(); check(!/base shell|SAFE MODE|cannot boot/.test(bt), 'BOOT-SAFE: the first boot (fresh profile) reaches Alpine, not the base shell', bt.slice(-800)); }
  const ra = await p.evaluate(() => ({ d: DEV_MEM, a: AUTO_MEM, eff: memEff() }));
  check(ra.a === (ra.d >= 8 ? 1024 : ra.d >= 4 ? 512 : 384), `RAM-AUTO: Chromium default guest RAM follows deviceMemory (${ra.d} GB -> ${ra.a} MB) [CI-Chromium]`, JSON.stringify(ra));
  console.log('unkernel stages + user space (ms since boot()):', JSON.stringify(await p.evaluate(() => window.__uk && [window.__uk.stages, window.__uk.userspace])));
  await send('uname -m; echo ok-unkernel\r');
  const lines = () => text().then((s) => s.split('\n').map((l) => l.trim()));
  let got = false;
  for (let i = 0; i < 150 && !got; i++) { const l = await lines(); got = l.includes('aarch64') && l.includes('ok-unkernel'); if (!got) await p.waitForTimeout(200); }
  check(got, 'uname -m = aarch64, echo ok-unkernel', (await text()).slice(-1500));
  check(await p.evaluate(() => !document.getElementById('uk-nosupport')), 'no "browser cannot run" notice');
  // FILE-PICK: files dropped / picked go to ~/Inbox and their quoted path is typed at the cursor (no Enter)
  await send('wc -c ');
  await p.evaluate(() => typeFiles([new File(['hello-pick-123'], "it's a.pdf")]));
  let typed = '';
  for (let i = 0; i < 60 && !/Inbox\/it/.test(typed); i++) { await p.waitForTimeout(250); typed = (await text()).slice(-400); }
  await send('; [ "$(stat -c %u ~/Inbox)" = "$(stat -c %u ~)" ] && echo inbox-owner-ok; echo pick-done\r');
  let pk = '';
  for (let i = 0; i < 60 && !/pick-done\s*$/m.test(pk.replace(/echo pick-done/g, '')); i++) { await p.waitForTimeout(250); pk = (await text()).slice(-600); }
  check(/14 \/[^\n]*Inbox\/it's a\.pdf/.test(pk) && /^inbox-owner-ok/m.test(pk), "FILE-PICK: a picked file lands in ~/Inbox (owned by the user), its quoted path typed at the prompt", pk);
  // FILES-UI: the "files" key opens the file manager at ~/Output (made on first use), with "Select file"; python gets INK_OUT
  await p.$eval('#keys [data-k="file"]', (b) => b.click()); // a DOM click: Playwright's "stable" wait timed out twice in CI (#384, #385) while the row is fine on the iPhone
  let fp = '';
  for (let i = 0; i < 60 && !/Output/.test(fp); i++) { await p.waitForTimeout(250); fp = await p.evaluate(() => (document.getElementById('dl').hidden ? 'hidden ' : '') + document.getElementById('dl-path').textContent); }
  const pickBtn = await p.evaluate(() => !!document.getElementById('dl-pick') && !document.getElementById('dl-pick').hidden);
  await p.click('#dl-x');
  await send('[ -d ~/Output ] && echo outdir-ok; echo out-done\r');
  let fo = '';
  for (let i = 0; i < 60 && !/^out-done/m.test(fo); i++) { await p.waitForTimeout(250); fo = (await text()).slice(-600); }
  check(/Output/.test(fp) && !/hidden/.test(fp) && pickBtn && /^outdir-ok/m.test(fo), 'FILES-UI: files key opens the file manager at ~/Output (made on first use), Select file there', fp + ' | ' + fo.slice(-300));
  // items M5 + UI2: the top bar shows the machine running, with CPU/memory/disk/network monitors
  let ukst = '';
  for (let i = 0; i < 40 && !/Running · up/.test(ukst); i++) { await p.waitForTimeout(1000); ukst = await p.evaluate(() => ($('ukb-st') || {}).textContent || ''); }
  check(/Running · up/.test(ukst), 'Top bar: Running · up …', ukst);

  // shell UI: About is a window; Settings has the cores/memory/disk sliders with their points, network checkboxes, live bars
  const ui = await p.evaluate(() => {
    $('i').click(); const about = !$('about').hidden && /unkernel/.test($('about').textContent);
    const heads = [...document.querySelectorAll('#about details summary')].map((e) => e.textContent.trim());
    const tut = ['Getting started', 'Your files', 'Editing a file', 'Installing programs', 'inkmenu', 'Measuring', 'Starting over'].every((h) => heads.some((t) => t.includes(h)));
    const m = document.getElementById('about-mem'); const memOpen = !!m && (m.open = true, m.open) && /battery/.test(m.textContent) && /gasoline/.test(m.textContent);
    return { about, tut, heads: heads.length, memOpen };
  });
  await p.screenshot({ path: 'ui-about.png' }).catch(() => {});
  const bar = await p.evaluate(async () => {
    const b = document.querySelector('#ukbar .ind[data-k=cpu]'); if (!b || $('ukbar').hidden) return 'no bar';
    b.click(); await new Promise((r) => setTimeout(r, 300));
    const t = $('ukpop').hidden ? 'closed' : $('ukpop').textContent; b.click(); return t;
  });
  check(/CPU[\s\S]*(Load|Waiting)/.test(bar), 'Top bar: CPU monitor opens its card', bar.slice(0, 200));
  const hm = await p.evaluate(async () => { // XEOS-MEM1: a host app pushes its memory numbers; the Memory card shows them
    const ok = window.inkHostMemory({ host: 'XeOS', available: 3.9e9, limit: 4e9, app: 65.8e6, web: 381e6, pressure: 'warning' });
    const b = document.querySelector('#ukbar .ind[data-k=mem]'); if (!b) return 'no mem ' + ok;
    b.click(); await new Promise((r) => setTimeout(r, 300)); const t = $('ukpop').textContent; b.click(); return ok + ' ' + t;
  });
  check(/^true[\s\S]*XeOS: room left[\s\S]*XeOS: pressure[\s\S]*warning/.test(hm), 'XEOS-MEM1: host memory numbers show in the Memory card', hm.slice(0, 300));
  await p.evaluate(() => { $('about-x').click(); $('settings').click(); });
  await p.waitForTimeout(4500);
  await p.screenshot({ path: 'ui-settings.png', fullPage: true }).catch(() => {});
  Object.assign(ui, await p.evaluate(() => {
    const r = { sliders: ['cpu', 'mem', 'disk'].map((k) => ($(k + '-r').tagName === 'SELECT' ? $(k + '-r').options.length : $(k + '-r').type === 'range' ? $(k + '-m').children.length : 0)).join(','),
      net: $('net-on').type === 'checkbox' && $('net-on').checked, distro: document.querySelector('input[name=sys][value=unkernel]').checked,
      bars: 'MiB', memV: $('mem-v').textContent };
    $('fechar').click();
    return r;
  }));
  check(ui.tut && ui.heads === 10 && ui.memOpen, 'About window has the 10 tutorial sections (getting started ... how memory works) and the memory section opens', JSON.stringify({ tut: ui.tut, heads: ui.heads, memOpen: ui.memOpen }));
  check(ui.about && /^\d+,\d+,\d+$/.test(ui.sliders) && !/(^|,)0(,|$)/.test(ui.sliders) && ui.net && ui.distro && /MiB/.test(ui.bars) && ui.memV === ({ 1024: '1 GB', 512: '512 MB', 384: '384 MB' })[ra.a], // RAM-AUTO: the slider shows the default from deviceMemory
    'About window + Settings: lists with points (cores, memory, disk; NO-SLIDERS), network checkbox, distro, live RAM bar', JSON.stringify(ui));

  // item M6: overlay + inksoc-uk-setup + the bridge, and the service worker controls the page
  const ready = await p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
  const st = await p.evaluate(() => ({ wasi: window.__uk.wasi, ms: window.__uk.wasiMs, sw: !!(navigator.serviceWorker && navigator.serviceWorker.controller) }));
  wasiMs = st.ms ?? -1;
  check(ready && st.wasi === 'ready' && st.sw, 'WebAssembly catalog set up (overlay, inksoc-uk-setup, inkwasi.js) + service worker', JSON.stringify(st));
  await send('echo "path=$PATH"; command -v apk; id -u; echo diag-done\r');
  await untilAll(/diag-done\s*\n[\s\S]*[$#⇒]/, 20000);
  // item ROOT (owner 6/12): the console runs as root, home is the image user's folder
  await send('echo ROOTCHK=$(id -u):$HOME; echo root-done\r');
  check(await untilAll(/ROOTCHK=0:\/root\s*\n[\s\S]*root-done/, 20000), 'console runs as root (id -u 0), HOME /root');
  // item DOC1: the `inkmenu` wrapper is installed by set-up (the full menu run is covered by the M7 workflow)
  await send('command -v inkmenu; sh -n /usr/local/bin/inkmenu && echo inkmenu-syntax-ok\r');
  check(await untilAll(/\/usr\/local\/bin\/inkmenu\s*\n[\s\S]*inkmenu-syntax-ok/, 20000), 'inkmenu command is installed in the guest (wrapper parses)');
  // item MK1: mawk is installed during set-up; the runner may be offline, so BusyBox awk also passes, and the catalog's awk once it is
  // there (TOOLS-DEFAULT; `-W version` is mawk's only: another awk takes "version" as the program and waits for input)
  await send('awk --version < /dev/null 2>&1 | head -n 1; awk "BEGIN{print 6*7}"; echo awk-done\r');
  const awkOk = await untilAll(/(mawk 1\.\d|BusyBox|awk version \d)[^\n]*\n[\s\S]*42\s*\nawk-done/, 20000);
  check(awkOk, 'awk works at the first prompt (mawk after set-up; BusyBox only if the apk install failed/offline)');
  // item DASH-DEFAULT: /bin/sh = dash by default (sudo inksh busybox opts out); the login shell stays BusyBox ash
  await send(`i=0; while [ ! -s /run/inksoc-sh ] && [ $i -lt 120 ]; do sleep 0.5; i=$((i+1)); done; echo SHL=$(readlink /bin/sh); echo SHS=$(head -n 1 /run/inksoc-sh); sh -c 'echo shok=$((6*7))'; printf '#!/bin/sh\\nx=$(echo sub)\\necho script-$x-$(echo a\\\\tb | wc -c)\\n' > /tmp/t.sh; chmod +x /tmp/t.sh; /tmp/t.sh; echo IEXE=$(readlink /proc/$$/exe); echo sh-$((1+2))done\r`);
  const shOk = await untilAll(/sh-3done/, 60000);
  const shTxt = (await text()).replace(/\x1b\[[0-9;]*m/g, '');
  check(shOk && /SHL=\/usr\/lib\/inksoc\/shx/.test(shTxt) && /shok=42/.test(shTxt), '/bin/sh is dash by default (readlink + sh -c)', (shTxt.match(/SH[LS]=.*/g) || []).join(' | '));
  check(/script-sub-4\b/.test(shTxt), '#!/bin/sh script runs (sub-shell, echo escapes)', (shTxt.match(/script-.*/g) || []).join(' | '));
  check(/IEXE=\/bin\/busybox/.test(shTxt), 'interactive login shell is still BusyBox ash', (shTxt.match(/IEXE=.*/g) || []).join(' | '));
  const dashSum = crypto.createHash('sha256').update(fs.readFileSync('overlay/usr/lib/inksoc/dash.wasm')).digest('hex');
  await send('sha256sum /usr/lib/inksoc/dash.wasm | cut -c1-64; inksh dash >/dev/null; echo D=$(readlink /bin/sh); sh -c \'echo dashok=$((6*7))\'; inksh busybox >/dev/null; echo B=$(readlink /bin/sh); inksh dash >/dev/null; echo D2=$(readlink /bin/sh); echo inksh-$((1+2))done\r');
  const ihOk = await untilAll(/inksh-3done/, 60000);
  const ihTxt = (await text()).replace(/\x1b\[[0-9;]*m/g, '');
  check(ihOk && ihTxt.includes(dashSum), 'overlay dash.wasm is the catalog build (sha256)');
  check(/D=\/usr\/lib\/inksoc\/shx/.test(ihTxt) && /dashok=42/.test(ihTxt) && /B=(\/bin\/)?busybox/.test(ihTxt) && /D2=\/usr\/lib\/inksoc\/shx/.test(ihTxt), 'inksh dash / inksh busybox switch /bin/sh (dash opt-in)', (ihTxt.match(/[BD]=\S+/g) || []).join(' '));
  // item BENCH-WASM: bench runs each tool as BusyBox and as the faster version installed here (WASM catalog / mawk)
  await p.evaluate(() => term.clear());
  await send('bench; echo bench-done\r');
  const benchOk = await untilAll(/Total: BusyBox only \d+ ms; with the faster versions installed here [\d.]+ ms[\s\S]*bench-done/, 300000);
  const bt = (await text()).split('\n').filter((l) => /^\s+(CPU|Hash|Compression|Sort|Count|Search|Shell|Files|Processes)|^Total|^Not installed/.test(l)).map((l) => l.trim().replace(/\s+/g, ' '));
  check(benchOk, 'bench: BusyBox and faster-version columns, totals', bt.join('\n'));
  // item BENCH-FIX: short rows are repeated (no 0 / 10 ms steps) and the Shell row has the dash column (when dash installed)
  const zeroRows = bt.filter((l) => /^(CPU|Hash|Compression|Sort|Count|Search|Shell|Files|Processes)/.test(l) && /(^|\s)(0|10) ms/.test(l.replace(/^[^0-9-]*/, '')));
  check(benchOk && zeroRows.length === 0, 'bench: no 0 ms / 10 ms rows (short tests are repeated)', zeroRows.join('\n'));
  const shellRow = bt.find((l) => /^Shell/.test(l)) || '';
  check(benchOk && /Shell: 20,000 loop steps (\d[\d.]* ms (-|FAIL|\d[\d.]* ms \S+)|\d[\d.]*)/.test(shellRow), 'bench: Shell row has the dash column', shellRow);
  benchLines = bt;
  console.log('awk at first prompt:', /mawk/.test(await p.evaluate(() => document.body.innerText).catch(() => '')) ? 'mawk' : 'busybox/unknown');

  // two folders at /mnt: a file list (the folder input of iPad Safari) with the catalog files, and an OPFS
  // folder handle (what showDirectoryPicker gives): both read by mnt-fs.js in slices
  const cat = fs.readFileSync('overlay/etc/inksoc/wasm-catalog', 'utf8').split('\n');
  const local = ['jq', 'sed'].map((n) => { const c = cat.find((l) => l.split('\t')[0] === n).split('\t'); c[1] = '/mnt/cat/' + n; return c.join('\t'); }).join('\n') + '\n';
  const jqSha = crypto.createHash('sha256').update(fs.readFileSync('tests/jq.wasm')).digest('hex');
  await p.evaluate(async () => {
    const f = async (u, n) => new File([await (await fetch(u)).blob()], n);
    const src = [{ path: 'cat/jq', file: await f('/tests/jq.wasm', 'jq') }, { path: 'cat/sed', file: await f('/tests/sed.wasm', 'sed') },
      { path: 'cat/hello.txt', file: new File(['hello from the page\n'], 'hello.txt') }];
    addMount({ root: '/mnt/cat', dir: null, src, files: new Map(), list: '', ro: true });
    const opfs = await navigator.storage.getDirectory(), d = await opfs.getDirectoryHandle('pick', { create: true });
    const wr = await (await d.getFileHandle('note.txt', { create: true })).createWritable(); await wr.write('picked folder note\n'); await wr.close();
    addMount(await mountDir(d));
  });
  await p.waitForFunction(() => (window.__uk.mounts || []).length === 2, null, { timeout: 30000 }).catch(() => {});
  await p.evaluate((t) => window.__uk.vm.exec('sh', ['-c', 'cat > /etc/inksoc/wasm-catalog.local'], { user: 'root', input: t }), local);
  await send('cat /mnt/cat/hello.txt /mnt/pick/note.txt; sha256sum /mnt/cat/jq; echo mnt-done\r');
  check(await untilAll(new RegExp('hello from the page\\s*\\npicked folder note\\s*\\n' + jqSha + '\\s+/mnt/cat/jq\\s*\\nmnt-done'), 60000), '/mnt: a file list and an OPFS folder handle read (sha256 of /mnt/cat/jq = the file)');

  await send('ls /mnt/cat /mnt/pick; echo ls-done\r');
  check(await untilAll(/hello\.txt[\s\S]*note\.txt[\s\S]*ls-done|note\.txt[\s\S]*hello\.txt[\s\S]*ls-done/, 30000), 'ls /mnt/NAME lists the mounted files (hello.txt, note.txt)');

  // B2/B3: a file list (WebKit without showDirectoryPicker) with the writable overlay: write, read back, list the changes
  await p.evaluate(() => {
    const src = [{ path: 'ovl/a.txt', file: new File(['one\n'], 'a.txt') }, { path: 'ovl/b.txt', file: new File(['bee\n'], 'b.txt') }];
    addMount({ root: '/mnt/ovl', dir: null, src, files: new Map(), list: '', ro: false, overlay: true });
  });
  await p.waitForFunction(() => (window.__uk.mounts || []).includes('/mnt/ovl'), null, { timeout: 30000 }).catch(() => {});
  await send('echo two >> /mnt/ovl/a.txt; echo new > /mnt/ovl/c.txt; rm /mnt/ovl/b.txt; sync; sleep 1; cat /mnt/ovl/a.txt /mnt/ovl/c.txt; ls /mnt/ovl | tr "\\n" " "; echo ovl-done\r');
  check(await untilAll(/one\s*\ntwo\s*\nnew\s*\na\.txt c\.txt\s*ovl-done/, 60000), '/mnt overlay on a file list: write (append), new file, delete, read back, ls');
  const ov = await p.evaluate(async () => {
    const fs = window.__uk.overlays['/mnt/ovl'];
    return { ch: fs.changes().map((c) => c.kind + ' ' + c.path), a: await (await fs.blobOf('/a.txt')).text(), store: fs.storage() };
  });
  check(JSON.stringify(ov.ch) === JSON.stringify(['modified /a.txt', 'deleted /b.txt', 'new /c.txt']) && ov.a === 'one\ntwo\n', 'overlay changes() lists modified/deleted/new and blobOf() gives the new bytes (' + ov.store + ')', JSON.stringify(ov));
  await p.evaluate(() => document.getElementById('msave').click());
  const listed = await p.evaluate(() => (document.getElementById('msave-list') || {}).textContent || '');
  check(/modified\s+\/mnt\/ovl\/a\.txt/.test(listed) && /new\s+\/mnt\/ovl\/c\.txt/.test(listed) && /deleted\s+\/mnt\/ovl\/b\.txt/.test(listed), 'Save changes lists the changed files', listed);

  // apk add jq: the WebAssembly catalog build, run through inkwasi
  let t1 = Date.now();
  // item PREINSTALL: jq may already be there (pre-installed at the first quiet moment); remove it so the install path is measured
  await send(`apk del -q jq > /dev/null 2>&1; apk add jq 2>&1 | tail -n 3; echo '{"a":[1,2,3]}' | jq -c '.a|map(.*2)'; echo jq-rc=$?\r`);
  check(await untilAll(/OK: jq installed[\s\S]*\[2,4,6\]\s*\njq-rc=0/, 180000), 'apk add jq (WebAssembly catalog) + jq runs: [2,4,6]');
  jqMs = Date.now() - t1;

  // item P1: native Alpine "apk add" ends with a phase-timing line (download | install | total); needs the relay, so a failed apk is reported, not gated
  await send('apk add --native --no-cache tree 2>&1; echo tree-rc=$?\r');
  if (await untilAll(/tree-rc=\d+/, 240000)) {
    const tt = await text();
    const rcm = tt.match(/tree-rc=(\d+)/), line = (tt.match(/^apk: (?:download [\d.]+ (?:MB|KB) in [\d.]+ s \([\d.]+ MB\/s\) \| install [\d.]+ s|no download) \| total [\d.]+ s$/m) || [])[0];
    if (rcm && rcm[1] === '0') check(!!line, 'apk add (native, tree) ends with the phase-timing line', tt.slice(-1200));
    else console.log('apk add --native tree failed (network?), timing line not checked');
    timing = line || 'n/a';
  } else check(false, 'apk add --native tree finished', '');
  // item B3: "apk fix --native" must not die with "unrecognized option"
  await send('apk fix --native --no-cache tree 2>&1 | tail -n 4; echo fix-done\r');
  if (await untilAll(/fix-done/, 180000)) check(!/unrecognized option/.test(await text()), 'apk fix --native --no-cache tree: option accepted');
  else check(false, 'apk fix --native finished', '');

  // ☰ Store: install sed
  t1 = Date.now();
  await p.evaluate(() => $('store').click());
  const row = await p.waitForSelector('#st .pkg[data-name="sed"] button', { timeout: 120000 }).then(() => true, () => false);
  check(row, '☰ Store lists the catalog (sed row)');
  if (row) {
    await p.evaluate(() => document.querySelector('#st .pkg[data-name="sed"] button').click());
    const done = await p.waitForFunction(() => /sed installed|Could not install sed/.test($('st-msg').textContent), null, { timeout: 180000 }).then(() => true, () => false);
    const msg = await p.evaluate(() => $('st-msg').textContent + '\n' + $('st-log').textContent);
    storeMs = Date.now() - t1;
    check(done && /sed installed/.test(msg), '☰ Store: Install sed', msg.slice(-800));
  }
  await p.evaluate(() => $('st-x').click());
  await send(`ls /var/lib/inksoc-wasm; echo hello | sed 's/l/L/g'; echo sed-done\r`);
  check(await untilAll(/sed\s[\s\S]*heLLo\s*\nsed-done/, 60000), 'sed from the store is installed (/var/lib/inksoc-wasm/sed) and runs');

  // inkvideo: the JS program of the catalog in its own Worker, with this browser's WebCodecs
  await send('inkvideo info; echo iv1-rc=$?\r');
  check(await untilAll(/WebCodecs: yes[\s\S]*iv1-rc=0/, 60000), 'inkvideo info: WebCodecs in the program\'s Worker');

  // C2: export reminder banner (Chromium is not standalone, no ?inkos): recent export = hidden; old/never + a file = shown; Later hides
  await send('echo c2 > ~/c2note.txt; echo c2-made\r');
  await untilAll(/c2-made\s*\n/, 30000);
  await p.evaluate(() => { localStorage.setItem('ink.lastExport', String(Date.now())); localStorage.removeItem('ink.exportSnooze'); nudgeProbe = true; w.postMessage({ type: 'ls', path: '' }); });
  await p.waitForFunction(() => !nudgeProbe, null, { timeout: 30000 }).catch(() => {});
  const nv = () => p.evaluate(() => !$('nudge').hidden);
  const c2a = await nv();
  await p.evaluate(() => { localStorage.setItem('ink.lastExport', String(Date.now() - 4 * 86400000)); __nudge.check(); });
  const c2b = await nv();
  await p.evaluate(() => $('nudge-later').click());
  const c2c = await nv();
  // item B1: really hidden (computed display), snooze key stored, label names the relay in use
  const b1 = await p.evaluate(() => [getComputedStyle($('nudge')).display, +localStorage.getItem('ink.exportSnooze') > Date.now() + 2 * 86400000, $('net-label').textContent]);
  check(b1[0] === 'none' && b1[1], 'B1: Later really hides the banner (display none) and stores the 3-day snooze', JSON.stringify(b1.slice(0, 2)));
  check(/own relay|public relay|custom relay/.test(b1[2]) && !/public wisp relay/.test(b1[2]), 'B1: network label names the relay in use', b1[2]);
  await p.evaluate(() => { localStorage.removeItem('ink.lastExport'); localStorage.removeItem('ink.exportSnooze'); __nudge.check(); });
  const c2d = await nv();
  check(!c2a && c2b && !c2c && c2d, 'export reminder: hidden after a recent export; shown when old/never with a file; Later hides it', JSON.stringify([c2a, c2b, c2c, c2d]));
  await p.evaluate(() => { localStorage.setItem('ink.lastExport', String(Date.now())); __nudge.check(); });

  // Files window: View (Hub viewers) beside Save; Edit types nano '<path>' without Enter and goes back to the terminal
  await p.evaluate(() => { $('down').click(); dlRow = { path: "/tmp/x'y.txt", el: null }; dlReady("/tmp/x'y.txt", new File(['hi'], "x'y.txt")); });
  check(await p.evaluate(() => !!$('dl-view') && !!$('dl-edit') && !!$('dl-acts').querySelector('a[download]')), 'Files window: Save, View and Edit buttons');
  await p.evaluate(() => $('dl-edit').click());
  check(await p.evaluate(() => $('dl').hidden) && await until(/nano '\/tmp\/x'\\''y\.txt'/, 10000), 'Files Edit: terminal shows nano with the quoted path, not run');
  await send('\x15');

  // unkernel 0.3.0 check (reported, not a gate): does the guest kernel have swap?
  await send(`echo SW-A; cat /proc/swaps; grep -i swap /proc/meminfo; uname -r; dd if=/dev/zero of=/tmp/sw bs=1M count=8 2>/dev/null; chmod 600 /tmp/sw; mkswap /tmp/sw 2>&1 | tail -n 1; sudo -n swapon /tmp/sw 2>&1 | tail -n 1; cat /proc/swaps; echo SW-B\r`);
  if (await until(/SW-B\s*\n/, 30000)) { const t = await text(); console.log('[swap probe, CI-Chromium] ' + t.slice(t.lastIndexOf('SW-A'), t.lastIndexOf('SW-B')).replace(/\n+/g, ' / ')); }

  // item CWD-SNAP: the prompt saves the folder in ~/.inkcwd; after a reload the shell starts there (a deleted folder: ~).
  // Boot 1 installed /etc/profile.d (the first shell predates it), so reload once, cd, reload again
  const reboot = async () => {
    await p.reload();
    await p.evaluate(() => { if (!w) $('start').click(); });
    const up = await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000);
    await p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).catch(() => {});
    return up;
  };
  const roundTrips = async (tag, n) => { // mean ms from Enter to the next prompt of `echo rt<tag><i>`
    let tot = 0;
    for (let i = 0; i < n; i++) {
      const t1 = Date.now();
      await send(`echo rt""${tag}${i}\r`);
      await until(new RegExp(`rt${tag}${i}\\s*\\n[^\\n]*[$#⇒](?: |$)`), 20000);
      tot += Date.now() - t1;
    }
    return Math.round(tot / n);
  };
  var s1 = 'not run';
  try {
    const up1 = await reboot();
    const msWith = await roundTrips('A', 8);
    await send('mkdir -p ~/s1dir/sub ~/s1gone && cd ~/s1dir/sub && [ "$PWD" = "$HOME/s1dir/sub" ] && echo s1-set-y""es\r');
    const setOk = await until(/s1-set-yes/, 20000);
    await send('echo s1 hist-marker-7391; sleep 1; echo s1-fl""ush\r');
    await until(/s1-flush\s*\n/, 20000);
    await send('PS1="x# "; echo s1-ps1-pl""ain\r'); await until(/s1-ps1-plain\s*\n/, 20000);
    const msPlain = await roundTrips('B', 8);
    await send('PS1=; unset PS1; . /etc/profile.d/inksoc.sh; echo s1-ps1-b""ack\r'); await until(/s1-ps1-back\s*\n/, 20000);
    const up2 = await reboot();
    await send('[ "$PWD" = "$HOME/s1dir/sub" ] && echo s1-pwd-y""es; echo s1-inkcwd=$(cat ~/.inkcwd); echo s1-env=$ENV s1-ps1=${PS1%%\\[*}; echo s1-hist=$(grep -c hist-marker-7391 "$HISTFILE" 2>/dev/null); echo s1-do""ne\r');
    const doneOk = await until(/s1-done\s*\n/, 30000);
    const t = await text();
    const cwdOk = /s1-pwd-yes/.test(t), hist = (t.match(/s1-hist=(\d+)/) || [])[1];
    // deleted folder: save it, remove it, reload: the shell must start in ~ (no error, no hang)
    await send('cd ~/s1gone && sleep 1; echo s1-in-go""ne\r'); await until(/s1-in-gone\s*\n/, 20000);
    await send('cd ~ && rmdir ~/s1gone && sleep 1; echo s1-rm-d""one\r'); await until(/s1-rm-done\s*\n/, 20000);
    await send('echo "$HOME/s1gone" > ~/.inkcwd; sync; echo s1-set-g""one\r'); await until(/s1-set-gone\s*\n/, 20000);
    const up3 = await reboot();
    await send('[ "$PWD" = "$HOME" ] && echo s1-home-y""es; echo s1-end""2\r');
    await until(/s1-end2\s*\n/, 30000);
    const t3 = await text(), homeOk = /s1-home-yes/.test(t3);
    s1 = `cwd ${cwdOk ? 'restored' : 'NOT restored'}, deleted folder -> ~ ${homeOk}, history lines with marker: ${hist}; prompt round trip with the saver ${msWith} ms, plain PS1 ${msPlain} ms; up ${up1}/${up2}/${up3} set ${setOk} done ${doneOk}` + (cwdOk ? '' : ' tail: ' + t.slice(-350).replace(/\s*\n+/g, ' | '));
    check(up1 && up2 && up3 && cwdOk, 'session snapshot (CWD-SNAP): cd ~/s1dir/sub, reload, the shell starts there', t.slice(-1500));
    check(homeOk, 'CWD-SNAP: a saved folder that no longer exists -> the shell starts in ~', t3.slice(-800));
    console.log('[CWD-SNAP] ' + s1);
  } catch (e) { check(false, 'session snapshot (CWD-SNAP) ran', String(e && e.stack || e)); }

  // item MAIN-RED: an opted-in dash (inksh dash above) survives a package upgrade (apk busybox-binsh rewrites /bin/sh -> /bin/busybox): the next boot restores
  // the shx link; an explicit `inksh busybox` opt-out is still respected after a reload.
  try {
    await send('ln -sf /bin/busybox /bin/sh && sync; echo up-sim-d""one\r'); await until(/up-sim-done\s*\n/, 20000);
    const upA = await reboot();
    await send('i=0; while [ ! -s /run/inksoc-sh ] && [ $i -lt 120 ]; do sleep 0.5; i=$((i+1)); done; echo UPA=$(readlink /bin/sh); echo upa-d""one\r');
    await until(/upa-done\s*\n/, 70000);
    const tA = (await text()).replace(/\x1b\[[0-9;]*m/g, '');
    const upaOk = /UPA=\/usr\/lib\/inksoc\/shx/.test(tA);
    await send('inksh busybox >/dev/null; sync; echo upb-s""et\r'); await until(/upb-set\s*\n/, 40000);
    const upB = await reboot();
    await send('i=0; while [ ! -s /run/inksoc-sh ] && [ $i -lt 120 ]; do sleep 0.5; i=$((i+1)); done; echo UPB=$(readlink /bin/sh); rm -f /data/.inksoc-sh-busybox; echo upb-d""one\r');
    await until(/upb-done\s*\n/, 70000);
    const tB = (await text()).replace(/\x1b\[[0-9;]*m/g, '');
    const optOk = /UPB=(\/bin\/)?busybox/.test(tB);
    check(upA && upaOk, 'opted-in dash survives an apk upgrade of busybox-binsh (/bin/sh -> BusyBox restored to shx after reload)', (tA.match(/UPA=.*/g) || []).pop());
    check(upB && optOk, 'inksh busybox opt-out is respected after a reload', (tB.match(/UPB=.*/g) || []).pop());
  } catch (e) { check(false, 'SH-DEFAULT upgrade/opt-out test ran', String(e && e.stack || e)); }

  // network: the InkDOS Hub Wisp relay (first choice of unkernel.js); reported, not required (outside service)
  await send('timeout 30 wget -q -T 20 -O - http://example.com 2>&1 | grep -o -m1 "Example Domain" || echo net-no; echo net-done\r');
  await untilAll(/net-done\s*\n[\s\S]*[$#⇒]/, 45000);
  console.log('network through the Hub Wisp relay: ' + ((await has(/Example Domain\s*\nnet-done/)) ? 'ok' : 'no (not required)'));
} catch (e) {
  check(false, 'test ran', String(e && e.stack || e));
}
console.log(`unkernel: WebAssembly set-up ${wasiMs} ms, apk add jq + run ${jqMs} ms, store install sed ${storeMs} ms`);
console.log(`page load -> shell prompt (unkernel, Chromium, 1 rep): ${promptMs} ms`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `| unkernel page (Chromium ${browser.version()}) | page load -> shell prompt | ${promptMs} ms |\n| unkernel page | WebAssembly set-up (overlay + inksoc-uk-setup) | ${wasiMs} ms |\n| unkernel page | apk add jq + jq run | ${jqMs} ms |\n| unkernel page | ☰ Store install sed | ${storeMs} ms |\n`);
await browser.close();
srv.close();
const pass = results.filter(Boolean).length;
console.log(`${pass}/${results.length} passed`);
const failed = names.filter((n) => n.startsWith('FAIL')).slice(0, 10).map((n) => n.slice(0, 160)); // <= 15 lines in all
const summary = '=== SUMMARY ===\n' + failed.join('\n') + (failed.length ? '\n' : '') + (benchLines.length ? benchLines.slice(0, 11).map((l) => '[CI-Chromium] ' + l).join('\n') + '\n' : '') + `${pass}/${results.length} checks passed (${failed.length ? 'FAIL above' : 'all OK'}); prompt ${promptMs} ms, jq ${jqMs} ms [CI-Chromium]\n${timing} [CI-Chromium]\nCWD-SNAP: ${s1}`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + summary + '\n```\n');
process.exit(pass === results.length && results.length ? 0 : 1);
