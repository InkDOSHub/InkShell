// item TERM-SNAP (owner 17/12: a closed tab must not lose the terminal's work): can the running Linux be saved and started again?
// Saves the machine (on screen, then leaving the screen with the hold), reloads, continues it (button with UI=1, else ?ukrestore=1).
// usage: BROWSER=chromium|webkit node tests/term-snap.mjs   (Q = the page's address)
// OLD_ROOT=DIR: a session of the engine that left (JIT1): the page in DIR (app 528 or older) saves it, this page opens it. It cannot go on:
// Linux starts fresh by itself, one line says why, and the files are there.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pwm = await import(process.env.PW || 'playwright'), pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
let root = process.env.OLD_ROOT || process.cwd();
const OLD = !!process.env.OLD_ROOT;
const JIT2 = process.env.OLD_ENGINE === 'jit2'; // the session was saved by an older build of the engine of today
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
}).listen(+(process.env.PORT || 8139));
const checks = []; let err = '';
const check = (ok, what) => { checks.push({ ok: !!ok, what }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`); };
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'tsn-')), { viewport: { width: 1200, height: 900 } });
const p = ctx.pages()[0] || await ctx.newPage();
if (OLD && !JIT2) await p.addInitScript(() => localStorage.setItem('uk-machine', JSON.stringify({ engine: 'jit1' }))); // what app 529's Settings kept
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


const Q = process.env.Q ?? 'net=0&swap=0';
const logs = []; p.on('console', (m) => { const t = m.text(); if (/snapshot|restore|resume|saved|\[host\]|\[inkwasi\]/i.test(t)) logs.push(t.slice(0, 240)); });
const kernelOf = () => run('uname -v').then((s) => s.trim());
const idOf = (dir) => /Linux version [^\0]*? (#[0-9a-f]{12}) /.exec(fs.readFileSync(path.join(dir, 'unkernel.wasm')).toString('latin1'))[1];
const ID = idOf('vendor/unkernel-jit2'); // what `uname -v` says in this page's engine
let savedOn = '';
const boot = async (extra) => {
  await p.goto(`http://localhost:${process.env.PORT || 8139}/index.html?engine=unkernel&${Q}${extra}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
};
try {
  await boot('&ukhold=1');
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  await run("cd /tmp; export SNAPX=abc123; (i=0; while :; do i=$((i+1)); echo $i > /tmp/cnt; sleep 1; done) >/dev/null 2>&1 & true");
  savedOn = await kernelOf();
  const saver = OLD ? idOf(path.join(root, JIT2 ? 'vendor/unkernel-jit2' : 'vendor/unkernel')) : ID;
  check(savedOn.includes(saver) && (!OLD || saver !== ID), `the engine that ran is ${OLD ? 'the old one' : "this page's"}: ${savedOn}`);
  if (OLD) await run('echo kept-7319 > /data/snap-old.txt');
  if (!OLD) await run('echo 1 > /run/inksoc-app'); // APP-NUMBER: as if another version had saved the session
  await p.waitForTimeout(5000);
  const c1 = +(await run('cat /tmp/cnt')).trim().split(/\s+/).pop();
  check(c1 >= 3, `background counter runs before the snapshot: ${c1}`);
  const BIG = +(process.env.BIG || 0); let sumA = '';
  if (BIG) { // memory that sits in the swap disk at the snapshot: random bytes in a memory disk (tmpfs), so zram cannot hold it
    const tb = Date.now(), o = await run(`dd if=/dev/urandom of=/run/memtest/big bs=1M count=${BIG} 2>/dev/null; sha256sum /run/memtest/big; awk '{print $1, $4}' /proc/swaps`, 300000);
    sumA = (/^([0-9a-f]{64})/m.exec(o) || [])[1] || ''; console.log('before (' + ((Date.now() - tb) / 1000).toFixed(0) + ' s):', o.trim());
    check(!!sumA, `${BIG} MB of random data in a memory disk before the snapshot`);
  }
  if (process.env.ONE === '1') console.log('ONE=1: only the save on leaving the screen'); else { // ONE=1 isolates the held save
  // the guest's own set-up writes to /data for some 25 s after the prompt; a write between the two saves rightly makes the second one save again
  const quiet = await p.evaluate(async () => {
    const writes = () => __uk.vm.stats().block.writes, t0 = performance.now();
    for (let last = writes(), since = t0; performance.now() - t0 < 120000; await new Promise((r) => setTimeout(r, 250))) {
      if (writes() !== last) { last = writes(); since = performance.now(); }
      if (performance.now() - since > 8000) return Math.round((performance.now() - t0) / 1000);
    }
    return -1;
  });
  check(quiet >= 0, `the disk comes to rest: no write for 8 s, after ${quiet} s`);
  const v = await p.evaluate(async () => { const a = await __uk.snapSave(); const b = await __uk.snapSave(); return { a, b, snap: __uk.snap }; });
  check(v.a === 'saved' && v.b === 'same', `on screen: saved (${JSON.stringify(v.snap)}), then skipped with nothing new: ${v.b}`);
  // SNAP-STALE: a disk written with nothing on the console (a background job) must not leave the old snapshot in place
  await run("(sleep 3; for d in /data ~; do [ -w $d ] && echo $$ > $d/.snapstale && rm -f $d/.snapstale && break; done; sync) >/dev/null 2>&1 & true");
  const s1 = await p.evaluate(() => __uk.snapSave());
  await p.waitForTimeout(5000);
  const s2 = await p.evaluate(() => __uk.snapSave());
  check(s1 === 'saved' && s2 === 'saved', `a quiet disk write after a save makes the next one save again: ${s1}, ${s2}`);
  }
  await run('echo io');
  // the page leaves the screen: saved and held there (as on iPhone/iPad) until it is shown again or killed
  const m = await p.evaluate(async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    const t = performance.now(); __uk.snapSave();
    while (!__uk.snapHeld && typeof __uk.snap !== 'string' && performance.now() - t < 120000) await new Promise((r) => setTimeout(r, 50));
    const o = { ms: Math.round(performance.now() - t), held: !!__uk.snapHeld, error: typeof __uk.snap === 'string' ? __uk.snap : '' };
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('inkshell-snap'); o.fileMB = +((await (await d.getFileHandle('snap.bin')).getFile()).size / 1048576).toFixed(1);
    return o;
  });
  console.log('snapshot:', JSON.stringify(m));
  check(m.held && m.fileMB > 0, `left the screen: saved and held in ${m.ms} ms (snapshot + OPFS write): ${m.fileMB} MB file ${m.error}`);
  const t0 = Date.now();
  const UI = process.env.UI === '1';
  if (OLD) {
    root = process.cwd(); // the site has the new version now
    await boot('');
    await p.waitForFunction(() => !!w && bootTail === null && window.__uk?.bootStep === 'kernel up', null, { timeout: 240000, polling: 300 });
    const asks = await p.evaluate(() => !!document.querySelector('#snap-ask button[data-a="1"]')?.offsetParent);
    const text = (await screen()).replace(/\n/g, '');
    check(!asks && !(await p.evaluate(() => !!__uk.restoring)), 'the old session is not offered and not started');
    check(/saved session was made by an older engine and cannot continue/.test(text), 'one line says why it does not continue');
    await p.waitForTimeout(3000);
    const now = await kernelOf(), kept = await run('cat /data/snap-old.txt; ls /tmp/cnt', 30000);
    check(now.includes(ID), `Linux runs on this page's engine: ${now}`);
    check(/kept-7319/.test(kept), `the file on the data disk is there: ${JSON.stringify(kept.trim().slice(0, 80))}`);
    for (const c of ['bench; echo SAIDA=$?', 'bench; echo SAIDA=$?']) { const t = Date.now(); const o = await run(c, 600000); console.log('ZZ ' + c + ' ' + ((Date.now() - t) / 1000).toFixed(0) + ' s\n' + o.trim().split('\n').slice(-40).join('\n')); check(/SAIDA=0/.test(o), 'ZZ ' + c + ': ' + (/SAIDA=\d+/.exec(o) || ['no SAIDA'])[0]); }
    const gone = await p.evaluate(async () => {
      const r = await navigator.storage.getDirectory();
      return r.getDirectoryHandle('inkshell-snap').then(() => false, () => true);
    });
    check(gone, 'the old session is gone from the browser');
    await p.waitForFunction(() => window.__uk.wasiMs, null, { timeout: 120000 }).catch(() => {});
    await p.waitForTimeout(5000);
    const left = await p.evaluate(async () => {
      const kept = await (await caches.open('inkshell-files-1')).keys();
      return kept.map((x) => x.url).filter((u) => /\/vendor\/unkernel\/unkernel\.wasm/.test(u));
    });
    check(!left.length, `the old engine left the browser's cache: ${left.length} files`);
  } else {
  await boot(UI ? '' : '&ukrestore=1');
  if (UI) { await p.waitForSelector('#snap-ask button[data-a="1"]', { timeout: 60000 }); await p.click('#snap-ask button[data-a="1"]', { timeout: 4000 }).catch(() => console.log('(the strip continued by itself after 5 s)')); } // QUIET-NOTICES: auto-continue
  await p.waitForFunction(() => !!w && window.__uk && (window.__uk.bootStep === 'kernel up' || /fail|error/i.test(String(window.__uk.bootStep))), null, { timeout: 240000, polling: 300 }).catch(() => {});
  const r = await p.evaluate(() => ({ step: __uk.bootStep, restoring: __uk.restoring, bootMs: Math.round(__uk.bootMs || 0), booted: ukBooted }));
  if (!r.restoring) console.log('screen:', (await screen()).replace(/\n+/g, '\n').slice(-1500));
  check(r.restoring && r.booted, `continued${UI ? ' by the Continue button' : ''}: ${JSON.stringify(r)}`);
  console.log('restore:', JSON.stringify(r));
  await p.waitForTimeout(1500);
  const a = await run('echo X=$SNAPX; pwd; cat /tmp/cnt', 30000);
  await p.waitForTimeout(3000);
  const b = await run('cat /tmp/cnt', 20000);
  const c2 = +((/^(\d+)\s*$/m.exec(a) || [])[1] || 0), c3 = +((/^(\d+)\s*$/m.exec(b) || [])[1] || 0);
  check(/X=abc123/.test(a) && /^\/tmp\s*$/m.test(a), `restored shell keeps its variable and folder (${((Date.now() - t0) / 1000).toFixed(1)} s from reload): ${JSON.stringify(a.trim().slice(0, 80))}`);
  const app = /app\.js\?v=(\d+)/.exec(fs.readFileSync('index.html', 'utf8'))[1];
  await p.waitForFunction(() => window.__uk?.wasiMs, null, { timeout: 120000 }).catch(() => {});
  const told = (await run('su nobody -s /bin/sh -c "cat /run/inksoc-app"', 20000)).trim();
  check(told === app, `continued: /run/inksoc-app is this page's app number for anyone: ${told} (app ${app})`);
  const now = await kernelOf();
  check(savedOn && now === savedOn, `the kernel that saved the session continues it: ${savedOn} -> ${now}`);
  if (BIG) {
    const ts = Date.now(), o = await run('sha256sum /run/memtest/big; awk \'{print $1, $4}\' /proc/swaps', 400000); console.log('after (' + ((Date.now() - ts) / 1000).toFixed(0) + ' s):', o.trim());
    console.log('wasi host after the restore: ' + JSON.stringify(await p.evaluate(() => ({ ms: __uk.wasiMs, steps: __uk.wasiSteps, sh: __uk.sh }))));
    const sumB = (/^([0-9a-f]{64})/m.exec(o) || [])[1] || '';
    if (!sumB) { // stuck: what the kernel and the block layer say (a second program, outside the stuck shell)
      const d = await p.evaluate(async () => {
        const vm = __uk.vm, k = vm && (vm.kernel || vm.k), blk = k && k.block;
        const r = await Promise.race([vm.exec('/bin/busybox', ['sh', '-c', 'dmesg | tail -n 6; echo ---; cat /proc/swaps; echo ---; ps -o pid,ppid,stat,comm,args | grep -v "\\[" ; echo ---; for q in $(pidof sh ash dash sha256sum); do echo $q $(cat /proc/$q/wchan 2>/dev/null) $(cat /proc/$q/cmdline | tr "\\0" " "); done'], { user: 'root', timeout: 30000 }).then((x) => x.stdout + x.stderr, (e) => 'exec: ' + e.message), new Promise((res) => setTimeout(() => res('exec: no answer in 40 s'), 40000))]);
        const b = term.buffer.active; let scr = ''; for (let i = Math.max(0, b.length - 15); i < b.length; i++) scr += (b.getLine(i)?.translateToString(true) || '') + '\n';
        return { guest: r + '\n--- page: wasi ' + __uk.wasi + ', bootStep ' + __uk.bootStep + ', cmdBusy ' + (typeof cmdBusy !== 'undefined' ? cmdBusy : '?') + '\n--- inkwasi host: ' + JSON.stringify(__uk.inkwasi) + '\n--- vsock: ' + JSON.stringify(vm && vm.vsock && vm.vsock.stats) + ' wasiMs ' + __uk.wasiMs + ' ' + JSON.stringify(__uk.wasiSteps) + ' sh ' + __uk.sh + '\n--- screen:\n' + scr, block: blk ? { inflight: blk.inflight, done: blk.done && blk.done.length, stats: blk.stats } : 'no block handle', keys: k ? Object.keys(k).slice(0, 40) : Object.keys(vm || {}) };
      }).catch((e) => ({ err: String(e) }));
      // the same file read by the native busybox sha256sum (no WebAssembly bridge): stuck bridge, or lost data?
      const nb = await p.evaluate(async () => Promise.race([__uk.vm.exec('sh', ['-c', 'busybox sha256sum /run/memtest/big'], { user: 'root', timeout: 300000 }).then((x) => x.stdout + x.stderr, (e) => 'exec: ' + e.message), new Promise((res) => setTimeout(() => res('exec: no answer in 310 s'), 310000))])).catch((e) => String(e));
      console.log('DIAG native busybox sha256sum: ' + String(nb).trim() + ' (before: ' + sumA + ')');
      console.log('DIAG guest:\n' + d.guest); console.log('DIAG block:', JSON.stringify(d.block), JSON.stringify(d.keys || d.err));
    }
    check(sumB === sumA, `the ${BIG} MB in memory (partly in the swap disk) is the same after the restore: ${sumB.slice(0, 12)} vs ${sumA.slice(0, 12)}`);
  }
  check(c2 >= c1 && c3 > c2, `background program goes on after the restore: ${c1} -> ${c2} -> ${c3}`);
  }
} catch (e) { err = String(e).slice(0, 300); }
console.log('page logs:\n' + logs.slice(-30).join('\n'));
const ok = !err && checks.length >= (+process.env.BIG ? 12 : 10) - (process.env.ONE === '1' ? 3 : 0) && checks.every((c) => c.ok);
const title = `${ok ? 'OK  ' : 'FAIL'} TERM-SNAP ${TAG} ${Q}${OLD ? ` | saved by the old ${JIT2 ? 'build' : 'engine'}` : ''}`;
const sum = ['=== SUMMARY ===', title, ...checks.map((c) => `${c.ok ? 'OK  ' : 'FAIL'} ${c.what}`), ...(err ? ['FAIL error: ' + err] : [])].join('\n');
console.log(sum); fs.writeFileSync('term-snap-summary.txt', sum + '\n');
await ctx.close(); srv.close(); process.exit(ok ? 0 : 1);
