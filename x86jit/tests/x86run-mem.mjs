// X86-WEBKIT-MEM: browser memory per live x86run process in the InkShell page. Boots the page, copies an x86-64 program
// into the guest, then starts K copies of `x86run PROG ARGS &` one at a time (each must print READY before the next)
// and reads the RSS/PSS of every browser process (web, network, gpu, browser) after each. ENVX is put before x86run
// (e.g. ENVX='X86_JIT=0'). Container/local only (Linux /proc). Lower MB per process = better. Ends with === SUMMARY ===.
// usage (repository root): [BROWSER=webkit] [K=6] [MEM=3072] [ENVX=...] [PROG=file] [ARGS='20 600'] [READY='memhold: ready']
//   node x86jit/tests/x86run-mem.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const root = process.cwd(),
  MEM = process.env.MEM || '3072',
  K = +(process.env.K || 6),
  ENVX = process.env.ENVX || '',
  PROG = process.env.PROG || 'x86jit/tests/bin/memhold-x86',
  ARGS = process.env.ARGS || '20 600',
  READY = new RegExp(process.env.READY || 'memhold: ready'),
  SETTLE = +(process.env.SETTLE || 3000);
const T = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
};
const srv = http
  .createServer((q, r) => {
    const p = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return r.writeHead(404).end();
    r.writeHead(200, {
      'content-type': T[path.extname(p)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
      'cross-origin-resource-policy': 'same-origin',
    });
    fs.createReadStream(p).pipe(r);
  })
  .listen(0);
await new Promise((ok) => srv.on('listening', ok));
const PORT = srv.address().port;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// every process below this Node process (Playwright starts the browser as its child), by kind, { rss, pss } in MB
function kindOf(pid, cmd) {
  let comm = '';
  try {
    comm = fs.readFileSync(`/proc/${pid}/comm`, 'utf8');
  } catch {}
  const s = cmd + ' ' + comm;
  if (/WebKitWebProces|WPEWebProcess|WebContent|--type=renderer/.test(s)) return 'web';
  if (/WebKitNetworkPr|WPENetworkProce|--type=utility.*[Nn]etwork/.test(s)) return 'network';
  if (/GPUProcess|WPEGPUProcess|--type=gpu-process/.test(s)) return 'gpu';
  if (/--type=/.test(s)) return 'other';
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
  const out = { all: { rss: 0, pss: 0 } };
  const walk = (pp) => {
    for (const c of kids.get(pp) || []) {
      try {
        const cmd = fs.readFileSync(`/proc/${c}/cmdline`, 'utf8').replace(/\0/g, ' ');
        const roll = fs.readFileSync(`/proc/${c}/smaps_rollup`, 'utf8');
        const g = (k) => +(roll.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm')) || [0, 0])[1] / 1024;
        const k = kindOf(c, cmd);
        out[k] = out[k] || { rss: 0, pss: 0 };
        for (const o of [out[k], out.all]) {
          o.rss += g('Rss');
          o.pss += g('Pss');
        }
      } catch {}
      walk(c);
    }
  };
  walk(process.pid);
  return out;
}
const fmt = (o) =>
  Object.entries(o)
    .map(([k, v]) => `${k} ${Math.round(v.rss)}/${Math.round(v.pss)}`)
    .join(', ');

const b = await engine.launch();
const p = await b.newPage();
let crashed = false;
p.on('crash', () => {
  crashed = true;
  console.log('[page crashed]');
});
p.on('console', (m) => {
  const s = m.text();
  if (/x86|error|memory/i.test(s) && !/^x86 \d+ sys /.test(s)) console.log('[console]', s.slice(0, 200));
});
await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&net=0&mem=${MEM}`);
await p.evaluate(() => (window.w ? 0 : document.getElementById('start')?.click())).catch(() => {});
const textOf = () =>
  p.evaluate(() => {
    const bb = term.buffer.active;
    let s = '';
    for (let i = 0; i < bb.length; i++) {
      const l = bb.getLine(i);
      if (l) s += (l.isWrapped ? '' : '\n') + l.translateToString(true);
    }
    return s;
  });
const text = () =>
  Promise.race([
    textOf(),
    sleep(90000).then(() => {
      crashed = true;
      return '';
    }),
  ]);
const t00 = Date.now();
for (; Date.now() - t00 < 300000; await sleep(1000))
  if (/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m.test(await text())) break;
await sleep(3000);
let k = 0;
const sh = async (cmd, ms = 300000) => {
  const id = 'm' + ++k;
  if (crashed) return null;
  await p.evaluate(() => term.clear());
  // biome-ignore lint/correctness/noUndeclaredVariables: send is the page terminal's input function (app/terminal.js)
  await p.evaluate((c) => send(c), `${cmd}; echo ${id}""-END\r`);
  for (const e = Date.now(); Date.now() - e < ms; await sleep(50)) {
    const s = await text();
    if (crashed) return null;
    if (s.includes(id + '-END')) return s;
  }
  return null;
};
const bytes = fs.readFileSync(PROG);
await p.evaluate(
  ([b64]) => {
    // biome-ignore lint/correctness/noUndeclaredVariables: w is the page's unkernel worker
    w.postMessage({
      type: 'put',
      name: '/tmp/prog-x86',
      file: new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'x'),
    });
  },
  [bytes.toString('base64')],
);
await sh(
  `while [ "$(wc -c < /tmp/prog-x86 2>/dev/null)" != ${bytes.length} ]; do sleep 1; done; chmod +x /tmp/prog-x86`,
  60000,
);
await sleep(SETTLE);
const t0 = tree();
console.log(`before: ${fmt(t0)}`);
let ready = 0,
  fail = '',
  last = t0;
for (let i = 1; i <= K && !crashed; i++) {
  const o = await sh(
    `(${ENVX ? ENVX + ' ' : ''}x86run /tmp/prog-x86 ${ARGS} > /tmp/h${i}.txt 2>&1 &); ` +
      `n=0; while [ $n -lt 120 ] && ! grep -q . /tmp/h${i}.txt 2>/dev/null; do sleep 0.5; n=$((n+1)); done; echo GOT=$(cat /tmp/h${i}.txt)`,
    120000,
  );
  const got = [...(o || '').matchAll(/GOT=(.*)/g)].pop()?.[1] || '';
  if (!READY.test(got)) {
    fail = crashed ? 'the page crashed' : got.trim().slice(0, 160) || 'no answer';
    break;
  }
  ready = i;
  await sleep(SETTLE);
  last = tree();
  console.log(`process ${i}: ${fmt(last)}`);
}
const per = (kk, f) => (ready ? ((last[kk]?.[f] || 0) - (t0[kk]?.[f] || 0)) / ready : 0);
const tag = `container-${engine.name() === 'webkit' ? 'WebKit' : 'Chromium'} ${b.version()}`;
console.log(`\n=== SUMMARY ===\n[${tag}] x86run ${path.basename(PROG)} ${ARGS}${ENVX ? ` (${ENVX})` : ''}`);
console.log(
  `| live processes | RSS all before -> after, MB | MB RSS per process (lower = better) | PSS per process | web | network | gpu | browser |`,
);
console.log(
  `| ${ready}/${K}${fail ? ` (#${ready + 1}: ${fail})` : ''} | ${Math.round(t0.all.rss)} -> ${Math.round(last.all.rss)} | ` +
    [
      per('all', 'rss'),
      per('all', 'pss'),
      per('web', 'rss'),
      per('network', 'rss'),
      per('gpu', 'rss'),
      per('browser', 'rss'),
    ]
      .map((v) => v.toFixed(0))
      .join(' | ') +
    ' |',
);
console.log(ready === K ? 'OK' : 'FAIL');
await b.close().catch(() => {});
srv.close();
process.exit(ready === K ? 0 : 1);
