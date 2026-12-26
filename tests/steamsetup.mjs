// item STEAMSETUP: `steamsetup` then `steamcmd +login anonymous +app_update 1007 +quit` in the page's Linux, through the CI
// relay Worker (the network the owner's iPad uses, same relay code). Valve's arm64 steamcmd needs glibc: steamsetup unpacks
// Ubuntu's arm64 libc6 (pinned sha256) and Valve's bootstrapper (pinned sha256). Checks: setup works; a second run writes
// nothing; steamcmd (through the wrapper, which reruns it on exit 42 = self-update) installs app 1007 (the Steamworks SDK
// redistributables, free, anonymous); steamsetup --remove leaves nothing. Anonymous only: no account is used here.
//   BROWSER=chromium node tests/steamsetup.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER === 'webkit',
  TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/',
  TSK_PASS = '1x00000000000000000000BB';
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
  .listen(8135);
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(
  fs.mkdtempSync(path.join(os.tmpdir(), 'steam-')),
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
const rows = [];
let n = 0,
  err = '';
async function run(name, cmd, ms) {
  // the end marker is built by the shell, so the typed line never matches it
  const k = ++n,
    t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo ST${k}-$((1+1))E\r`);
  let out = '';
  for (;;) {
    out = await screen();
    if (out.includes(`ST${k}-2E`) || Date.now() - t0 > ms) break;
    await p.waitForTimeout(1000);
  }
  const s = Math.round((Date.now() - t0) / 100) / 10,
    done = out.includes(`ST${k}-2E`);
  const g = (re) => {
    const m = re.exec(out);
    return m ? m[1] : null;
  };
  const r = {
    name,
    s,
    done,
    rc: g(/RC=(\d+)/),
    newer: g(/NEWER=(\d+)/),
    mb: g(/MB=(\d+)/),
    ok: g(/OKLINE=(\d+)/),
    left: g(/LEFT=(\d+)/),
    other: g(/OTHER=(\w+)/),
    uid: g(/UID=(\d+)/),
    out,
  };
  rows.push(r);
  console.log(`[${s}s] ${name}: rc ${r.rc} done ${done}\n${out.trim().split('\n').slice(-14).join('\n')}`);
  return r;
}
const L = '/usr/lib/aarch64-linux-gnu /lib/ld-linux-aarch64.so.1 ~/.local/share/steamcmd';
const MINE =
  '/usr/lib/aarch64-linux-gnu/libc.so.6 /usr/lib/aarch64-linux-gnu/.inkshell-libc6 /lib/ld-linux-aarch64.so.1 ~/.local/share/steamcmd';
const OTHER = 'echo OTHER=$(ls -lR /usr/lib/aarch64-linux-gnu/dri 2>&1 | md5sum | cut -c1-8)'; // Mesa's dri/, which is there already
try {
  await p.goto(`http://localhost:8135/index.html?engine=unkernel&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}`);
  await p.evaluate(() => {
    if (!w) $('start').click();
  });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  const id = await run('who', 'echo UID=$(id -u)', 30000);
  if (id.uid !== '0')
    throw new Error('the page shell is not root (uid ' + id.uid + '): steamsetup would ask for the password');
  await run('before', OTHER, 30000);
  await run('setup', 'steamsetup; echo RC=$?', 600000);
  await run(
    'setup again (no-op)',
    `touch /tmp/st0; sleep 1; steamsetup; echo RC=$?; echo NEWER=$(find ${L} -newer /tmp/st0 | wc -l)`,
    120000,
  );
  await run(
    'steamcmd anonymous app 1007',
    'steamcmd +force_install_dir $HOME/sdk +login anonymous +app_update 1007 +quit > /tmp/sc.log 2>&1; echo RC=$?; ' +
      "grep -v '^ *Update state\\|^\\[ *[0-9]*%\\]' /tmp/sc.log | tail -n 6; " +
      'echo OKLINE=$(grep -c "Success! App \'1007\' fully installed" /tmp/sc.log); echo MB=$(du -sm $HOME/sdk | cut -f1)',
    1200000,
  );
  await run(
    'remove',
    `steamsetup --remove; echo RC=$?; rm -rf $HOME/sdk $HOME/Steam /tmp/sc.log; echo LEFT=$(ls -d ${MINE} 2>/dev/null | wc -l); ${OTHER}`,
    120000,
  );
} catch (e) {
  err = String((e && e.stack) || e).slice(0, 300);
}
const by = (re) => rows.find((r) => re.test(r.name)) || {};
const before = by(/^before$/),
  st = by(/^setup$/),
  again = by(/again/),
  sc = by(/steamcmd/),
  rm = by(/remove/);
const checks = [
  ['steamsetup sets it up', st.done && st.rc === '0', `rc ${st.rc}, ${st.s} s`],
  [
    'a second steamsetup writes nothing',
    again.done && again.rc === '0' && again.newer === '0',
    `rc ${again.rc}, ${again.newer} files newer, ${again.s} s`,
  ],
  [
    'steamcmd +login anonymous +app_update 1007 installs it',
    sc.done && sc.rc === '0' && sc.ok === '1' && +sc.mb > 50,
    `rc ${sc.rc}, success line ${sc.ok}, ${sc.mb} MB, ${sc.s} s`,
  ],
  [
    'steamsetup --remove leaves nothing',
    rm.done && rm.rc === '0' && rm.left === '0',
    `rc ${rm.rc}, ${rm.left} paths left`,
  ],
  [
    'what else is in /usr/lib/aarch64-linux-gnu (dri/) is untouched',
    !!before.other && before.other === rm.other,
    `${before.other} -> ${rm.other}`,
  ],
];
const sum = [
  '=== SUMMARY ===',
  `${TAG} STEAMSETUP via ${CI_RELAY}`,
  ...checks.map(([n, ok, d]) => `${ok ? 'OK  ' : 'FAIL'} ${n}: ${d}`),
  `RESULT ${!err && checks.every((c) => c[1]) ? 'OK' : 'FAIL'} ${checks.filter((c) => c[1]).length}/${checks.length}${err ? '; ERROR ' + err : ''}`,
].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await ctx.close();
srv.close();
process.exit(0);
