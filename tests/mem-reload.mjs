// item MEM-RELOAD: a direct reload must give the old page's memory back, and must not lose data the guest was told is on the disk.
// With the kernel on the page's own thread (?swapdisk=0&dataopfs=0; Chromium's default until DISK-CHROME) every guest task is then a suspended WebAssembly stack (JSPI), and Chromium
// keeps such a stack, its document and the guest's RAM for ever unless it is ended (unkernel.js, pagehide).
// Each case: N reloads. Per load: use about half of the guest's RAM, then the browser's memory (PSS of all its processes; after a
// GC in Chromium) and Chromium's count of live documents; then a loop of write + sync runs and the page is reloaded in the middle
// of it. The next load must find at least the last write whose sync had returned, and no ext4 error.
// A "no fix" case serves unkernel.js without the fix: in Chromium it must grow (else this test cannot see the fault).
// usage: BROWSER=chromium|webkit [N=5] [PW=path/to/playwright] node tests/mem-reload.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER === 'webkit', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]', N = +(process.env.N || 5), PER_RELOAD = 150;
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
const MAIN = '&swapdisk=0&dataopfs=0'; // the kernel on the page's thread: only by request since DISK-CHROME (a disk in OPFS needs a Worker)
const CASES = WK ? [['shipped', ''], ['page thread, no fix', MAIN, true], ['page thread', MAIN]] : [['page thread, no fix', MAIN, true], ['page thread', MAIN], ['shipped', ''], ['shipped, Vulkan', '&vk=1&wl=1']];
const FIX = "if (!start.worker)\n    addEventListener('pagehide'";
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd(), PORT = 8231; let noFix = false;
const srv = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname));
  if (!f.startsWith(root) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { r.writeHead(404); r.end(); return; }
  let b = fs.readFileSync(f);
  if (noFix && path.basename(f) === 'unkernel.js') { const s = b.toString(); if (s.split(FIX).length !== 2) throw new Error('the fix line is not in unkernel.js'); b = Buffer.from(s.replace(FIX, "if (false) addEventListener('pagehide'")); }
  const h = { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' }, m = /^bytes=(\d*)-(\d*)$/.exec(q.headers.range || '');
  if (m) { const a = m[1] ? +m[1] : b.length - +m[2], e = m[1] && m[2] ? Math.min(+m[2], b.length - 1) : b.length - 1; r.writeHead(206, { ...h, 'content-range': `bytes ${a}-${e}/${b.length}`, 'content-length': e - a + 1 }); r.end(b.subarray(a, e + 1)); return; }
  r.writeHead(200, { ...h, 'content-length': b.length }); r.end(b);
}).listen(PORT);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pss = () => { // MiB, every process under this one
  const kids = {}; let kb = 0;
  for (const d of fs.readdirSync('/proc')) if (/^\d+$/.test(d)) try { (kids[fs.readFileSync(`/proc/${d}/stat`, 'utf8').replace(/^.*\) /, '').split(' ')[1]] ||= []).push(d); } catch (e) {}
  const todo = [...(kids[process.pid] || [])];
  while (todo.length) { const d = todo.pop(); todo.push(...(kids[d] || [])); try { kb += +/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${d}/smaps_rollup`, 'utf8'))[1]; } catch (e) {} }
  return Math.round(kb / 1024);
};
const checks = [], rows = [];
const ok = (name, pass, info) => { checks.push({ name, pass: !!pass, info }); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${info}`); };

async function one(name, extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memrel-'));
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(dir, { headless: process.env.HEADED !== '1', viewport: { width: 1200, height: 800 }, args: WK ? [] : ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'] });
  const p = ctx.pages()[0] || await ctx.newPage(), mem = [], docs = [], acks = [], lost = [], errs = [];
  p.on('dialog', (d) => d.accept().catch(() => {}));
  const scr = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; }).catch(() => '');
  const until = async (re, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const s = await scr(); if (re.test(s)) return s; await sleep(300); } throw new Error(`${re} not seen in ${ms / 1000} s: ${(await scr()).trim().slice(-200)}`); };
  let k = 0;
  const run = async (cmd, ms = 60000) => { const id = 'K' + (++k); await p.evaluate(() => term.clear()); await sleep(150); await p.evaluate((t) => send(t), `${cmd}; echo ${id}""END\r`); return until(new RegExp('(^|\\n)' + id + 'END'), ms); };
  const get = (s, key) => (new RegExp('(?:^|\\n)' + key + '=(\\S*)').exec(s) || [])[1];
  try {
    for (let i = 0; i <= N; i++) {
      if (i) await p.reload(); else await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}${extra}`);
      await p.evaluate(() => { if (!w) $('start').click(); }).catch(() => {});
      await until(/Alpine Linux[\s\S]*\n[^\n]*[$#⇒] *\n/, 240000); await sleep(2500);
      if (i) { // what the reload in the middle of the sync loop left
        const s = await run('echo A""1=$(cat ~/mr/a); echo E""1=$(dmesg | grep -ciE "EXT4-fs (error|warning)|I/O error"); echo W""1=$(touch ~/mr/t && echo rw)');
        const kept = +get(s, 'A1'); if (!(kept >= acks[i - 1])) lost.push(`reload ${i}: synced ${acks[i - 1]}, found ${get(s, 'A1')}`);
        if (get(s, 'E1') !== '0' || get(s, 'W1') !== 'rw') errs.push(`reload ${i}: ${get(s, 'E1')} errors, ${get(s, 'W1') || 'read-only'}`);
      }
      await run("M=$(awk '/^MemTotal/{print int($2 / 2048)}' /proc/meminfo); mkdir -p /tmp/mr; mount -t tmpfs -o size=${M}m x /tmp/mr; dd if=/dev/zero of=/tmp/mr/x bs=1M count=$M 2>/dev/null; umount /tmp/mr", 180000);
      let d = null;
      if (!WK) { const c = await ctx.newCDPSession(p); await c.send('Performance.enable'); for (let g = 0; g < 3; g++) { await c.send('HeapProfiler.collectGarbage'); await sleep(700); } d = (await c.send('Performance.getMetrics')).metrics.find((x) => x.name === 'Documents').value; await c.detach(); }
      await sleep(WK ? 8000 : 2000); mem.push(pss()); docs.push(d);
      console.log(`  ${name}, load ${i + 1}: browser ${mem.at(-1)} MiB${d === null ? '' : `, ${d} live documents`}${i ? `, synced before the reload ${acks[i - 1]}` : ''}`);
      if (i === N) break;
      // "Q=n" is printed after the sync of write n returned
      await run('rm -rf ~/mr; mkdir ~/mr; sync; { i=0; while :; do i=$((i+1)); echo $i > ~/mr/a; sync; echo Q=$i > /dev/console; done; } & sleep 3', 90000);
      acks.push(Math.max(0, ...[...(await scr()).matchAll(/(?:^|\n)Q=(\d+)\n/g)].map((m) => +m[1])));
    }
  } finally { await ctx.close().catch(() => {}); fs.rmSync(dir, { recursive: true, force: true }); }
  // the last load against the second: the first reload may leave one older process that the browser lets go later
  return { name, mem, docs, acks, lost, errs, grow: Math.round((mem.at(-1) - mem[1]) / (N - 1)) };
}

for (const [name, extra, off] of CASES) {
  noFix = !!off;
  try {
    const r = await one(name, extra); rows.push(r); const info = `${r.mem.join(' ')} MiB = ${r.grow} per reload (smaller is better)`;
    if (!off) {
      if (WK && extra) console.log(`INFO ${name}: ${info}`); else ok(`${name}: a reload gives the memory back (under ${PER_RELOAD} MiB kept per reload)`, r.grow < PER_RELOAD, info);
      if (!WK) ok(`${name}: one live document after ${N} reloads`, r.docs.at(-1) === 1, r.docs.join(' '));
      ok(`${name}: every synced write is there after a reload mid-sync`, !r.lost.length && r.acks.every((a) => a > 0), r.lost.join('; ') || `synced writes before each reload ${r.acks.join(' ')}, none lost`);
      ok(`${name}: the disk has no error after the reloads`, !r.errs.length, r.errs.join('; ') || '0 errors, writable');
    } else if (WK) console.log(`INFO ${name}: ${info}`);
    else ok(`${name}: the fault is seen (over 300 MiB kept per reload)`, r.grow > 300 && r.docs.at(-1) > 1, `${info}, live documents ${r.docs.join(' ')}, synced ${r.acks.join(' ')}, lost ${r.lost.length}`);
  } catch (e) { ok(name, false, 'ERROR ' + String(e && e.message || e).slice(0, 300)); }
}
srv.close();
const pass = checks.length > 0 && checks.every((c) => c.pass);
console.log('\n=== SUMMARY ===');
console.log(`${TAG} MEM-RELOAD: ${pass ? 'OK' : 'FAIL'}, ${N} reloads per case`);
for (const r of rows) console.log(`${r.name}: browser ${r.mem.join(' / ')} MiB, ${r.grow} MiB more per reload${WK ? '' : `, live documents ${r.docs.join(' ')}`}, synced writes per reload ${r.acks.join(' ')}, lost ${r.lost.length}`);
for (const c of checks) console.log(`${c.pass ? 'OK  ' : 'FAIL'} ${c.name}: ${c.info}`);
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
process.stdout.write('', () => process.exit(pass ? 0 : 1));
