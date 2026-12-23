// MODULES-TWICE: does the browser keep the site's files twice on the device, in its own HTTP cache and in the cache of sw.js?
// It opens the real page with the headers and the compression of https://hub.inkdos.workers.dev, installs programs, runs them,
// reloads, opens again and goes offline. After each step: MB on the disk by place, and MB that the server sent.
// Each variant is the site with another sw.js, changed here in memory only:
//   today        as served
//   modules      a catalog module (?sha=) fetched for the page is not kept by the HTTP cache too
//   run          the same for every versioned file that the page asks for while sw.js answers
//   run+keep     the files that sw.js fetches again after the first visit are not either: that is a second download
// Then, with "today": the HTTP cache is deleted, or the cache of sw.js is; what is loaded from the network, and does offline work?
// It only measures: it is red when a step fails, never because of a number.
// usage: BROWSER=webkit|chromium [ROUNDS=3] node tests/modules-twice.mjs
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const playwright = await import(process.env.PW || 'playwright');
const KIND = process.env.BROWSER === 'chromium' ? 'chromium' : 'webkit';
const type = (playwright[KIND] ? playwright : playwright.default)[KIND];
const ROUNDS = +(process.env.ROUNDS || 3);
const PORT = +(process.env.PORT || 8171);
const SITE = `http://localhost:${PORT}`;
const root = process.cwd();
const MB = 1048576;
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
};
const RUN =
  '  const r = await fetch(req);\n  if (c && r.ok && r.status === 200) {\n    const copy = r.clone();\n    once(';
const KEEP = 'fetch(u.href)';
const PROGRAMS = 'python3 git sort sqlite qpdf openssl';
const COMMANDS =
  'python3 -c pass && git --version && echo a | sort && sqlite3 :memory: "select 1" && qpdf --version && openssl version';

// ---------------------------------------------------------------- the site
let variant = 'today';
let sent = new Map(); // path -> bytes on the wire
const packed = new Map();
const swSource = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
if (swSource.split(RUN).length !== 2 || swSource.split(KEEP).length !== 2)
  throw new Error('sw.js changed: the variants do not fit any more');
function serviceWorker() {
  let text = swSource;
  const change = {
    modules: "fetch(req, u.searchParams.has('sha') ? { cache: 'no-store' } : {})",
    run: "fetch(req, { cache: 'no-store' })",
  };
  change['run+keep'] = change.run;
  if (variant !== 'today') text = text.replace(RUN, RUN.replace('fetch(req)', change[variant]));
  if (variant === 'run+keep') text = text.replace(KEEP, "fetch(u.href, { cache: 'no-store' })");
  return Buffer.from(text);
}
function encoded(file, accept) {
  const how = /\bzstd\b/.test(accept) ? 'zstd' : /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : '';
  if (!how || !/\.(wasm|js|mjs|css|html|txt|svg)$/.test(file)) return { body: fs.readFileSync(file) };
  const key = `${how} ${file}`;
  if (!packed.has(key)) {
    const raw = fs.readFileSync(file);
    const body =
      how === 'zstd'
        ? zlib.zstdCompressSync(raw)
        : how === 'br'
          ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
          : zlib.gzipSync(raw);
    packed.set(key, body);
  }
  return { body: packed.get(key), how };
}
const encodings = new Set();
function answer(req, res) {
  const url = new URL(req.url, SITE);
  const file = path.join(root, decodeURIComponent(url.pathname));
  if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile())
    return void res.writeHead(404).end();
  const fixed = url.searchParams.has('v') || url.searchParams.has('sha');
  const head = {
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp',
    'cross-origin-resource-policy': 'cross-origin',
    'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
    'accept-ranges': 'bytes',
    vary: 'Accept-Encoding',
    // what the Hub sent on 2026-12-23
    'cache-control': fixed
      ? 'public, max-age=31536000, immutable'
      : file.endsWith('.html')
        ? 'no-cache'
        : 'max-age=600',
    etag: `W/"${fs.statSync(file).size}-${path.basename(file) === 'sw.js' ? variant : ''}"`,
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let body;
  let status = 200;
  if (path.basename(file) === 'sw.js') body = serviceWorker();
  else if (range) {
    const whole = fs.readFileSync(file);
    const start = range[1] ? +range[1] : whole.length - +range[2];
    const end = range[1] && range[2] ? Math.min(+range[2], whole.length - 1) : whole.length - 1;
    head['content-range'] = `bytes ${start}-${end}/${whole.length}`;
    body = whole.subarray(start, end + 1);
    status = 206;
  } else {
    const e = encoded(file, String(req.headers['accept-encoding'] || ''));
    body = e.body;
    if (e.how) head['content-encoding'] = e.how;
    if (e.how) encodings.add(e.how);
  }
  if (status === 200 && req.headers['if-none-match'] === head.etag) return void res.writeHead(304, head).end();
  sent.set(url.pathname, (sent.get(url.pathname) || 0) + body.length);
  res.writeHead(status, { ...head, 'content-length': body.length }).end(req.method === 'HEAD' ? undefined : body);
}
const sockets = new Set();
let server = null;
const online = () =>
  new Promise((done) => {
    server = http.createServer(answer).listen(PORT, done);
    server.on('connection', (s) => {
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
    });
  });
const offline = () =>
  new Promise((done) => {
    server.close(done);
    for (const s of sockets) s.destroy();
  });

// ---------------------------------------------------------------- the disk
const PLACES = [
  ['sw', /CacheStorage/i],
  ['http', /NetworkCache|WebKitCache|[/]Cache[/]|Cache_Data/i],
  ['linux', /FileSystem|File System|IndexedDB/i],
];
const seenPaths = new Map();
function disk(dir) {
  const mb = { sw: 0, http: 0, linux: 0, other: 0 };
  const inodes = new Set();
  const walk = (at) => {
    for (const e of fs.readdirSync(at, { withFileTypes: true })) {
      const p = path.join(at, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        let s;
        try {
          s = fs.statSync(p);
        } catch {
          continue;
        }
        if (inodes.has(s.ino)) continue; // a second name of the same bytes costs nothing
        inodes.add(s.ino);
        const rel = p.slice(dir.length);
        const place = PLACES.find(([, re]) => re.test(rel))?.[0] || 'other';
        mb[place] += (s.blocks * 512) / MB;
        if (s.size > MB && place === 'other') seenPaths.set(rel.replace(/[0-9A-Fa-f_-]{16,}/g, '#'), s.size);
      }
    }
  };
  walk(dir);
  return mb;
}
function remove(dir, re) {
  let n = 0;
  const walk = (at) => {
    for (const e of fs.readdirSync(at, { withFileTypes: true })) {
      const p = path.join(at, e.name);
      if (!e.isDirectory()) continue;
      if (re.test(`${p.slice(dir.length)}/`)) {
        fs.rmSync(p, { recursive: true, force: true });
        n++;
      } else walk(p);
    }
  };
  walk(dir);
  return n;
}

// ---------------------------------------------------------------- one person's visits
const samples = new Map();
const add = (key, value) => (samples.get(key) || samples.set(key, []).get(key)).push(value);
const problems = [];
const open = async (profile) => {
  const context = await type.launchPersistentContext(profile, { viewport: { width: 1100, height: 800 } });
  return { context, page: context.pages()[0] || (await context.newPage()) };
};
async function ready(page) {
  await page.evaluate(() => void (w || document.getElementById('start').click()));
  await page.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 200 });
  await page.waitForFunction(() => window.__uk?.wasi === 'ready', null, { timeout: 120000, polling: 200 });
}
async function visit(page, how = 'goto') {
  const t = Date.now();
  if (how === 'goto') await page.goto(`${SITE}/index.html?engine=unkernel`);
  else await page.reload();
  await ready(page);
  return Date.now() - t;
}
async function exec(page, command, timeout = 300000) {
  const r = await page.evaluate(
    async ([command, timeout]) => {
      const { stdout, stderr, exitCode } = await window.__uk.vm.exec('sh', ['-c', `. /etc/profile; ${command}`], {
        user: 'root',
        cwd: '/root',
        timeout,
      });
      return { code: exitCode, text: `${stdout}${stderr}`.slice(-300) };
    },
    [command, timeout],
  );
  if (r.code) throw new Error(`${command.slice(0, 40)}: exit ${r.code}: ${r.text}`);
}
/** Ends a step: the browser is closed (its caches are then written), the disk and what the server sent are noted. */
function note(label, profile, start) {
  const mb = disk(profile);
  for (const k in mb) add(`${label}|${k}`, mb[k]);
  add(`${label}|sent`, [...sent.values()].reduce((a, b) => a + b, 0) / MB);
  if (start) add(`${label}|start`, start);
  const big = [...sent].filter(([, n]) => n > 0.3 * MB).map(([p, n]) => `${path.basename(p)} ${(n / MB).toFixed(1)}`);
  const places = Object.entries(mb).map(([k, n]) => `${k} ${n.toFixed(1)}`);
  console.log(`${label}: ${places.join(', ')} MB; sent: ${big.join(', ') || 'nothing big'}; start ${start || '-'} ms`);
  sent = new Map();
}
async function step(label, profile, work) {
  const { context, page } = await open(profile);
  let start = 0;
  try {
    start = await work(page);
    await page.waitForTimeout(6000); // sw.js writes in the background
  } finally {
    await context.close();
  }
  note(label, profile, start);
}

async function person(name) {
  variant = name;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'modules-twice-'));
  sent = new Map();
  try {
    await step(`${name}|1 first visit`, profile, (page) => visit(page));
    await step(`${name}|2 programs installed and run`, profile, async (page) => {
      const start = await visit(page);
      await exec(page, `apk add ${PROGRAMS}`);
      await exec(page, COMMANDS);
      return start;
    });
    await step(`${name}|3 opened again and run`, profile, async (page) => {
      const start = await visit(page);
      await exec(page, COMMANDS);
      return start;
    });
    await offline();
    try {
      await step(`${name}|4 offline`, profile, async (page) => {
        const start = await visit(page);
        await exec(page, COMMANDS);
        return start;
      });
    } finally {
      await online();
    }
    if (name !== 'today') return;
    const copy = `${profile}-b`;
    fs.cpSync(profile, copy, { recursive: true });
    if (!remove(profile, /(NetworkCache|WebKitCache|\/Default\/Cache)\/$/i))
      throw new Error('no HTTP cache folder found');
    await offline();
    try {
      await step('today|5 offline, HTTP cache deleted', profile, async (page) => {
        const start = await visit(page);
        await exec(page, COMMANDS);
        return start;
      });
    } finally {
      await online();
    }
    try {
      if (!remove(copy, /CacheStorage\/$/i)) throw new Error('no CacheStorage folder found');
      await step('today|6 the cache of sw.js deleted', copy, async (page) => {
        const start = await visit(page);
        await exec(page, COMMANDS);
        return start;
      });
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

let version = '';
{
  const b = await type.launch();
  version = b.version();
  await b.close();
}
await online();
const NAMES = (process.env.VARIANTS || 'today,modules,run,run+keep').split(',');
for (let round = 1; round <= ROUNDS; round++)
  for (const name of NAMES.map((_, i) => NAMES[(i + round - 1) % NAMES.length]))
    try {
      await person(name);
    } catch (e) {
      problems.push(`round ${round} ${name}: ${String(e?.message || e).slice(0, 500)}`);
      console.log(problems.at(-1));
    }

const median = (key) => {
  const v = [...(samples.get(key) || [])].sort((a, b) => a - b);
  return v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : NaN;
};
const labels = [...new Set([...samples.keys()].map((k) => k.split('|').slice(0, 2).join('|')))].sort();
const row = (l) => {
  const mb = ['sw', 'http', 'linux', 'other', 'sent'].map((k) => median(`${l}|${k}`).toFixed(1));
  return `| ${[...l.split('|'), ...mb, Math.round(median(`${l}|start`))].join(' | ')} |`;
};
const out = [
  '=== SUMMARY ===',
  `MODULES-TWICE: ${problems.length ? `FAIL, ${problems.length} persons incomplete` : 'OK'}; ${KIND} ${version}; ${os.cpus()[0].model}`,
  `medians of ${ROUNDS} rounds; MB (MiB) on the disk and sent by the server, ms to the prompt with programs ready; smaller is better`,
  `compression that the browser took: ${[...encodings].join(', ') || 'none'}`,
  ...problems,
  '',
  '| sw.js | step | cache of sw.js | HTTP cache | Linux disk | other | sent by the server | start ms |',
  '|---|---|---|---|---|---|---|---|',
  ...labels.map(row),
  ...[...seenPaths].map(([p, n]) => `other: ${p} ${(n / MB).toFixed(1)} MB`),
];
console.log(out.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${out.join('\n')}\n`);
process.exit(problems.length ? 1 : 0);
