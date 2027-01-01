// NO-WASI (owner's XeOS 01/01: every command after the first grep hung): a page that is not cross-origin isolated and has no service
// worker cannot run WebAssembly programs. Its Linux must use BusyBox's and Alpine's programs, and no command may wait for ever.
// The page is served as github.io does (no COOP/COEP) and the browser has no navigator.serviceWorker, as in XeOS.
// usage: BROWSER=webkit|chromium node tests/no-isolation.mjs     -> ends with === SUMMARY ===
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const pwm = await import(process.env.PW || 'playwright');
const pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER !== 'chromium';
const TAG = process.env.PLACE || (WK ? 'container-WebKit' : 'container-Chromium');
const PORT = +process.env.PORT || 8171;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
TYPES['.wasm'] = 'application/wasm';
const root = process.cwd();
const server = http
  .createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return res.writeHead(404).end();
    const size = fs.statSync(p).size;
    const head = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes' };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (!m) {
      res.writeHead(200, { ...head, 'content-length': size });
      return fs.createReadStream(p).pipe(res);
    }
    const a = m[1] ? +m[1] : size - +m[2];
    const b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...head, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    return fs.createReadStream(p, { start: a, end: b }).pipe(res);
  })
  .listen(PORT);

const rows = [];
const check = (ok, what) => {
  rows.push(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
  console.log(rows.at(-1));
  return ok;
};
const browser = await (WK ? pw.webkit : pw.chromium).launch();
const ctx = await browser.newContext({ serviceWorkers: 'block' });
const page = await ctx.newPage();
await page.addInitScript(() => {
  Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: () => undefined, configurable: true });
});
await page.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0&swap=0`);
await page.evaluate(() => w || document.getElementById('start').click());
await page.waitForFunction(() => bootTail === null && window.__uk?.vm && window.__uk.wasi !== 'starting', null, {
  timeout: 120000,
  polling: 300,
});
check(!(await page.evaluate(() => crossOriginIsolated)), 'the page is not isolated and has no service worker');

// a command in the guest beside the terminal, with the terminal's PATH
const PATHS = 'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin; ';
const run = (cmd, ms = 10000) =>
  page.evaluate(
    ([c, t]) =>
      Promise.race([
        window.__uk.vm
          .exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: t })
          .then((r) => (r.stdout + r.stderr).trim())
          .catch((e) => 'HUNG: ' + e.message),
        new Promise((r) => setTimeout(r, t + 2000, 'HUNG')),
      ]),
    [PATHS + cmd, ms],
  );
const expect = async (cmd, re, what, ms) => {
  const t = Date.now();
  const out = await run(cmd, ms);
  return check(re.test(out), `${what}, ${Date.now() - t} ms: ${out.replace(/\s+/g, ' ').slice(-150)}`);
};
const alive = await expect(
  "grep -m1 -E '^[^#].*/main/?$' /etc/apk/repositories",
  /^http.*main$/,
  'grep with $ (the one that hung)',
);
if (alive) {
  await expect(
    "printf 'b\\na\\n' | sort | tr '\\n' ' '; echo x | sha256sum | cut -c1-8",
    /^a b 73cb3858$/,
    'sort, sha256sum',
  );
  await expect('echo hello | gzip | gunzip; echo "1 2" | awk \'{print $2}\'', /^hello 2$|^hello\n2$/, 'gzip, awk');
  await expect(
    'winefex-setup',
    /apk add wine failed|needs about 1700 MB free/,
    'winefex-setup answers (no network, little disk here)',
    40000,
  );
  await expect(
    'apk add --simulate python3',
    /^(?![^]*WebAssembly build)/,
    'apk add python3: not the WebAssembly build',
    20000,
  );
  const stub =
    'rm /run/inksoc-no-wasi; INKSOC_MIRROR_ONLY=1 apk add -q jq 2>&1; touch /run/inksoc-no-wasi; [ -x /usr/local/bin/jq ] && echo stub';
  await expect(stub, /stub$/, 'a WebAssembly jq from an earlier visit', 20000);
  await expect('jq --version 2>&1; echo "exit $?"', /apk add --native jq\s+exit 126$/, 'it says what to do and ends');
  const native = 'printf \'#!/bin/sh\\necho "native $1 $V"\\n\' > /usr/bin/jq; chmod 755 /usr/bin/jq; V=env jq "a b"';
  await expect(native, /^native a b env$/, "with Alpine's jq installed, that one runs");
}
await browser.close();
server.close();
const good = rows.filter((r) => r.startsWith('OK')).length;
console.log(
  `\n=== SUMMARY ===\n[${TAG}] NO-ISOLATION\n${rows.join('\n')}\nRESULT ${good === rows.length ? 'OK' : 'FAIL'} ${good}/${rows.length}`,
);
process.exit(good === rows.length ? 0 : 1);
