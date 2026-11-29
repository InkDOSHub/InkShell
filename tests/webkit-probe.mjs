// Item M8: does the CI WebKit (and Chromium) have what the unkernel engine needs?
// Prints JSPI, memory64, SharedArrayBuffer/crossOriginIsolated (with and without COOP/COEP),
// OPFS quota, showDirectoryPicker, performance.memory. Detect only, never fails on a "no".
import http from 'node:http';
import fs from 'node:fs';
import pw from 'playwright';

const html = '<!doctype html><meta charset=utf-8><title>probe</title>';
const srv = http.createServer((req, res) => {
  const h = { 'content-type': 'text/html' };
  if (req.url.startsWith('/coi')) { h['cross-origin-opener-policy'] = 'same-origin'; h['cross-origin-embedder-policy'] = 'require-corp'; }
  res.writeHead(200, h); res.end(html);
}).listen(0);
const port = srv.address().port;

async function probe() {
  const r = {};
  r.jspi = typeof WebAssembly.Suspending === 'function' && typeof WebAssembly.promising === 'function';
  // memory section with flags 0x04 (memory64), min 1 page
  r.memory64 = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 4, 1]));
  try { new WebAssembly.Memory({ initial: 1, address: 'i64' }); r.memory64_js = true; } catch { r.memory64_js = false; }
  r.sab = typeof SharedArrayBuffer === 'function';
  r.crossOriginIsolated = self.crossOriginIsolated === true;
  r.showDirectoryPicker = typeof self.showDirectoryPicker === 'function';
  r.opfs = !!(navigator.storage && navigator.storage.getDirectory);
  try { const e = await navigator.storage.estimate(); r.quotaMB = Math.round(e.quota / 1048576); } catch { r.quotaMB = null; }
  r.perfMemory = !!performance.memory;
  r.measureUserAgentSpecificMemory = typeof performance.measureUserAgentSpecificMemory === 'function';
  r.wasmExceptions = typeof WebAssembly.Tag === 'function';
  r.ua = navigator.userAgent;
  return r;
}

const rows = [];
for (const name of ['webkit', 'chromium']) {
  const browser = await pw[name].launch();
  for (const path of ['/', '/coi']) {
    const page = await browser.newPage();
    await page.goto(`http://localhost:${port}${path}`);
    const r = await page.evaluate(probe);
    r.browser = `${name} ${browser.version()}`; r.headers = path === '/coi' ? 'COOP+COEP' : 'none';
    console.log(JSON.stringify(r));
    rows.push(r);
    await page.close();
  }
  await browser.close();
}
srv.close();
const keys = ['jspi', 'memory64', 'memory64_js', 'sab', 'crossOriginIsolated', 'showDirectoryPicker', 'opfs', 'quotaMB', 'perfMemory', 'measureUserAgentSpecificMemory', 'wasmExceptions'];
let md = `| browser | headers | ${keys.join(' | ')} |\n|${'---|'.repeat(keys.length + 2)}\n`;
for (const r of rows) md += `| ${r.browser} | ${r.headers} | ${keys.map((k) => r[k]).join(' | ')} |\n`;
console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### M8 WebKit probe (Playwright ${process.env.PW})\n\n${md}\n`);
