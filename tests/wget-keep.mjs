// WGET-KEEP: the wget wrapper (overlay/usr/local/bin/wget) continues a dropped download, and never mixes it with an older file.
// Node + BusyBox on the host and a local HTTP server that drops connections; no page, no internet.
//   node tests/wget-keep.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';

const wrapper = path.resolve(import.meta.dirname, '..') + '/overlay/usr/local/bin/wget';
let ok = 0, fail = 0;
const lines = [];
const check = (c, name, got) => {
  c ? ok++ : fail++;
  const l = (c ? 'OK   ' : 'FAIL ') + name;
  lines.push(l); console.log(l + (c ? '' : '\n     got: ' + JSON.stringify(got)));
};
const N = 300000, DATA = Buffer.alloc(N); for (let i = 0; i < N; i++) DATA[i] = (i * 7 + (i >> 8)) & 255;
// /drop...: every answer is cut after 100,000 bytes. /ok...: whole. /404: not found. /deaf...: no Range, first answer cut.
let reqs = []; const seen = {};
const srv = http.createServer((q, s) => {
  const u = q.url, r = /bytes=(\d+)-/.exec(q.headers.range || ''); reqs.push(u + (r ? ' ' + r[1] : ''));
  seen[u] = (seen[u] || 0) + 1;
  if (/404/.test(u)) { s.writeHead(404, { 'content-length': 0 }); s.end(); return; }
  const deaf = /deaf/.test(u), a = r && !deaf ? +r[1] : 0;
  if (a >= N) { s.writeHead(416, { 'content-length': 0 }); s.end(); return; }
  s.writeHead(r && !deaf ? 206 : 200, { 'content-length': N - a, connection: 'close', ...(r && !deaf ? { 'content-range': `bytes ${a}-${N - 1}/${N}` } : {}) });
  if (/drop/.test(u) || (deaf && seen[u] === 1)) { const e = Math.min(N, a + 100000); s.write(DATA.subarray(a, e), () => e < N ? setTimeout(() => s.socket.destroy(), 20) : s.end()); } else s.end(DATA.subarray(a));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wgetkeep-'));
const env = { PATH: process.env.PATH, HOME: d, INKSOC_RETRY_WAIT: '0' };
const run = (args, opt = {}) => new Promise((res) => {
  reqs = []; const c = spawn('busybox', ['sh', wrapper, ...args], { cwd: d, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const o = []; let e = ''; c.stdout.on('data', (x) => o.push(x)); c.stderr.on('data', (x) => { e += x; });
  const t = setTimeout(() => c.kill('SIGKILL'), opt.ms || 20000);
  c.on('close', (rc) => { clearTimeout(t); res({ rc, out: Buffer.concat(o), err: e.slice(-300), reqs, cont: (e.match(/continuing where/g) || []).length }); });
});
const show = (r) => ({ rc: r.rc, bytes: r.out.length, err: r.err, reqs: r.reqs });
const file = (n) => { try { return fs.readFileSync(path.join(d, n)); } catch (e) { return Buffer.alloc(0); } };
const old = (n, len = 5000) => fs.writeFileSync(path.join(d, n), Buffer.alloc(len, 'o'));
const full = (n) => file(n).equals(DATA);
let r;

// 1. a dropped download is continued, however the options are written
for (const [name, args, f] of [
  ['-O FILE URL', ['-O', 'a1', base + '/drop1'], 'a1'],
  ['-qO FILE URL', ['-qO', 'a2', base + '/drop2'], 'a2'],
  ['-qOFILE URL', ['-qOa3', base + '/drop3'], 'a3'],
  ['URL -O FILE', [base + '/drop4', '-O', 'a4'], 'a4'],
  ['--output-document FILE', ['--output-document', 'a5', base + '/drop5'], 'a5'],
  ['URL', [base + '/drop6'], 'drop6'],
  ['-qP DIR URL', ['-qP', '.', base + '/drop7'], 'drop7'],
  ['-t 3 URL', ['-t', '3', base + '/drop8'], 'drop8'],
  ['-- URL', ['--', base + '/drop9'], 'drop9'],
  ['URL?query', [base + '/dropa?x=1'], 'dropa?x=1'],
  ['URL?query with a /', [base + '/drop/b?x=c/d'], 'd'],
  ['URL that ends in /', [base + '/dropdir/'], 'index.html'],
]) { r = await run(args); check(r.rc === 0 && full(f) && r.cont === 2, `dropped twice, continued: wget ${name}`, { ...show(r), size: file(f).length }); }
r = await run(['-O', 'b1', base + '/deaf']);
check(r.rc === 0 && full('b1'), 'a server without Range: starts again, the file is whole', { ...show(r), size: file('b1').length });

// 2. an older file is not a partial download
old('ok1'); r = await run([base + '/ok1']);
check(r.rc !== 0 && file('ok1').equals(Buffer.alloc(5000, 'o')) && r.cont === 0, 'wget URL, the file exists: an error, the old file unchanged', { ...show(r), size: file('ok1').length });
old('c1'); r = await run(['-O', 'c1', base + '/404']);
check(r.rc !== 0 && r.reqs.length === 1 && r.cont === 0 && file('c1').length === 5000, '-O over an old file, 404: one request, no "connection dropped"', show(r));
old('c2'); r = await run(['-O', 'c2', 'http://127.0.0.1:1/x']);
check(r.rc !== 0 && r.cont === 0 && file('c2').length === 5000, '-O over an old file, no connection: an error at once', show(r));
old('c3'); r = await run(['-O', 'c3', base + '/dropc']);
check(r.rc === 0 && full('c3'), '-O over an old file, dropped: the new file, whole', { ...show(r), size: file('c3').length });
old('c4', 200000); r = await run(['-O', 'c4', base + '/dropd']);
check(r.rc === 0 && full('c4'), '-O over an old larger file, dropped: the new file, whole', { ...show(r), size: file('c4').length });
fs.writeFileSync(d + '/dropc5', DATA.subarray(0, 50000)); r = await run(['-c', base + '/dropc5']);
check(r.rc === 0 && full('dropc5') && /50000/.test(r.reqs[0]), '-c asked by the user: the old file is continued', { ...show(r), size: file('dropc5').length });

// 3. stdout gets every byte once
for (const [name, args] of [['-qO- URL', ['-qO-', base + '/ok2']], ['-O - URL', ['-O', '-', base + '/ok2']], ['-q -O- URL', ['-q', '-O-', base + '/ok2']]]) {
  old('ok2'); r = await run(args); check(r.rc === 0 && r.out.equals(DATA), `stdout: wget ${name}`, show(r));
}
old('drope'); r = await run(['-qO-', base + '/drope']);
check(r.rc !== 0 && r.out.length === 100000 && r.reqs.length === 1, 'stdout, dropped, a file with that name here: an error, no byte twice', show(r));

// 4. never retried for ever
r = await run(['--spider', base + '/404']); check(r.rc !== 0 && r.reqs.length === 1, '--spider passes through', show(r));

fs.rmSync(d, { recursive: true, force: true }); srv.closeAllConnections(); srv.close();
console.log(['=== SUMMARY ===', ...lines.filter((l) => l.startsWith('FAIL')), `OK ${ok} FAIL ${fail}`].join('\n'));
process.exit(fail ? 1 : 0);
