// raise ?v= of changed served files (resolving relative refs), until check-versions passes; then write SERVED.sha256
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const base = process.argv[2] || 'origin/main';
const check = () => { try { return execFileSync('node', ['tools/check-versions.mjs'], { encoding: 'utf8', env: { ...process.env, BASE: base } }); } catch (e) { return String(e.stdout || ''); } };
const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n')
  .filter((f) => /\.(js|mjs|html)$/.test(f) && !/^(vendor|docs|catalog)\//.test(f));
let raised = 0;
for (let round = 0; round < 30; round++) {
  const todo = [...check().matchAll(/FAIL (\S+) changed since \S+ but its \?v= did not \((\d+)\)/g)];
  if (!todo.length) break;
  for (const [, name, n] of todo) {
    let hits = 0;
    for (const f of files) {
      const s = fs.readFileSync(f, 'utf8');
      const t = s.replace(/([A-Za-z0-9_./-]+\.(?:js|mjs|css|tar|wasm|json|html))\?v=(\d+)/g, (all, ref, v) => {
        if (v !== n) return all;
        const cands = [path.normalize(path.join(path.dirname(f), ref)), path.normalize(ref)];
        if (!cands.includes(name)) return all;
        hits++; return `${ref}?v=${+n + 1}`;
      });
      if (t !== s) fs.writeFileSync(f, t);
    }
    console.log(`${name} ?v=${n} -> ${+n + 1} (${hits} refs)`); raised++;
  }
}
execFileSync('node', ['tools/check-versions.mjs', '--write-served'], { stdio: 'ignore' });
const last = check();
console.log('=== SUMMARY ===\n' + (/RESULT OK/.test(last) ? 'OK' : 'FAIL') + ` raised ${raised}\n` + last.trim().split('\n').slice(-6).join('\n'));
