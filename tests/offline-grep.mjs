// OFFLINE-GREP: the page's network goes away before grep, sort and gzip ran once: BusyBox answers, with its own output and exit
// code, without a long wait; the WebAssembly programs are back when the network is. On the real page.
// BROWSER=webkit|chromium node tests/offline-grep.mjs   (needs playwright; ROOT=dir serves another copy of the page)
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium, webkit } from 'playwright';

const E = process.env,
  root = path.resolve(E.ROOT || '.'),
  WK = E.BROWSER === 'webkit',
  TAG = `${E.CI ? 'CI' : 'local'}-${WK ? 'WebKit' : 'Chromium'}`,
  PORT = 8193;
const TYPES = {
  html: 'text/html',
  js: 'text/javascript',
  mjs: 'text/javascript',
  css: 'text/css',
  wasm: 'application/wasm',
};

// the network: 'up', 'down' (every connection breaks) or 'silent' (accepted, never answered)
let net = 'up';
const held = new Set();
const server = http
  .createServer((req, res) => {
    if (net === 'down') return req.socket.destroy();
    if (net === 'silent') return held.add(req.socket);
    const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
    const size = fs.statSync(file).size,
      type = TYPES[path.extname(file).slice(1)] || 'application/octet-stream',
      head = { 'content-type': type, 'cache-control': 'no-store', 'accept-ranges': 'bytes' },
      m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (!m) {
      res.writeHead(200, { ...head, 'content-length': size });
      return fs.createReadStream(file).pipe(res);
    }
    const start = m[1] ? +m[1] : size - +m[2],
      end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, {
      ...head,
      'content-range': `bytes ${start}-${end}/${size}`,
      'content-length': end - start + 1,
    });
    return fs.createReadStream(file, { start, end }).pipe(res);
  })
  .listen(PORT);
const setNet = (mode) => {
  net = mode;
  if (mode !== 'silent') for (const s of held) s.destroy();
  held.clear();
  if (mode !== 'up') server.closeIdleConnections();
};

const lines = [];
let bad = 0;
const check = (ok, msg) => {
  lines.push(`${ok ? 'OK  ' : 'FAIL'} ${msg}`);
  console.log(lines.at(-1));
  if (!ok) bad++;
};

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'offgrep-'));
const ctx = await (WK ? webkit : chromium).launchPersistentContext(profile, { viewport: { width: 1200, height: 900 } });
const page = ctx.pages()[0] || (await ctx.newPage());
page.on('dialog', (d) => d.accept().catch(() => {}));
page.on('pageerror', (e) => console.log('[page error] ' + e.message));
page.on('console', (m) => /BusyBox|mirror/.test(m.text()) && console.log('[console] ' + m.text().slice(0, 200)));

const screen = () =>
  page.evaluate(() => {
    const b = term.buffer.active;
    let s = '';
    for (let i = 0; i < b.length; i++) {
      const l = b.getLine(i);
      s += (l.isWrapped || !i ? '' : '\n') + l.translateToString(true);
    }
    return s;
  });
let n = 0;
/** Types a command: its output, its exit code and the seconds until it ended. */
async function run(cmd, limit = 60000) {
  const end = new RegExp(`E${++n}-(\\d+)-END`),
    t0 = performance.now();
  await page.evaluate((t) => send(t), `clear; { ${cmd}; } 2>&1; echo "E"${n}-$?-END\r`);
  for (;;) {
    const s = await screen(),
      m = end.exec(s),
      sec = (performance.now() - t0) / 1000;
    if (m) return { out: s.slice(0, m.index).trim(), rc: +m[1], sec };
    if (sec * 1000 > limit) return { out: s.trim().slice(-300), rc: -1, sec };
    await page.waitForTimeout(50);
  }
}
/** The same command with BusyBox by name: the output and exit code that the user must get. */
async function same(cmd, plain, what = cmd) {
  const got = await run(cmd),
    want = await run(plain);
  const ok = got.rc === want.rc && got.out === want.out;
  const note = ok
    ? ''
    : `: ${JSON.stringify(got.out.slice(-160))} rc ${got.rc}, not ${JSON.stringify(want.out.slice(-160))} rc ${want.rc}`;
  return { ok, sec: got.sec, text: `${what} (rc ${want.rc})${note}` };
}

try {
  await page.goto(`http://localhost:${PORT}/index.html?engine=unkernel`);
  await page.evaluate(() => w || $('start').click());
  await page.waitForFunction(() => !!w && bootTail === null, null, { timeout: 180000, polling: 200 });
  // the welcome's last line comes when the set-up ends: before the first command, or it lands in its output
  for (let i = 0; i < 240 && !/type help/.test(await screen()); i++) await page.waitForTimeout(250);
  const ready = await run(
    'until [ -e /run/inksoc-wasi-up ] && [ -x /usr/local/sbin/grep ] && [ -d /run/inksoc-lazy ]; do busybox sleep 0.1; done',
    120000,
  );
  check(ready.rc === 0, `the page's programs are set up [${TAG}]`);
  setNet('down');
  await run("cd /tmp && printf 'b 1\\na 2\\n\\nab\\n' > f && busybox gzip -c f > f.gz && busybox sed s/2/3/ f > g");

  // 5 calls of each: the first one puts the ~100-byte stubs there, the next ones find them and no module
  for (const [cmd, plain] of [
    ['grep -c a f', 'busybox grep -c a f'],
    ['sort f', 'busybox sort f'],
    ['busybox cat f | gzip -c | busybox zcat', 'busybox cat f'],
  ]) {
    const all = [];
    for (let i = 0; i < 5; i++) all.push(await same(cmd, plain));
    const worst = Math.max(...all.map((x) => x.sec));
    const wrong = all.find((x) => !x.ok);
    check(!wrong, `no network, 5 times: ${(wrong || all[0]).text}`);
    check(worst < 5, `  slowest call ${worst.toFixed(2)} s (smaller is better, limit 5)`);
  }
  const stubs = await run('busybox wc -c /usr/local/bin/grep /usr/local/bin/sort /usr/local/bin/gzip');
  check(
    stubs.rc === 0 && /^\s*\d{2,3} total/m.test(stubs.out),
    'the three are stubs, so the calls did need the network',
  );

  // the other names of inksoc-fast, and what must reach BusyBox unchanged: empty and odd arguments, stdin, errors
  await run('apk add gawk diffutils hashtools findutils; for i in diff cmp; do apk add $i; done; clear', 120000);
  for (const c of [
    "grep -c '' f",
    "grep -n -e '' -e 'x  y' f",
    'grep zz f',
    'grep a no-such-file',
    'egrep "a|b" f',
    'fgrep ab f',
    "sort -t ' ' -k 2 f",
    'gunzip -c f.gz',
    'zcat f.gz',
    'md5sum f',
    'sha1sum f',
    'sha256sum f',
    'sha512sum f',
    `awk -v 'x=' '{ print x NF }' f`,
    'diff f g',
    'cmp f g',
    'find f g -name "f*"',
  ]) {
    const r = await same(c, 'busybox ' + c);
    check(r.ok, `no network: ${r.text}`);
  }
  // the names in inkwasi-busybox.js are those that go to inksoc-fast and that BusyBox has
  const links = await run(
      'for l in /usr/local/sbin/*; do case $(busybox readlink $l) in *inkfast) echo ${l##*/} ;; esac; done',
    ),
    applets = await run('busybox --list | busybox xargs'),
    has = new Set(applets.out.split(/\s+/)),
    names = /new Set\(\s*'([^']+)'/.exec(fs.readFileSync(path.join(root, 'inkwasi-busybox.js'), 'utf8'))[1].split(' '),
    due = links.out.split(/\s+/).filter((x) => has.has(x));
  check(
    due.length > 10 && due.sort().join() === names.sort().join(),
    `the page's list is the guest's: ${due.join(' ')}`,
  );
  const loop = await run('i=0; while [ $i -lt 20 ]; do grep -c a f; i=$((i+1)); done | busybox uniq -c');
  check(
    /^20 2$/.test(loop.out.trim()),
    `no network: 20 greps in a loop, ${(loop.sec / 20).toFixed(3)} s each (smaller is better): ${JSON.stringify(loop.out.slice(-80))}`,
  );
  const other = await run('apk add jq > /dev/null 2>&1; jq --version');
  check(
    other.rc === 127 && /mirror failed/.test(other.out),
    'no network: jq, not in BusyBox, still says why it cannot run',
  );

  // a network that takes the request and never answers
  setNet('silent');
  const first = await same('grep -c a f', 'busybox grep -c a f'),
    second = await same('grep -c a f', 'busybox grep -c a f');
  check(first.ok && first.sec < 8, `silent network: first grep ${first.sec.toFixed(1)} s (limit 8), ${first.text}`);
  check(
    second.ok && second.sec < 3,
    `silent network: second grep ${second.sec.toFixed(1)} s (limit 3), ${second.text}`,
  );

  setNet('up');
  await page.waitForTimeout(1000);
  for (const [cmd, re] of [
    ['grep -V', /GNU grep/],
    ['sort --version', /coreutils/],
    ['gzip --version', /InkShell WebAssembly gzip/],
  ]) {
    const r = await run(cmd);
    check(
      r.rc === 0 && re.test(r.out),
      `network back: ${cmd} is the WebAssembly one (${r.out.split('\n')[0].slice(0, 50)})`,
    );
  }
  setNet('down');
  const kept = await run('grep -V');
  check(/GNU grep/.test(kept.out), 'no network again: grep, used once online, stays the WebAssembly one');
} catch (e) {
  check(false, 'error: ' + String((e && e.message) || e).slice(0, 300));
}
const summary = `=== SUMMARY ===\nOFFLINE-GREP [${TAG}]: ${bad ? bad + ' FAIL' : 'OK'}, ${lines.length} checks\n${lines.join('\n')}\n`;
console.log(summary);
if (E.GITHUB_STEP_SUMMARY) fs.appendFileSync(E.GITHUB_STEP_SUMMARY, summary);
await ctx.close();
server.close();
process.exit(bad ? 1 : 0);
