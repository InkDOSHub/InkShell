// KEEP-FILE: plutil, defaults, textutil and sips never lose what is in the user's file. The scripts of overlay/ on the
// host, under dash and BusyBox sh, with python3 and without it (magick is a stub). No page, no network.
//   node tests/keep-file.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';

const bin = path.resolve(import.meta.dirname, '..', 'overlay/usr/local/bin');
let ok = 0, fail = 0;
const lines = [];
const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'keep-')));
const w = d + '/w';
// PATH without python3: links to the tools the scripts use
fs.mkdirSync(d + '/nopy');
for (const t of ['awk', 'cat', 'chmod', 'cp', 'cut', 'dirname', 'basename', 'grep', 'head', 'ls', 'mkdir', 'mv', 'paste', 'readlink', 'rm', 'sed', 'sh', 'stat', 'tail', 'tr', 'unzip', 'wc'])
  fs.symlinkSync(['/usr/bin/', '/bin/'].map((b) => b + t).find((f) => fs.existsSync(f)) || execFileSync('sh', ['-c', 'command -v ' + t], { encoding: 'utf8' }).trim(), `${d}/nopy/${t}`);
fs.mkdirSync(d + '/stub');
fs.writeFileSync(d + '/stub/magick', '#!/bin/sh\nfor a; do o=$a; done\necho "made from $1" > "${o#*:}"\n[ -z "$BREAK" ]\n', { mode: 0o755 });
const head = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n';
const FLAT = head + '<dict>\n\t<key>k</key>\n\t<string>a &amp; b</string>\n\t<key>n</key>\n\t<integer>3</integer>\n</dict>\n</plist>\n';
const NEST = head + '<dict>\n\t<key>Name</key>\n\t<string>App</string>\n\t<key>Tags</key>\n\t<array>\n\t\t<string>a</string>\n\t\t<string>b</string>\n\t</array>\n\t<key>Sub</key>\n\t<dict><key>X</key><integer>1</integer></dict>\n</dict>\n</plist>\n';
const MULTI = head + '<dict>\n\t<key>t</key>\n\t<string>one\ntwo</string>\n</dict>\n</plist>\n';
const py = (code) => execFileSync('python3', ['-c', code], { cwd: w, encoding: 'utf8' }).trim();
const load = (f) => py(`import plistlib,json;print(json.dumps(plistlib.load(open('${f}','rb'))))`);

for (const sh of [['dash'], ['busybox', 'sh']]) for (const withPy of [true, false]) {
  const tag = `[${sh.join(' ')}${withPy ? ', python3' : ''}] `;
  const run = (cmd, args, env = {}) => {
    const r = spawnSync(sh[0].startsWith('/') ? sh[0] : execFileSync('sh', ['-c', 'command -v ' + sh[0]], { encoding: 'utf8' }).trim(), [...sh.slice(1), `${bin}/${cmd}`, ...args],
      { cwd: w, encoding: 'utf8', timeout: 20000, input: '', env: { PATH: d + '/stub:' + (withPy ? process.env.PATH : d + '/nopy'), HOME: d, ...env } });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const put = (o) => { fs.rmSync(w, { recursive: true, force: true }); fs.mkdirSync(w); for (const [k, v] of Object.entries(o)) fs.writeFileSync(`${w}/${k}`, v); };
  const get = (f) => { try { return fs.readFileSync(`${w}/${f}`, 'utf8'); } catch { return null; } };
  const check = (c, name, got) => { c ? ok++ : fail++; const l = (c ? 'OK   ' : 'FAIL ') + tag + name; lines.push(l); console.log(l + (c ? '' : '\n     got: ' + JSON.stringify(got))); };
  let r;
  // plutil
  put({ 'a.plist': FLAT });
  r = run('plutil', ['-convert', 'json', 'a.plist', '-o', 'out.json']);
  check(r.rc === 0 && get('a.plist') === FLAT && JSON.parse(get('out.json') || '{}').k === 'a & b', 'plutil -convert json FILE -o OUT writes OUT, FILE untouched', { r, a: get('a.plist'), out: get('out.json') });
  r = run('plutil', ['-convert', 'xml1', '-o', '-', 'a.plist']);
  check(r.rc === 0 && /<key>k<\/key>/.test(r.out) && get('-') === null, 'plutil -convert xml1 -o - prints', { r, dash: get('-') });
  // node's own stdout pipe is a socket, which /dev/stdout cannot open: a real pipe
  r = spawnSync('sh', ['-c', `${sh.join(' ')} ${bin}/plutil -convert json -o /dev/stdout a.plist | cat`], { cwd: w, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: d } });
  if (withPy) check(/"n":3/.test(r.stdout), 'plutil -o /dev/stdout', r);
  put({ 'my file.plist': FLAT });
  r = run('plutil', ['-convert', 'json', '--', 'my file.plist']);
  check(r.rc === 0 && JSON.parse(get('my file.plist')).n === 3, 'plutil in place, a name with a space', { r, f: get('my file.plist') });
  for (const [n, f, v] of [['nested', NEST, (o) => o.Tags?.[1] === 'b' && o.Sub?.X === 1], ['a multi-line string', MULTI, (o) => o.t === 'one\ntwo']]) {
    put({ 'a.plist': f });
    r = run('plutil', ['-convert', 'json', 'a.plist']);
    let o = {}; try { o = JSON.parse(get('a.plist')); } catch {}
    check(withPy ? r.rc === 0 && v(o) : r.rc === 1 && get('a.plist') === f, `plutil -convert json, ${n}: ${withPy ? 'all of it' : 'refused, file untouched'}`, { r, f: get('a.plist') });
  }
  put({ 'bad.plist': head + '<dict><key>a</key><strin' });
  r = run('plutil', ['-lint', 'bad.plist']);
  check(r.rc === 1 && !/OK/.test(r.out), 'plutil -lint of a cut file fails', r);
  put({ 'a.plist': FLAT });
  r = run('plutil', ['-lint', 'a.plist']);
  check(r.rc === 0 && r.out === 'a.plist: OK\n', 'plutil -lint of a good file', r);
  // defaults
  for (const op of ['write', 'delete']) {
    put({ 'a.plist': NEST });
    r = run('defaults', op === 'write' ? ['write', w + '/a.plist', 'K', 'v'] : ['delete', w + '/a.plist', 'Name']);
    const want = op === 'write' ? '{"Name": "App", "Tags": ["a", "b"], "Sub": {"X": 1}, "K": "v"}' : '{"Tags": ["a", "b"], "Sub": {"X": 1}}';
    check(withPy ? r.rc === 0 && load('a.plist') === want : r.rc === 1 && get('a.plist') === NEST, `defaults ${op} on a nested plist: ${withPy ? 'the rest is kept' : 'refused, file untouched'}`, { r, f: get('a.plist') });
  }
  put({}); py("import plistlib;plistlib.dump({'A':1,'Z':[1,2]},open('b.plist','wb'),fmt=plistlib.FMT_BINARY)");
  r = run('defaults', ['write', w + '/b.plist', 'K', '-int', '5']);
  check(load('b.plist') === (withPy ? '{"A": 1, "Z": [1, 2], "K": 5}' : '{"A": 1, "Z": [1, 2]}') && r.rc === (withPy ? 0 : 1) && get('b.plist').startsWith('bplist'), 'defaults write on a binary plist keeps it', { r, f: load('b.plist') });
  put({ 'a.plist': FLAT });
  r = run('defaults', ['write', w + '/a.plist', 'On', '-bool', 'YES']);
  check(r.rc === 0 && load('a.plist') === '{"k": "a & b", "n": 3, "On": true}', 'defaults write on a flat plist, as before', { r, f: load('a.plist') });
  r = run('defaults', ['delete', w + '/a.plist', 'n']);
  check(r.rc === 0 && load('a.plist') === '{"k": "a & b", "On": true}', 'defaults delete on a flat plist, as before', { r, f: load('a.plist') });
  put({});
  r = run('defaults', ['write', w + '/new.plist', 'k', 'v']);
  check(r.rc === 0 && load('new.plist') === '{"k": "v"}', 'defaults write makes a new file', r);
  // textutil
  put({ 'a.txt': 'AAA\n', 'b.txt': 'BBB\n' });
  r = run('textutil', ['-cat', 'txt', 'a.txt', 'b.txt', '-output', 'a.txt']);
  check(r.rc === 0 && /AAA[^]*BBB/.test(get('a.txt')), 'textutil -cat into one of the inputs keeps all the text', { r, f: get('a.txt') });
  put({ 'a.txt': 'AAA\n' });
  r = run('textutil', ['-convert', 'txt', '-output', './a.txt', 'a.txt']);
  check(r.rc === 0 && get('a.txt') === 'AAA\n', 'textutil -convert onto the input by another name', { r, f: get('a.txt') });
  put({ 'p[1].txt': 'BRACKET\n', 'p1.txt': 'ONE\n' });
  r = run('textutil', ['-convert', 'txt', '-stdout', 'p[1].txt']);
  check(r.out === 'BRACKET\n', 'textutil reads the file p[1].txt, not p1.txt', r);
  put({ 'x.docx': 'not a zip', 'x.txt': 'OLD\n' });
  r = run('textutil', ['-convert', 'txt', 'x.docx']);
  check(r.rc === 1 && get('x.txt') === 'OLD\n', 'textutil of a broken .docx fails and writes nothing', { r, f: get('x.txt') });
  // sips (magick is a stub)
  put({ 'p[1].jpg': 'BRACKET', 'p1.jpg': 'ONE' });
  r = run('sips', ['-Z', '100', 'p[1].jpg']);
  check(r.rc === 0 && get('p1.jpg') === 'ONE' && /made from p\[1\]\.jpg/.test(get('p[1].jpg')), 'sips changes p[1].jpg, not p1.jpg', { r, one: get('p1.jpg'), br: get('p[1].jpg') });
  put({ 'a.jpg': 'A', 'b.jpg': 'B' });
  r = run('sips', ['-Z', '100', 'a.jpg', 'b.jpg', '--out', 'nodir']);
  check(r.rc === 1 && get('nodir') === null, 'sips of several images into a missing folder is refused', { r, f: get('nodir') });
  r = run('sips', ['-Z', '100', 'a.jpg'], { BREAK: '1' });
  check(r.rc === 1 && get('a.jpg') === 'A' && fs.readdirSync(w).length === 2, 'sips: a write that fails keeps the image', { r, f: get('a.jpg'), ls: fs.readdirSync(w) });
  r = run('sips', ['-s', 'format', 'png', 'a.jpg', '--out', 'c.png']);
  check(r.rc === 0 && /made from a\.jpg/.test(get('c.png')) && get('a.jpg') === 'A', 'sips --out FILE, as before', { r, f: get('c.png') });
  // a private file (0600) stays private, a link stays a link, nothing is left next to it
  const mode = (f) => (fs.statSync(`${w}/${f}`).mode & 0o777).toString(8), priv = (f) => fs.chmodSync(`${w}/${f}`, 0o600);
  put({ 'a.plist': FLAT, 'b.plist': FLAT, 'c.html': '<b>x</b>', 'd.jpg': 'D' }); for (const f of ['a.plist', 'b.plist', 'c.html', 'd.jpg']) priv(f);
  fs.symlinkSync('b.plist', w + '/l.plist');
  r = run('plutil', ['-convert', 'json', 'a.plist']); check(r.rc === 0 && mode('a.plist') === '600', 'plutil keeps the mode 0600', { r, m: mode('a.plist') });
  r = run('defaults', ['write', w + '/l.plist', 'n', '-int', '9']); check(r.rc === 0 && mode('b.plist') === '600' && fs.lstatSync(w + '/l.plist').isSymbolicLink() && /<integer>9</.test(get('b.plist')), 'defaults write through a link: mode 0600 and the link stay', { r, m: mode('b.plist') });
  r = run('textutil', ['-convert', 'txt', '-output', 'c.html', 'c.html']); check(r.rc === 0 && mode('c.html') === '600', 'textutil keeps the mode 0600', { r, m: mode('c.html') });
  r = run('sips', ['-Z', '10', 'd.jpg']); check(r.rc === 0 && mode('d.jpg') === '600', 'sips keeps the mode 0600', { r, m: mode('d.jpg') });
  fs.symlinkSync('d.jpg', w + '/link.png');
  r = run('sips', ['-Z', '20', 'link.png']); check(r.rc === 0 && mode('d.jpg') === '600' && fs.lstatSync(w + '/link.png').isSymbolicLink() && /made from link/.test(get('d.jpg')), 'sips on a link: the real file changes, mode 0600 and the link stay', { r, l: get('d.jpg'), m: mode('d.jpg') });
  check(!fs.readdirSync(w).some((f) => /tmp|sips/.test(f)), 'no temporary file left', fs.readdirSync(w));
  if (withPy) { put({ 'a.plist': NEST }); r = run('defaults', ['write', w + '/a.plist', 'K', '-int', '99999999999999999999999']); check(r.rc === 1 && get('a.plist') === NEST && fs.readdirSync(w).length === 1 && !/Traceback/.test(r.err), 'defaults: a number too big for a nested plist: refused, nothing left', { r, l: fs.readdirSync(w) }); }
}
fs.rmSync(d, { recursive: true, force: true });
console.log('=== SUMMARY ===');
for (const l of lines) console.log(l);
console.log(`OK ${ok} FAIL ${fail}`);
process.exit(fail ? 1 : 0);
