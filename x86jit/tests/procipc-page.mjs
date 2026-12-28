// X86-WINE-PAGE: which Linux process/IPC features (the ones Wine's wineserver model uses) work in the InkShell page,
// two ways: under qemu-x86_64 (the guest's default x86 path: every call goes to the real kernel, the unkernel) and
// under x86run (x86jit + remote.mjs bridge). The program is x86jit/tests/bin/procipc-x86 (source procipc-x86.c), one
// test per run, each with `timeout`, so a hang in one costs only that line. Then (MEM4G=1, default) a probe of how many
// Workers can each hold a 4 GB wasm32 memory next to the booted guest, and the browser's RSS for them.
// Optional: A64_BIN = the same source built for aarch64 (static musl), run natively in the guest (no qemu in between);
// QEMU_BIN = Alpine's static aarch64 qemu-x86_64 (package qemu-x86_64), put in the guest when it has none and no
// network (the guest's /etc/kw-qemu installs it with apk otherwise).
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
const put = async (name, file) => {
  const bytes = fs.readFileSync(file);
  await p.evaluate(
    ([name, b64]) => {
      // biome-ignore lint/correctness/noUndeclaredVariables: w is the page's unkernel worker
      w.postMessage({ type: 'put', name, file: new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'x') });
    },
    [name, bytes.toString('base64')],
  );
  await sh(`while [ "$(wc -c < ${name} 2>/dev/null)" != ${bytes.length} ]; do sleep 1; done; chmod +x ${name}`, 60000);
};
await put('/tmp/procipc-x86', BIN);
if (process.env.A64_BIN) await put('/tmp/procipc-a64', process.env.A64_BIN);
if (process.env.QEMU_BIN) {
  await put('/tmp/qemu-x86_64', process.env.QEMU_BIN);
  await sh(
    '[ -x /usr/bin/qemu-x86_64 ] || cp /tmp/qemu-x86_64 /usr/bin/; mkdir -p /usr/gnemul/qemu-x86_64; : > /usr/gnemul/qemu-x86_64/.kw-ready',
    60000,
  );
}
console.log(
  (await sh('echo QEMU=$(command -v qemu-x86_64) $(qemu-x86_64 --version 2>&1 | head -1)', 60000))?.match(
    /QEMU=.*/,
  )?.[0],
);
const names = execFileSync(BIN, ['list'], { encoding: 'utf8' }).trim().split('\n'); // the runner is x86-64 Linux
const ways = [
  ['native', null],
  ...(process.env.A64_BIN ? [['aarch64', (t) => `cd /tmp && timeout 60 /tmp/procipc-a64 ${t}`]] : []),
  ['qemu', (t) => `cd /tmp && timeout 60 /tmp/procipc-x86 ${t}`],
  ['x86run', (t) => `cd /tmp && timeout 60 x86run /tmp/procipc-x86 ${t}`],
].filter(([w]) => !process.env.ONLY || w === 'native' || w === process.env.ONLY);
const res = {}; // res[test][way] = { ok, detail, ms }
for (const t of names) {
  res[t] = {};
  for (const [way, cmd] of ways) {
    let out, ms;
    const t0 = Date.now();
    if (!cmd) {
      try {
        out = execFileSync('timeout', ['20', path.resolve(BIN), t], { encoding: 'utf8', cwd: '/tmp' });
      } catch (e) {
        out = String(e.stdout || '');
      }
      ms = Date.now() - t0;
    } else {
      out = await sh(`${cmd(t)} 2>&1 | grep -E '^T |rror|signal|not '; echo RC=$?`, 90000);
      ms = Date.now() - t0;
    }
    const m = out && out.match(new RegExp(`T ${t} (OK|FAIL) ?(.*)`));
    res[t][way] = {
      ok: !!(m && m[1] === 'OK'),
      detail: m ? m[2].trim() : out ? 'no line: ' + out.replace(/\s+/g, ' ').slice(-120) : 'hang',
      ms,
    };
    console.log(`${way.padEnd(6)} ${t.padEnd(22)} ${m ? m[1] : 'NONE'} ${ms} ms  ${res[t][way].detail}`);
  }
}
console.log('\n| test | ' + ways.map(([w]) => w).join(' | ') + ' |\n|---|' + ways.map(() => '---|').join(''));
for (const t of names)
  console.log(
    `| ${t} | ` +
      ways
        .map(([w]) => {
          const r = res[t][w];
          return `${r.ok ? 'OK' : 'FAIL'} (${r.ms} ms) ${r.ok ? '' : r.detail}`;
        })
        .join(' | ') +
      ' |',
  );
// cost of one system call on each path: getppid (x86jit answers it alone) and fcntl (the kernel answers it)
console.log(
  '\nns per call, mean of N calls (lower = better)\n| path | N | getppid | fcntl(F_GETFD) |\n|---|---|---|---|',
);
for (const [way, cmd] of ways) {
  const n = way === 'native' ? 200000 : 2000;
  let o;
  if (!cmd) o = execFileSync(path.resolve(BIN), ['callcost', String(n)], { encoding: 'utf8' });
  else o = await sh(cmd('callcost ' + n), 120000);
  const m = o?.match(/CALLCOST n=\d+ getppid (\d+) ns fcntl (\d+) ns/);
  console.log(`| ${way} | ${n} | ${m ? m[1] : '?'} | ${m ? m[2] : '?'} |`);
}
// 4 GB wasm32 memories in Workers next to the booted guest: how many, and their RSS before/after touching 55 MB each
const mem = [];
if (process.env.MEM4G !== '0') {
  const base = await rss();
  mem.push(['guest booted, no extra Worker', base, '']);
  await p.evaluate(() => {
    const src = [
      "let mem;onmessage=(e)=>{try{if(e.data==='alloc'){mem=new WebAssembly.Memory({initial:65536,maximum:65536});",
      "postMessage('ok '+mem.buffer.byteLength)}else{const u=new Uint8Array(mem.buffer);",
      "for(let i=0;i<55*1048576;i+=4096)u[0x10000+i]=1;postMessage('touched')}}catch(x){postMessage('err '+x.message)}}",
    ].join('');
    window.__m4 = { url: URL.createObjectURL(new Blob([src], { type: 'text/javascript' })), ws: [] };
  });
  const step = (i, msg) =>
    p.evaluate(
      ([i, msg]) =>
        new Promise((ok) => {
          const s = window.__m4;
          if (!s.ws[i]) s.ws[i] = new Worker(s.url);
          s.ws[i].onmessage = (e) => ok(String(e.data));
          s.ws[i].onerror = (e) => ok('worker error ' + (e.message || ''));
          s.ws[i].postMessage(msg);
          setTimeout(() => ok('timeout'), 30000);
        }),
      [i, msg],
    );
  let n = 0;
  for (; n < 10; n++) {
    const r = await step(n, 'alloc');
    if (!r.startsWith('ok')) {
      mem.push([`Worker ${n + 1}: 4 GB memory`, await rss(), r]);
      break;
    }
    if (n === 0 || n === 3 || n === 7 || n === 9) mem.push([`${n + 1} Workers x 4 GB, untouched`, await rss(), r]);
  }
  for (let i = 0; i < n; i++) await step(i, 'touch');
  mem.push([`${n} Workers x 4 GB, 55 MB touched in each`, await rss(), '']);
  const g = await sh('echo GUEST=$(echo alive)', 30000);
  mem.push(['guest shell still answers', null, g && /GUEST=alive/.test(g) ? 'yes' : 'NO']);
  await p.evaluate(() => window.__m4.ws.forEach((x) => x.terminate()));
  // live processes as the page runs them today: N x86-64 processes that each touched 55 MB (Wine's accessible memory
  // per Windows process, natively), under x86run (one Worker each, today's 256 MB window) and under qemu-x86_64
  for (const [way, run] of [
    ['x86run', 'x86run /tmp/procipc-x86'],
    ['qemu', '/tmp/procipc-x86'],
  ]) {
    const N = 8;
    await sleep(5000);
    mem.push([`baseline before the ${way} processes`, await rss(), '']);
    await sh(
      `rm -f /tmp/h*.txt; for i in $(seq ${N}); do ${run} hold 55 90 > /tmp/h$i.txt 2>&1 & done; echo started`,
      60000,
    );
    let ready = 0;
    const t0 = Date.now();
    for (; Date.now() - t0 < 80000; await sleep(1000)) {
      const o = await sh('echo READY=$(cat /tmp/h*.txt 2>/dev/null | grep -c "HOLD ready")', 30000);
      ready = +(o?.match(/READY=(\d+)/)?.[1] || 0);
      if (ready >= N) break;
    }
    const fr = await sh('free -m | sed -n 2p', 30000);
    mem.push([
      `${way}: ${ready}/${N} live processes x 55 MB touched (ready after ${Math.round((Date.now() - t0) / 1000)} s)`,
      await rss(),
      'guest `free -m`: ' + (fr?.match(/Mem:.*/)?.[0] || '?').replace(/\s+/g, ' '),
    ]);
    await sh('pkill -f "procipc-x86 hold"; sleep 2; wait; echo done', 60000);
  }
  console.log('\nbrowser RSS (MB, lower = better)\n| state | MB | note |\n|---|---|---|');
  for (const [s, mb, note] of mem) console.log(`| ${s} | ${mb ?? ''} | ${note} |`);
}
const nOk = (w) => names.filter((t) => res[t][w]?.ok).length;
console.log('\n=== SUMMARY ===');
for (const [w] of ways) console.log(`${w}: ${nOk(w)}/${names.length} OK`);
const native = nOk('native') === names.length;
console.log(`browser: ${engine.name()} ${b.version()}`);
console.log(
  `RESULT ${native ? 'OK' : 'FAIL'} (OK = the native reference passed every test; the page columns are findings, not gates)`,
);
await b.close();
srv.close();
process.exit(native ? 0 : 1);
