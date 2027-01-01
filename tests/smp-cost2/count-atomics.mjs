// SMP-COST2 (measuring only): static count of wasm atomic instructions (0xfe prefix) per function in the bundle's UP
// kernel and in its SMP kernel (rebuilt from the bundle's unkernel.kernel.smp.kwpatch with the vendored web.mjs's own
// patch code, hash-checked). Usage: npm i wasmparser@5 (in a scratch dir, NODE_PATH to it), then
//   node tests/smp-cost2/count-atomics.mjs vendor/unkernel-jit2/unkernel.wasm vendor/unkernel/web.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(path.join(process.env.NODE_PATH || process.cwd(), 'x.js'));
const W = require('wasmparser');
const [bundleFile, webFile] = process.argv.slice(2);
// the minified patch code of web.mjs, from `function ae(` (remap table) to just before `function ve(`; exports ge(bundle)
const s = fs.readFileSync(webFile, 'utf8');
const a = s.indexOf('function ae('), b = s.indexOf('function ve(', a);
if (a < 0 || b < 0 || !s.slice(a, b).includes('unkernel.kernel.smp.kwpatch')) throw Error('web.mjs: patch code not found (new minified names?)');
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kp-')), 'kp.mjs');
fs.writeFileSync(tmp, `${s.slice(a, b)}\nexport { ge };\n`);
const { ge } = await import(tmp);
const up = new Uint8Array(fs.readFileSync(bundleFile));
const smp = await ge(up, {});
function count(buf) {
  const r = new W.BinaryReader();
  r.setData(buf.buffer, buf.byteOffset, buf.length);
  let nimp = 0, fi = 0, cur = -1, total = 0;
  const names = {}, per = {}, ops = {};
  while (r.read()) {
    const st = r.state;
    if (st === W.BinaryReaderState.IMPORT_SECTION_ENTRY && r.result.kind === 0) nimp++;
    if (st === W.BinaryReaderState.BEGIN_FUNCTION_BODY) cur = nimp + fi++;
    if (st === W.BinaryReaderState.CODE_OPERATOR && r.result.code >= 0xfe00 && r.result.code <= 0xfeff) {
      const n = W.OperatorCodeNames[r.result.code] || r.result.code.toString(16);
      ops[n] = (ops[n] || 0) + 1;
      per[cur] = (per[cur] || 0) + 1;
      total++;
    }
    if (st === W.BinaryReaderState.NAME_SECTION_ENTRY && r.result.type === 1)
      for (const x of r.result.names) names[x.index] = new TextDecoder().decode(x.name);
  }
  return { fns: fi, total, ops, per: Object.entries(per).map(([i, n]) => [names[i] || `f${i}`, n]).sort((p, q) => q[1] - p[1]) };
}
for (const [label, buf] of [['UP', up], ['SMP', smp]]) {
  const c = count(buf);
  console.log(`${label}: ${buf.length} bytes, ${c.fns} functions, ${c.total} atomic instructions in ${c.per.length} functions`);
  if (c.total) {
    console.log('  by op:', Object.entries(c.ops).sort((p, q) => q[1] - p[1]).slice(0, 8).map((e) => e.join(' ')).join(', '));
    console.log('  top functions:', c.per.slice(0, 12).map((e) => `${e[0]} ${e[1]}`).join(', '));
    const kw = c.per.filter(([n]) => /^\.L(a64|emu|cpu)\.|^kw_run$|^user_mode_loop$/.test(n));
    console.log(`  kwemu + user-mode loop: ${kw.reduce((t, e) => t + e[1], 0)} in ${kw.length} functions:`, kw.map((e) => `${e[0]} ${e[1]}`).join(', '));
  }
}
console.log('=== SUMMARY ===');
console.log(`OK UP ${count(up).total} atomic instructions, SMP ${count(smp).total}`);
