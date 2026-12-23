// item CLEANUP-TAR: app/mount-changes.js tarOf (Save changes of a device folder, several files -> mounted-changes.tar) must keep every
// file name: names over 100 bytes (long, or accented: UTF-8 bytes) were cut by the old ustar prefix split (it counted
// characters, not bytes). Takes tarOf out of that file, builds a tar and reads it back with Python's tarfile (and BusyBox
// tar when BUSYBOX=path is given). Node only, no browser.
// usage: node tests/tar-of.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const src = fs.readFileSync('app/mount-changes.js', 'utf8');
const a = src.indexOf('function tarOf(items)'), b = src.indexOf('\n}\n', a);
const tarOf = new Function(src.slice(a, b + 2) + '; return tarOf;')();
const names = {
  'short name': '/mnt/x/short.txt',
  'long name, no folder to split at': '/mnt/x/' + 'a'.repeat(120) + '.txt',
  'deep path (131 bytes)': '/mnt/x/' + 'd/'.repeat(60) + 'f.txt',
  'accented folder (132 bytes)': '/mnt/x/' + 'é'.repeat(60) + '/f.txt',
  'accented folder and name (211 bytes)': '/mnt/x/' + 'é'.repeat(48) + '/' + 'ü'.repeat(52) + '.txt',
  'exactly 100 bytes': '/' + 'b'.repeat(100),
};
const items = Object.values(names).map((n, i) => ({ name: n, data: new TextEncoder().encode('file ' + i + '\n'.repeat(i * 300)) }));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tarof-')), file = path.join(dir, 't.tar');
fs.writeFileSync(file, Buffer.from(await tarOf(items).arrayBuffer()));
const py = JSON.parse(execFileSync('python3', ['-I', '-c', 'import tarfile,sys,json; t=tarfile.open(sys.argv[1]); print(json.dumps([[m.name, m.size, t.extractfile(m).read().decode()] for m in t.getmembers()]))', file], { encoding: 'utf8' }));
let bb = null;
if (process.env.BUSYBOX) bb = execFileSync(process.env.BUSYBOX, ['tar', '-tf', file], { encoding: 'utf8' }).split('\n').filter(Boolean);
const checks = [];
Object.entries(names).forEach(([label, n], i) => {
  const want = n.replace(/^\/+/, ''), got = py[i] || [];
  const pass = py.length === items.length && got[0] === want && got[2] === new TextDecoder().decode(items[i].data) && (!bb || bb[i] === want);
  checks.push(pass);
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${label}: ${Buffer.byteLength(want)} bytes${pass ? '' : ', got ' + JSON.stringify(String(got[0] || '').slice(-40)) + ' (' + Buffer.byteLength(String(got[0] || '')) + ' bytes)' + (bb ? ', busybox ' + JSON.stringify(String(bb[i] || '').slice(-40)) : '')}`);
});
const good = checks.filter(Boolean).length, all = good === checks.length;
console.log(['=== SUMMARY ===', `CLEANUP-TAR: Save changes .tar keeps names (python tarfile${bb ? ' + busybox tar' : ''})`, `RESULT ${all ? 'OK' : 'FAIL'} ${good}/${checks.length}`].join('\n'));
fs.rmSync(dir, { recursive: true, force: true });
process.exit(all ? 0 : 1);
