// item TIDY-2: every script the page serves starts with two lines: "// What: ..." (what it does) and "// Never: ..." (what it
// must not do), so that a reader knows in ten seconds whether a change belongs in it. This looks for the two lines only.
// usage: node tools/check-heads.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

// Files that other pull requests were changing when the two lines came in. Give one its lines and take it off: the list only
// gets shorter.
const LATER =
  /^(app|datamove-worker|inkwasi(-[a-z]+)?|uk-disk|uk-disk-copy|uk-env|uk-kernel|uk-programs|unkernel|wl|app\/start-safety)\.js$/;
const files = execFileSync('git', ['ls-files', '*.js'], { encoding: 'utf8' })
  .split('\n')
  .filter((f) => /^((app|inktools)\/)?[^/]+\.js$/.test(f) && fs.existsSync(f));
const good = (f) => /^\/\/ What: .{10,}\.\n\/\/ Never: .{10,}\.\n/.test(fs.readFileSync(f, 'utf8'));
const bad = files.filter((f) => !LATER.test(f) && !good(f));
const later = files.filter((f) => LATER.test(f) && !good(f));
if (later.length) console.log(`to come: ${later.join(' ')}`);
for (const f of bad)
  console.log(`FAIL ${f}: its first two lines must be "// What: ..." and "// Never: ...", each ending in a full stop`);
console.log('=== SUMMARY ===');
console.log(
  `RESULT ${bad.length || !files.length ? 'FAIL' : 'OK'} ${files.length} files, ${bad.length} without the two lines, ${later.length} to come`,
);
process.exit(bad.length || !files.length ? 1 : 0);
