// Item WEBCODECS-VIDEO (owner 24/12, measure first): decode only, the same lines the owner runs on the iPad. Two 10 s 1080p
// clips (H.264 h.mp4, HEVC e.mp4) decoded by the opt-in ffmpeg route and original catalog ffmpeg (WebAssembly, one thread).
// One warm-up, then five alternating A/B runs; report median and range separately for Chromium and WebKit.
// The iPad's numbers come from the owner's paste (docs/DEVICE-CHECK.md style). Never infer hardware from WebCodecs.
// usage: BROWSER=chromium|webkit node tests/video-decode.mjs  (needs tests/h.mp4, tests/e.mp4 and tests/ffmpeg.wasm)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pwm = await import(process.env.PW || 'playwright'),
  pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER !== 'chromium',
  TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
};
const root = process.cwd();
const srv = http
  .createServer((req, res) => {
    const u = new URL(req.url, 'http://x'),
      p = path.join(root, decodeURIComponent(u.pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      res.writeHead(404);
      res.end();
      return;
    }
    const size = fs.statSync(p).size,
      h = {
        'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
        'accept-ranges': 'bytes',
        'cache-control': 'no-store',
      };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m) {
      const a = m[1] ? +m[1] : size - +m[2],
        b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
      res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
      fs.createReadStream(p, { start: a, end: b }).pipe(res);
    } else {
      res.writeHead(200, { ...h, 'content-length': size });
      fs.createReadStream(p).pipe(res);
    }
  })
  .listen(8141);
const checks = [];
let err = '';
const check = (ok, what) => {
  checks.push({ ok: !!ok, what });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
};
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(
  fs.mkdtempSync(path.join(os.tmpdir(), 'vdc-')),
  { viewport: { width: 1200, height: 900 } },
);
const p = ctx.pages()[0] || (await ctx.newPage());
p.on('dialog', (d) => d.accept().catch(() => {}));
const screen = () =>
  p.evaluate(() => {
    const b = term.buffer.active;
    let s = '';
    for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n';
    return s;
  });
let n = 0;
async function run(cmd, ms) {
  // waits for the end marker the shell builds (the typed line never matches it)
  const k = ++n,
    t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo IN${k}-$((1+1))E\r`);
  let out = '';
  for (;;) {
    out = await screen();
    if (out.includes(`IN${k}-2E`) || Date.now() - t0 > ms) break;
    await p.waitForTimeout(1000);
  }
  return { out: out.slice(0, Math.max(0, out.indexOf(`IN${k}-2E`))) || out.slice(-600), s: (Date.now() - t0) / 1000 };
}
try {
  await p.goto('http://localhost:8141/index.html?engine=unkernel&net=0');
  await p.evaluate(() => {
    if (!w) $('start').click();
  });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  const cat = fs.readFileSync('overlay/etc/inksoc/wasm-catalog', 'utf8').split('\n');
  const c = cat.find((l) => l.split('\t')[0] === 'ffmpeg').split('\t');
  c[1] = '/mnt/v/ffmpeg.wasm';
  await p.evaluate(async () => {
    const f = async (u, nm) => new File([await (await fetch(u)).blob()], nm);
    const src = [];
    for (const n of ['h.mp4', 'e.mp4', 'ffmpeg.wasm']) src.push({ path: 'v/' + n, file: await f('/tests/' + n, n) });
    addMount({ root: '/mnt/v', dir: null, src, files: new Map(), list: '', ro: true });
  });
  await p
    .waitForFunction(() => (window.__uk.mounts || []).includes('/mnt/v'), null, { timeout: 30000 })
    .catch(() => {});
  await p.evaluate(
    (t) => window.__uk.vm.exec('sh', ['-c', 'cat > /etc/inksoc/wasm-catalog.local'], { user: 'root', input: t }),
    c.join('\t') + '\n',
  );
  await run('inkvideo info 2>&1 | tail -n 6', 60000);
  console.log((await run('apk add ffmpeg 2>&1 | tail -n 1', 300000)).out);
  for (const [f, name] of [
    ['h', 'H.264'],
    ['e', 'HEVC'],
  ]) {
    const realCmd = `INKVIDEO=0 ffmpeg -nostdin -hide_banner -v error -stats -i /mnt/v/${f}.mp4 -an -f null - 2>&1 | tr "\\r" "\\n" | tail -n 1`;
    const routeCmd = `INKVIDEO_DECODE=1 ffmpeg -nostdin -hide_banner -v error -stats -i /mnt/v/${f}.mp4 -an -f null - 2>&1 | tr "\\r" "\\n" | tail -n 1`;
    const sample = (out, mode) => ({
      frames: +(/decoded (\d+) frames/.exec(out) || [...out.matchAll(/frame=\s*(\d+)/g)].pop() || [])[1] || 0,
      fps: +(/([\d.]+) fps/.exec(out) || [...out.matchAll(/fps=\s*([\d.]+)/g)].pop() || [])[1] || 0,
      kind: mode === 'route' && /WebCodecs via inkvideo/.test(out) ? 'WebCodecs' : 'real ffmpeg',
    });
    const median = (rows) => {
      const sorted = rows.map((r) => r.fps).sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)];
    };
    const range = (rows) => {
      const values = rows.map((r) => r.fps);
      return `${Math.min(...values).toFixed(1)}-${Math.max(...values).toFixed(1)}`;
    };
    const real = [],
      route = [];
    for (const [mode, cmd] of [
      ['real', realCmd],
      ['route', routeCmd],
    ]) {
      const warmup = await run(cmd, 1800000);
      if (sample(warmup.out, mode).frames !== 300) throw new Error(`${name}: ${mode} warm-up did not decode all frames`);
    }
    for (let i = 0; i < 5; i++) {
      const order = i % 2 ? ['route', 'real'] : ['real', 'route'];
      for (const mode of order) {
        const runResult = await run(mode === 'real' ? realCmd : routeCmd, 1800000);
        const result = sample(runResult.out, mode);
        (mode === 'real' ? real : route).push(result);
        if (result.frames !== 300 || !result.fps) throw new Error(`${name}: ${mode} round ${i + 1} did not decode all frames`);
      }
    }
    const routeKinds = new Set(route.map((r) => r.kind));
    const routeType = routeKinds.size === 1 ? [...routeKinds][0] : 'mixed WebCodecs/fallback';
    const ratio = routeType === 'WebCodecs' ? ` | WebCodecs/real ${(median(route) / median(real)).toFixed(2)}x` : '';
    check(true, `${name}: real ffmpeg median ${median(real).toFixed(1)} fps, range ${range(real)} (5 runs)`);
    check(
      true,
      `${name}: opt-in route ${routeType}, median ${median(route).toFixed(1)} fps, range ${range(route)} (5 alternating runs)${ratio}`,
    );
  }
} catch (e) {
  err = String(e).slice(0, 300);
}
const ok = !err && checks.length === 4 && checks.every((c) => c.ok);
const sum = [
  '=== SUMMARY ===',
  `${ok ? 'OK  ' : 'FAIL'} WEBCODECS-VIDEO decode ${TAG} (measure only; fps bigger is better)`,
  ...checks.map((c) => `${c.ok ? 'OK  ' : 'FAIL'} ${c.what}`),
  ...(err ? ['FAIL error: ' + err] : []),
].join('\n');
console.log(sum);
fs.writeFileSync('video-decode-summary.txt', sum + '\n');
await ctx.close();
srv.close();
process.exit(ok ? 0 : 1);
