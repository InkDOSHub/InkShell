// What: raises the ?v= of every served file that changed, and of every file whose import line that raise changed, until
// tools/check-versions.mjs passes; then rewrites SERVED.sha256. CLAUDE.md: "a served file changed: raise its ?v=" by hand
// was 12 files for one change of inkvideo.js (27/12).
// Never: touch vendor/, tests/, tools/, docs/ or overlay/ (an overlay change also needs overlay.tar rebuilt: the checker says so).
// usage: node tools/bump-versions.mjs [BASE]   (BASE defaults to origin/main)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const base = process.argv[2] || 'origin/main';
const check = () => {
  try {
    return execFileSync('node', ['tools/check-versions.mjs', base], {
      encoding: 'utf8',
      env: { ...process.env, BASE: base },
    });
  } catch (e) {
    return String(e.stdout || '');
  }
};
const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
  .split('\n')
  .filter((f) => /\.(js|mjs|html)$/.test(f) && !/^(vendor|tests|tools|docs|overlay|catalog|\.github)\//.test(f));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let raised = 0;
for (let round = 0; round < 20; round++) {
  const out = check();
  const todo = [
    ...out.matchAll(/FAIL (\S+) changed since \S+ but its \?v= did not \((\d+)\)/g),
    ...out.matchAll(/FAIL app\/ changed but (app\.js)\?v= did not \((\d+)\)/g), // app/ files raise app.js (Settings > Update)
  ];
  if (!todo.length) break;
  for (const [, name, n] of todo) {
    const re = new RegExp(`(^|[/'"\`])${esc(name)}\\?v=${n}\\b`, 'g');
    for (const f of files) {
      const s = fs.readFileSync(f, 'utf8'),
        t = s.replace(re, `$1${name}?v=${+n + 1}`);
      if (t !== s) fs.writeFileSync(f, t);
    }
    console.log(`${name} ?v=${n} -> ${+n + 1}`);
    raised++;
  }
}
execFileSync('node', ['tools/check-versions.mjs', '--write-served'], { stdio: 'ignore' });
const last = check();
const ok = /RESULT OK/.test(last);
console.log(
  ['=== SUMMARY ===', `${ok ? 'OK  ' : 'FAIL'} BUMP-VERSIONS: ${raised} raised against ${base}`, ok ? '' : last.trim()]
    .join('\n')
    .trim(),
);
process.exit(ok ? 0 : 1);
