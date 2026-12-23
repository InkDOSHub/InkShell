// item ECHO-NL: a long command line pasted on a narrow screen (iPhone) must wrap only at the screen's edge.
// Checks the rows of the typed line in the terminal buffer: wrapped by xterm (isWrapped) vs a line break the shell wrote.
// usage: BROWSER=webkit node tests/echo-nl.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8140);
const checks = []; let err = '';
const ok = (name, pass, info) => { checks.push({ name, pass: !!pass, info }); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${info}`); };
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'enl-')), { viewport: { width: 390, height: 800 } });
const p = ctx.pages()[0] || await ctx.newPage();
p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
p.on('dialog', (d) => d.accept().catch(() => {}));
const rows = () => p.evaluate(() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); o.push({ t: l.translateToString(true), w: l.isWrapped }); } return { o, cols: term.cols }; });
const CMD = `printf '#include <stdio.h>\\nint main(void){printf("hi %%d\\\\n",6*7);return 0;}\\n' > /tmp/h.c; echo LEN=\${#PWD}; cat /tmp/h.c | wc -l; echo DONE-\$((40+2))`;
try {
  await p.goto(`http://localhost:8140/index.html?engine=unkernel`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  await p.evaluate(() => send('true\r')); await p.waitForTimeout(4000); // the start tip line is printed after the first prompt
  for (const [name, how] of [['typed as a paste (one chunk)', 'paste'], ['typed key by key', 'keys']]) {
    await p.evaluate(() => term.clear());
    await p.evaluate(() => send('clear\r')); await p.waitForTimeout(1500);
    if (how === 'paste') await p.evaluate((t) => term.paste(t), CMD);
    else for (const ch of CMD) await p.evaluate((c) => send(c), ch);
    await p.waitForTimeout(2000);
    const before = await rows();
    await p.evaluate(() => send('\r'));
    await p.waitForTimeout(3000);
    const after = await rows();
    const out = after.o.map((r) => r.t).join('\n');
    // the typed line: from the prompt row to the row before the output
    const i0 = before.o.findIndex((r) => r.t.includes('printf')), lines = before.o.slice(i0).filter((r, i, a) => i === 0 || r.t || a.slice(i).some((x) => x.t));
    const hard = lines.slice(1).filter((r) => r.t && !r.w).length;
    // what the copy key gives (wrapped rows joined, as app/keys.js does): the command must be one line
    const copied = await p.evaluate(() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); const t = l.translateToString(true); if (l.isWrapped && o.length) o[o.length - 1] += t; else o.push(t); } return o.join('\n'); });
    const one = copied.split('\n').some((l) => l.endsWith(CMD));
    console.log(`--- ${name}: cols ${before.cols}\n` + lines.map((r) => `${r.w ? 'w' : 'H'}|${r.t}`).join('\n'));
    ok(`${name}: wraps at the edge, copies as one line`, hard === 0 && one && /DONE-42/.test(out) && /^2$/m.test(out), `cols ${before.cols}, rows ${lines.length}, breaks written by the shell ${hard}, copied as one line ${one}, ran ${/DONE-42/.test(out)}`);
  }
  // editing across the edge: the shell moves the cursor up and down rows; the line it runs and the screen must agree
  const copyText = () => p.evaluate(() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); const t = l.translateToString(true); if (l.isWrapped && o.length) o[o.length - 1] += t; else o.push(t); } return o.join('\n'); });
  const E = 'echo AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA-END';
  await p.evaluate(() => term.clear()); await p.evaluate(() => send('clear\r')); await p.waitForTimeout(1500);
  await p.evaluate((t) => term.paste(t), E); await p.waitForTimeout(1500);
  for (let i = 0; i < 50; i++) await p.evaluate(() => send('\x1b[D')); // 50 x Left: back across a row edge
  await p.evaluate(() => send('X')); await p.waitForTimeout(300);
  for (let i = 0; i < 3; i++) await p.evaluate(() => send('\x7f')); // backspace 3 (the X and two A)
  await p.waitForTimeout(1000);
  let scr = await copyText();
  const want = E.slice(0, E.length - 50 - 2) + E.slice(E.length - 50);
  const shown = scr.split('\n').some((l) => l.endsWith(want));
  await p.evaluate(() => send('\r')); await p.waitForTimeout(2000);
  scr = await copyText();
  const ranOk = scr.split('\n').some((l) => l === want.slice(5));
  ok('edit across the edge (Left x50, insert, backspace)', shown && ranOk, `screen shows the edited line ${shown}, shell ran it ${ranOk}`);
  await p.evaluate(() => term.clear()); await p.evaluate(() => send('clear\r')); await p.waitForTimeout(1500);
  await p.evaluate(() => send('\x1b[A\x1b[A')); await p.waitForTimeout(1500); // Up twice (the last command was clear): the long line again
  scr = await copyText();
  ok('history (Up) redraws it as one line', scr.split('\n').some((l) => l.endsWith(want)), scr.split('\n').filter((l) => l.includes('END')).join(' | ').slice(0, 120));
  await p.evaluate(() => send('\x15')); // Ctrl-U: drop it
  // program output is untouched: a full row then a newline, and CRLF text, stay separate lines
  await p.evaluate(() => term.clear()); await p.evaluate(() => send('clear\r')); await p.waitForTimeout(1500);
  await p.evaluate(() => send('c=$(stty size | cut -d" " -f2); printf "%${c}s\\n" FULL; echo NEXT; printf "a\\r\\nb\\r\\n"\r')); await p.waitForTimeout(2500);
  const rws = (await rows()).o;
  const iF = rws.findIndex((r) => /^ +FULL$/.test(r.t));
  const sep = iF >= 0 && rws[iF + 1].t === 'NEXT' && !rws[iF + 1].w && rws.some((r, i) => r.t === 'a' && rws[i + 1] && rws[i + 1].t === 'b' && !rws[i + 1].w);
  ok('program output untouched (full row + newline, CRLF lines)', sep, rws.slice(Math.max(0, iF), iF + 4).map((r) => `${r.w ? 'w' : 'H'}|${r.t.trim()}`).join(' '));
} catch (e) { err = String(e && e.stack || e).slice(0, 300); }
const good = checks.filter((c) => c.pass).length, all = !err && checks.length > 0 && good === checks.length;
const sum = ['=== SUMMARY ===', `${TAG} ECHO-NL: a long pasted line on a 390 px screen`, ...checks.map((c) => `${c.pass ? 'OK  ' : 'FAIL'} ${c.name}: ${c.info}`),
  `RESULT ${all ? 'OK' : 'FAIL'} ${good}/${checks.length}${err ? '; ERROR ' + err : ''}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await ctx.close(); srv.close(); process.exit(all ? 0 : 1);
