// item WASM-MANY: hundreds of short WebAssembly programs in a row all start.
// Chromium gives one page about 124 WebAssembly memories. The memory of an ended program stays with its Worker until that Worker
// cleans up, and no other Worker can clean it: with 124 of them in a Worker that waits for work, the next program in another
// Worker failed with "Out of memory: Cannot allocate Wasm memory for new instance", with most of Linux's memory free.
// usage: BROWSER=chromium|webkit [ROUNDS=300] node tests/wasm-many.mjs
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const pwm = await import(process.env.PW || 'playwright');
const pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER === 'webkit';
const TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const PORT = +process.env.PORT || 8181;
const ROUNDS = +process.env.ROUNDS || 300;
// two waiting Workers may keep 7 memories each and the running one 8, so room for 20 fails by chance
const ROOM = +process.env.ROOM || 30;
const root = process.cwd();
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
};

function serveFile(req, res) {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
    res.writeHead(404);
    res.end();
    return;
  }
  const size = fs.statSync(p).size;
  const head = {
    'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
    // an isolated page, as the real one: only there a Worker runs one program after another
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp',
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (!m) {
    res.writeHead(200, { ...head, 'content-length': size });
    fs.createReadStream(p).pipe(res);
    return;
  }
  const a = m[1] ? +m[1] : size - +m[2];
  const b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  res.writeHead(206, { ...head, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
  fs.createReadStream(p, { start: a, end: b }).pipe(res);
}
const server = http.createServer(serveFile).listen(PORT);

const lines = [];
let bad = 0;
function check(ok, what) {
  if (!ok) bad++;
  lines.push(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
  console.log(lines.at(-1));
}

// SH: Linux's /bin/sh here is the WebAssembly dash. Each round prints one line, "x", when all its programs worked.
const SH = '/usr/lib/inksoc/shx';
const PIPE = ` | ${SH} -c "read a; echo \\$a"`;
const CASES = {
  'one after another': `${SH} -c "echo x"`,
  'one, then a pause': `${SH} -c "echo x"; sleep 0.05`,
  'three at once, then a pause': `echo x${PIPE.repeat(3)}; sleep 0.05`,
  'five at once, then a pause': `echo x${PIPE.repeat(5)}; sleep 0.05`,
};

// In the page: count how many more memories fit (a Worker takes them all and ends), then keep all but `left` of them.
// So the limit is reached every few programs and not once in a hundred, and a failure does not depend on luck.
async function leaveRoom(left) {
  const MAX = 300;
  const code = `const kept = []; try { while (kept.length < ${MAX}) kept.push(new WebAssembly.Memory({ initial: 1 })); } catch {} postMessage(kept.length)`;
  const counter = new Worker(URL.createObjectURL(new Blob([code])));
  const room = await new Promise((r) => {
    counter.onmessage = (e) => r(e.data);
  });
  counter.terminate();
  await new Promise((r) => setTimeout(r, 1000));
  self.keptMemories = [];
  while (room < MAX && self.keptMemories.length < room - left)
    self.keptMemories.push(new WebAssembly.Memory({ initial: 1 }));
  return room;
}

const browser = await (WK ? pw.webkit : pw.chromium).launch();
try {
  const p = await browser.newPage();
  const seen = [];
  p.on('console', (m) => seen.push(m.text()));
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0&swap=0&data=0`);
  await p.waitForFunction(() => !!w && bootTail === null && window.__uk?.vm && window.__uk.wasi !== 'starting', null, {
    timeout: 240000,
  });
  const guest = (cmd) =>
    p.evaluate(async (c) => {
      const r = await window.__uk.vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: 280000 });
      return `${r.stdout}${r.stderr || ''}`;
    }, cmd);
  const there = await guest(
    `i=0; while [ $i -lt 120 ]; do [ -x ${SH} ] && ${SH} -c "echo yes" && break; sleep 0.5; i=$((i+1)); done 2>&1`,
  );
  if (there.trim() !== 'yes') throw new Error(`the WebAssembly shell did not come: ${there}`);
  const room = await p.evaluate(leaveRoom, ROOM);
  console.log(`room for ${room} more memories in this browser${room > ROOM ? `, the page keeps all but ${ROOM}` : ''}`);
  for (const [name, cmd] of Object.entries(CASES)) {
    const t0 = Date.now();
    const out = await guest(`i=0; while [ $i -lt ${ROUNDS} ]; do ${cmd}; i=$((i+1)); done 2>&1`);
    const good = out.split('\n').filter((l) => l === 'x').length;
    const why = out.split('\n').find((l) => l && l !== 'x') || '';
    check(
      good === ROUNDS,
      `${name}: ${good} of ${ROUNDS} rounds, ${((Date.now() - t0) / ROUNDS).toFixed(1)} ms each ${why.slice(0, 160)}`,
    );
  }
  console.log(await p.evaluate(() => JSON.stringify(window.__uk.inkwasi || {})));
} catch (e) {
  check(false, `stopped: ${String(e?.message || e).slice(0, 300)}`);
}
await browser.close();
server.close();
const summary = ['=== SUMMARY ===', `${TAG} WASM-MANY`, ...lines, `RESULT ${bad ? 'FAIL' : 'OK'}`].join('\n');
console.log(`\n${summary}`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${summary}\n\`\`\`\n`);
process.exit(bad ? 1 : 0);
