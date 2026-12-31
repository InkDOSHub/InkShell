// make every reference to the same served file use the highest ?v= seen (resolving relative paths)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n')
  .filter((f) => /\.(js|mjs|html)$/.test(f) && !/^(vendor|docs|catalog)\//.test(f) && fs.existsSync(f));
const RE = /([A-Za-z0-9_./-]+\.(?:js|mjs|css|tar|wasm|json|html))\?v=(\d+)/g;
const key = (f, ref) => { const a = path.normalize(path.join(path.dirname(f), ref)); return fs.existsSync(a) ? a : path.normalize(ref); };
const max = new Map();
for (const f of files) for (const [, ref, v] of fs.readFileSync(f, 'utf8').matchAll(RE)) { const k = key(f, ref); max.set(k, Math.max(max.get(k) || 0, +v)); }
let n = 0;
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  const t = s.replace(RE, (all, ref, v) => { const m = max.get(key(f, ref)); if (m !== +v) { n++; return `${ref}?v=${m}`; } return all; });
  if (t !== s) fs.writeFileSync(f, t);
}
console.log('normalized', n);
