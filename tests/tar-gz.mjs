// TAR-GZ: the tar of the terminal with the catalog gzip installed. Every command must give the same files, output and
// exit code as BusyBox tar alone, and gzip must be used only where it helps. Host only: BusyBox sh + the host's gzip.
// TAR-XZ: the same with the catalog xz (the host's xz here), which unpacks every .xz; and an .xz made with a BCJ filter
// that BusyBox's own unxz lacks (SPARC here; on the guest, aarch64 BusyBox lacks x86: 7-Zip's 7z2501-linux-x64.tar.xz)
// must unpack, which it did not before TAR-XZ.
// TAR-ZST: the catalog zstd (the host's zstd here) unpacks .zst/.tzst/--zstd, or a file with zstd's magic, for BusyBox tar
// (BusyBox has no zstd); before, these went to bsdtar (WebAssembly), whose zstd filter is the program "zstd -d -qq" it cannot
// run: `tar xf data.tar.zst` failed. Without the catalog zstd, or with other options, bsdtar gets them as before (a fake here).
//   node tests/tar-gz.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
let ok = 0, fail = 0;
const lines = [];
const check = (c, name, got) => { c ? ok++ : fail++; const l = (c ? 'OK   ' : 'FAIL ') + name; lines.push(l); console.log(l + (c ? '' : '\n     got: ' + JSON.stringify(got).slice(0, 900))); };
const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'targz-')));
const sh = (c, cwd = d) => { const r = spawnSync('sh', ['-c', c], { cwd, encoding: 'utf8' }); if (r.status) throw new Error(c + ': ' + r.stderr); return r.stdout; };
// the dispatcher, cut out of inksoc-uk-setup, with its fixed paths moved into the test folder
const stub = /cat > \/usr\/local\/sbin\/tar <<'STUB'\n([\s\S]*?)\nSTUB\n/.exec(fs.readFileSync(root + '/overlay/usr/local/sbin/inksoc-uk-setup', 'utf8'))[1];
sh('mkdir -p r/bin r/usr/bin r/usr/local/bin gz w src/p/sub; ln -s "$(command -v busybox)" r/bin/busybox; ln -s busybox r/bin/tar');
const moved = stub.replace('#!/bin/busybox sh', '').replace(/([ (=])(\/usr\/local\/bin|\/usr\/bin|\/bin)\//g, `$1${d}/r$2/`);
fs.writeFileSync(d + '/tar', moved.replaceAll('/run/inksoc-wasi-up', `${d}/wasi-up`));
fs.writeFileSync(d + '/r/usr/local/bin/gzip', `#!/bin/sh\necho used >> ${d}/used\nexec /usr/bin/env -i PATH=/usr/bin:/bin gzip "$@"\n`, { mode: 0o755 });
fs.symlinkSync('../r/usr/local/bin/gzip', d + '/gz/gzip');
fs.writeFileSync(d + '/r/usr/local/bin/xz', `#!/bin/sh\necho used >> ${d}/usedxz\nexec /usr/bin/env -i PATH=/usr/bin:/bin xz "$@"\n`, { mode: 0o755 });
fs.writeFileSync(d + '/r/usr/local/bin/zstd', `#!/bin/sh\necho used >> ${d}/usedzst\nexec /usr/bin/env -i PATH=/usr/bin:/bin zstd "$@"\n`, { mode: 0o755 });
const fakeBsd = `#!/bin/sh\necho used >> ${d}/usedbsd\necho 'bsdtar: Can'"'"'t initialize filter' >&2\nexit 1\n`;
fs.writeFileSync(d + '/r/usr/local/bin/bsdtar', fakeBsd, { mode: 0o755 });
fs.writeFileSync(d + '/wasi-up', '');

const rnd = (n, s) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; b[i] = s >> 16; } return b; };
for (let i = 0; i < 40; i++) fs.writeFileSync(`${d}/src/p/sub/f ${i}`, rnd(9000 + i, i + 1));
fs.writeFileSync(d + '/src/p/run.sh', '#!/bin/sh\n', { mode: 0o755 }); fs.symlinkSync('run.sh', d + '/src/p/link');
sh('tar -czf ../big.tgz p; tar -czf ../small.tar.gz p/run.sh p/link; tar -cf ../plain.tar p; cp ../plain.tar ../lie.tgz; cp ../big.tgz ../noext; cp ../big.tgz "../a b.tar.gz"; tar -cJf ../xz.tgz p; cp ../big.tgz ./-dash.tgz; mv ./-dash.tgz ..', d + '/src');
sh('tar -cJf ../big.txz p; tar -cf - p | xz --sparc --lzma2 > ../bcj.tar.xz; cp ../big.txz ../xznoext', d + '/src');
sh('zstd -q -c plain.tar > big.tar.zst; cp big.tar.zst big.tzst; cp big.tar.zst zstnoext; head -c 30000 big.tar.zst > cut.tar.zst');
const big = fs.readFileSync(d + '/big.tgz');
fs.writeFileSync(d + '/cut.tgz', big.subarray(0, big.length >> 1));
fs.writeFileSync(d + '/zeros.tgz', Buffer.concat([big, Buffer.alloc(2000)]));
const bigx = fs.readFileSync(d + '/big.txz');
fs.writeFileSync(d + '/cut.txz', bigx.subarray(0, bigx.length >> 1));

const go = (cmd, args, input) => {
  fs.rmSync(d + '/w', { recursive: true, force: true }); fs.mkdirSync(d + '/w/out', { recursive: true }); fs.rmSync(d + '/used', { force: true });
  for (const u of ['usedxz', 'usedzst', 'usedbsd']) fs.rmSync(d + '/' + u, { force: true });
  const r = spawnSync('busybox', [...cmd, ...args], { cwd: d + '/w', input: input ? fs.readFileSync(d + '/' + input) : '', env: { PATH: d + '/gz:/usr/bin:/bin' }, timeout: 20000, maxBuffer: 1 << 26 });
  return { rc: r.status, out: r.stdout.toString('latin1'), err: r.stderr.toString(), used: fs.existsSync(d + '/used'), usedXz: fs.existsSync(d + '/usedxz'),
    usedZst: fs.existsSync(d + '/usedzst'), usedBsd: fs.existsSync(d + '/usedbsd'), tree: sh('find . -printf "%P %y %m %l\\n" | sort; find . -type f | sort | tr "\\n" "\\0" | xargs -0 -r md5sum', d + '/w') };
};
// [gzip used, arguments, stdin, arguments for BusyBox (some builds need the z)]; null: BusyBox itself runs gzip to pack
const cases = [
  [1, ['-xzf', '../big.tgz']], [1, ['xzf', '../big.tgz']], [1, ['xf', '../big.tgz'], '', ['xzf', '../big.tgz']], [1, ['-x', '-z', '-f', '../big.tgz']],
  [1, ['-xvzf', '../big.tgz']], [1, ['tzf', '../big.tgz']], [1, ['-tvf', '../big.tgz'], '', ['-tvzf', '../big.tgz']], [1, ['-xzf', '../big.tgz', '-C', 'out']],
  [1, ['-C', 'out', '-xzf', '../big.tgz']], [1, ['-xzC', 'out', '-f', '../big.tgz']], [1, ['-xzf', '../big.tgz', '--strip-components=1']],
  [1, ['-xzf', '../big.tgz', 'p/run.sh', 'p/sub/f 3']], [1, ['-xzOf', '../big.tgz', 'p/run.sh']], [1, ['-xzpf', '../a b.tar.gz']],
  [1, ['-xzf', '../noext']], [1, ['-xzf', '../big.tgz', 'not-there']], [1, ['-xzf', '../zeros.tgz']], [1, ['-xzf', '../big.tgz', '-C', 'no-dir']],
  [1, ['xz'], 'big.tgz'], [1, ['-xzf', '-', '-C', 'out'], 'big.tgz'], [1, ['-xz', '-C', 'out'], 'big.tgz'],
  [0, ['-xzf', '../small.tar.gz']], [0, ['-xf', '../plain.tar']], [0, ['-xf', '../lie.tgz']], [0, ['-xf', '../noext']],
  [0, ['-xf', '../xz.tgz'], '', ['-xJf', '../xz.tgz']],
  [0, ['-xzf', '../gone.tgz']], [0, ['-x'], 'plain.tar'], [0, ['-xzf']], [0, []], [null, ['-czf', 'n.tgz', '-C', '..', 'plain.tar']],
  [0, ['-xzf', '../big.tgz', '--exclude=p/sub']], [0, ['-xzf', '../big.tgz', '-X', '/dev/null']], [0, ['--help']],
];
for (const [used, args, input, ref] of cases) {
  const a = go(['tar'], ref || args, input), b = go(['sh', d + '/tar'], args, input), n = 'tar ' + args.join(' ') + (input ? ' < ' + input : '');
  const same = (a.rc === 0) === (b.rc === 0) && a.tree.replace(/n\.tgz.*\n|.*n\.tgz\n/g, '') === b.tree.replace(/n\.tgz.*\n|.*n\.tgz\n/g, '') && a.out === b.out;
  if (!(same && (used === null || b.used === !!used)) && !fail) console.log('first failure, sh -x:\n' + go(['sh', '-x', d + '/tar'], args, input).err.slice(-2500));
  check(same && (used === null || b.used === !!used), `${n}: as BusyBox, gzip ${used === null ? 'by BusyBox' : used ? 'used' : 'not used'}`, { a: [a.rc, a.err], b: [b.rc, b.err], used: b.used, tree: a.tree === b.tree, out: a.out === b.out });
}
// TAR-XZ: [xz used, arguments, stdin, arguments for BusyBox]
const xcases = [
  [1, ['-xJf', '../big.txz']], [1, ['xJf', '../big.txz']], [1, ['xf', '../big.txz'], '', ['xJf', '../big.txz']],
  [1, ['-tJf', '../big.txz']], [1, ['-tvf', '../big.txz'], '', ['-tvJf', '../big.txz']],
  [1, ['-xJf', '../big.txz', '-C', 'out']], [1, ['-xJf', '../big.txz', '--strip-components=1']], [1, ['-xJOf', '../big.txz', 'p/run.sh']],
  [1, ['-xf', '../xznoext'], '', ['-xJf', '../xznoext']], [1, ['-xf', '../xz.tgz'], '', ['-xJf', '../xz.tgz']],
  [1, ['xJ'], 'big.txz'], [1, ['-xJf', '-', '-C', 'out'], 'big.txz'],
  [1, ['-xJf', '../big.txz', 'not-there']], [1, ['-xJf', '../big.txz', '-C', 'no-dir']],
  [0, ['-xJf', '../gone.txz']], [0, ['-xJf', '../plain.tar']], [0, ['-xf', '../plain.tar']], [0, ['-xJf', '../big.txz', '--exclude=p/sub']],
];
for (const [used, args, input, ref] of xcases) {
  const a = go(['tar'], ref || args, input), b = go(['sh', d + '/tar'], args, input), n = 'tar ' + args.join(' ') + (input ? ' < ' + input : '');
  const same = (a.rc === 0) === (b.rc === 0) && a.tree === b.tree && a.out === b.out;
  if (!(same && b.usedXz === !!used && !b.used) && !fail) console.log('first failure, sh -x:\n' + go(['sh', '-x', d + '/tar'], args, input).err.slice(-2500));
  const got = { a: [a.rc, a.err], b: [b.rc, b.err], usedXz: b.usedXz, tree: a.tree === b.tree, out: a.out === b.out };
  check(same && b.usedXz === !!used && !b.used, `${n}: as BusyBox, xz ${used ? 'used' : 'not used'}`, got);
}
{
  const ref = go(['tar'], ['-xf', '../plain.tar']), bb = go(['tar'], ['-xJf', '../bcj.tar.xz']);
  check(bb.rc !== 0, 'BusyBox alone cannot unpack the BCJ .xz (the bug this checks)', [bb.rc, bb.err]);
  for (const args of [['-xJf', '../bcj.tar.xz'], ['xf', '../bcj.tar.xz'], ['-tJf', '../bcj.tar.xz']]) {
    const b = go(['sh', d + '/tar'], args), r = args[0].includes('t') ? go(['tar'], ['-tf', '../plain.tar']) : ref;
    const good = b.rc === 0 && b.usedXz && b.tree === r.tree && b.out === r.out;
    check(good, `tar ${args.join(' ')}: BCJ .xz unpacks, as the plain tar`, { rc: b.rc, err: b.err, usedXz: b.usedXz });
  }
}
{ const b = go(['sh', d + '/tar'], ['-xJf', '../cut.txz']); check(b.rc > 0 && b.err, 'a cut .xz is an error', b); }
// TAR-ZST: [zstd used (else bsdtar), arguments, stdin, the same for BusyBox on the plain tar]
const P = '../plain.tar';
const zcases = [
  [1, ['-xf', '../big.tar.zst'], '', ['-xf', P]], [1, ['xf', '../big.tar.zst'], '', ['xf', P]], [1, ['-xvf', '../big.tzst'], '', ['-xvf', P]],
  [1, ['-xf', '../big.tar.zst', '-C', 'out'], '', ['-xf', P, '-C', 'out']], [1, ['-C', 'out', '-xf', '../big.tzst'], '', ['-C', 'out', '-xf', P]],
  [1, ['--zstd', '-xf', '../zstnoext'], '', ['-xf', P]], [1, ['-xf', '../zstnoext'], '', ['-xf', P]],
  [1, ['-tf', '../big.tar.zst'], '', ['-tf', P]], [1, ['-tvf', '../big.tzst'], '', ['-tvf', P]],
  [1, ['-xf', '../big.tar.zst', '--strip-components=1'], '', ['-xf', P, '--strip-components=1']],
  [1, ['-xOf', '../big.tar.zst', 'p/run.sh'], '', ['-xOf', P, 'p/run.sh']], [1, ['-xf', '../big.tar.zst', 'not-there'], '', ['-xf', P, 'not-there']],
  [1, ['--zstd', '-x'], 'big.tar.zst', ['-x'], 'plain.tar'], [1, ['--zstd', '-xf', '-', '-C', 'out'], 'big.tar.zst', ['-xf', '-', '-C', 'out'], 'plain.tar'],
  [0, ['-xf', '../big.tar.zst', '--exclude=p/sub']], [0, ['-cf', 'n.tar.zst', '-C', '..', 'plain.tar']], [0, ['-xf', '../gone.tar.zst']],
];
for (const [used, args, input, ref, refIn] of zcases) {
  const b = go(['sh', d + '/tar'], args, input), n = 'tar ' + args.join(' ') + (input ? ' < ' + input : '');
  let good, got;
  if (used) {
    const a = go(['tar'], ref, refIn);
    good = (a.rc === 0) === (b.rc === 0) && a.tree === b.tree && a.out === b.out && b.usedZst && !b.usedBsd && !b.used && !b.usedXz;
    got = { a: [a.rc, a.err], b: [b.rc, b.err], usedZst: b.usedZst, usedBsd: b.usedBsd, tree: a.tree === b.tree, out: a.out === b.out };
  } else { good = b.usedBsd && !b.usedZst; got = { b: [b.rc, b.err], usedZst: b.usedZst, usedBsd: b.usedBsd }; }
  if (!good && !fail) console.log('first failure, sh -x:\n' + go(['sh', '-x', d + '/tar'], args, input).err.slice(-2500));
  check(good, `${n}: ${used ? 'zstd unpacks for BusyBox, same files and output as the plain tar' : 'bsdtar, as before'}`, got);
}
{ const b = go(['sh', d + '/tar'], ['-xf', '../cut.tar.zst']); check(b.rc > 0 && b.err && b.usedZst, 'a cut .zst is an error', [b.rc, b.err]); }
fs.rmSync(d + '/wasi-up');
{
  const b = go(['sh', d + '/tar'], ['-xf', '../big.tar.zst']);
  check(b.usedBsd && !b.usedZst, 'WebAssembly host not up: a .zst goes to bsdtar, as before', b.err);
}
{
  const b = go(['sh', d + '/tar'], ['-xJf', '../big.txz']);
  check(b.rc === 0 && !b.usedXz && /f 39/.test(b.tree), 'WebAssembly host not up: BusyBox alone', b.err);
}
fs.writeFileSync(d + '/wasi-up', '');
fs.rmSync(d + '/r/usr/local/bin/zstd');
{
  const b = go(['sh', d + '/tar'], ['-xf', '../big.tar.zst']);
  check(b.usedBsd && !b.usedZst, 'no catalog zstd: a .zst goes to bsdtar, as before', b.err);
}
fs.rmSync(d + '/r/usr/local/bin/xz');
{
  const b = go(['sh', d + '/tar'], ['-xJf', '../big.txz']);
  check(b.rc === 0 && !b.usedXz && /f 39/.test(b.tree), 'no catalog xz: BusyBox alone', b.err);
}
{ const b = go(['sh', d + '/tar'], ['-xzf', '../cut.tgz']); check(b.rc > 0 && b.err, 'a cut archive is an error', b); }
{ const b = go(['sh', d + '/tar'], ['-xz'], 'cut.tgz'); check(b.rc > 0 && b.err, 'a cut archive on stdin is an error', b); }
fs.rmSync(d + '/r/usr/local/bin/gzip');
{ const b = go(['sh', d + '/tar'], ['-xzf', '../big.tgz']); check(b.rc === 0 && !b.used && /f 39/.test(b.tree), 'no catalog gzip: BusyBox alone', b.err); }
fs.rmSync(d, { recursive: true, force: true });
console.log(['=== SUMMARY ===', ...lines.filter((l) => l.startsWith('FAIL')), `OK ${ok} FAIL ${fail}`].join('\n'));
process.exit(fail ? 1 : 0);
