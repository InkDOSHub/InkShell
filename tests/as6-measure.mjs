// AS6 (measure only): pandoc 3.10 (jgm's wasm release), graphviz (a-Shell build) and swift-format (kkebo's wasm release) before any
// build or catalog item: size, sha256, imports other than WASI, memory pages; a run of --version + one real task in Node's WASI
// (wall ms, peak RSS of that process) and WebAssembly.compile in WebKit (ms). Nothing here is served by InkShell.
// node tests/as6-measure.mjs   (GitHub Actions; needs curl, unzip, tar, playwright with WebKit)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';

const W = fs.mkdtempSync(path.join(os.tmpdir(), 'as6-'));
const lines = [];
const say = (l) => { console.log(l); lines.push(l); };
const MB = (n) => (n / 1048576).toFixed(1) + ' MB';
const get = (url, out) => execFileSync('curl', ['-fsSL', '--retry', '3', '--max-time', '280', '-o', out, url], { stdio: 'inherit' });

// --- download -----------------------------------------------------------------------------------------------------
const tools = [];
try {
  get('https://github.com/jgm/pandoc/releases/download/3.10/pandoc-3.10.wasm.zip', path.join(W, 'pandoc.zip'));
  execFileSync('unzip', ['-q', '-o', 'pandoc.zip', '-d', 'pz'], { cwd: W });
  const f = execFileSync('find', ['pz', '-name', '*.wasm'], { cwd: W }).toString().trim().split('\n')[0];
  tools.push({ name: 'pandoc', archive: fs.statSync(path.join(W, 'pandoc.zip')).size, file: path.join(W, f),
    runs: [['--version'], ['-f', 'markdown', '-t', 'html', 'in.md']], input: ['in.md', '# Title\n\nSome *text* and a [link](http://x).\n'] });
} catch (e) { say('FAIL pandoc download: ' + e.message); }
try {
  get('https://github.com/holzschu/a-Shell-commands/releases/download/0.1/graphviz.tar.gz', path.join(W, 'gv.tar.gz'));
  fs.mkdirSync(path.join(W, 'gv')); execFileSync('tar', ['-xzf', 'gv.tar.gz', '-C', 'gv'], { cwd: W });
  const bins = execFileSync('find', ['gv', '-path', '*bin/*', '-type', 'f'], { cwd: W }).toString().trim().split('\n');
  const dot = bins.find((b) => /\/dot(\.wasm)?$/.test(b)) || bins[0];
  const all = bins.reduce((s, b) => s + fs.statSync(path.join(W, b)).size, 0);
  console.log('graphviz bin/: ' + bins.map((b) => path.basename(b)).join(' ') + ' (' + MB(all) + ' in ' + bins.length + ' files)');
  tools.push({ name: 'graphviz dot', argv0: 'dot', archive: fs.statSync(path.join(W, 'gv.tar.gz')).size, file: path.join(W, dot), extra: bins.length + ' programs, ' + MB(all) + ' unpacked',
    stdin: 'digraph { a -> b; b -> c; }\n', runs: [['-V'], ['-Tsvg']], input: ['in.dot', 'digraph { a -> b; b -> c; }\n'] });
} catch (e) { say('FAIL graphviz download: ' + e.message); }
try {
  get('https://github.com/kkebo/swift-format/releases/download/604.0.0-wasm32-wasi/swift-format.wasm', path.join(W, 'swift-format.wasm'));
  tools.push({ name: 'swift-format', archive: 0, file: path.join(W, 'swift-format.wasm'),
    runs: [['--version'], ['format', 'in.swift']], input: ['in.swift', 'let x=1\nfunc f( a:Int )->Int{return a+x}\n'] });
} catch (e) { say('FAIL swift-format download: ' + e.message); }

// --- static facts + Node WASI runs (each run in its own process: its peak RSS is that run's) -------------------------
const RUN = `import { WASI } from 'node:wasi'; import fs from 'node:fs';
const [file, dir, argv0, ...args] = process.argv.slice(2);
const t0 = performance.now();
const w = new WASI({ version: 'preview1', args: [argv0, ...args], preopens: { '/': dir, '.': dir }, env: { HOME: dir, PWD: '/' }, returnOnExit: true });
const m = await WebAssembly.compile(fs.readFileSync(file));
const stub = {}; for (const i of WebAssembly.Module.imports(m)) if (i.module !== 'wasi_snapshot_preview1' && i.kind === 'function') (stub[i.module] ||= {})[i.name] = () => 0;
const inst = await WebAssembly.instantiate(m, { wasi_snapshot_preview1: w.wasiImport, ...stub });
let code; try { code = w.start(inst); } catch (e) { code = 'trap: ' + e.message; }
process.stderr.write('\\nAS6RUN ' + JSON.stringify({ code, ms: Math.round(performance.now() - t0), rss: process.resourceUsage().maxRSS }) + '\\n');`;
fs.writeFileSync(path.join(W, 'run.mjs'), RUN);
const XF = /--experimental-wasm-exnref/.test(execFileSync(process.execPath, ['--v8-options']).toString()) ? ['--experimental-wasm-exnref'] : [];
for (const t of tools) {
  const buf = fs.readFileSync(t.file);
  t.size = buf.length; t.sha = crypto.createHash('sha256').update(buf).digest('hex');
  let imp = [], mem = '?';
  try {
    const m = new WebAssembly.Module(buf);
    const im = WebAssembly.Module.imports(m);
    imp = [...new Set(im.filter((i) => i.module !== 'wasi_snapshot_preview1').map((i) => i.module + '.' + i.name))];
    const mi = im.find((i) => i.kind === 'memory');
    mem = mi ? 'imported memory' : 'own memory';
  } catch (e) { mem = 'Node cannot compile: ' + e.message.slice(0, 80); }
  t.imp = imp; t.mem = mem;
  fs.writeFileSync(path.join(W, t.input[0]), t.input[1]);
  t.res = [];
  for (const a of t.runs) {
    const r = spawnSync(process.execPath, [...XF, path.join(W, 'run.mjs'), t.file, W, t.argv0 || t.name, ...a], { cwd: W, timeout: 280000, encoding: 'utf8', maxBuffer: 1 << 26, input: t.stdin || '' });
    const m = /AS6RUN (\{.*\})/.exec(r.stderr || '');
    const j = m ? JSON.parse(m[1]) : { code: 'no result (' + (r.error ? r.error.code : 'exit ' + r.status) + ')', ms: null, rss: null };
    const out = ((r.stdout || '') + (r.stderr || '').replace(/AS6RUN.*/, '').replace(/^\(node:\d+\).*\n?|^\(Use `node.*\n?/gm, '')).trim(); // -V of dot prints to stderr
    console.log(`--- ${t.name} ${a.join(' ')}: ${JSON.stringify(j)}\n${out.slice(0, 600)}\n${(r.stderr || '').replace(/AS6RUN.*/, '').trim().slice(0, 600)}`);
    t.res.push({ args: a.join(' '), ok: j.code === 0 && out.length > 0, code: j.code, ms: j.ms, rss: j.rss, first: out.split('\n')[0].slice(0, 60) });
  }
}

// --- WebKit: compile each module in a page -------------------------------------------------------------------------
let wk = {};
try {
  const { webkit } = await import('playwright');
  const srv = http.createServer((q, s) => {
    const t = tools[+q.url.slice(1)];
    if (!t) { s.writeHead(200, { 'content-type': 'text/html' }); return s.end('<!doctype html><title>as6</title>'); }
    s.writeHead(200, { 'content-type': 'application/wasm', 'content-length': t.size }); fs.createReadStream(t.file).pipe(s);
  }).listen(8146);
  const ctx = await webkit.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'as6wk-')));
  const p = ctx.pages()[0] || await ctx.newPage();
  await p.goto('http://localhost:8146/page');
  for (let i = 0; i < tools.length; i++) {
    wk[tools[i].name] = await p.evaluate(async (i) => {
      try { const b = await (await fetch('/' + i)).arrayBuffer(); const t0 = performance.now(); await WebAssembly.compile(b); return { ok: true, ms: Math.round(performance.now() - t0) }; }
      catch (e) { return { ok: false, err: String(e && e.message || e).slice(0, 80) }; }
    }, i);
  }
  await ctx.close(); srv.close();
} catch (e) { say('NOTE WebKit step: ' + (e && e.message || e).slice(0, 120)); }

// --- summary ---------------------------------------------------------------------------------------------------------
const sum = ['=== SUMMARY ==='];
for (const t of tools) {
  const w = wk[t.name];
  sum.push(`${t.name}: wasm ${MB(t.size)}${t.archive ? ' (download ' + MB(t.archive) + ')' : ''}${t.extra ? ', ' + t.extra : ''}; non-WASI imports: ${t.imp.length ? t.imp.slice(0, 6).join(' ') + (t.imp.length > 6 ? ' +' + (t.imp.length - 6) : '') : 'none'}; ${t.mem}`);
  sum.push('  [CI-Node] ' + t.res.map((r) => `${r.args}: ${r.ok ? 'OK' : 'FAIL exit ' + r.code} ${r.ms} ms, peak RSS ${r.rss ? Math.round(r.rss / 1024) + ' MB' : '?'}${r.ok ? '' : ' (' + r.first + ')'}`).join('; ') + `; [CI-WebKit] compile ${w ? (w.ok ? w.ms + ' ms' : 'FAILS: ' + w.err) : '?'}`);
}
for (const l of lines) sum.push(l);
console.log(sum.join('\n'));
for (const t of tools) console.log(`sha256 ${t.name}: ${t.sha}`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum.join('\n') + '\n');
process.exit(tools.length === 3 ? 0 : 1); // a measurement: only a missing download fails the job
