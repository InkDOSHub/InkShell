// item TERM-VIDEO (owner 17/12: the most efficient conversion path in the terminal too, and a solid ffmpeg):
// the same 1080p H.264 clip converted to 720p by inkvideo (WebCodecs: the chip) and by the catalog ffmpeg
// (software, one thread). Measures fps of each and checks both outputs have every frame.
// usage: BROWSER=chromium|webkit SEC=30 node tests/term-video.mjs  (needs tests/v.mp4 and tests/ffmpeg.wasm)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { quality, line } from './video-quality.mjs';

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
  .listen(8139);
const checks = [];
let err = '';
const check = (ok, what) => {
  checks.push({ ok: !!ok, what });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
};
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(
  fs.mkdtempSync(path.join(os.tmpdir(), 'tvi-')),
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
const SEC = +(process.env.SEC || 30),
  FRAMES = SEC * 30;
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
  await p.goto('http://localhost:8139/index.html?engine=unkernel&net=0');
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
    addMount({
      root: '/mnt/v',
      dir: null,
      src: [
        { path: 'v/v.mp4', file: await f('/tests/v.mp4', 'v.mp4') },
        { path: 'v/ffmpeg.wasm', file: await f('/tests/ffmpeg.wasm', 'ffmpeg.wasm') },
      ],
      files: new Map(),
      list: '',
      ro: true,
    });
  });
  await p
    .waitForFunction(() => (window.__uk.mounts || []).includes('/mnt/v'), null, { timeout: 30000 })
    .catch(() => {});
  await p.evaluate(
    (t) => window.__uk.vm.exec('sh', ['-c', 'cat > /etc/inksoc/wasm-catalog.local'], { user: 'root', input: t }),
    c.join('\t') + '\n',
  );
  const inf = await run('inkvideo info 2>&1 | tail -n 6', 60000);
  console.log(inf.out);
  // 1) the chip: inkvideo transcode
  const a = await run('inkvideo transcode /mnt/v/v.mp4 /tmp/c.mp4 -s 1280x720 2>&1 | tail -n 2; echo rc=$?', 900000);
  console.log(a.out);
  const fa = +(/transcoded (\d+) frames/.exec(a.out) || [])[1] || 0,
    fpsA = +(/([\d.]+) fps/.exec(a.out) || [])[1] || 0;
  check(fa >= FRAMES - 2, `inkvideo (chip) 1080p -> 720p: ${fa}/${FRAMES} frames, ${fpsA} fps, ${a.s.toFixed(1)} s`);
  // 2) the catalog ffmpeg (software, built-in mpeg4 encoder: no H.264 encoder in it)
  const i = await run('apk add ffmpeg 2>&1 | tail -n 1', 300000);
  console.log(i.out);
  const b = await run(
    'ffmpeg -nostdin -hide_banner -loglevel error -stats -y -i /mnt/v/v.mp4 -vf scale=1280:720 -c:v mpeg4 -q:v 4 -c:a copy /tmp/f.mp4 2>&1 | tr "\\r" "\\n" | tail -n 2; echo rc=$?',
    3600000,
  );
  console.log(b.out);
  const fb = +([...b.out.matchAll(/frame=\s*(\d+)/g)].pop() || [])[1] || 0;
  check(
    /rc=0/.test(b.out) && fb >= FRAMES - 2,
    `ffmpeg (software) 1080p -> 720p: ${fb}/${FRAMES} frames, ${(fb / b.s).toFixed(1)} fps, ${b.s.toFixed(1)} s`,
  );
  // both outputs read back whole (count the frames of each)
  const d = await run(
    'ffmpeg -nostdin -v error -i /tmp/c.mp4 -f null - -stats 2>&1 | tr "\\r" "\\n" | tail -n 1; ls -l /tmp/c.mp4 /tmp/f.mp4',
    1800000,
  );
  console.log(d.out);
  const fc = +([...d.out.matchAll(/frame=\s*(\d+)/g)].pop() || [])[1] || 0;
  check(fc >= FRAMES - 2, `the chip's MP4 decodes whole in ffmpeg: ${fc} frames`);
  if (fpsA && fb) check(true, `chip vs ffmpeg speed: ${(fpsA / (fb / b.s)).toFixed(1)}x (bigger = chip faster)`);
  // 3) WEBCODECS-VIDEO step 2: the Hub's exact "Make smaller" (720p) line, through the front door overlay/usr/local/sbin/ffmpeg
  const HUB =
    'ffmpeg -nostdin -y -hide_banner -loglevel error -i /mnt/v/v.mp4 -c:v libx264 -preset veryfast -b:v 2M' +
    ' -vf scale=w=1280:h=1280:force_original_aspect_ratio=decrease:force_divisible_by=2 -c:a aac -b:a 128k';
  const h = await run(
    `${HUB} /tmp/s.mp4 2>/tmp/e; echo rc=$?; tail -n 2 /tmp/e; inkvideo info /tmp/s.mp4 2>&1 | grep MP4;` +
      ` ls -l /mnt/v/v.mp4 /tmp/s.mp4 | awk '{print "size " $5}'`,
    900000,
  );
  console.log(h.out);
  const fh = +(/MP4, video \S+ 1280x720, (\d+) frames/.exec(h.out) || [])[1] || 0;
  const sz = [...h.out.matchAll(/size (\d+)/g)].map((m) => +m[1]);
  const door = /WebCodecs \(hardware\) via inkvideo/.test(h.out);
  check(
    /rc=0/.test(h.out) && door && fh >= FRAMES - 2 && /audio mp4a/.test(h.out) && sz.length === 2 && sz[1] < sz[0],
    `Hub Make smaller via the front door: rc=0, 1280x720 ${fh}/${FRAMES} frames, audio kept, ${sz[0]} -> ${sz[1]} bytes, ${h.s.toFixed(1)} s`,
  );
  // only the real ffmpeg prints these (catalog 5.1.9 has no x264, so it stops at -preset); the door prints a WebCodecs line
  const realSays = (t) =>
    !/WebCodecs/.test(t) && /rc=[1-9]/.test(t) && /Unrecognized option 'preset'|Unknown encoder 'libx264'/.test(t);
  const o = await run(`INKVIDEO=0 ${HUB} -t 1 /tmp/o.mp4 2>/tmp/e; echo rc=$?; tail -n 3 /tmp/e`, 600000);
  console.log(o.out);
  const today = o.out.trim().split('\n').slice(0, 2).join(' ').slice(0, 90);
  check(realSays(o.out), `INKVIDEO=0: the real ffmpeg runs it (today: ${today})`);
  // 4) WEBCODECS-ROUTE 3b (owner 27/12): quality of each output vs the source, on the host with the runner's ffmpeg
  //    (PSNR per plane, SSIM, colour shift, frame count, colour tags, clean decode: tests/video-quality.mjs)
  const pull = async (f) => {
    // guest file -> host, 1 MiB per call as base64 (vm.exec returns text)
    const dst = path.join(os.tmpdir(), 'tv-' + path.basename(f)),
      parts = [];
    for (let i = 0; ; i++) {
      const r = await p.evaluate(
        ([f, i]) =>
          window.__uk.vm
            .exec('/bin/busybox', ['sh', '-c', `dd if=${f} bs=1048576 skip=${i} count=1 2>/dev/null | base64 -w0`], {
              user: 'root',
              timeout: 60000,
            })
            .then((r) => r.stdout),
        [f, i],
      );
      if (!r) break;
      parts.push(Buffer.from(r, 'base64'));
    }
    fs.writeFileSync(dst, Buffer.concat(parts));
    return dst;
  };
  const rows = [];
  // asked bitrate in kbit/s: inkvideo's default (w x h x fps x 0.12) and the Hub's -b:v 2M; the software line asks a quality
  for (const [f, who, asked] of [
    ['/tmp/c.mp4', 'chip -s 1280x720', Math.round((1280 * 720 * 30 * 0.12) / 1000)],
    ['/tmp/s.mp4', 'chip, Hub Make smaller 2M', 2000],
    ['/tmp/f.mp4', 'ffmpeg mpeg4 -q:v 4 (software)', 0],
  ]) {
    const r = { ...quality('tests/v.mp4', await pull(f)), asked };
    rows.push({ who, ...r });
    check(r.ok, `quality ${who}: ${line(r)}`);
    // WEBCODECS-ROUTE bitrate (owner 27/12): the Hub's 2M is made, not about half of it (WebKit before: 1004 of 2000)
    if (asked === 2000)
      check(Math.abs(r.kbps - asked) <= 0.15 * asked, `bitrate ${who}: made ${r.kbps} of ${asked} kbit/s (within 15%)`);
  }
  fs.writeFileSync('term-video-quality.json', JSON.stringify({ browser: TAG, sec: SEC, rows }, null, 1) + '\n');
} catch (e) {
  err = String(e).slice(0, 300);
}
const ok = !err && checks.length >= 8 && checks.every((c) => c.ok);
const sum = [
  '=== SUMMARY ===',
  `${ok ? 'OK  ' : 'FAIL'} TERM-VIDEO ${TAG} ${SEC} s clip`,
  ...checks.map((c) => `${c.ok ? 'OK  ' : 'FAIL'} ${c.what}`),
  ...(err ? ['FAIL error: ' + err] : []),
].join('\n');
console.log(sum);
fs.writeFileSync('term-video-summary.txt', sum + '\n');
await ctx.close();
srv.close();
process.exit(ok ? 0 : 1);
