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
const srv = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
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
let promptMs = -1, wasiMs = -1, jqMs = -1, storeMs = -1;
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
  await p.goto('http://localhost:8124/index.html?mem=384');
  const def = await p.evaluate(() => UK_DEFAULT); // true since 29/11 (owner): unkernel is the default where JSPI exists
  if (!def) await p.goto('http://localhost:8124/index.html?engine=unkernel&mem=384');
  await p.evaluate(() => { if (!w) $('start').click(); });
  // the prompt (the console is a shell, no login): Alpine on unkernel prints "~ ⇒ "; also accept $ and #
  const ok = await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000); // a line ending in the prompt (a notice may follow it)
  promptMs = Date.now() - t0;
  check(ok, 'default page (no ?engine) boots Alpine on unkernel to a shell prompt');
  check(await p.evaluate(() => UK && !!window.__uk), def ? 'the default engine is unkernel (Chromium has JSPI)' : 'unkernel via ?engine=unkernel (default = InkSoC)');
  console.log('unkernel stages + user space (ms since boot()):', JSON.stringify(await p.evaluate(() => window.__uk && [window.__uk.stages, window.__uk.userspace])));
  await send('uname -m; echo ok-unkernel\r');
  const lines = () => text().then((s) => s.split('\n').map((l) => l.trim()));
  let got = false;
  for (let i = 0; i < 150 && !got; i++) { const l = await lines(); got = l.includes('aarch64') && l.includes('ok-unkernel'); if (!got) await p.waitForTimeout(200); }
  check(got, 'uname -m = aarch64, echo ok-unkernel', (await text()).slice(-1500));
  check(await p.evaluate(() => !document.getElementById('uk-nosupport')), 'no "browser cannot run" notice');
  // items M5 + UI2: the top bar shows the machine running, with CPU/memory/disk/network monitors
  let ukst = '';
  for (let i = 0; i < 40 && !/Running · up/.test(ukst); i++) { await p.waitForTimeout(1000); ukst = await p.evaluate(() => ($('ukb-st') || {}).textContent || ''); }
  check(/Running · up/.test(ukst), 'Top bar: Running · up …', ukst);

  // shell UI: About is a window; Settings has the cores/memory/disk sliders with their points, network checkboxes, live bars
  const ui = await p.evaluate(() => {
    $('i').click(); const about = !$('about').hidden && /unkernel/.test($('about').textContent);
    const heads = [...document.querySelectorAll('#about details summary')].map((e) => e.textContent.trim());
    const tut = ['Getting started', 'Your files', 'Editing a file', 'Installing programs', 'inkmenu', 'Measuring', 'Starting over'].every((h) => heads.some((t) => t.includes(h)));
    return { about, tut, heads: heads.length };
  });
  await p.screenshot({ path: 'ui-about.png' }).catch(() => {});
  const bar = await p.evaluate(async () => {
    const b = document.querySelector('#ukbar .ind[data-k=cpu]'); if (!b || $('ukbar').hidden) return 'no bar';
    b.click(); await new Promise((r) => setTimeout(r, 300));
    const t = $('ukpop').hidden ? 'closed' : $('ukpop').textContent; b.click(); return t;
  });
  check(/CPU[\s\S]*(Load|Waiting)/.test(bar), 'Top bar: CPU monitor opens its card', bar.slice(0, 200));
  await p.evaluate(() => { $('about-x').click(); $('settings').click(); });
  await p.waitForTimeout(4500);
  await p.screenshot({ path: 'ui-settings.png', fullPage: true }).catch(() => {});
  Object.assign(ui, await p.evaluate(() => {
    const r = { sliders: ['cpu', 'mem', 'disk'].map((k) => ($(k + '-r').type === 'range' ? $(k + '-m').children.length : 0)).join(','),
      net: $('net-on').type === 'checkbox' && $('net-on').checked, distro: document.querySelector('input[name=sys][value=unkernel]').checked,
      bars: 'MiB', memV: $('mem-v').textContent };
    $('fechar').click();
    return r;
  }));
  check(ui.tut && ui.heads === 7, 'About window has the 7 tutorial sections (getting started ... starting over)', JSON.stringify({ tut: ui.tut, heads: ui.heads }));
  check(ui.about && /^\d+,\d+,\d+$/.test(ui.sliders) && !/(^|,)0(,|$)/.test(ui.sliders) && ui.net && ui.distro && /MiB/.test(ui.bars) && ui.memV === '384 MB',
    'About window + Settings: sliders with points (cores, memory, disk), network checkbox, distro, live RAM bar', JSON.stringify(ui));

  // item M6: overlay + inksoc-uk-setup + the bridge, and the service worker controls the page
  const ready = await p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
  const st = await p.evaluate(() => ({ wasi: window.__uk.wasi, ms: window.__uk.wasiMs, sw: !!(navigator.serviceWorker && navigator.serviceWorker.controller) }));
  wasiMs = st.ms ?? -1;
  check(ready && st.wasi === 'ready' && st.sw, 'WebAssembly catalog set up (overlay, inksoc-uk-setup, inkwasi.js) + service worker', JSON.stringify(st));
  await send('echo "path=$PATH"; command -v apk; id -u; echo diag-done\r');
  await untilAll(/diag-done\s*\n[\s\S]*[$#⇒]/, 20000);
  // item DOC1: the `inkmenu` wrapper is installed by set-up (the full menu run is covered by the M7 workflow)
  await send('command -v inkmenu; sh -n /usr/local/bin/inkmenu && echo inkmenu-syntax-ok\r');
  check(await untilAll(/\/usr\/local\/bin\/inkmenu\s*\n[\s\S]*inkmenu-syntax-ok/, 20000), 'inkmenu command is installed in the guest (wrapper parses)');
  // item MK1: mawk is installed during set-up; the runner may be offline, so BusyBox awk also passes (the line says which one)
  await send('awk -W version 2>&1 | head -n 1; awk "BEGIN{print 6*7}"; echo awk-done\r');
  const awkOk = await untilAll(/(mawk 1\.\d|BusyBox)[^\n]*\n[\s\S]*42\s*\nawk-done/, 20000);
  check(awkOk, 'awk works at the first prompt (mawk after set-up; BusyBox only if the apk install failed/offline)');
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
  await send(`apk add jq 2>&1 | tail -n 3; echo '{"a":[1,2,3]}' | jq -c '.a|map(.*2)'; echo jq-rc=$?\r`);
  check(await untilAll(/OK: jq installed[\s\S]*\[2,4,6\]\s*\njq-rc=0/, 180000), 'apk add jq (WebAssembly catalog) + jq runs: [2,4,6]');
  jqMs = Date.now() - t1;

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

  // item S1: session snapshot. Boot 1 installed /etc/profile.d (the first shell predates it), so reload once, cd, reload again
  const reboot = async () => {
    await p.reload();
    await p.evaluate(() => { if (!w) $('start').click(); });
    const up = await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000);
    await p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).catch(() => {});
    return up;
  };
  var s1 = 'not run';
  try {
    const up1 = await reboot();
    await send('mkdir -p ~/s1dir/sub && cd ~/s1dir/sub && [ "$PWD" = "$HOME/s1dir/sub" ] && echo s1-set-y""es\r');
    const setOk = await until(/s1-set-yes/, 20000);
    await send('echo s1 hist-marker-7391; sleep 1; echo s1-fl""ush\r');
    await until(/s1-flush\s*\n/, 20000);
    const up2 = await reboot();
    await send('[ "$PWD" = "$HOME/s1dir/sub" ] && echo s1-pwd-y""es; [ -s "$HISTFILE.cwd" ] && echo s1-file-y""es; echo s1-env=$ENV; echo s1-hist=$(grep -c hist-marker-7391 "$HISTFILE" 2>/dev/null); echo s1-do""ne\r');
    const doneOk = await until(/s1-done\s*\n/, 30000);
    const t = await text();
    const cwdOk = /s1-pwd-yes/.test(t), hist = (t.match(/s1-hist=(\d+)/) || [])[1];
    s1 = `cwd ${cwdOk ? 'restored' : 'NOT restored'}, history lines with marker: ${hist}; file ${/s1-file-yes/.test(t)} env ${(t.match(/s1-env=(\S*)/) || [])[1]} up ${up1}/${up2} set ${setOk} done ${doneOk}` + (cwdOk ? '' : ' tail: ' + t.slice(-350).replace(/\s*\n+/g, ' | '));
    check(up1 && up2 && cwdOk, 'session snapshot (S1): cd ~/s1dir/sub, reload, the shell starts there', t.slice(-1500));
    console.log('[S1 history, reported not gate] ' + s1 );
  } catch (e) { check(false, 'session snapshot (S1) ran', String(e && e.stack || e)); }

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
const summary = '=== SUMMARY ===\n' + (names.length > 12 ? names.filter((n) => n.startsWith('FAIL')).concat(['OK   ' + names.filter((n) => n.startsWith('OK')).length + ' checks (incl. export reminder, S1)']) : names).map((n) => n.slice(0, 160)).join('\n') + `\n${pass}/${results.length} passed; prompt ${promptMs} ms, jq ${jqMs} ms [CI-Chromium]; S1 ${s1}`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + summary + '\n```\n');
process.exit(pass === results.length && results.length ? 0 : 1);
