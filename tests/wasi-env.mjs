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
console.log('=== SUMMARY ===\nwasi-env: ' + (bad ? bad + ' FAIL' : 'OK'));
process.exit(bad ? 1 : 0);
