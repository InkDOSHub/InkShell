import { execFileSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path';
const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter((f) => /\.(js|mjs|html)$/.test(f) && !/^(vendor|docs|catalog|tests)\//.test(f) && fs.existsSync(f));
const RE = /([A-Za-z0-9_./-]+\.(?:js|mjs|css|tar|wasm|json|html))\?v=(\d+)/g; const m = new Map();
for (const f of files) for (const [, ref, v] of fs.readFileSync(f, 'utf8').matchAll(RE)) { const a = path.normalize(path.join(path.dirname(f), ref)); const k = fs.existsSync(a) ? a : ref; (m.get(k) || m.set(k, new Map()).get(k)).set(v, [...((m.get(k).get(v)) || []), f]); }
for (const [k, vs] of m) if (vs.size > 1) console.log(k, [...vs].map(([v, fs]) => v + ':' + fs.join(',')).join(' | '));
