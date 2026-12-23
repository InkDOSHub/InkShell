// JS-JIT in the page: the cases of js-cases.mjs with the guest command `js`, in Chromium or WebKit (Safari's engine).
// js-jit.mjs runs the same cases in Node, and also compares the speed with qjs.
// usage: BROWSER=webkit node tests/js-page.mjs
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { runCases } from './js-cases.mjs';

const playwright = await import(process.env.PW || 'playwright');
const browser = process.env.BROWSER === 'chromium' ? 'chromium' : 'webkit';
const PORT = 8157;
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
};

const root = process.cwd();
const server = http.createServer((request, response) => {
  const file = path.join(root, decodeURIComponent(new URL(request.url, 'http://x').pathname));
  if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    response.writeHead(404).end();
    return;
  }
  const size = fs.statSync(file).size;
  const type = TYPES[path.extname(file)] || 'application/octet-stream';
  const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || '');
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  headers['content-length'] = end - start + 1;
  if (range) headers['content-range'] = `bytes ${start}-${end}/${size}`;
  response.writeHead(range ? 206 : 200, headers);
  fs.createReadStream(file, { start, end }).pipe(response);
});
server.listen(PORT);

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'js-page-'));
const context = await playwright[browser].launchPersistentContext(profile, { viewport: { width: 900, height: 700 } });
let results = [];
let problem = '';
try {
  const page = context.pages()[0] || (await context.newPage());
  page.on('pageerror', (e) => console.log('page error:', String(e).slice(0, 200)));
  page.on('dialog', (dialog) => dialog.accept().catch(() => {}));
  await page.goto(`http://localhost:${PORT}/index.html?engine=unkernel`);
  await page.evaluate(() => {
    if (!w) $('start').click();
  });
  await page.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await page.waitForTimeout(3000); // the overlay's setup ends after the first prompt

  const exec = (command, input = '') =>
    page.evaluate(
      async ([shell, text]) => {
        const options = { user: 'root', cwd: '/root', timeout: 60000, input: new TextEncoder().encode(text) };
        const { stdout, stderr, exitCode } = await window.__uk.vm.exec('sh', ['-c', shell], options);
        return { stdout, stderr, exitCode };
      },
      [`. /etc/profile; ${command}`, input],
    );
  results = await runCases(exec);
} catch (e) {
  problem = String(e?.stack || e).slice(0, 400);
}
await context.close();
server.close();

const good = results.filter((r) => r.pass).length;
const allGood = !problem && results.length > 0 && good === results.length;
const summary = [
  '=== SUMMARY ===',
  `JS-JIT cases in the page [${browser}]`,
  ...results.map((r) => (r.pass ? `OK   ${r.name}` : `FAIL ${r.name}: ${r.why}`)),
  `RESULT ${allGood ? 'OK' : 'FAIL'} ${good}/${results.length}${problem ? `; ERROR ${problem}` : ''}`,
].join('\n');
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${summary}\n\`\`\`\n`);
}
process.exit(allGood ? 0 : 1);
