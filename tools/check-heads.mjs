// item TIDY-2: every script the page serves starts with two lines: "// What: ..." (what it does) and "// Never: ..." (what it
// must not do), so that a reader knows in ten seconds whether a change belongs in it. This looks for the two lines only.
// usage: node tools/check-heads.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const files = execFileSync('git', ['ls-files', '*.js'], { encoding: 'utf8' })
  .split('\n')
  .filter((f) => /^((app|inktools)\/)?[^/]+\.js$/.test(f) && fs.existsSync(f));
const bad = files.filter((f) => !/^\/\/ What: .{10,}\.\n\/\/ Never: .{10,}\.\n/.test(fs.readFileSync(f, 'utf8')));
for (const f of bad)
  console.log(`FAIL ${f}: its first two lines must be "// What: ..." and "// Never: ...", each ending in a full stop`);
console.log(
  `=== SUMMARY ===\nRESULT ${bad.length || !files.length ? 'FAIL' : 'OK'} ${files.length} files, ${bad.length} without the two lines`,
);
process.exit(bad.length || !files.length ? 1 : 0);
