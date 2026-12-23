// Item EXEC-SELF: in Claude Code's shell `grep` and `find` start Claude Code's own program under another name. On an iPad that
// answered "Function not implemented". This runs the same starts in the real page, with the disk in OPFS and the engine in a Worker.
// usage: sh tests/exec-self/kit.sh DIR; BROWSER=webkit|chromium node tests/exec-self.mjs DIR   (repo root; PW = path of playwright)
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const playwright = await import(process.env.PW || 'playwright');
const kit = path.resolve(process.argv[2]);
const root = process.cwd();
const name = process.env.BROWSER || 'chromium';
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
};
const checks = [];

function serve(req, res) {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(root, url);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
  const size = fs.statSync(file).size;
  const head = {
    'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
  };
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  if (!range) {
    res.writeHead(200, { ...head, 'content-length': size });
    return fs.createReadStream(file).pipe(res);
  }
  const start = +range[1];
  const end = range[2] ? Math.min(+range[2], size - 1) : size - 1;
  res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
  return fs.createReadStream(file, { start, end }).pipe(res);
}

const check = (ok, text) => {
  checks.push(!!ok);
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${text} [${name}]`);
};

const server = http.createServer(serve).listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'exec-self-'));
const context = await playwright[name].launchPersistentContext(profile, {});
const page = await context.newPage();
page.on('console', (m) => {
  if (/data disk|kwdisk|not implemented|rror/.test(m.text())) console.log('[page] ' + m.text().slice(0, 250));
});

const screen = () =>
  page.evaluate(() => {
    const buffer = term.buffer.active;
    let text = '';
    for (let i = 0; i < buffer.length; i++)
      text += (buffer.getLine(i).isWrapped ? '' : '\n') + buffer.getLine(i).translateToString(true);
    return text;
  });

// waits for the end; the guest's lines are printed as they come, with the seconds, so a run that stops shows where
async function waitFor(pattern, ms) {
  const start = Date.now();
  let shown = 0;
  for (;;) {
    const lines = (await screen()).trim().split('\n');
    const done = pattern.test(lines.join('\n'));
    const ready = done ? lines.length : lines.length - 1;
    for (; shown < ready; shown++)
      console.log(`${Math.round((Date.now() - start) / 1000)} s | ${lines[shown].slice(0, 300)}`);
    if (done || Date.now() - start > ms) return;
    await page.waitForTimeout(1000);
  }
}

const query = process.env.QUERY || 'dataopfs=1&net=0';
await page.goto(`http://localhost:${server.address().port}/index.html?engine=unkernel&${query}`);
await page.waitForTimeout(1000);
await page.evaluate(() => {
  if (!w) $('start').click();
});
await page.waitForFunction(() => !!w && bootTail === null, null, { timeout: 180000 });
await page.waitForTimeout(6000);
// The kit (475 MB) is read in place, as a folder the user mounts: copied, it did not fit in the disk that CI's WebKit allows.
fs.copyFileSync('tests/exec-self/guest.sh', path.join(kit, 'guest.sh'));
await page.setInputFiles('#mountdir', kit);
const folder = '/mnt/' + path.basename(kit);
const script = `${folder}/guest.sh`;
await page.evaluate(
  (line) => term.paste(line),
  `clear; until [ -s ${script} ]; do sleep 1; done; sh ${script} ${folder}\n`,
);
await waitFor(/EXEC-SELF-END/, 600000);
const text = await screen();

for (const way of ['direct', 'renamed', 'subshell', 'pipe', 'find', 'status', 'redirect', 'missing']) {
  const good = (new RegExp(`WAY ${way}: (\\d+) of 15`).exec(text) || [])[1];
  check(good === '15', `started from bash, ${way}: ${good || 'no'} of 15`);
}
check(/BASH \S+ \d+ 0061736d/.test(text) && !/BASH replaced/.test(text), '/bin/bash is the WebAssembly bash');
const lines = (/TOOL lines ([1-9]\d*) (\d+) (\d+)/.exec(text) || []).slice(1).join(' ');
check(lines === '10 10 10', `Claude Code's own grep, grep in a pipe, find: ${lines || 'no answer'} of 10 each`);
check(lines && /TOOL not implemented: 0/.test(text), 'no "Function not implemented" in its shell');
await context.close();
fs.rmSync(profile, { recursive: true, force: true });
const failed = checks.filter((ok) => !ok).length;
console.log(
  `=== SUMMARY ===\nEXEC-SELF ${name}: ${checks.length - failed} of ${checks.length}\nRESULT ${failed ? 'FAIL' : 'OK'}`,
);
process.exit(failed ? 1 : 0);
