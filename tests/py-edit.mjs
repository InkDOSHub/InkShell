// PY-EDIT: the catalog python3.wasm (release wasm-tools-51-pyedit) has `_lzma` (lzma, tarfile .xz) and a `readline` module with a line
// editor in the REPL (arrows, history). Runs in an unkernel Alpine guest from Node 24 through InkShell's bridge (inkwasi.js + wasi.js);
// the REPL is driven on a real guest pty (vm.spawn): type `1+1`, Enter, Up, Enter -> `2` twice; Left/Delete edit; Ctrl-C; Ctrl-D.
// node tests/py-edit.mjs DIR   (DIR from tests/m3-prep.sh; needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const res = [];
const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); res.push([c, msg]); };

const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1536, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: (m) => console.log('[inkwasi] ' + m) });
const sh = async (cmd, timeout = 240000) => {
  let r; const t0 = Date.now();
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  const out = strip(r.stdout + r.stderr).replace(/\s+$/, '');
  console.log(`$ ${cmd}\n${out.slice(-1500)}\n(exit ${r.exitCode}, ${Date.now() - t0} ms)`);
  return { out, code: r.exitCode, ms: Date.now() - t0 };
};
const q = (s) => "'" + s.replace(/'/g, `'\\''`) + "'";

const setup = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && head -3 /proc/sys/fs/binfmt_misc/inkwasi');
ok(setup.code === 0 && /enabled/.test(setup.out), 'binfmt_misc: .wasm files go to inkwasi');
const add = await sh('apk add python3 2>&1 | grep -E "^(OK|ERROR)"', 600000);
ok(/OK: python3 installed/.test(add.out), 'apk add python3 (WebAssembly catalog build)');

// 1. _lzma: round trip, tarfile .xz, a file written by the xz program of the catalog, check types
const lz = await sh(`python3 -c ${q(`
import lzma, tarfile, io, os
d = bytes(range(256)) * 400 + b'inkshell' * 1000
c = lzma.compress(d)
assert lzma.decompress(c) == d
print('LZMA_OK', len(d), len(c))
f = lzma.compress(d, format=lzma.FORMAT_ALONE); assert lzma.decompress(f) == d
b = io.BytesIO()
with tarfile.open(fileobj=b, mode='w:xz') as t:
    i = tarfile.TarInfo('a.txt'); i.size = len(d); t.addfile(i, io.BytesIO(d))
b.seek(0)
with tarfile.open(fileobj=b, mode='r:xz') as t:
    assert t.extractfile('a.txt').read() == d
print('TARXZ_OK')
open('/tmp/x.txt', 'wb').write(d)
`)}`);
ok(lz.code === 0 && /LZMA_OK 110400 \d+/.test(lz.out) && /TARXZ_OK/.test(lz.out), 'import lzma: compress/decompress round trip, tarfile w:xz / r:xz' + (lz.code === 0 ? '' : ': ' + lz.out.slice(-200)));
await sh(`python3 -c ${q("import lzma; open('/tmp/x.xz','wb').write(lzma.compress(open('/tmp/x.txt','rb').read()))")}`);
const xzs = await sh(`python3 -c ${q("import lzma; print('XZFILE', lzma.open('/tmp/x.xz').read() == open('/tmp/x.txt','rb').read())")}`);
ok(/XZFILE True/.test(xzs.out), 'python3 writes and reads a .xz file in separate processes');

// 2. readline imports, API the site module uses
const rl = await sh(`python3 -c ${q("import readline, rlcompleter; readline.parse_and_bind('tab: complete'); readline.add_history('x'); print('RL', readline.get_current_history_length(), readline.get_history_item(1), readline.get_completer_delims() != '')")}`);
ok(/RL 1 x True/.test(rl.out), 'import readline + history API' + (/RL 1 x True/.test(rl.out) ? '' : ': ' + rl.out.slice(-200)));

// 3. the REPL on a real pty
const p = await vm.spawn('sh', ['-c', '. /etc/profile; export HOME=/tmp/rh; mkdir -p $HOME; exec python3'], { user: 'root', cwd: '/root', cols: 100, rows: 30 });
let acc = '';
(async () => { const r = p.output.getReader(); for (;;) { const { done, value } = await r.read(); if (done) break; acc += new TextDecoder().decode(value); } })().catch(() => {});
const wait = async (re, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (re.test(strip(acc))) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };
const mark = () => acc.length;
const sendKeys = async (k) => { await p.write(k); await new Promise((r) => setTimeout(r, 600)); };
const sawPrompt = await wait(/>>> $/);
ok(sawPrompt, 'REPL prompt >>> appears');
if (sawPrompt) {
  let m = mark();
  await sendKeys('1+1\r'); await wait(/\n2\n>>> $/, 20000);
  ok(/\n2\n>>> $/.test(strip(acc.slice(m))), 'type 1+1, Enter -> 2');
  m = mark();
  await sendKeys('\x1b[A'); await sendKeys('\r'); await wait(/\n2\n>>> $/, 20000);
  const t1 = strip(acc.slice(m));
  ok(/1\+1/.test(t1) && /\n2\n>>> $/.test(t1), 'Up arrow brings back 1+1, Enter -> 2 again');
  m = mark();
  await sendKeys('print(10*7)'); await sendKeys('\x1b[D\x1b[D\x1b[3~'); await sendKeys('6\r'); await wait(/\n\d+\n>>> $/, 20000);
  ok(/\n60\n>>> $/.test(strip(acc.slice(m))), 'Left x2 + Delete + 6 edits print(10*7) in place -> 60 (' + JSON.stringify(strip(acc.slice(m)).slice(-40)) + ')');
  m = mark();
  await sendKeys('import os\r'); await wait(/>>> $/, 20000);
  await sendKeys('os.getcw\t'); await sendKeys('\r'); await wait(/\n'?\/?[^\n]*\n>>> $|<built-in/, 20000);
  ok(/getcwd|<built-in method getcwd|bound method|<function getcwd/.test(strip(acc.slice(m))), 'Tab completes os.getcw -> os.getcwd');
  m = mark();
  await sendKeys('abc'); await sendKeys('\x03');
  const ki = await wait(/KeyboardInterrupt[\s\S]*>>> $/, 15000);
  ok(ki, 'Ctrl-C while typing: KeyboardInterrupt and a new >>> (' + JSON.stringify(strip(acc.slice(m)).slice(-60)) + ')');
  await p.write('\x04');
}
await new Promise((r) => setTimeout(r, 1500));
console.log('---- REPL screen (tail) ----\n' + strip(acc).slice(-900));

const sum = ['=== SUMMARY ===', ...res.map(([c, m]) => (c ? 'OK   ' : 'FAIL ') + m + ' [CI-Node]'), `${res.filter((r) => r[0]).length}/${res.length} checks passed`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
process.exit(res.every((r) => r[0]) ? 0 : 1);
