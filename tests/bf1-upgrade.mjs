// Item BF1 (bug, owner's iPad 2/12): after the deploy of unkernel 0.3.0 (#220) the boot showed
//   "WebAssembly catalog not ready: error: inksoc-uk-setup: inkwasi: connect to the host (vsock port 1021): ..."
//   "I/O error, dev wdb, sector 0 op 0x1:(WRITE) ..."
// This test replays the UPGRADE path in one browser profile (Playwright launchPersistentContext), as on the iPad:
//   phase A = the page before #220 (OLD dir, unkernel 0.2.0): boot, write /data/bf1-keep.txt, sync, close;
//   phase B0 = main before this fix (MAIN dir, unkernel 0.3.0): boot in the same profile (reported: does it reproduce?);
//   phase B1 = this branch (cwd): boot in the same profile: catalog ready, no wdb I/O error, the file kept (the gate).
// Scenarios (each its own profile): plain; disk8 = Settings like Calibrate and tune (8 GB disk, 1 core, 768 MiB)
// after one boot at the default size (the disk grows, the guest grows ext4); wasmtar = a WebAssembly program saved
// in /usr/local/bin (a catalog tar) before the upgrade.
// One server, one origin (IndexedDB and localStorage are per origin): the served directory changes per phase.
// usage: BROWSER=chromium|webkit OLD=dir MAIN=dir node tests/bf1-upgrade.mjs   (from the repo root)
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const DIRS = { old: path.resolve(process.env.OLD || '../old'), main: path.resolve(process.env.MAIN || '../main'), new: process.cwd() };
const ONLY = (process.env.SCEN || 'plain,disk8,wasmtar').split(',');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.json': 'application/json' };
let ROOT = DIRS.old;
const srv = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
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
}).listen(8131);

const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const summary = [], results = [];
const check = (ok, name, extra = '') => { results.push(ok); summary.push((ok ? 'OK   ' : 'FAIL ') + name + (ok || !extra ? '' : ' (' + extra.replace(/\s+/g, ' ').slice(0, 160) + ')')); console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '\n  ' + extra : '')); };
const DIAG = 'echo "--- binfmt"; for f in /proc/sys/fs/binfmt_misc/*; do echo "$f: $(head -n 3 $f 2>/dev/null | tr "\\n" " ")"; done; ' +
  'echo "--- /usr/local/bin (wasm files)"; for f in /usr/local/bin/* /usr/local/sbin/*; do [ -f "$f" ] && [ "$(head -c 4 "$f" | od -An -tx1 | tr -d " ")" = 0061736d ] && echo "$f"; done; ' +
  'echo "--- inkwasi"; ls -la /usr/lib/inksoc/ 2>&1 | head -5; head -c 4 /usr/lib/inksoc/inkwasi 2>/dev/null | od -An -c; ' +
  'echo "--- data"; cat /run/kw-base 2>&1; mount | grep -E " /data | / " ; df -h /data 2>&1 | tail -n 1; ls -la /data/bf1-keep.txt 2>&1; ' +
  'echo "--- dmesg"; dmesg 2>/dev/null | grep -iE "wdb|ext4|I/O error|kw-|overlay|data" | tail -n 25';

async function phase(dir, which, label, { prep, after } = {}) {
  ROOT = DIRS[which];
  const ctx = await (WK ? webkit : chromium).launchPersistentContext(dir, {});
  const p = ctx.pages()[0] || await ctx.newPage();
  const log = [];
  p.on('console', (m) => { const t = m.text(); if (/\[host\]|\[kernel\].*(I\/O error|wdb|EXT4|kw-data|kw-overlay|Buffer I\/O)|inkwasi|catalog|data disk|IndexedDB/i.test(t)) log.push(t.slice(0, 300)); });
  p.on('pageerror', (e) => log.push('[page error] ' + e.message));
  const r = { label, wasi: '?', ioError: false, keep: '?', diag: '', term: '' };
  try {
    await p.goto('http://localhost:8131/index.html');
    if (prep) { await p.evaluate(prep); await p.reload(); }
    await p.evaluate(() => { if (!w) $('start').click(); });
    await p.waitForFunction(() => window.__uk && window.__uk.vm, null, { timeout: 240000 });
    await p.waitForFunction(() => window.__uk.wasi !== 'starting', null, { timeout: 240000 }).catch(() => {});
    await p.waitForTimeout(4000); // late disk errors (the iPad's came ~15 s after boot)
    r.wasi = await p.evaluate(() => String(window.__uk.wasi) + (window.__uk.diskMode ? ' [disk ' + window.__uk.diskMode + ']' : ''));
    const ex = (cmd, input) => p.evaluate(([c, i]) => window.__uk.vm.exec('sh', ['-c', 'export PATH=/usr/sbin:/usr/bin:/sbin:/bin; ' + c], { user: 'root', timeout: 60000, ...(i ? { input: new Uint8Array(i) } : {}) })
      .then((x) => ({ code: x.exitCode, out: x.stdout + x.stderr }), (e) => ({ code: -1, out: String(e && e.message || e) })), [cmd, input]);
    if (after) await after(ex);
    const k = await ex('cat /data/bf1-keep.txt 2>&1');
    r.keep = k.out.trim();
    r.diag = (await ex(DIAG)).out;
    await p.evaluate(() => window.__uk.vm && window.__uk.vm.sync()).catch(() => {});
    await p.waitForTimeout(1500);
    r.term = await p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  } catch (e) {
    r.wasi = 'test error: ' + (e && e.message || e);
    r.term = await p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip).catch(() => '');
  }
  r.ioError = log.some((l) => /I\/O error, dev wdb/.test(l)) || /I\/O error, dev wdb/.test(r.term);
  r.setupErr = (/WebAssembly catalog not ready[^\n]*/.exec(r.term) || [''])[0];
  r.log = log;
  await ctx.close();
  console.log(`\n===== ${label} [${TAG}] =====\nwasi: ${r.wasi}\nkeep: ${r.keep}\nwdb I/O error: ${r.ioError}\n${r.setupErr}\n--- console (host/kernel) ---\n${log.slice(-40).join('\n')}\n--- guest ---\n${r.diag}\n--- terminal (last lines) ---\n${r.term.trim().split('\n').slice(-25).join('\n')}`);
  return r;
}

const writeKeep = (ex) => ex('echo bf1-keep-ok > /data/bf1-keep.txt && sync && cat /data/bf1-keep.txt');
const tune = () => { localStorage.setItem('uk-machine', JSON.stringify({ cpus: 1, mem: 768, disk: 8, diskGrown: 8, tunedFor: 1536 })); localStorage.setItem('inksoc-limits', JSON.stringify({ minLimit: 1536, calib: { mb: 1536, running: false } })); };
const wasmTar = fs.existsSync('tests/sed.wasm') ? [...fs.readFileSync('tests/sed.wasm')] : null;

const scen = {
  plain: [['old', 'A old 0.2.0', { after: writeKeep }]],
  disk8: [['old', 'A1 old 0.2.0 default disk', { after: writeKeep }], ['old', 'A2 old 0.2.0 tuned 8 GB', { prep: tune }]],
  wasmtar: [['old', 'A old 0.2.0 + WASM /usr/local/bin/tar', { after: async (ex) => { await writeKeep(ex); if (wasmTar) console.log((await ex('cat > /usr/local/bin/tar && chmod 755 /usr/local/bin/tar && sync && ls -la /usr/local/bin/tar', wasmTar)).out); } }]],
};
const rows = [];
for (const name of ONLY) {
  if (!scen[name]) continue;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf1-' + name + '-'));
  for (const [w, l, o] of scen[name]) await phase(dir, w, name + ': ' + l, o);
  const b0 = await phase(dir, 'main', name + ': B0 main before the fix (0.3.0)');
  const b1 = await phase(dir, 'new', name + ': B1 this branch (0.3.0)');
  rows.push([name, b0, b1]);
  check(/^ready/.test(b1.wasi), `${name}: after the upgrade the WebAssembly catalog is ready [${TAG}]`, b1.wasi + ' ' + b1.setupErr);
  check(!b1.ioError || /memory/.test(b1.wasi), `${name}: no wdb I/O error, or /data in memory with a message [${TAG}]`, b1.log.filter((l) => /I\/O error|\[host\]/.test(l)).slice(-2).join(' | '));
  check(b1.keep === 'bf1-keep-ok' || /memory/.test(b1.wasi), `${name}: /data/bf1-keep.txt kept [${TAG}]`, b1.keep);
}
await new Promise((r) => srv.close(r));
const pass = results.filter(Boolean).length;
const short = (r) => {
  const wasm = (/--- \/usr\/local\/bin \(wasm files\)\n([\s\S]*?)--- inkwasi/.exec(r.diag) || ['', ''])[1].trim().split('\n').filter(Boolean).map((l) => l.replace(/.*\//, '')).slice(0, 6).join(',');
  const dm = r.log.filter((l) => /I\/O error|\[host\].*(fail|error|not attached|grew)/i.test(l)).slice(-1)[0] || '';
  return `wasi=${r.wasi.slice(0, 50)} ioErr=${r.ioError} keep=${r.keep.slice(0, 20)} wasm=[${wasm}] ${r.setupErr.slice(28, 140)} ${dm.slice(0, 140)}`;
};
const out = ['=== SUMMARY ===', `BF1 upgrade 0.2.0 -> 0.3.0 in one profile [${TAG}]: ${pass}/${results.length} checks OK`,
  ...rows.flatMap(([n, b0, b1]) => [`${n} main-before-fix: ${short(b0)}`, `${n} this branch: ${short(b1)}`]), ...summary.filter((l) => l.startsWith('FAIL'))].slice(0, 15);
console.log('\n' + out.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + out.join('\n') + '\n```\n');
process.exit(pass === results.length && results.length ? 0 : 1);
