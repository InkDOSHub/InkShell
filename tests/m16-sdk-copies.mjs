// Item M16 (measure only): bytes of uncollected garbage per byte pushed into the guest through each unkernel SDK host channel,
// in the real page (?engine=unkernel, ?mem=384), PSS of the web content process split by mapping (smaps): "big" = the guest RAM
// (wasm Memory reservation), "anon" = everything else anonymous (JS heap, ArrayBuffer backing stores, malloc).
// Channels: 9p read of a 64 MB file on a read-only /mnt (vsock), Wisp TCP download of 31 MB to /dev/null (virtual NIC);
// control: the same byte churn made by plain JS in the page (Uint8Array alloc + fill + drop) at the packet sizes the SDK uses
// (1514 B TCP frame, 16 KB / 64 KB vsock packet, 128 KB 9p reply), with the kernel idle.
// Variant "nocopy" (test only, never served by the site): the test server patches vendor/unkernel/_chunks/core.mjs so the vsock host
// path keeps 1 of its 3 JS copies (no data.slice() in Connection#write, no 44+n packet: header and payload written to guest RAM
// directly in wasm_driver_vsock_recv). Every number [CI-WebKit] (or [CI-Chromium]). usage: BROWSER=webkit node tests/m16-sdk-copies.mjs
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const BLOB = 'm16-blob.bin', BLOB_MB = 64;
if (!fs.existsSync(path.join(root, BLOB))) fs.writeFileSync(path.join(root, BLOB), crypto.randomBytes(BLOB_MB << 20));
let PATCH = false;
const P = [ // [from, to]: each must occur exactly once in core.mjs
  ['data: data.slice(),', 'data,'],
  ['this.#host.sendPacket(encodeVsockPacket(this.header(op, flags), payload));',
   'if (payload && payload.length) { const hd = encodeVsockPacket(this.header(op, flags)); new DataView(hd.buffer).setUint32(24, payload.length, true); this.#host.sendPacket({ hdr: hd, pay: payload, length: 44 + payload.length }); } else this.#host.sendPacket(encodeVsockPacket(this.header(op, flags), payload));'],
  ['new Uint8Array(this.#memory().buffer).set(pkt.subarray(0, max >>> 0), Number(buf));',
   'const u8m = new Uint8Array(this.#memory().buffer); if (pkt.pay) { u8m.set(pkt.hdr, Number(buf)); u8m.set(pkt.pay.subarray(0, Math.max(0, (max >>> 0) - 44)), Number(buf) + 44); } else u8m.set(pkt.subarray(0, max >>> 0), Number(buf));'],
];
let patched = 0;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  if (PATCH && u.pathname === '/vendor/unkernel/_chunks/core.mjs') {
    let s = fs.readFileSync(p, 'utf8');
    for (const [a, b] of P) { if (s.split(a).length !== 2) throw new Error('patch text not found once: ' + a.slice(0, 40)); s = s.replace(a, () => b); }
    patched++;
    res.writeHead(200, { ...h, 'content-length': Buffer.byteLength(s) }); res.end(s); return;
  }
  const size = fs.statSync(p).size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8128);
const BASE = 'http://localhost:8128/index.html';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const MB = (b) => Math.round(b / 1048576);

// ---- browser processes: PSS / RSS by class ----
function classOf(args) {
  if (/^(bwrap|xdg-dbus-proxy|Xvfb|xvfb)/.test(args)) return null;
  if (WK) { if (/WebProcess/.test(args)) return 'web'; if (/NetworkProcess/.test(args)) return 'net'; if (/GPUProcess/.test(args)) return 'gpu'; return 'ui'; } // WPE/GTK WebKit: WPEWebProcess, WPENetworkProcess, ...
  const t = /--type=([\w-]+)/.exec(args);
  if (!t) return 'ui';
  if (t[1] === 'renderer') return 'web';
  if (t[1] === 'gpu-process') return 'gpu';
  if (t[1] === 'utility' && /network/i.test(args)) return 'net';
  return 'other';
}
function procs() {
  const o = { ui: 0, web: 0, net: 0, gpu: 0, other: 0, total: 0, rss: 0, n: 0 }, list = [];
  try {
    for (const l of execSync('ps -eo pid=,rss=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      if (!m || !/chrom|headless_shell|WebKit|MiniBrowser|pw_run/i.test(m[3]) || /\bnode\b/.test(m[3])) continue;
      const c = classOf(m[3]);
      if (!c) continue;
      let kb = 0;
      try { kb = +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + m[1] + '/smaps_rollup', 'utf8')) || [0, 0])[1]; } catch (e) { continue; }
      o[c] += kb / 1024; o.total += kb / 1024; o.rss += +m[2] / 1024; o.n++; list.push(c + ' ' + Math.round(kb / 1024) + ' ' + m[3].replace(/\s+--.*/, '').split('/').slice(-2).join('/').slice(0, 70));
    }
  } catch (e) {}
  for (const k of Object.keys(o)) o[k] = Math.round(o[k]);
  if (process.env.PSLIST) say('  processes: ' + list.join(' | '));
  o.maps = webMaps();
  return o;
}
// round 2: inside the biggest web content process, PSS by mapping kind (/proc/PID/smaps): the big anonymous reservations (a wasm
// Memory: the guest's RAM, a program's Memory), anonymous executable (compiled wasm/JS code), other anonymous (JS heap, malloc), files
function webMaps() {
  try {
    let best = 0, pid = 0;
    for (const l of execSync('ps -eo pid=,rss=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      if (m && !/\bnode\b/.test(m[3]) && /chrom|headless_shell|WebKit|MiniBrowser|pw_run/i.test(m[3]) && classOf(m[3]) === 'web' && +m[2] > best) { best = +m[2]; pid = +m[1]; }
    }
    if (!pid) return null;
    const o = { big: [], code: 0, anon: 0, file: 0 };
    let cur = null;
    const flush = () => { if (!cur) return; const mb = cur.pss / 1024; if (cur.anon && cur.size >= 256 * 1048576) o.big.push(`${(cur.size / 1073741824).toFixed(1)}G:${Math.round(mb)}`); else if (cur.anon && /x/.test(cur.perm)) o.code += mb; else if (cur.anon) o.anon += mb; else o.file += mb; };
    for (const ln of fs.readFileSync('/proc/' + pid + '/smaps', 'utf8').split('\n')) {
      const h = /^([0-9a-f]+)-([0-9a-f]+)\s+(\S+)\s+\S+\s+\S+\s+(\d+)\s*(.*)$/.exec(ln);
      if (h) { flush(); cur = { size: Number(BigInt('0x' + h[2]) - BigInt('0x' + h[1])), perm: h[3], anon: h[4] === '0' && !/^\//.test(h[5]), pss: 0 }; continue; }
      const p = /^Pss:\s+(\d+)/.exec(ln); if (p && cur) cur.pss = +p[1];
    }
    flush();
    o.big = o.big.filter((x) => !/:0$/.test(x)); o.code = Math.round(o.code); o.anon = Math.round(o.anon); o.file = Math.round(o.file);
    return o;
  } catch (e) { return { err: String(e && e.message || e) }; }
}


// ---- in-page counters (test only, read from window.__uk.vm, the unkernel SDK objects) ----
async function counters(p) {
  const one = p.evaluate(async () => {
    const o = {};
    try {
      const vm = window.__uk && window.__uk.vm, k = vm && vm.kernel;
      if (!k) return { none: 1 };
      try { o.guestMem = k.memory && k.memory.buffer ? Math.round(k.memory.buffer.byteLength / 1048576) : -1; } catch (e) {}
      const j = k.jit && k.jit.stats;
      if (j) o.jit = { on: j.enabled, compiled: j.compiled, live: j.live, maxLive: j.maxLive, freed: j.freed, retained: j.retained, maxRetained: j.maxRetained, bytes: j.bytes, ms: Math.round(j.compileMs) };
      const b = k.block;
      if (b) {
        o.blk = b.stats ? { r: b.stats.reads, w: b.stats.writes, f: b.stats.flushes } : null; o.disks = [];
        for (const d of b.disks || []) {
          const x = { t: d && d.constructor ? d.constructor.name : '?' };
          const c = d.mem ? d : d.inner && d.inner.mem ? d.inner : null;
          if (c) { let n = 0; for (const v of c.mem.values()) n += v.length; x.memMB = +(n / 1048576).toFixed(1); x.mem = c.mem.size; x.dirty = c.dirty.size; x.ahead = c.ahead.size; x.stored = c.stored.size; x.saves = c.stats && c.stats.saves; }
          const h = (d.inner && (d.inner.base || d.inner.inner)) || d.base;
          if (h && h.chunks) x.httpMB = +((h.chunks.size * (h.chunkSize || 0)) / 1048576).toFixed(1);
          o.disks.push(x);
        }
      }
      const ik = window.__uk.inkwasi; if (ik) o.inkwasi = { ...ik };
      o.gcNudges = window.__uk.gcNudges;
      if (window.__uk.mirror) o.mirror = { ...window.__uk.mirror };
    } catch (e) { o.err = String(e && e.message || e); }
    try { o.heap = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null; } catch (e) {}
    try { const s = await navigator.storage.estimate(); o.idbMB = Math.round(s.usage / 1048576); } catch (e) {}
    return o;
  }).catch((e) => ({ err: String(e) }));
  return Promise.race([one, new Promise((r) => setTimeout(() => r(null), 3000))]);
}

async function page(browser, url) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-2000)); return null; } await p.waitForTimeout(250); } };
  const send = (t) => p.evaluate((t) => send(t), t);
  const t0 = Date.now();
  await p.goto(url);
  await p.evaluate(() => { if (!w) $('start').click(); });
  return { ctx, p, text, until, send, t0 };
}
let seq = 0;
async function sh(t, cmd, ms = 600000) { // one shell line; its output between markers, exit code, ms
  const id = 'q' + (++seq);
  await t.p.evaluate(() => term.clear());
  const t0 = Date.now();
  await t.send(`echo ${id}-a; ${cmd}; echo ${id}-rc=$?\r`);
  const s = await t.until(new RegExp(id + '-rc=\\d+\\s*\\n'), ms);
  const took = Date.now() - t0;
  if (!s) return { out: null, ms: took };
  const a = s.lastIndexOf(id + '-a\n'), b = s.lastIndexOf(id + '-rc=');
  return { out: s.slice(a >= 0 ? a + id.length + 3 : 0, b), rc: +(/-rc=(\d+)/.exec(s.slice(b)) || [0, -1])[1], ms: took };
}

async function boot(browser, q) {
  const t = await page(browser, BASE + '?engine=unkernel' + (/mem=/.test(q) ? '' : '&mem=384') + q);
  if (!(await t.until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000))) throw new Error('no prompt');
  const ready = await t.p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
  if (!ready || (await t.p.evaluate(() => window.__uk.wasi)) !== 'ready') throw new Error('WebAssembly catalog not ready');
  await t.p.waitForTimeout(4000);
  return t;
}


const PYURL = 'https://github.com/InkDOSHub/InkShell/releases/download/wasm-tools-37/python3.wasm';
// plain JS churn in the page (kernel idle): `total` bytes in Uint8Array(size), each filled then dropped (a ring of 64 keeps the last ones,
// like a packet queue), yielding to the event loop every 256 arrays
const churn = (size, total) => async (t) => t.p.evaluate(async ([size, total]) => {
  let ring = new Array(64), n = 0, i = 0;
  while (n < total) { for (let k = 0; k < 256 && n < total; k++) { const a = new Uint8Array(size); a.fill(7); ring[i++ & 63] = a; n += size; } await new Promise((r) => setTimeout(r, 0)); }
  ring = null; return n;
}, [size, total]);
const mount = async (t) => {
  await t.p.evaluate(async ([name]) => {
    const f = new File([await (await fetch('/' + name)).blob()], name);
    addMount({ root: '/mnt/m16', dir: null, files: new Map(), list: '', ro: true, src: [{ path: 'm16/' + name, file: f }] });
  }, [BLOB]);
  await t.p.waitForFunction(() => (window.__uk.mounts || []).includes('/mnt/m16'), null, { timeout: 30000 }).catch(() => {});
  await t.p.waitForTimeout(3000);
};
const rest = async (t) => { await t.p.waitForTimeout(15000); };
const CAT = `cat /mnt/m16/${BLOB} | wc -c`;
// [stage, shell line or fn, MB pushed into the guest by this stage (0 = baseline only)]
const stock = [
  ['JS churn 64 MB in 1514 B arrays (TCP frame size)', churn(1514, 64 << 20), 64],
  ['JS churn 64 MB in 65580 B arrays (64 KB vsock packet)', churn(65580, 64 << 20), 64],
  ['JS churn 64 MB in 131072 B arrays (9p reply size)', churn(131072, 64 << 20), 64],
  ['rest 15 s', rest, 0],
  ['mount 64 MB file read-only at /mnt/m16 (page File)', mount, 0],
  ['9p: cat the 64 MB file | wc -c', CAT, BLOB_MB],
  ['rest 15 s', rest, 0],
  ['Wisp TCP: wget 31 MB python3.wasm to /dev/null', `wget -q -O /dev/null ${PYURL}; echo got`, 31],
  ['rest 15 s', rest, 0],
];
const nocopy = [
  ['mount 64 MB file read-only at /mnt/m16 (page File)', mount, 0],
  ['9p: cat the 64 MB file | wc -c', CAT, BLOB_MB],
  ['rest 15 s', rest, 0],
];

async function scenario(name, q, steps, patch) {
  PATCH = patch;
  const R = { name, rows: [] };
  const browser = await (WK ? webkit : chromium).launch();
  R.ver = browser.version();
  try {
    const t = await boot(browser, q);
    const snap = async (stage, ms, mb, out) => {
      await t.p.waitForTimeout(1500);
      const row = { stage, ms, mb, out, ps: procs(), vs: await t.p.evaluate(() => { const v = window.__uk.vm && window.__uk.vm.kernel && window.__uk.vm.kernel.vsock; return v ? { ...v.stats } : null; }).catch(() => null) };
      R.rows.push(row);
      say(`[${TAG}] ${name} | ${stage} (${ms ?? '-'} ms): PSS ${JSON.stringify(row.ps)} vsock ${JSON.stringify(row.vs)} out ${out ?? '-'}`);
    };
    await snap('idle', 0, 0);
    for (const [stage, cmd, mb] of steps) {
      const t0 = Date.now();
      if (typeof cmd === 'function') { await cmd(t); await snap(stage, Date.now() - t0, mb); continue; }
      const r = await sh(t, cmd, 600000);
      if (r.out == null) { say(`${name} ${stage}: timeout`); R.err = stage + ' timeout'; break; }
      await snap(stage, r.ms, mb, r.out.trim().split('\n').slice(-1)[0].slice(0, 60));
    }
    await t.ctx.close();
  } catch (e) { say('ERROR ' + name + ' ' + (e && e.stack || e)); R.err = String(e && e.message || e); }
  await browser.close().catch(() => {});
  return R;
}

const runs = [];
for (const s of (process.env.SCEN || 'stock,nocopy').split(',')) {
  if (s === 'stock') runs.push(await scenario('stock SDK', '', stock, false));
  if (s === 'nocopy') runs.push(await scenario('nocopy vsock host path (test-only patch)', '', nocopy, true));
}

const md = [`### M16 SDK host channel garbage [${TAG} ${runs.find((r) => r.ver)?.ver || '?'}], ?mem=384, PSS MB of the web content process (smaps), one job`, ''];
for (const r of runs) {
  md.push(`#### ${r.name}${r.err ? ' (ERROR ' + r.err + ')' : ''}`, '', '| stage | ms | MB in | PSS total | Δ total | web | big anon (guest RAM) | other anon | Δ other anon | other anon bytes per byte in | output |', '|---|---|---|---|---|---|---|---|---|---|---|');
  let prev = null;
  for (const x of r.rows) {
    const mp = x.ps.maps && !x.ps.maps.err ? x.ps.maps : null, an = mp ? mp.anon : null;
    const d = prev && an != null && prev.an != null ? an - prev.an : null;
    md.push(`| ${x.stage} | ${x.ms ?? '-'} | ${x.mb || '-'} | **${x.ps.total}** | ${prev ? x.ps.total - prev.tot : '-'} | ${x.ps.web} | ${mp ? mp.big.join(' ') || '-' : '-'} | ${an ?? '-'} | ${d ?? '-'} | ${d != null && x.mb ? (d / x.mb).toFixed(2) : '-'} | ${x.out ?? '-'} |`);
    prev = { tot: x.ps.total, an };
  }
  md.push('');
}
md.push(`core.mjs served patched ${patched} time(s). All numbers [${TAG}]; WebKit on Linux is not iPad Safari.`);
const out = md.join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
srv.close();
process.exit(runs.some((r) => r.rows.length > 3) ? 0 : 1);
