// parseInfo gives the catalog's python3 PYTHONPATH=/etc/inksoc/python when the shell did not set it (iPhone 6/12:
// the unkernel login shell had not read /etc/profile.d, so inkmenu's urlopen("https://...") said "unknown url type").
import { parseInfo } from '../wasi.js';
const info = (path, args, envs) => new TextEncoder().encode([path, ...args, '', ...envs].join('\0'));
let bad = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FAIL ') + m); if (!c) bad++; };
ok(parseInfo(info('/usr/bin/python3', ['python3', '-c', 'pass'], ['HOME=/root'])).envs.includes('PYTHONPATH=/etc/inksoc/python'), 'python3 without PYTHONPATH gets the helper folder');
ok(parseInfo(info('/usr/bin/python3', ['python3'], ['PYTHONPATH=/x'])).envs.filter((e) => e.startsWith('PYTHONPATH=')).join() === 'PYTHONPATH=/x', 'a PYTHONPATH the user set is kept');
ok(!parseInfo(info('/usr/bin/git', ['git', 'status'], ['HOME=/root'])).envs.some((e) => e.startsWith('PYTHONPATH=')), 'other programs are untouched');
ok(parseInfo(info('/usr/bin/python3', ['python3'], ['HOME=/root/'])).envs.includes('INK_OUT=/root/Output'), 'FILES-UI: python3 without INK_OUT gets ~/Output (inkmenu results)');
ok(parseInfo(info('/usr/bin/python3', ['python3'], ['HOME=/root', 'INK_OUT=/x'])).envs.filter((e) => e.startsWith('INK_OUT=')).join() === 'INK_OUT=/x', 'FILES-UI: an INK_OUT the user set is kept');
ok(parseInfo(info('/usr/bin/python3', ['python3', '-m', 'pip'], ['HOME=/root'])).envs.includes('PIP_ROOT_USER_ACTION=ignore'), 'BOOT-SAFE: python3 (pip) gets PIP_ROOT_USER_ACTION=ignore (root console)');
// EMPTY-ARG: every list of up to 5 arguments. added: inkwasi.c adds one \0 for each empty argument; one before app 534 does not, and then
// the first empty argument ends them, as it always did (with no environment at all, the part that is known to be right may be longer)
const lists = [[]];
for (let n = 0, longest = [[]]; n < 5; n++) lists.push(...(longest = longest.flatMap((l) => ['', 'a', 'b'].map((v) => [...l, v]))));
const wrong = { added: 0, before: 0 };
for (const envs of [[], ['TMPDIR=/x'], ['TMPDIR=/x', 'B=']])
  for (const args of lists.map((l) => ['p', ...l])) {
    const plain = [...['/b/p', ...args, '', ...envs].map((s) => s + '\0')].join(''),
      read = (text) => parseInfo(new TextEncoder().encode(text)),
      now = read(plain + '\0'.repeat(args.filter((a) => !a).length)),
      old = read(plain),
      known = args.includes('') ? args.slice(0, args.indexOf('')) : args;
    if (now.args.join('|') !== args.join('|') || now.args.length !== args.length || (envs[0] && now.envs.join() !== envs.join())) wrong.added++;
    const got = old.args.join('|');
    if (envs[0] ? got !== known.join('|') || old.args.length !== known.length : !args.join('|').startsWith(got)) wrong.before++;
  }
ok(!wrong.added, `EMPTY-ARG: ${3 * lists.length} lists of arguments and environments arrive as they are (${wrong.added} wrong)`);
ok(!wrong.before, `EMPTY-ARG: from an older inkwasi.c they arrive as before (${wrong.before} wrong)`);
console.log('=== SUMMARY ===\nwasi-env: ' + (bad ? bad + ' FAIL' : 'OK'));
process.exit(bad ? 1 : 0);
