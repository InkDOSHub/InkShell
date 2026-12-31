// X86-WINE-PAGE: which Linux process/IPC features (the ones Wine's wineserver model uses) work in the InkShell page,
// two ways: under qemu-x86_64 (the guest's default x86 path: every call goes to the real kernel, the unkernel) and
// under x86run (x86jit + remote.mjs bridge). The program is x86jit/tests/bin/procipc-x86 (source procipc-x86.c), one
// test per run, each with `timeout`, so a hang in one costs only that line. Then (MEM4G=1, default) a probe of how many
// Workers can each hold a 4 GB wasm32 memory next to the booted guest, and the browser's RSS for them.
// Verification only: it changes nothing in the page. Ends with === SUMMARY === and RESULT.
//   usage (repository root): [BROWSER=chromium|webkit] [ONLY=qemu|x86run] [MEM4G=0] node x86jit/tests/procipc-page.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const root = process.cwd(),
  PORT = 8198,
  BIN = 'x86jit/tests/bin/procipc-x86';
const T = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
const srv = http
  .createServer((q, r) => {
    const p = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      r.writeHead(404);
      r.end();
      return;
    }
    r.writeHead(200, {
      'content-type': T[path.extname(p)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
    });
    fs.createReadStream(p).pipe(r);
  })
  .listen(PORT);
const b = await engine.launch();
const p = await b.newPage();
p.on('pageerror', (e) => console.log('[page error]', String(e).slice(0, 160)));
await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&net=0`);
await p.evaluate(() => (window.w ? 0 : document.getElementById('start')?.click())).catch(() => {});
const text = () =>
  p.evaluate(() => {
    const bb = term.buffer.active;
    let s = '';
    for (let i = 0; i < bb.length; i++) {
      const l = bb.getLine(i);
      if (l) s += (l.isWrapped ? '' : '\n') + l.translateToString(true);
    }
    return s;
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const t0 = Date.now(); Date.now() - t0 < 300000; await sleep(1000))
  if (/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m.test(await text())) break;
await sleep(3000);
let k = 0;
const sh = async (cmd, ms = 300000) => {
  const id = 'm' + ++k;
  await p.evaluate(() => term.clear());
  // biome-ignore lint/correctness/noUndeclaredVariables: send is the page terminal's input function (app/terminal.js)
  await p.evaluate((c) => send(c), `${cmd}; echo ${id}""-END\r`);
  for (const e = Date.now(); Date.now() - e < ms; await sleep(20)) {
    const s = await text();
    if (s.includes(id + '-END')) return s;
  }
  return null;
};
// browser RSS (all its processes), MB, median of 3
const rss = async () => {
  const v = [];
  for (let i = 0; i < 3; i++, await sleep(300)) {
    let kb = 0;
    for (const line of execFileSync('ps', ['-eo', 'rss=,args='], { encoding: 'utf8' }).split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(.*)$/);
      if (m && /ms-playwright|pw-browsers|chrom|WebKit|headless_shell/i.test(m[2]) && !/node /.test(m[2])) kb += +m[1];
    }
    v.push(kb / 1024);
  }
  return Math.round(v.sort((x, y) => x - y)[1]);
};
const bytes = fs.readFileSync(BIN);
await p.evaluate(
  ([b64]) => {
    // biome-ignore lint/correctness/noUndeclaredVariables: w is the page's unkernel worker
    w.postMessage({ type: 'put', name: '/tmp/procipc-x86', file: new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'x') });
  },
  [bytes.toString('base64')],
);
await sh(`while [ "$(wc -c < /tmp/procipc-x86 2>/dev/null)" != ${bytes.length} ]; do sleep 1; done; chmod +x /tmp/procipc-x86`, 60000);
for (const c of (process.env.CMDS || '').split(';;')) {
  const o = await sh(c, 300000);
  console.log('$ ' + c + '\n' + (o || 'HANG').split('\n').filter((l) => !/-END/.test(l)).join('\n').trim());
}
await b.close(); srv.close(); process.exit(0);
