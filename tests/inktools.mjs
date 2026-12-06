// INKTOOLS1: qpdf, ImageMagick and 7-Zip of the WebAssembly catalog without Linux (inktools/). Part 1 in node: the WASI core
// (inktools/inktools-core.js) runs each program on files in memory. Part 2 in a browser (BROWSER=webkit|chromium): the demo
// page inktools/index.html merges two PDFs picked with the file input, through inktools.js (fetch + SHA-256 + Worker).
// Ends with a short === SUMMARY === block (also in inktools-summary.txt).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const TAG = '[CI-' + (process.env.BROWSER === 'chromium' ? 'Chromium' : 'WebKit') + ']';
const lines = [];
let fail = 0;
const check = (ok, name, extra = '') => { if (!ok) fail++; const l = (ok ? 'OK   ' : 'FAIL ') + name; lines.push(l); console.log(l + (ok || !extra ? '' : '\n  ' + String(extra).slice(0, 600))); };

// a one-page PDF with a correct xref table
function pdf(text) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const s = `BT /F1 18 Tf 20 100 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${s.length} >>\nstream\n${s}\nendstream`;
  let out = '%PDF-1.4\n'; const off = [];
  objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + off.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

// ---- part 1: node ----
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'inktools/inktools-core.js'), 'utf8'));
const mod = (n) => new WebAssembly.Module(fs.readFileSync(path.join(ROOT, 'inktools/mods', n)));
const td = new TextDecoder();
const t0 = Date.now();
try {
  const q = mod('qpdf.wasm');
  let r = globalThis.InkWasi.run(q, { args: ['qpdf', '--empty', '--pages', 'a.pdf', 'in/b b.pdf', '--', 'merged.pdf'], files: { 'a.pdf': pdf('one'), 'in/b b.pdf': pdf('two') } });
  check(r.code === 0 && r.files['merged.pdf'] && td.decode(r.files['merged.pdf'].slice(0, 5)) === '%PDF-', 'node qpdf: merge 2 PDFs (one in a folder, a name with a space)', JSON.stringify({ code: r.code, err: td.decode(r.stderr), files: Object.keys(r.files) }));
  const merged = r.files['merged.pdf'];
  r = globalThis.InkWasi.run(q, { args: ['qpdf', '--show-npages', 'm.pdf'], files: { 'm.pdf': merged || new Uint8Array(0) } });
  check(r.code === 0 && td.decode(r.stdout).trim() === '2', 'node qpdf: the merged PDF has 2 pages', td.decode(r.stdout) + td.decode(r.stderr));
  r = globalThis.InkWasi.run(q, { args: ['qpdf', 'm.pdf', '--split-pages', 'p.pdf'], files: { 'm.pdf': merged || new Uint8Array(0) } });
  check(r.code === 0 && Object.keys(r.files).length === 2, 'node qpdf: split into single pages', JSON.stringify({ code: r.code, files: Object.keys(r.files), err: td.decode(r.stderr) }));
  // TOOLS-APP2: "Add a password" (AES-256 needs /dev/urandom) and "Remove a password"
  r = globalThis.InkWasi.run(q, { args: ['qpdf', '--encrypt', '--user-password=pw', '--owner-password=pw', '--bits=256', '--', 'm.pdf', 'l.pdf'], files: { 'm.pdf': merged || new Uint8Array(0) } });
  const locked = r.files['l.pdf'];
  check(r.code === 0 && locked && !Object.keys(r.files).some((k) => k.startsWith('dev/')), 'node qpdf: add a password (AES-256)', td.decode(r.stderr));
  r = globalThis.InkWasi.run(q, { args: ['qpdf', '--password=pw', '--decrypt', 'l.pdf', 'u.pdf'], files: { 'l.pdf': locked || new Uint8Array(0) } });
  const r2 = globalThis.InkWasi.run(q, { args: ['qpdf', '--show-npages', 'l.pdf'], files: { 'l.pdf': locked || new Uint8Array(0) } });
  check(r.code === 0 && r.files['u.pdf'] && r2.code !== 0, 'node qpdf: the locked PDF needs the password; remove it', td.decode(r.stderr) + ' / ' + td.decode(r2.stderr).slice(0, 80));
  r = globalThis.InkWasi.run(q, { args: ['qpdf', 'missing.pdf', 'x.pdf'] });
  check(r.code !== 0 && /missing\.pdf/.test(td.decode(r.stderr)), 'node qpdf: a missing file is an error, not a crash', td.decode(r.stderr));

  const m = mod('magick.wasm');
  r = globalThis.InkWasi.run(m, { args: ['magick', '-size', '16x16', 'xc:red', 'red.png'] });
  const png = r.files['red.png'];
  check(r.code === 0 && png && png[1] === 0x50 && png[2] === 0x4e, 'node magick: make a PNG', JSON.stringify({ code: r.code, err: td.decode(r.stderr) }));
  r = globalThis.InkWasi.run(m, { args: ['magick', 'red.png', 'red.jpg'], files: { 'red.png': png || new Uint8Array(0) } });
  const jpg = r.files['red.jpg'];
  check(r.code === 0 && jpg && jpg[0] === 0xff && jpg[1] === 0xd8, 'node magick: PNG to JPG', JSON.stringify({ code: r.code, err: td.decode(r.stderr) }));
  r = globalThis.InkWasi.run(m, { args: ['magick', 'red.png', 'red.jpg', 'both.pdf'], files: { 'red.png': png || new Uint8Array(0), 'red.jpg': jpg || new Uint8Array(0) } });
  check(r.code === 0 && r.files['both.pdf'] && td.decode(r.files['both.pdf'].slice(0, 5)) === '%PDF-', 'node magick: images to one PDF', JSON.stringify({ code: r.code, err: td.decode(r.stderr) }));

  const z = mod('7zz.wasm');
  r = globalThis.InkWasi.run(z, { args: ['7zz', 'a', '-tzip', 'f.zip', 'red.png', 'docs'], files: { 'red.png': png || new Uint8Array(0), 'docs/a.pdf': pdf('x') } });
  const zip = r.files['f.zip'];
  check(r.code === 0 && zip && zip[0] === 0x50 && zip[1] === 0x4b, 'node 7zz: zip a file and a folder', JSON.stringify({ code: r.code, out: td.decode(r.stdout).slice(-300), err: td.decode(r.stderr) }));
  r = globalThis.InkWasi.run(z, { args: ['7zz', 'x', '-y', '-oout', 'f.zip'], files: { 'f.zip': zip || new Uint8Array(0) } });
  check(r.code === 0 && r.files['out/red.png'] && r.files['out/docs/a.pdf'], 'node 7zz: extract it again (folders kept)', JSON.stringify({ code: r.code, files: Object.keys(r.files), err: td.decode(r.stderr) }));
  // INKTOOLS-OPFS: a Blob input read in pieces (readBlob) and a >4 MB output in blocks of a disk store (a fake sync handle)
  let disk = new Uint8Array(0);
  const store = { truncate(n) { if (n > disk.length) { const d = new Uint8Array(n); d.set(disk); disk = d; } else disk = disk.slice(0, n); },
    write(v, o) { if (o.at + v.length > disk.length) this.truncate(o.at + v.length); disk.set(v, o.at); return v.length; },
    read(v, o) { const s = disk.subarray(o.at, o.at + v.length); v.set(s); return s.length; } };
  const big = new Uint8Array(6 << 20); for (let o = 0; o < big.length; o += 65536) crypto.getRandomValues(big.subarray(o, o + 65536));
  const blobs = new Map(); const bb = new Blob([big]); blobs.set(bb, big); let reads = 0;
  const readBlob = (b, st, en) => { reads++; return blobs.get(b).slice(st, en); };
  const prog = [];
  r = globalThis.InkWasi.run(z, { args: ['7zz', 'a', '-tzip', '-mx0', 'b.zip', 'big.bin'], files: { 'big.bin': bb }, readBlob, store, onRead: (d, t) => prog.push([d, t]) });
  const pl = prog[prog.length - 1] || [0, 1];
  check(prog.length >= 1 && pl[0] === pl[1] && pl[1] === big.length && prog.every((x, i) => !i || x[0] >= prog[i - 1][0]), 'node core: onRead progress rises to the input size (INKTOOLS-PROGRESS)', JSON.stringify(prog.slice(-4)));
  const bz = r.files['b.zip'];
  const blocksOk = bz && bz.blocks && bz.size > big.length;
  const zb = blocksOk ? new Uint8Array(bz.size) : new Uint8Array(0);
  if (blocksOk) bz.blocks.forEach((at, i) => zb.set(disk.subarray(at, at + Math.min(bz.block, bz.size - i * bz.block)), i * bz.block));
  check(r.code === 0 && blocksOk && reads > 1, 'node core: Blob input read in pieces, 6 MB zip written to disk blocks', JSON.stringify({ code: r.code, out: bz && Object.keys(bz), reads, err: td.decode(r.stderr).slice(-200) }));
  disk = new Uint8Array(0); const zbb = new Blob([zb]); blobs.set(zbb, zb);
  r = globalThis.InkWasi.run(z, { args: ['7zz', 'x', '-y', '-oout', 'b.zip'], files: { 'b.zip': zbb }, readBlob, store });
  const ob = r.files['out/big.bin']; let same = !!(ob && ob.blocks && ob.size === big.length);
  if (same) ob.blocks.forEach((at, i) => { const n = Math.min(ob.block, ob.size - i * ob.block); if (Buffer.compare(Buffer.from(disk.subarray(at, at + n)), Buffer.from(big.subarray(i * ob.block, i * ob.block + n)))) same = false; });
  check(r.code === 0 && same, 'node core: extract it from disk blocks back to disk blocks, same bytes', JSON.stringify({ code: r.code, files: Object.keys(r.files), err: td.decode(r.stderr).slice(-200) }));
} catch (e) { check(false, 'node part ran', e && e.stack); }
const nodeMs = Date.now() - t0;

// ---- part 2: the demo page in a browser ----
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.pdf': 'application/pdf' };
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const f = path.join(ROOT, decodeURIComponent(u.pathname));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
});
await new Promise((r) => srv.listen(8131, r));
let pageMs = 0;
if (process.env.BROWSER) {
  let browser;
  try {
    const pw = await import('playwright');
    browser = await pw[process.env.BROWSER].launch();
    const p = await browser.newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('http://localhost:8131/inktools/index.html');
    const dir = fs.mkdtempSync('/tmp/inkt-'); fs.writeFileSync(dir + '/one.pdf', pdf('one')); fs.writeFileSync(dir + '/two.pdf', pdf('two'));
    await p.setInputFiles('#fi', [dir + '/one.pdf', dir + '/two.pdf']);
    await p.selectOption('#act', 'merge');
    const t1 = Date.now();
    await p.click('#go');
    await p.waitForFunction(() => window.__inktoolsLast, null, { timeout: 120000 });
    pageMs = Date.now() - t1;
    const last = await p.evaluate(() => window.__inktoolsLast);
    check(!last.bad && last.names.includes('merged.pdf'), `page: merge 2 picked PDFs into merged.pdf, ${pageMs} ms with the download ${TAG}`, JSON.stringify(last) + ' ' + errs.join(' | '));
    const pages = await p.evaluate(async () => { const r = await InkTools.run('qpdf', ['--show-npages', 'x.pdf'], { files: { 'x.pdf': await fetch(document.querySelector('#out a').href).then((x) => x.blob()) } }); return r.stdout.trim(); });
    check(pages === '2', `page: the merged PDF has 2 pages (second run, module kept) ${TAG}`, pages);
  } catch (e) { check(false, 'browser part ran ' + TAG, e && e.stack); }
  if (browser) await browser.close();
}
srv.close();
const sum = ['=== SUMMARY ===', ...lines, `node part ${nodeMs} ms; page merge ${pageMs} ms`, fail ? `RESULT FAIL (${fail})` : 'RESULT OK'];
fs.writeFileSync('inktools-summary.txt', sum.join('\n') + '\n');
console.log(sum.join('\n'));
process.exit(fail ? 1 : 0);
