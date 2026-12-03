// Item N1 (measure only): where the Wisp download path is slow, in stages, in the real page (?engine=unkernel, ?mem=384).
// A local Wisp relay (node, `ws`) serves N MB of HTTP instantly from memory, so the internet and the public relay drop out;
// the same file is read at each layer: (1) page JS WebSocket alone (relay -> JS, no guest), (2) the guest's wget -> /dev/null
// (adds the SDK Wisp/TCP code, the virtual NIC and the guest TCP/IP stack), (3) wget -> tmpfs, (4) wget -> the data disk
// (+ sync), (5) disk write alone (dd, no network). Then the same two layers through the PUBLIC relay (Range of a real Alpine ISO)
// for the relay/internet share. Instrumentation (test only, core.mjs served patched, never the site): ms spent on the page
// main thread in the WebSocket handler (Wisp parse + TCP stack + frame build), in wasm_driver_net_recv (copy into guest RAM)
// and wasm_driver_net_send (guest ACKs), plus frames, bytes. Heap growth = PSS of the web process (smaps) per MB.
// Numbers [CI-WebKit]. usage: BROWSER=webkit node tests/n1-wisp-stages.mjs
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { WebSocketServer } from 'ws';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const SIZE_MB = +(process.env.SIZE_MB || 32);
const PORT = 8128, RELAY = 8129;
// instrumentation, each text must occur exactly once in core.mjs
const P = [
  ['if (ws === s) return onPacket(m);',
   'if (ws === s) { const N = globalThis.__n1, t = performance.now(); if (!N.t0) N.t0 = t; N.tl = t; N.wsMsgs++; N.wsBytes += m.length; onPacket(m); N.wsMs += performance.now() - t; return; }'],
  ['this.netRx.push(frame);', 'this.netRx.push(frame); { const N = globalThis.__n1; N.rxQ++; if (N.rxQ > N.rxQMax) N.rxQMax = N.rxQ; }'],
  ['const f = k.netRx.shift();', 'const N1 = globalThis.__n1, t1 = performance.now(); const f = k.netRx.shift(); if (f) N1.rxQ--; N1.shiftMs += performance.now() - t1;'],
  ['if (buf) k.u8().set(f.subarray(0, Number(max)), Number(buf));', 'if (buf) { const t2 = performance.now(); k.u8().set(f.subarray(0, Number(max)), Number(buf)); N1.copyMs += performance.now() - t2; N1.rxFrames++; N1.rxBytes += f.length; }'],
  ['k.opts.net?.send(k.u8().slice(p, p + Number(len)));', '{ const N = globalThis.__n1, t = performance.now(); k.opts.net?.send(k.u8().slice(p, p + Number(len))); N.txMs += performance.now() - t; N.txFrames++; }'],
];
const N1INIT = 'globalThis.__n1 = globalThis.__n1 || { t0: 0, tl: 0, wsMsgs: 0, wsBytes: 0, wsMs: 0, rxQ: 0, rxQMax: 0, shiftMs: 0, copyMs: 0, rxFrames: 0, rxBytes: 0, txMs: 0, txFrames: 0 };\n';
let patched = 0;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  if (u.pathname === '/vendor/unkernel/_chunks/core.mjs') {
    let s = fs.readFileSync(p, 'utf8');
    for (const [a, b] of P) { if (s.split(a).length !== 2) throw new Error('patch text not found once: ' + a.slice(0, 40)); s = s.replace(a, () => b); }
    s = N1INIT + s; patched++;
    res.writeHead(200, { ...h, 'content-length': Buffer.byteLength(s) }); res.end(s); return;
  }
  const size = fs.statSync(p).size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);
// local Wisp v1 relay: any CONNECT is answered, after the first DATA (the request), with an HTTP 200 of SIZE_MB, in 16 KB DATA packets
const wss = new WebSocketServer({ port: RELAY });
const wp = (t, id, body) => { const b = Buffer.alloc(5 + body.length); b[0] = t; b.writeUInt32LE(id, 1); Buffer.from(body).copy(b, 5); return b; };
const chunk = Buffer.alloc(16384, 0x61);
wss.on('connection', (ws) => {
  const c = Buffer.alloc(4); c.writeUInt32LE(1024); ws.send(wp(3, 0, c));
  const st = new Map();
  ws.on('message', (d) => {
    const b = Buffer.from(d); if (b.length < 5) return;
    const id = b.readUInt32LE(1);
    if (b[0] === 1) st.set(id, { sent: false });
    else if (b[0] === 2 && st.get(id) && !st.get(id).sent) {
      st.get(id).sent = true;
      const total = SIZE_MB << 20, head = Buffer.from(`HTTP/1.1 200 OK\r\nContent-Length: ${total}\r\nConnection: close\r\n\r\n`);
      let left = total; ws.send(wp(2, id, head));
      const pump = () => {
        while (left > 0 && ws.bufferedAmount < (4 << 20)) { const n = Math.min(left, chunk.length); ws.send(wp(2, id, chunk.subarray(0, n))); left -= n; }
        if (left > 0) setTimeout(pump, 1); else ws.send(wp(4, id, [2]));
      };
      pump();
    } else if (b[0] === 4) st.delete(id);
  });
});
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


// ---- stages ----
const N1 = (p) => p.evaluate(() => (window.__n1 ? JSON.parse(JSON.stringify(window.__n1)) : null)).catch(() => null);
const RAW = ([url, host, port, req]) => new Promise((resolve) => { // page JS only: Wisp CONNECT + one HTTP GET, counts DATA bytes
  const ws = new WebSocket(url); ws.binaryType = 'arraybuffer';
  let t0 = 0, tl = 0, bytes = 0, msgs = 0, up = false;
  const tm = setTimeout(() => { ws.close(); resolve({ err: 'timeout', bytes, msgs }); }, 240000);
  const fin = () => { clearTimeout(tm); try { ws.close(); } catch (e) {} resolve({ bytes, msgs, ms: tl - t0 }); };
  ws.onerror = () => { clearTimeout(tm); resolve({ err: 'ws error', bytes, msgs }); };
  ws.onmessage = (e) => {
    const m = new Uint8Array(e.data, 0, Math.min(5, e.data.byteLength)), t = performance.now();
    if (m[0] === 3 && !up) {
      up = true;
      const h = new TextEncoder().encode(host), c = new Uint8Array(5 + 3 + h.length); c[0] = 1; c[1] = 1; new DataView(c.buffer).setUint16(6, port, true); c.set(h, 8); ws.send(c);
      const r = new TextEncoder().encode(req), d = new Uint8Array(5 + r.length); d[0] = 2; d[1] = 1; d.set(r, 5); ws.send(d);
    } else if (m[0] === 2) { if (!t0) t0 = t; tl = t; bytes += e.data.byteLength - 5; msgs++; }
    else if (m[0] === 4) fin();
  };
});
const dN = (a, b) => (a && b ? Object.fromEntries(Object.keys(b).map((k) => [k, +(b[k] - (a[k] || 0)).toFixed(1)])) : null);

let isoPath = null; // a real file for the public relay: the Alpine virt ISO (Range of SIZE_MB)
try {
  const idx = await (await fetch('http://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/')).text();
  isoPath = (/href="(alpine-virt-[\d.]+-x86_64\.iso)"/.exec(idx) || [])[1] || null;
} catch (e) { say('public listing failed: ' + e.message); }
const PUB = isoPath ? { host: 'dl-cdn.alpinelinux.org', url: `http://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/${isoPath}` } : null;
const PUBLIC_WISP = 'wss://wisp.mercurywork.shop/v86/';
const LOCAL = `http://n1.test/big`;
const rawReq = (host, p, range) => `GET ${p} HTTP/1.1\r\nHost: ${host}\r\n${range ? `Range: bytes=0-${(SIZE_MB << 20) - 1}\r\n` : ''}Connection: close\r\n\r\n`;

async function scenario(name, q) {
  const R = { name, rows: [] };
  const browser = await (WK ? webkit : chromium).launch();
  R.ver = browser.version();
  try {
    const t = await boot(browser, q + `&wisp=${encodeURIComponent('ws://localhost:' + RELAY + '/')}`);
    R.inPage = !!(await N1(t.p));
    say(`[${TAG}] ${name}: instrumentation in the page = ${R.inPage}`);
    const run = async (stage, mbIn, fn) => {
      await t.p.waitForTimeout(1500);
      const a = procs(), n0 = await N1(t.p), t0 = Date.now();
      const out = await fn();
      const ms = Date.now() - t0;
      await t.p.waitForTimeout(1500);
      const b = procs(), n1 = await N1(t.p);
      const d = dN(n0, n1), an = (x) => (x.maps && !x.maps.err ? x.maps.anon : null);
      const row = { stage, mbIn, ms, mbs: mbIn ? +(mbIn / (ms / 1000)).toFixed(2) : null, d, anonD: an(a) != null && an(b) != null ? an(b) - an(a) : null, pss: b.total, out };
      R.rows.push(row);
      say(`[${TAG}] ${name} | ${stage}: ${ms} ms, ${row.mbs ?? '-'} MB/s, anon +${row.anonD} MB, counters ${JSON.stringify(d)} out ${JSON.stringify(out)}`);
      return row;
    };
    // 1+2: page JS alone through the local relay, then through the public relay (kernel idle)
    const rawLocal = await run('1 page JS WebSocket <- local relay (no guest)', SIZE_MB, async () => {
      const r = await t.p.evaluate(RAW, ['ws://localhost:' + RELAY + '/', 'n1.test', 80, rawReq('n1.test', '/big')]);
      if (r.ms) r.mbs = +((r.bytes / 1048576) / (r.ms / 1000)).toFixed(2); return r;
    });
    let rawPub = null;
    if (PUB) rawPub = await run('2 page JS WebSocket <- PUBLIC relay (no guest)', SIZE_MB, async () => {
      const r = await t.p.evaluate(RAW, [PUBLIC_WISP, PUB.host, 80, rawReq(PUB.host, new URL(PUB.url).pathname, true)]);
      if (r.ms) r.mbs = +((r.bytes / 1048576) / (r.ms / 1000)).toFixed(2); return r;
    });
    // 3-6: guest wget (SDK Wisp/TCP + virtual NIC + guest TCP/IP), by destination
    const wg = (dst, url, hdr) => async () => { const r = await sh(t, `wget -q -O ${dst} ${hdr || ''} ${url}; echo wgetrc=$?; ls -l ${dst} 2>&1 | head -1`, 600000); return r.out ? r.out.trim().split('\n').slice(-2).join(' | ').slice(0, 120) : 'timeout'; };
    const df = await sh(t, 'df -h / /tmp /dev/shm /root 2>&1 | head -6; mount | grep -E " / | /root | /tmp " | head -3', 30000);
    say('guest fs: ' + (df.out || '?').replace(/\n/g, ' | '));
    await run('3 guest wget -> /dev/null (local relay)', SIZE_MB, wg('/dev/null', LOCAL));
    await run('3b guest wget -> /dev/null again (warm, local relay)', SIZE_MB, wg('/dev/null', LOCAL));
    await run('4 guest wget -> /tmp file (local relay)', SIZE_MB, async () => { const o = await wg('/tmp/n1.bin', LOCAL)(); await sh(t, 'rm -f /tmp/n1.bin', 30000); return o; });
    await run('5 guest wget -> /root file, no sync (local relay)', SIZE_MB, wg('/root/n1.bin', LOCAL));
    await run('6 guest sync after 5 (flush to the data disk)', SIZE_MB, async () => { const r = await sh(t, 'sync; echo synced', 600000); return r.out ? 'ok' : 'timeout'; });
    await sh(t, 'rm -f /root/n1.bin; sync', 120000);
    await run('7 guest dd 32 MB zero -> /root + sync (disk write alone, no network)', SIZE_MB, async () => { const r = await sh(t, `dd if=/dev/zero of=/root/n1d.bin bs=1M count=${SIZE_MB} 2>&1 | tail -1; sync; echo done`, 600000); await sh(t, 'rm -f /root/n1d.bin; sync', 120000); return r.out ? r.out.trim().split('\n').slice(-2).join(' | ').slice(0, 120) : 'timeout'; });
    R.rawLocal = rawLocal; R.rawPub = rawPub;
    await t.ctx.close();
  } catch (e) { say('ERROR ' + name + ' ' + (e && e.stack || e)); R.err = String(e && e.message || e); }
  await browser.close().catch(() => {});
  return R;
}

// the guest through the public relay: separate boot with ?wisp=public (one stage only)
async function publicGuest() {
  const R = { name: 'guest wget via PUBLIC relay', rows: [] };
  if (!PUB) return R;
  const browser = await (WK ? webkit : chromium).launch();
  try {
    const t = await page(browser, BASE + '?engine=unkernel&mem=384&wisp=' + encodeURIComponent(PUBLIC_WISP));
    if (!(await t.until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000))) throw new Error('no prompt');
    await t.p.waitForTimeout(8000);
    const n0 = await N1(t.p), t0 = Date.now();
    const r = await sh(t, `wget -q -O - ${PUB.url} | head -c ${SIZE_MB << 20} | wc -c; echo piperc=$?`, 600000);
    const ms = Date.now() - t0, d = dN(n0, await N1(t.p));
    R.rows.push({ stage: '8 guest wget -> /dev/null (PUBLIC relay)', mbIn: SIZE_MB, ms, mbs: +(SIZE_MB / (ms / 1000)).toFixed(2), d, out: r.out && r.out.trim().replace(/\s+/g, ' ').slice(-40) });
    say(`[${TAG}] public guest: ${ms} ms, ${R.rows[0].mbs} MB/s, counters ${JSON.stringify(d)} out ${r.out && r.out.trim().slice(-40)}`);
    await t.ctx.close();
  } catch (e) { say('ERROR public guest ' + (e && e.stack || e)); R.err = String(e && e.message || e); }
  await browser.close().catch(() => {});
  return R;
}

const runs = [await scenario('default (as on the iPad: swap disk on)', ''), await scenario('?swap=0 (kernel surely in the page)', '&swap=0')];
runs.push(await publicGuest());

// ---- SUMMARY ----
const f1 = (x) => (x == null ? '-' : x);
const md = [`### N1 Wisp download stages [${TAG} ${runs.find((r) => r.ver)?.ver || '?'}], ${SIZE_MB} MB, 1 rep, ?mem=384`, ''];
for (const r of runs) {
  md.push(`#### ${r.name}${r.err ? ' (ERROR ' + r.err + ')' : ''}${r.inPage === false ? ' (kernel NOT in the page: counters empty)' : ''}`, '',
    '| stage | MB/s | ms | anon heap MB (Δ) | ws msgs | ws handler ms | NIC copy ms | shift ms | ACK send ms | frames in | rxQ max | other (ms - handler - copy - ack) |', '|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const x of r.rows) {
    const d = x.d || {}, other = x.d ? Math.round(x.ms - (d.wsMs || 0) - (d.copyMs || 0) - (d.txMs || 0)) : '-';
    const mbs = x.out && x.out.mbs ? x.out.mbs : x.mbs;
    md.push(`| ${x.stage} | **${f1(mbs)}** | ${x.ms} | ${f1(x.anonD)} | ${f1(d.wsMsgs)} | ${f1(Math.round(d.wsMs))} | ${f1(Math.round(d.copyMs))} | ${f1(Math.round(d.shiftMs))} | ${f1(Math.round(d.txMs))} | ${f1(d.rxFrames)} | ${f1(d.rxQMax)} | ${other} |`.replace(/NaN/g, '-'));
  }
  md.push('');
}
md.push(`core.mjs served patched ${patched} time(s) (instrumentation only). WebKit on Linux is not iPad Safari. Local relay = node on the runner, 16 KB DATA packets from memory.`);
const sum = ['=== SUMMARY ==='];
const pm = (x, k) => (x.d && x.mbIn ? Math.round((x.d[k] || 0) / x.mbIn) : '-'); // ms per MB on the page main thread
const line = (r, x) => `${r.name.slice(0, 3)}|${x.stage.slice(0, 40)}: ${f1(x.out && x.out.mbs ? x.out.mbs : x.mbs)} MB/s, ms/MB ws ${pm(x, 'wsMs')} copy ${pm(x, 'copyMs')} ack ${pm(x, 'txMs')} wall ${x.mbIn ? Math.round(x.ms / x.mbIn) : '-'}, anon +${f1(x.anonD)} MB, ${typeof x.out === 'string' ? x.out.slice(-24) : ''} [${TAG}]`;
runs.forEach((r, i) => r.rows.filter((x, j) => i === 0 || j === 2 || r.name.startsWith('guest')).forEach((x) => sum.push(line(r, x))));
if (!runs.some((r) => r.rows.length)) sum.push('FAIL: no stage ran');
const out = md.join('\n') + '\n\n' + sum.slice(0, 15).join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
srv.close(); wss.close();
process.exit(runs.some((r) => r.rows.length > 3) ? 0 : 1);
