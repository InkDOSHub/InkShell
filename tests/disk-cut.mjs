// Item DISK-CUT (audit follow-up): a /data write cut off at any point must give, at the next start, the old or the new disk, never
// a broken one. One browser profile per case; "kill" = SIGKILL of the whole browser (no pagehide, nothing flushed), then a new
// browser on the same profile. After each cut: /data persistent, a file synced before the cut has the same sha256, /root is
// writable, every file under /root reads back, no EXT4 or I/O error, and `inkcheck --after` (its marker written before) 5/5.
//  A. cut while 4 writers fill /data: reload, close and reopen, kill; and a kill right after `sync` of a new file
//     (backends: OPFS, the WebKit default, and IndexedDB, the Chromium default)
//  B. kill during the move of an IndexedDB /data to OPFS, at its own steps: copy starting, copy running, copy done (the old disk
//     fenced), old blocks being removed; checked at the first and the second start after
//  C. window.__uk.dataBackend names the disk that is really used ('idb' was shown as 'memory')
// Bigger is better: OK count.  usage: BROWSER=chromium|webkit node tests/disk-cut.mjs   (MB=300: size of the disk to move)
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const pwm = await import(process.env.PW || 'playwright');
const pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER === 'webkit';
const TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const PORT = +(process.env.PORT || 8233),
  MB = +(process.env.MB || 300),
  ROOT = process.cwd();
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
};
const server = http
  .createServer((req, res) => {
    const f = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || !fs.statSync(f).isFile()) {
      res.writeHead(404);
      return res.end();
    }
    const size = fs.statSync(f).size,
      h = {
        'cache-control': 'no-store',
        'content-type': TYPES[path.extname(f)] || 'application/octet-stream',
        'accept-ranges': 'bytes',
      };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (!m) {
      res.writeHead(200, { ...h, 'content-length': size });
      return fs.createReadStream(f).pipe(res);
    }
    const a = m[1] ? +m[1] : size - +m[2],
      b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(f, { start: a, end: b }).pipe(res);
  })
  .listen(PORT);

const out = [];
let good = 0,
  all = 0;
const check = (ok, msg) => {
  all++;
  if (ok) good++;
  out.push(`${ok ? 'OK  ' : 'FAIL'} ${msg}`);
  console.log(out.at(-1));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the browser, its profile and a hard kill
let ctx = null,
  prof = '';
const profiles = [];
const fresh = () => {
  prof = fs.mkdtempSync(path.join(os.tmpdir(), 'disk-cut-'));
  profiles.push(prof);
};
const launch = async () => {
  ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(prof, {});
};
const kill = async () => {
  let n = 0;
  try {
    n = execSync(`pgrep -f -- '${prof}' || true`, { encoding: 'utf8' }).split('\n').filter(Boolean).length;
    execSync(`pkill -9 -f -- '${prof}' || true`);
  } catch (e) {}
  await sleep(1500);
  ctx = null;
  return n;
};
const done = async () => {
  await ctx?.close().catch(() => {});
  ctx = null;
};
const load = async (q, onLog) => {
  const p = await ctx.newPage();
  p.on('dialog', (d) => d.accept().catch(() => {}));
  p.on('console', (m) => {
    const t = m.text();
    if (/datamove|data disk/.test(t)) console.log('   [console] ' + t.slice(0, 180));
    if (onLog) onLog(t);
  });
  p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0${q}`).catch(() => {});
  return p;
};
const up = async (p) => {
  await p.evaluate(() => (typeof w !== 'undefined' && !w ? $('start').click() : 0)).catch(() => {});
  await p.waitForFunction(() => typeof w !== 'undefined' && !!w && ukBooted, null, { timeout: 300000, polling: 300 });
  await p.waitForTimeout(2000);
  return p.evaluate(() => ({ lost: window.__uk.dataNotAttached || '', backend: window.__uk.dataBackend }));
};
const run = (p, c) =>
  p.evaluate(async (c) => {
    const r = await window.__uk.vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: 300000 });
    return (r.stdout + r.stderr).trim();
  }, c);
const B = '/bin/busybox';
const sum = (p, f) => run(p, `${B} sha256sum ${f} 2>/dev/null | ${B} cut -c1-16`);
const WRITERS = `i=0; while :; do ${B} dd if=/dev/urandom of=/root/W$((i%4)) bs=1M count=16 2>/dev/null; i=$((i+1)); done`;
const INK = (a) => `export HOME=/root; cd /root; inkcheck ${a} 2>&1 | ${B} tail -n 3`;
// what a start finds: persistent, A, writable, read errors, EXT4/I-O errors in the kernel log
async function look(name, p, want) {
  const s = await up(p);
  const a = await sum(p, '/root/A');
  const rw = await run(p, `${B} touch /root/.rw 2>&1 && echo yes || echo no`);
  const bad = await run(p, `${B} find /root -type f -exec ${B} cat {} + 2>&1 >/dev/null | ${B} wc -l`);
  const errs = await run(p, `${B} dmesg | ${B} grep -ci 'EXT4-fs error\\|I/O error\\|EXT4-fs warning'`);
  const ok = !s.lost && a === want && rw === 'yes' && bad === '0' && errs === '0';
  check(
    ok,
    `${name}: persistent ${!s.lost}, A ${a === want ? 'same' : a + ' (want ' + want + ')'}, writable ${rw}, ` +
      `read errors ${bad}, ext4/I-O errors ${errs}${s.lost ? ', lost: ' + s.lost.slice(0, 100) : ''}`,
  );
  return s;
}

// ---- A. cuts while /data is written hard
for (const [bk, q] of WK
  ? [['OPFS', '']]
  : [
      ['OPFS', '&dataopfs=1'],
      ['IndexedDB', '&dataopfs=0'],
    ]) {
  for (const how of ['reload', 'close and reopen', 'kill']) {
    fresh();
    await launch();
    let p = await load(q);
    const s0 = await up(p);
    check(s0.backend === (bk === 'OPFS' ? 'opfs' : 'idb'), `C ${bk}: dataBackend says ${s0.backend}`);
    const mark = await run(p, INK('--step persist'));
    const a = await run(
      p,
      `${B} dd if=/dev/urandom of=/root/A bs=1M count=24 2>/dev/null; sync; ${B} sha256sum /root/A | ${B} cut -c1-16`,
    );
    p.evaluate(
      (c) => window.__uk.vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: 300000 }),
      WRITERS,
    ).catch(() => {});
    await sleep(4000);
    if (how === 'reload') await p.reload().catch(() => {});
    else if (how === 'close and reopen') {
      await p.close().catch(() => {});
      await sleep(1500);
      p = await load(q);
    } else {
      check((await kill()) > 0, `A ${bk} kill: the browser's processes were killed`);
      await launch();
      p = await load(q);
    }
    await look(`A ${bk} ${how} during heavy writes`, p, a);
    const after = await run(p, INK('--after'));
    check(
      /SCORE: 5\/5/.test(after) && /saved/.test(mark),
      `A ${bk} ${how}: inkcheck --after ${(/SCORE: \S+/.exec(after) || [after.slice(-80)])[0]}`,
    );
    if (how === 'kill') {
      const b = await run(
        p,
        `${B} dd if=/dev/urandom of=/root/B bs=1M count=8 2>/dev/null; sync; ${B} sha256sum /root/B | ${B} cut -c1-16`,
      );
      await kill();
      await launch();
      p = await load(q);
      await up(p);
      const b2 = await sum(p, '/root/B');
      check(
        b2 === b,
        `A ${bk} kill right after sync of a new file: ${b2 === b ? 'kept, same sha256' : 'got ' + b2 + ', want ' + b}`,
      );
    }
    await done();
  }
}

// ---- B. kill during the move IndexedDB -> OPFS, at its own steps
const STEPS = [
  ['copy starting', /\[datamove\] worker ready/, 30],
  ['copy running', /\[datamove\] worker ready/, 400],
  ['copy done, old disk fenced', /copied \d+ blocks/, 0],
  ['old blocks being removed', /copied \d+ blocks/, 120],
];
const OPFS = WK ? '' : '&dataopfs=1';
for (const [step, re, extra] of STEPS) {
  fresh();
  await launch();
  let p = await load('&dataopfs=0');
  await up(p);
  const a = await run(
    p,
    `${B} dd if=/dev/urandom of=/root/A bs=1M count=${MB} 2>/dev/null; sync; ${B} sha256sum /root/A | ${B} cut -c1-16`,
  );
  await p.close();
  await sleep(1500);
  let hit;
  const seen = new Promise((r) => (hit = r)),
    t0 = Date.now();
  p = await load(OPFS, (t) => re.test(t) && hit(Date.now()));
  const at = await Promise.race([seen, sleep(180000).then(() => 0)]);
  await sleep(extra);
  const n = await kill();
  check(at > 0 && n > 0, `B ${step}: step seen at ${at ? at - t0 : 'never'} ms, browser killed +${extra} ms`);
  await launch();
  p = await load(OPFS);
  const s1 = await look(`B ${step}: first start after`, p, a);
  check(s1.backend === 'opfs', `B ${step}: /data is in OPFS after (${s1.backend})`);
  await done();
  await launch();
  p = await load(OPFS);
  await look(`B ${step}: second start after`, p, a);
  await done();
}

server.close();
for (const d of profiles) fs.rmSync(d, { recursive: true, force: true });
console.log(
  [
    '',
    '=== SUMMARY ===',
    `[${TAG}] DISK-CUT: a cut write gives the old or the new /data, never a broken one`,
    ...out,
    `RESULT ${good === all ? 'OK' : 'FAIL'} ${good}/${all}`,
  ].join('\n'),
);
process.exit(good === all ? 0 : 1);
