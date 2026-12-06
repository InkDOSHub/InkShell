// parseInfo gives the catalog's python3 PYTHONPATH=/etc/inksoc/python when the shell did not set it (iPhone 6/12:
// the unkernel login shell had not read /etc/profile.d, so inkmenu's urlopen("https://...") said "unknown url type").
import { parseInfo } from '../wasi.js';
const info = (path, args, envs) => new TextEncoder().encode([path, ...args, '', ...envs].join('\0'));
let bad = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FAIL ') + m); if (!c) bad++; };
ok(parseInfo(info('/usr/bin/python3', ['python3', '-c', 'pass'], ['HOME=/root'])).envs.includes('PYTHONPATH=/etc/inksoc/python'), 'python3 without PYTHONPATH gets the helper folder');
ok(parseInfo(info('/usr/bin/python3', ['python3'], ['PYTHONPATH=/x'])).envs.filter((e) => e.startsWith('PYTHONPATH=')).join() === 'PYTHONPATH=/x', 'a PYTHONPATH the user set is kept');
ok(!parseInfo(info('/usr/bin/git', ['git', 'status'], ['HOME=/root'])).envs.some((e) => e.startsWith('PYTHONPATH=')), 'other programs are untouched');
console.log('=== SUMMARY ===\nwasi-env: ' + (bad ? bad + ' FAIL' : 'OK'));
process.exit(bad ? 1 : 0);
