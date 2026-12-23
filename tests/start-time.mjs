// item TIDY: does the page start slower with this change? Two copies of the site, opened in turns by the same browser.
//   first visit   an empty browser: every file comes over the network
//   second visit  the same browser again: the files are in its cache
// Each with 0 and with 100 ms of waiting per request (a phone on a mobile network). Times: from opening the address to the prompt.
// The server speaks HTTP/1.1 (6 requests at once); the real site has HTTP/2, so many small files cost less there than here.
// usage: OLD=<folder of main> NEW=<folder of the change> BROWSER=chromium|webkit [ROUNDS=6] [DELAYS=0,100] node tests/start-time.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import os from 'node:os';
import path from 'node:path';

const pwm = await import(process.env.PW || 'playwright');
const pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER === 'webkit';
const TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const PORT = +process.env.PORT || 8151;
const ROUNDS = +process.env.ROUNDS || 6;
const DELAYS = (process.env.DELAYS || '0,100').split(',').map(Number);
const SITES = { old: path.resolve(process.env.OLD || '.'), new: path.resolve(process.env.NEW || '.') };
const START_MS = 240000;
// slower = the middle value is worse by more than this, and nearly every round agrees
const NOISE_MS = 50;
const NOISE_PART = 0.03;
const AGREE = 0.8;
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
};

let delay = 0;
let requests = 0;

function serveFile(root, req, res) {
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
    'cache-control': 'max-age=600', // as the real site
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

// HTTP/2, as the real site: HTTP/1.1 asks for 6 files at a time only, so there each file more costs time that no visitor sees
// (HTTP1=1: that way). The certificate is made for this run
function certificate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'start-cert-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  const what = ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2'];
  execFileSync('openssl', [...what, '-subj', '/CN=localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const made = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(dir, { recursive: true, force: true });
  return made;
}
const H2 = process.env.HTTP1 !== '1';
const tls = H2 && certificate();

// one port per site: the browser keeps their caches apart
const servers = Object.values(SITES).map((root, i) => {
  const answer = (req, res) => {
    requests++;
    setTimeout(() => serveFile(root, req, res), delay);
  };
  return (H2 ? http2.createSecureServer(tls, answer) : http.createServer(answer)).listen(PORT + i);
});
const at = (port) => `${H2 ? 'https' : 'http'}://localhost:${port}`;
const address = { old: at(PORT), new: at(PORT + 1) };

// in the page: when Linux began to start (unkernel.js runs) and when the prompt was there
function watchStart() {
  const timer = setInterval(() => {
    try {
      if (window.__uk && !self.engineAt) self.engineAt = performance.now();
      if (!self.promptAt && w && bootTail === null && window.__uk?.vm) self.promptAt = performance.now();
    } catch {
      return; // app.js has not run yet
    }
    if (self.promptAt) clearInterval(timer);
  }, 5);
}

async function visit(ctx, site) {
  const p = await ctx.newPage();
  await p.addInitScript(watchStart);
  requests = 0;
  const began = performance.now();
  await p.goto(`${address[site]}/index.html?engine=unkernel&net=0&swap=0&data=0`);
  await p.waitForFunction(() => self.promptAt, null, { timeout: START_MS, polling: 100 });
  const times = await p.evaluate(() => ({ engine: self.engineAt, prompt: self.promptAt }));
  times.requests = requests;
  // the page answers the WebAssembly programs (python3, git ...) from here on; a first visit may load itself once more before
  await p.waitForFunction(() => window.__uk?.wasiMs, null, { timeout: START_MS, polling: 20 });
  times.programs = performance.now() - began;
  return { p, times };
}

// the service worker puts the files away after the first start: wait until nothing was asked for 3 s
async function settled(p) {
  for (let last = -1, quiet = 0; quiet < 3; ) {
    await p.waitForTimeout(1000);
    quiet = requests === last ? quiet + 1 : 0;
    last = requests;
  }
}

async function measure(site) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'start-time-'));
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(dir, {
    viewport: { width: 1000, height: 800 },
    ignoreHTTPSErrors: true,
    args: WK ? [] : ['--ignore-certificate-errors'], // the service worker's script too
  });
  try {
    const first = await visit(ctx, site);
    await settled(first.p);
    await first.p.close();
    const second = await visit(ctx, site);
    return { first: first.times, second: second.times };
  } finally {
    await ctx.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const median = (list) => {
  const a = [...list].sort((x, y) => x - y);
  return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2;
};
const show = (list) =>
  `${Math.round(median(list))} (${Math.round(Math.min(...list))}-${Math.round(Math.max(...list))})`;

const lines = [];
let slower = 0;
function compare(name, rounds, visitName) {
  const of = (site, what) => rounds.map((r) => r[site][visitName][what]);
  const before = of('old', 'prompt');
  const after = of('new', 'prompt');
  const diffs = after.map((v, i) => v - before[i]);
  const diff = median(after) - median(before);
  const agree = diffs.filter((d) => d > 0).length / diffs.length;
  const bad = diff > Math.max(NOISE_MS, median(before) * NOISE_PART) && agree >= AGREE;
  if (bad) slower++;
  lines.push(
    `${bad ? 'FAIL' : 'OK  '} ${name}: prompt ${show(before)} -> ${show(after)} ms, difference ${Math.round(diff)} ms` +
      ` (slower in ${Math.round(agree * 100)}% of ${diffs.length} rounds)`,
    `       scripts loaded ${show(of('old', 'engine'))} -> ${show(of('new', 'engine'))} ms;` +
      ` requests ${median(of('old', 'requests'))} -> ${median(of('new', 'requests'))}`,
    `       WebAssembly programs can start ${show(of('old', 'programs'))} -> ${show(of('new', 'programs'))} ms`,
  );
}

let error = '';
try {
  for (const ms of DELAYS) {
    delay = ms;
    const rounds = [];
    for (let i = 0; i < ROUNDS; i++) {
      const r = {};
      for (const site of i % 2 ? ['new', 'old'] : ['old', 'new']) r[site] = await measure(site);
      rounds.push(r);
      const now = (s) => `${Math.round(r[s].first.prompt)}/${Math.round(r[s].second.prompt)}`;
      console.log(`${ms} ms per request, round ${i + 1}: first/second visit, old ${now('old')} new ${now('new')}`);
    }
    compare(`first visit, ${ms} ms per request`, rounds, 'first');
    compare(`second visit, ${ms} ms per request`, rounds, 'second');
  }
} catch (e) {
  error = `FAIL stopped: ${String(e?.message || e).slice(0, 300)}`;
}
const pass = !error && !slower;
const summary = [
  '=== SUMMARY ===',
  `${TAG} START-TIME (HTTP/${H2 ? 2 : 1.1}): ms from opening the page to the prompt, smaller is better; middle value (lowest-highest)`,
  ...lines,
  ...(error ? [error] : []),
  `RESULT ${pass ? 'OK' : 'FAIL'} ${error ? 'not finished' : slower ? `${slower} of ${lines.length / 2} slower beyond the noise` : 'not slower'}`,
].join('\n');
console.log(`\n${summary}`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${summary}\n\`\`\`\n`);
for (const s of servers) s.close();
process.exit(pass ? 0 : 1);
