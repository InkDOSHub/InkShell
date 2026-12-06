// Item INKTOOLS-BIG (measure) / INKTOOLS-OPFS (fix): how big a file InkTools (inktools/inktools.js) handles on WebKit and
// how much the page grows. INKTOOLS-BIG (whole files in memory) measured +7.3-7.8 MB per MB in for merge; with
// INKTOOLS-OPFS inputs are read in pieces and outputs go to OPFS: extract must stay under RISE MB at every size; merge
// keeps qpdf's own copy of the streams (round 2: ~2.4 MB per MB), so it must stay under MERGE MB per MB in. The output
// must be right (merged PDF has 2 pages; extracted file = first and last MB of the source). A size whose output does not
// fit 90% of the browser's disk quota (navigator.storage.estimate) is skipped and said. Files are picked with the demo page's file input (disk-backed File,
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
const SIZES = (process.env.SIZES || '100,300,800').split(',').map(Number);
const RISE = +(process.env.RISE || 400), MERGE = +(process.env.MERGE || 3);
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
const failed = { merge: false, extract: false };

// one run in a fresh page: pick the files, call InkTools.run, sample the page's memory meanwhile
let quota = 0;
async function run(what, mb, files, prog, args, src) {
  // a persistent profile: WebKit's ephemeral contexts are like a private window (no OPFS)
  const ctx = await pw[WK ? 'webkit' : 'chromium'].launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'inkt-prof-')));
  const p = ctx.pages()[0] || await ctx.newPage();
  let crashed = false; p.on('crash', () => { crashed = true; });
  await p.goto('http://localhost:8132/inktools/index.html');
  if (!quota) { quota = await p.evaluate(async () => { try { return Math.round(((await navigator.storage.estimate()).quota || 0) / 1048576); } catch (e) { return 0; } }); line(null, `browser disk quota ${quota} MB ${TAG}`); }
  const outMb = what === 'merge' ? 2 * mb : mb;
  if (quota && outMb > 0.9 * quota) { line(null, `${what} ${mb} MB: skipped, output ${outMb} MB > 90% of the disk quota ${quota} MB ${TAG}`); await ctx.close().catch(() => {}); return; }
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
        const pg = []; const x = await InkTools.run(pr, a, { files, onRun: (d, t) => pg.push(Math.round(100 * d / t)) });
        const outs = Object.entries(x.files).filter(([n]) => !(n in files));
        window.__out = outs.length ? outs[0][1] : null;
        return { code: x.code, prog: pg.length + ' updates, last ' + (pg.length ? pg[pg.length - 1] : '-') + '%', disk: x.disk, why: x.why, n: Object.keys(files).length, err: x.stderr.replace(/\s+/g, ' ').slice(0, 160), outs: outs.map(([n, b]) => n + ' ' + Math.round(b.size / 1048576) + ' MB') };
      }, [prog, args]),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout 420 s')), 420000)),
    ]);
  } catch (e) { r = { code: -1, err: crashed ? 'tab crashed' : String(e.message || e).slice(0, 160) }; }
  clearInterval(iv);
  const s = (Date.now() - t0) / 1000; let good = r.code === 0 && r.outs && r.outs.length > 0, chk = '';
  if (good) { // is the output right? (read back from the output Blob, in the page)
    try {
      if (what === 'merge') {
        const n = await p.evaluate(async () => (await InkTools.run('qpdf', ['--show-npages', 'm.pdf'], { files: { 'm.pdf': window.__out } })).stdout.trim());
        chk = 'pages ' + n; good = n === '2';
      } else {
        const ends = await p.evaluate(async () => { const b = window.__out, M = 1048576; const h = async (x) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await x.arrayBuffer()))].map((v) => v.toString(16).padStart(2, '0')).join('').slice(0, 16); return [b.size, await h(b.slice(0, M)), await h(b.slice(b.size - M))]; });
        const fd = fs.openSync(src, 'r'), a = Buffer.alloc(MB), z = Buffer.alloc(MB); fs.readSync(fd, a, 0, MB, 0); fs.readSync(fd, z, 0, MB, mb * MB - MB); fs.closeSync(fd);
        const hx = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
        good = ends[0] === mb * MB && ends[1] === hx(a) && ends[2] === hx(z); chk = 'bytes ' + (good ? 'same' : 'DIFFERENT');
      }
    } catch (e) { good = false; chk = 'check failed: ' + String(e.message || e).slice(0, 80); }
  }
  const low = what === 'merge' ? (peak - base) / (2 * mb) <= MERGE : peak - base <= RISE;
  if (!good) failed[what] = true;
  line(good && low, `${what} ${mb} MB${what === 'merge' ? ' x2' : ''}: ${good ? 'ok' : 'NOT OK (' + (r.err || 'code ' + r.code) + (r.n != null ? ', ' + r.n + ' files in' : '') + ')'} in ${s.toFixed(1)} s, page PSS before ${base} MB, peak ${peak} MB (+${peak - base}${low ? '' : ' > limit'}, ${((peak - base) / (what === 'merge' ? 2 * mb : mb)).toFixed(2)} MB per MB in)${r.outs ? '; out ' + r.outs.slice(0, 2).join(', ') + ', progress ' + r.prog + ', disk ' + (r.disk ? 'yes' : 'NO' + (r.why ? ' (' + r.why.slice(0, 90) + ')' : '')) + ', ' + chk : ''} ${TAG}`);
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
      const z = path.join(dir, 'big.zip'); execSync(`cd ${dir} && zip -0 -q big.zip f.bin`);
      await run('extract', mb, [z], '7zz', ['x', '-y', '-oout', 'big.zip'], d);
      fs.rmSync(z); fs.rmSync(d);
    }
  }
} catch (e) { line(false, 'test ran: ' + String(e && e.message || e)); }
srv.close();
line(!failed.merge && !failed.extract, `largest ok: merge ${failed.merge ? 'below the first failure' : 'all sizes'}, extract ${failed.extract ? 'below the first failure' : 'all sizes'} (sizes ${SIZES.join(', ')} MB) ${TAG}`);
const sum = ['=== SUMMARY ===', ...out, `RESULT ${ok ? 'PASS' : 'FAIL'}`].join('\n');
fs.writeFileSync('inktools-big-summary.txt', sum + '\n');
console.log(sum);
process.exit(ok ? 0 : 1);
