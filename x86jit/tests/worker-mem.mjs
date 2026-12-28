// X86-WEBKIT-MEM: browser memory per x86run-like Worker, by what the Worker holds (scenarios in worker-mem-w.mjs).
// Starts K Workers one at a time in one page (cross-origin isolated, as InkShell's page) and reads the RSS and PSS of
// every process of the browser (Linux /proc; one line per process kind), before and after each Worker.
// usage: [BROWSER=webkit] [K=6] [N=200] [MB=20] [PW=playwright] node x86jit/tests/worker-mem.mjs scenario[,scenario...]
//   scenario: empty import mach touch interp jit regions bare bareshared modules modown (see worker-mem-w.mjs)
// Lower MB per Worker = better. Ends with === SUMMARY === (OK when every Worker started).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import fs from 'node:fs';
import { join, normalize, extname } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PW || 'playwright');
const browserName = process.env.BROWSER || 'chromium';
const K = +(process.env.K || 6),
  N = +(process.env.N || 200),
  MB = +(process.env.MB || 20),
  OPTS = JSON.parse(process.env.OPTS || '{}'),
  PROG = process.env.PROG || 'sum_reg.10000000',
  ARGS = (process.env.ARGS || '').split(' ').filter(Boolean);
const scen = (process.argv[2] || 'empty,import,mach,touch,interp,jit').split(',');
const root = new URL('..', import.meta.url).pathname; // x86jit/
const PAGE = `<!doctype html><meta charset="utf-8"><title>worker-mem</title><script>
const ws = [];
window.spawn = (msg) => new Promise((ok) => {
  const w = new Worker('worker-mem-w.mjs', { type: 'module' });
  ws.push(w);
  w.onmessage = (e) => ok(e.data);
  w.onerror = (e) => ok({ ok: false, err: 'worker error ' + (e.message || '') });
  // opts.pagemem: the page makes a shared wasm memory of that many pages and sends it (msg.pmem)
  const pm = msg.opts && msg.opts.pagemem;
  w.postMessage(pm ? { ...msg, pmem: new WebAssembly.Memory({ initial: pm, maximum: pm, shared: true }) } : msg);
});
window.isolated = () => self.crossOriginIsolated;
</script>`;
const types = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript' };
const srv = createServer(async (req, res) => {
  const h = {
    'cache-control': 'no-store',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp',
  };
  const url = req.url.split('?')[0];
  if (url === '/tests/worker-mem.html') return res.writeHead(200, { ...h, 'content-type': 'text/html' }).end(PAGE);
  const path = normalize(join(root, decodeURIComponent(url)));
  if (!path.startsWith(root)) return res.writeHead(403).end();
  try {
    const data = await readFile(path);
    res.writeHead(200, { ...h, 'content-type': types[extname(path)] || 'application/octet-stream' }).end(data);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
const port = srv.address().port;

// every descendant of this process (the browser and its helpers), as { kind, rss, pss } in MB
function kindOf(cmd) {
  if (/WebKitWebProcess|WPEWebProcess|WebContent/.test(cmd)) return 'web';
  if (/WebKitNetworkProcess|WPENetworkProcess/.test(cmd)) return 'network';
  if (/GPUProcess|WPEGPUProcess/.test(cmd)) return 'gpu';
  if (/--type=renderer/.test(cmd)) return 'web';
  if (/--type=gpu-process/.test(cmd)) return 'gpu';
  if (/--type=utility.*[Nn]etwork/.test(cmd)) return 'network';
  if (/--type=/.test(cmd)) return 'other';
  return 'browser';
}
function tree() {
  const kids = new Map();
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const st = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
      const pp = +st.slice(st.lastIndexOf(')') + 2).split(' ')[1];
      if (!kids.has(pp)) kids.set(pp, []);
      kids.get(pp).push(+d);
    } catch {}
  }
  const out = {};
  const walk = (p) => {
    for (const c of kids.get(p) || []) {
      try {
        const cmd = fs.readFileSync(`/proc/${c}/cmdline`, 'utf8').replace(/\0/g, ' ');
        const roll = fs.readFileSync(`/proc/${c}/smaps_rollup`, 'utf8');
        const g = (k) => +((roll.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm')) || [0, 0])[1] / 1024);
        const k = kindOf(cmd);
        out[k] = out[k] || { rss: 0, pss: 0 };
        out[k].rss += g('Rss');
        out[k].pss += g('Pss');
      } catch {}
      walk(c);
    }
  };
  walk(process.pid);
  let rss = 0,
    pss = 0;
  for (const v of Object.values(out)) {
    rss += v.rss;
    pss += v.pss;
  }
  out.all = { rss, pss };
  return out;
}
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const fmt = (o) =>
  Object.entries(o)
    .map(([k, v]) => `${k} ${Math.round(v.rss)}/${Math.round(v.pss)}`)
    .join(', ');

let ok = true;
const rows = [];
const b = await pw[browserName].launch();
const ver = b.version();
for (const s of scen) {
  const ctx = await b.newContext();
  const p = await ctx.newPage();
  p.on('console', (m) => console.log('[page]', m.text()));
  await p.goto(`http://127.0.0.1:${port}/tests/worker-mem.html`);
  await sleep(1500);
  const iso = await p.evaluate('isolated()');
  const t0 = tree();
  console.log(`--- ${s} (${browserName} ${ver}, isolated ${iso}) before: ${fmt(t0)}`);
  let last = t0,
    started = 0,
    info = null;
  for (let i = 0; i < K; i++) {
    const r = await p.evaluate((m) => window.spawn(m), { s, n: N, mb: MB, opts: OPTS, prog: PROG, args: ARGS });
    if (!r.ok) {
      console.log(`worker ${i + 1}: FAIL ${r.err}`);
      ok = false;
      break;
    }
    started++;
    info = r.info;
    await sleep(1500);
    last = tree();
    console.log(`worker ${i + 1}: ${JSON.stringify(r.info)} -> ${fmt(last)}`);
  }
  const per = (k, f) => (started ? ((last[k]?.[f] || 0) - (t0[k]?.[f] || 0)) / started : 0);
  rows.push({
    s,
    started,
    info,
    all: per('all', 'rss'),
    allP: per('all', 'pss'),
    web: per('web', 'rss'),
    gpu: per('gpu', 'rss'),
    net: per('network', 'rss'),
  });
  await ctx.close();
  await sleep(1000);
}
await b.close();
srv.close();
console.log(`\n[container-${browserName === 'webkit' ? 'WebKit' : 'Chromium'} ${ver}] K=${K} N=${N} MB=${MB}`);
console.log('| scenario | Workers | MB RSS per Worker (all) | PSS (all) | web | gpu | network | info |');
console.log('|---|---|---|---|---|---|---|---|');
for (const r of rows)
  console.log(
    `| ${r.s} | ${r.started}/${K} | ${r.all.toFixed(1)} | ${r.allP.toFixed(1)} | ${r.web.toFixed(1)} | ${r.gpu.toFixed(1)} | ${r.net.toFixed(1)} | ${JSON.stringify(r.info)} |`,
  );
console.log('=== SUMMARY ===');
console.log(`${ok ? 'OK' : 'FAIL'} ${rows.map((r) => `${r.s}=${r.all.toFixed(0)}MB`).join(' ')}`);
process.exit(ok ? 0 : 1);
