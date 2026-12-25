// Run page.html in headless Chromium (Playwright) against serve.mjs and print its result.
// usage: [BROWSER=webkit] [PAGE=7zip.html] node chromium.mjs   (starts the server itself)
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const port = 8151;
const srv = spawn(process.execPath, [new URL('./serve.mjs', import.meta.url).pathname, String(port)], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
let result = '';
const done = new Promise((ok) =>
  srv.stdout.on('data', (d) => {
    const s = d.toString();
    process.stdout.write(s);
    result += s;
    if (/^\|.*sum_call/m.test(result) || /"error"|"suite":"7zip"/.test(result)) ok();
  }),
);
await new Promise((ok) => setTimeout(ok, 500));
const b = await engine.launch();
const p = await b.newPage();
p.on('console', (m) => console.log('[page]', m.text()));
await p.goto(`http://127.0.0.1:${port}/${process.env.PAGE || 'page.html'}?auto${process.env.QUERY || ''}`);
await done;
console.log(
  process.env.PAGE ? await p.textContent('#log') : (await p.textContent('#log')).split('\n').slice(0, 6).join('\n'),
);
await b.close();
srv.kill();
