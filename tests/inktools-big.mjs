// Item INKTOOLS-BIG (measure): how big a file InkTools (inktools/inktools.js: the whole file in memory, one Worker per run)
// handles on WebKit before the page dies or passes ~1 GB. Files are picked with the demo page's file input (disk-backed File,
// as on the iPad), then InkTools.run is called in the page: qpdf merge of two PDFs of N MB each, 7zz extract of a .zip with
// one N MB file. Per run: ok / error / tab crash, seconds, page PSS before and peak (WebContent process, sampled every
// 250 ms), peak rise per MB of input. Ends with === SUMMARY === (also in inktools-big-summary.txt).
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const WK = (process.env.BROWSER || 'webkit') === 'webkit';
const TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const SIZES = (process.env.SIZES || '100,250,500').split(',').map(Number);
const MB = 1048576;
const out = [];
let ok = true;
const line = (c, msg) => { out.push(`${c === null ? '    ' : c ? 'OK  ' : 'FAIL'} ${msg}`); console.log(out[out.length - 1]); if (c === false) ok = false; };

function web() { // the biggest web content process: total PSS (MB); same as tests/stab-big.mjs
  try {
    let best = 0, pid = 0;
    for (const l of execSync('ps -eo pid=,rss=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      if (!m || /\bnode\b/.test(m[3])) continue;
      if ((WK ? /WebProcess/ : /--type=renderer/).test(m[3]) && +m[2] > best) { best = +m[2]; pid = +m[1]; }
    }
    if (!pid) return 0;
    let pss = 0; for (const ln of fs.readFileSync('/proc/' + pid + '/smaps_rollup', 'utf8').split('\n')) { const p = /^Pss:\s+(\d+)/.exec(ln); if (p) pss += +p[1]; }
    return Math.round(pss / 1024);
  } catch (e) { return 0; }
}

// a one-page PDF that carries N MB of random bytes in an unused stream (qpdf copies it as is)
function bigPdf(file, mb, text) {
  const fd = fs.openSync(file, 'w'); let pos = 0; const off = [];
  const w = (s) => { const b = typeof s === 'string' ? Buffer.from(s, 'latin1') : s; fs.writeSync(fd, b); pos += b.length; };
  const s = `BT /F1 18 Tf 20 100 Td (${text}) Tj ET`;
  w('%PDF-1.4\n');
  off.push(pos); w('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  off.push(pos); w('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  off.push(pos); w('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /X 6 0 R >> >> >>\nendobj\n');
  off.push(pos); w(`4 0 obj\n<< /Length ${s.length} >>\nstream\n${s}\nendstream\nendobj\n`);
  off.push(pos); w('5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');
  off.push(pos); w(`6 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Length ${mb * MB} >>\nstream\n`);
  for (let i = 0; i < mb; i++) w(crypto.randomBytes(MB));
  w('\nendstream\nendobj\n');
  const x = pos;
  w(`xref\n0 7\n0000000000 65535 f \n` + off.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join(''));
  w(`trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`);
  fs.closeSync(fd);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkt-big-'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const f = path.join(ROOT, decodeURIComponent(u.pathname));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
});
await new Promise((r) => srv.listen(8132, r));

const pw = await import('playwright');
const browser = await pw[WK ? 'webkit' : 'chromium'].launch();
const failed = { merge: false, extract: false };

// one run in a fresh page: pick the files, call InkTools.run, sample the page's memory meanwhile
async function run(what, mb, files, prog, args) {
  const ctx = await browser.newContext(); const p = await ctx.newPage();
  let crashed = false; p.on('crash', () => { crashed = true; });
  await p.goto('http://localhost:8132/inktools/index.html');
  await p.evaluate((pr) => InkTools.run(pr, ['--version'], {}).then(() => 0, () => 0), prog); // download and compile once, outside the measure
  await p.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.id = 'bigfi'; document.body.append(i); }); // own input: the demo's #fi is cleared after a pick
  await p.setInputFiles('#bigfi', files);
  await p.waitForTimeout(3000);
  const base = web(); let peak = base;
  const iv = setInterval(() => { const v = web(); if (v > peak) peak = v; }, 250);
  const t0 = Date.now(); let r;
  try {
    r = await Promise.race([
      p.evaluate(async ([pr, a]) => {
        const files = {}; for (const f of document.getElementById('bigfi').files) files[f.name] = f;
        const x = await InkTools.run(pr, a, { files });
        const outs = Object.entries(x.files).filter(([n]) => !(n in files));
        return { code: x.code, n: Object.keys(files).length, err: x.stderr.replace(/\s+/g, ' ').slice(0, 160), outs: outs.map(([n, b]) => n + ' ' + Math.round(b.size / 1048576) + ' MB') };
      }, [prog, args]),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout 240 s')), 240000)),
    ]);
  } catch (e) { r = { code: -1, err: crashed ? 'tab crashed' : String(e.message || e).slice(0, 160) }; }
  clearInterval(iv);
  const s = (Date.now() - t0) / 1000, good = r.code === 0 && r.outs && r.outs.length > 0;
  if (!good) failed[what] = true;
  line(good ? true : null, `${what} ${mb} MB${what === 'merge' ? ' x2' : ''}: ${good ? 'ok' : 'NOT OK (' + (r.err || 'code ' + r.code) + (r.n != null ? ', ' + r.n + ' files in' : '') + ')'} in ${s.toFixed(1)} s, page PSS before ${base} MB, peak ${peak} MB (+${peak - base}, ${((peak - base) / (what === 'merge' ? 2 * mb : mb)).toFixed(2)} MB per MB in)${good ? '; out ' + r.outs.slice(0, 2).join(', ') : ''} ${TAG}`);
  await ctx.close().catch(() => {});
}

try {
  for (const mb of SIZES) {
    if (!failed.merge) {
      const a = path.join(dir, 'a.pdf'), b = path.join(dir, 'b.pdf'); bigPdf(a, mb, 'one'); bigPdf(b, mb, 'two');
      await run('merge', mb, [a, b], 'qpdf', ['--empty', '--pages', 'a.pdf', 'b.pdf', '--', 'merged.pdf']);
      fs.rmSync(a); fs.rmSync(b);
    }
    if (!failed.extract) {
      const d = path.join(dir, 'f.bin'); const fd = fs.openSync(d, 'w'); for (let i = 0; i < mb; i++) fs.writeSync(fd, crypto.randomBytes(MB)); fs.closeSync(fd);
      const z = path.join(dir, 'big.zip'); execSync(`cd ${dir} && zip -0 -q big.zip f.bin`); fs.rmSync(d);
      await run('extract', mb, [z], '7zz', ['x', '-y', '-oout', 'big.zip']);
      fs.rmSync(z);
    }
  }
} catch (e) { line(false, 'test ran: ' + String(e && e.message || e)); }
await browser.close().catch(() => {});
srv.close();
line(true, `largest ok: merge ${failed.merge ? 'below the first failure' : 'all sizes'}, extract ${failed.extract ? 'below the first failure' : 'all sizes'} (sizes ${SIZES.join(', ')} MB) ${TAG}`);
const sum = ['=== SUMMARY ===', ...out, `RESULT ${ok ? 'PASS' : 'FAIL'}`].join('\n');
fs.writeFileSync('inktools-big-summary.txt', sum + '\n');
console.log(sum);
process.exit(ok ? 0 : 1);
