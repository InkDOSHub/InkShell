// MEDIA-SIMD (measure only): (1) which catalog .wasm programs contain WebAssembly SIMD (0xFD) instructions,
// (2) ms of a fixed ffmpeg and ImageMagick job in node (WASI core of inktools, no Linux). 1 runner, 1 rep.
// node tests/media-simd.mjs DIR   (DIR holds the downloaded catalog .wasm files, see media-simd.yml)  [CI-Node]
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { scan } from './wasm-simd-scan.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIR = process.argv[2];
const lines = [], td = new TextDecoder();
let fail = 0;
const say = (l) => { lines.push(l); console.log(l); };
const check = (ok, name, extra = '') => { if (!ok) fail++; say((ok ? 'OK   ' : 'FAIL ') + name + (ok || !extra ? '' : ' :: ' + String(extra).slice(0, 300))); };

// ---- 1: SIMD scan of every downloaded program
const rows = [];
for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.wasm')).sort()) {
  const b = fs.readFileSync(path.join(DIR, f));
  const r = scan(b);
  rows.push({ f: f.replace(/\.wasm$/, ''), mb: (b.length / 1048576).toFixed(1), ...r });
  console.log(`scan ${f}: ${r.funcs} funcs, ${r.ops} ops, SIMD ops ${r.simdOps} in ${r.simdFuncs} funcs ${r.err ? 'ERR ' + r.err : ''}`);
}
const simdProgs = rows.filter((r) => r.simdOps > 0), errs = rows.filter((r) => r.err);
const heavy = ['ffmpeg', 'ffprobe', 'magick', 'python3', 'qpdf', '7zz'];
for (const n of heavy) { const r = rows.find((x) => x.f === n); if (r) say(`SIMD ${n} (${r.mb} MB, ${r.funcs} funcs, ${(r.ops / 1e6).toFixed(1)}M instr): ${r.simdOps ? 'YES ' + r.simdOps + ' ops in ' + r.simdFuncs + ' funcs' : 'no'}${r.err ? ' (scan error: ' + r.err + ')' : ''}`); }
say(`SIMD in the catalog: ${simdProgs.length} of ${rows.length} programs${simdProgs.length ? ' (' + simdProgs.map((r) => r.f).join(', ') + ')' : ''}; scan errors ${errs.length}`);

// ---- 2: jobs in node
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'inktools/inktools-core.js'), 'utf8'));
const mod = (n) => { const t = performance.now(); const m = new WebAssembly.Module(fs.readFileSync(path.join(DIR, n))); return [m, performance.now() - t]; };
const job = (m, args, files) => { const t = performance.now(); const r = globalThis.InkWasi.run(m, { args, files }); return { r, ms: performance.now() - t, err: td.decode(r.stderr).slice(-300) }; };
const res = {};

// ImageMagick: 4000x3000 PPM (smooth gradient + noise, made here) -> resize 1600x1200 -> JPEG q85
try {
  const [m, cms] = mod('magick.wasm');
  const W = 4000, H = 3000, hdr = Buffer.from(`P6\n${W} ${H}\n255\n`), img = new Uint8Array(hdr.length + W * H * 3);
  img.set(hdr);
  let s = 12345;
  for (let y = 0, o = hdr.length; y < H; y++) for (let x = 0; x < W; x++, o += 3) { s = (s * 1103515245 + 12345) >>> 0; const n = (s >>> 24) & 31; img[o] = (x * 255 / W + n) & 255; img[o + 1] = (y * 255 / H + n) & 255; img[o + 2] = ((x + y) * 255 / (W + H) + n) & 255; }
  const a = job(m, ['magick', 'in.ppm', '-resize', '1600x1200', '-quality', '85', 'out.jpg'], { 'in.ppm': img });
  const out = a.r.files['out.jpg'];
  check(a.r.code === 0 && out && out[0] === 0xff && out[1] === 0xd8, 'magick resize 4000x3000 -> 1600x1200 jpg', a.err);
  say(`TIME magick resize 4000x3000 PPM -> 1600x1200 JPEG: ${a.ms.toFixed(0)} ms (compile ${cms.toFixed(0)} ms, out ${out ? (out.length / 1024).toFixed(0) : 0} KB) [CI-Node]`);
  res.magick = a.ms;
  const b = job(m, ['magick', 'in.ppm', '-blur', '0x2', '-resize', '50%', 'out.png'], { 'in.ppm': img });
  check(b.r.code === 0 && b.r.files['out.png'], 'magick blur 0x2 + resize 50% png', b.err);
  say(`TIME magick blur 0x2 + resize 50% -> PNG: ${b.ms.toFixed(0)} ms [CI-Node]`);
} catch (e) { check(false, 'magick jobs', e && e.message); }

// ffmpeg: 10 s of 1280x720 yuv420p, 10 fps (100 frames, moving pattern, made here) -> 640x360
try {
  const [m, cms] = mod('ffmpeg.wasm');
  const W = 1280, H = 720, FR = 100, fsz = W * H * 3 / 2, yuv = new Uint8Array(fsz * FR);
  for (let f = 0; f < FR; f++) { const o = f * fsz; for (let y = 0; y < H; y++) { const row = o + y * W; for (let x = 0; x < W; x++) yuv[row + x] = ((x + f * 8) ^ (y + f * 3)) & 255; }
    yuv.fill(128 + (f & 31), o + W * H, o + fsz); }
  const common = ['-hide_banner', '-nostdin', '-threads', '1', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', '1280x720', '-r', '10', '-i', 'in.yuv'];
  const a = job(m, ['ffmpeg', ...common, '-vf', 'scale=640:360', '-f', 'null', '-'], { 'in.yuv': yuv });
  check(a.r.code === 0, 'ffmpeg scale 1280x720 -> 640x360 (100 frames, null output)', a.err);
  say(`TIME ffmpeg scale only, 100 frames 1280x720 -> 640x360: ${a.ms.toFixed(0)} ms (compile ${cms.toFixed(0)} ms) [CI-Node]`);
  res.ffScale = a.ms;
  const b = job(m, ['ffmpeg', ...common, '-vf', 'scale=640:360', '-c:v', 'mpeg4', '-q:v', '5', '-y', 'out.mp4'], { 'in.yuv': yuv });
  const out = b.r.files['out.mp4'];
  check(b.r.code === 0 && out && out.length > 1000, 'ffmpeg scale + mpeg4 encode to mp4', b.err);
  say(`TIME ffmpeg scale + mpeg4 encode, 10 s: ${b.ms.toFixed(0)} ms (${out ? (out.length / 1024).toFixed(0) : 0} KB out) = ${(b.ms / 10000).toFixed(2)}x slower than realtime-length [CI-Node]`);
  res.ffEnc = b.ms;
  const c = job(m, ['ffmpeg', '-hide_banner', '-nostdin', '-threads', '1', '-i', 'out.mp4', '-f', 'null', '-'], { 'out.mp4': out || new Uint8Array(0) });
  check(c.r.code === 0, 'ffmpeg decode the mpeg4 mp4', c.err);
  say(`TIME ffmpeg decode mpeg4 640x360, 100 frames: ${c.ms.toFixed(0)} ms [CI-Node]`);
} catch (e) { check(false, 'ffmpeg jobs', e && e.message); }

const noSimd = !simdProgs.some((r) => ['ffmpeg', 'magick'].includes(r.f));
say(`VERDICT inputs: ffmpeg and magick without SIMD = ${noSimd}; ffmpeg built --disable-asm (all codec/scale DSP is plain C), so SIMD only from compiler auto-vectorization`);
fs.writeFileSync('media-simd-summary.txt', '=== SUMMARY ===\n' + lines.filter((l) => /^(SIMD|TIME|FAIL|VERDICT)/.test(l)).join('\n') + '\n');
process.exit(fail ? 1 : 0);
