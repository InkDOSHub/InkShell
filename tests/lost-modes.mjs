// Item LOST-MODES: a WebAssembly program keeps the permissions, the owner and the times of files. In the guest under Node, as root and as
// a normal user: a 755 and a 600 file of 2001, and a 750 folder, through every program of PROGRAMS; what Linux must refuse; umask; the
// number of Linux calls per file. usage (from the folder that holds node_modules):
//   sh tests/m3-prep.sh /tmp/m3 zip unzip patch tar gzip bzip2 zstd xz python3 py3-pip git
//   node --experimental-wasm-exnref --experimental-wasm-jspi tests/lost-modes.mjs /tmp/m3 [folder with NAME.wasm to use instead]
// Another checkout's page and guest files: ROOT=DIR (and a folder prepared from it).
import fs from 'node:fs';
import { createRequire } from 'node:module';
const unkernel = createRequire(process.cwd() + '/')
  .resolve('unkernel')
  .replace(/dist\/.*/, 'dist/node.mjs');
const { createKernel, fetchDistro, nodeFs } = await import(unkernel);
const root = process.env.ROOT || new URL('..', import.meta.url).pathname.replace(/\/$/, ''),
  [dir, out] = process.argv.slice(2);
const PROGRAMS = ['zip', 'unzip', 'patch', 'tar', 'gzip', 'bzip2', 'zstd', 'xz', 'python3', 'git'];

// counts the Linux calls: the class that the page's own files import
const programFile = fs
  .readdirSync(root)
  .filter((f) => /^inkwasi.*\.js$/.test(f))
  .map((f) => /inkwasi-program\.js\?v=\d+/.exec(fs.readFileSync(root + '/' + f, 'utf8')))
  .find(Boolean)[0];
const { serveInkWasi } = await import(root + '/inkwasi.js'),
  { Program } = await import(root + '/' + programFile);
let calls = 0;
const request = Program.prototype.request;
Program.prototype.request = function (...a) {
  calls++;
  return request.apply(this, a);
};

const mounts = { '/mnt/m3': { fs: nodeFs(dir), readOnly: true } };
if (out) mounts['/mnt/new'] = { fs: nodeFs(out), readOnly: true };
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts }),
  host = serveInkWasi(vm.vsock, { log: () => {} });
const sh = async (c, user = 'root') => {
  const r = await vm
    .exec('sh', ['-c', '. /etc/profile; export PATH=/n:/usr/local/bin:$PATH; ' + c], {
      user,
      cwd: '/tmp',
      timeout: 95000,
    })
    .catch((e) => ({ stdout: '', stderr: 'exec: ' + e.message }));
  return (r.stdout + r.stderr).trim();
};
const rows = [];
let bad = 0;
function row(ok, what, note = '') {
  if (!ok) bad++;
  rows.push(`${ok ? 'OK  ' : 'FAIL'} ${what}${note ? ' [' + note + ']' : ''}`);
  console.log(rows.at(-1));
}
const same = (what, got, want) =>
  row(got === want, what, got === want ? '' : `got ${got.replace(/\n/g, ' / ').slice(0, 200)}`);

await sh('INKSOC_NONET=1 sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/tmp/log 2>&1');
await sh(`cp /mnt/m3/wasm-catalog.local /etc/inksoc/; adduser -D joe; mkdir /n; chmod 1777 /tmp
  for p in ${PROGRAMS.join(' ')}; do INKSOC_NONET=1 apk add $p </dev/null; done
  for f in /mnt/new/*.wasm; do [ -f "$f" ] && b=\${f##*/} && cp $f /n/\${b%.wasm}; done
  mv /n/bsdtar /n/tar 2>/dev/null; chmod -f 755 /n/*`);

// ---- every program, as root and as joe ----
const OLD = '2001-02-03 04:05:06',
  T0 = 'm() { stat -c "%a %U" "$@"; }; ';
const make = `echo a > s; chmod 755 s; echo b > r; chmod 600 r; mkdir d; echo c > d/f; chmod 750 d; touch -d '${OLD}' s r; `;
for (const u of ['root', 'joe']) {
  const line = (mode) => `${mode} ${u}`;
  const both = `${line(755)}\n${line(600)}`;
  const at = (n, c) => sh(`${T0}mkdir -p /tmp/${u}-${n}; cd /tmp/${u}-${n}; ${make}${c}`, u);
  same(
    `${u}: zip, then unzip: 755 and 600`,
    await at('zip', 'zip -qry z.zip s r d; mkdir x; cd x; unzip -q ../z.zip; m s r'),
    both,
  );
  same(`${u}: zip, then unzip: a 750 folder`, await sh(`stat -c %a /tmp/${u}-zip/x/d`), '750');
  const byBusybox = `cd /tmp/${u}-zip; mkdir y; cd y; busybox unzip -q ../z.zip; stat -c %a s r`;
  same(`${u}: zip stores the permissions (BusyBox reads them)`, await sh(byBusybox, u), '755\n600');
  same(`${u}: tar: 755 and 600`, await at('tar', 'tar cf t.tar s r d; mkdir x; cd x; tar xpf ../t.tar; m s r'), both);
  for (const [p, end] of [
    ['gzip', 'gz'],
    ['bzip2', 'bz2'],
    ['xz', 'xz'],
    ['zstd -q --rm', 'zst'],
  ]) {
    const n = p.split(' ')[0];
    same(`${u}: ${n}: 755 and 600`, await at(n, `${p} s; ${p} r; m s.${end} r.${end}`), both);
    same(
      `${u}: ${n} -d: the same`,
      await sh(`${T0}cd /tmp/${u}-${n}; ${p} -d s.${end}; ${p} -d r.${end}; m s r`, u),
      both,
    );
  }
  same(
    `${u}: patch: 755 and 600 stay`,
    await at(
      'patch',
      `p() { printf -- "--- $1\\n+++ $1\\n@@ -1 +1 @@\\n-$2\\n+N\\n" | patch -s; }
      p s a; p r b; cat s r; stat -c %a s r`,
    ),
    'N\nN\n755\n600',
  );
  // FILE-TIMES: programs that keep the date set it; the page answered "done" and did nothing
  const dates = 'for d in zip/x tar/x gzip bzip2 xz zstd; do echo $d $(stat -c %Y $d/s $d/r); done';
  same(
    `${u}: unzip, tar, gzip, bzip2, xz and zstd keep the date of 2001`,
    await sh(dates.replace(/\b(zip\/x|tar\/x|gzip|bzip2|xz|zstd)\b(?=.*;)/g, `/tmp/${u}-$1`), u),
    ['zip/x', 'tar/x', 'gzip', 'bzip2', 'xz', 'zstd'].map((d) => `/tmp/${u}-${d} 981173106 981173106`).join('\n'),
  );
  same(
    `${u}: python3 os.utime`,
    await at('py', `python3 -c "import os; os.utime('d/f', (1, 981173106))"; stat -c %Y d/f`),
    '981173106',
  );
  same(
    `${u}: python3: os.stat, chmod, fchmod, mkdir, umask, shutil.copy, tarfile, tempfile`,
    await at(
      'pymodes',
      `cat > t.py <<'END'
import os, shutil, tarfile, tempfile
m = lambda p: print('%o' % (os.stat(p).st_mode & 0o7777), end=' ')
m('s'); m('r'); m('d')
os.chmod('s', 0o711); m('s')
os.close(os.open('r', os.O_RDONLY)) # python's own numbers of open files are no longer the page's
with open('r') as f, open('n', 'w') as g: os.fchmod(g.fileno(), 0o640)
m('n'); m('r')
os.mkdir('k', 0o700); m('k'); os.umask(0o077); open('u', 'w').close(); m('u')
shutil.copy('s', 'c'); m('c')
with tarfile.open('t.tar', 'w') as t: t.add('s')
tarfile.open('t.tar').extractall('x', filter='data'); m('x/s')
m(tempfile.mkstemp()[1]); print(os.getuid() == os.stat('s').st_uid)
END
      python3 t.py; stat -c '%a %U' s n u x/s`,
    ),
    `755 600 750 711 640 600 700 600 711 711 600 True\n711 ${u}\n640 ${u}\n600 ${u}\n711 ${u}`,
  );
  const git = 'export HOME=/tmp GIT_AUTHOR_NAME=a GIT_AUTHOR_EMAIL=a@b GIT_COMMITTER_NAME=a GIT_COMMITTER_EMAIL=a@b; ';
  same(
    `${u}: git: a script is stored as 755, a change of it is seen, checkout and clone give it back`,
    await at(
      'git',
      `${git} git init -q .; git config core.filemode; git add s r; git commit -qm 1; git ls-files -s s | cut -c1-6
      chmod 644 s; git status --short s; rm s; git checkout -q s; stat -c '%a %U' s
      git clone -q . ../${u}-clone; stat -c '%a %U' ../${u}-clone/s; stat -c %a .git/objects/*/* | sort -u`,
    ),
    `true\n100755\n M s\n755 ${u}\n755 ${u}\n444`,
  );
}

same(
  'git works in a folder of another owner, as before',
  await sh('cd /tmp/joe-git; HOME=/tmp git status --short r; echo $?'),
  '0',
);
same(
  'root: tar gives a file back to its owner',
  await sh('cd /tmp; mkdir own; cd own; tar xpf ../joe-tar/t.tar; stat -c "%U %a" s r'),
  'joe 755\njoe 600',
);

// ---- what Linux decides ----
const ask = `python3 -c "
import os, sys
c = os.open('/dev/inksoc', os.O_RDWR)
for q in sys.argv[1:]:
    os.write(c, (q + chr(10)).encode()); print(os.read(c, 4096).decode().strip())" `;
await sh('echo r > /tmp/rootfile; chmod 644 /tmp/rootfile; echo j > /tmp/joefile; chown joe /tmp/joefile');
const q = (o) => `'${JSON.stringify(o)}' `;
const file = (op, f, more) => q({ op, fd: 3, path: 'tmp/' + f, ...more });
same(
  'joe may not change a file of root, nor give one away',
  await sh(
    ask +
      file('chmod', 'rootfile', { mode: 0o777 }) +
      file('chown', 'rootfile', { uid: 1000, gid: 1000 }) +
      file('chown', 'joefile', { uid: 0, gid: 0 }) +
      '; stat -c "%a %U" rootfile joefile',
    'joe',
  ),
  '{"error":63,"msg":"chmod"}\n{"error":63,"msg":"chown"}\n{"error":63,"msg":"chown"}\n644 root\n644 joe',
);
same(
  'a missing file and a bad descriptor are errors',
  await sh(ask + file('chmod', 'none', { mode: 0o700 }) + q({ op: 'chmod', fd: 77, mode: 0o700 })),
  '{"error":44,"msg":"chmod"}\n{"error":8,"msg":"chmod"}',
);
const inJoe = `mkdir -p /tmp/um; cd /tmp/um; `;
const mask = `${inJoe}python3 -c "
import os
c = os.open('/dev/inksoc', os.O_RDWR)
def u(m):
    os.write(c, ('{\\"op\\":\\"umask\\",\\"mask\\":%d}' % m).encode() + bytes([10])); return os.read(c, 99).decode().strip()
print(u(0o77)); open('a', 'w').close(); print(u(0o22)); open('b', 'w').close(); os.mkdir('c'); print(u(0)); open('d', 'w').close()
"; stat -c %a a b c d`;
same(
  'umask: a new file and folder follow the last one set',
  await sh(mask),
  '{"mask":18}\n{"mask":63}\n{"mask":18}\n600\n644\n755\n666',
);

same(
  'a new file is private from the start (gzip of a 600 file, seen half way)',
  await sh(`cd /tmp; head -c 60000000 /dev/urandom > big; chmod 600 big; gzip big &
    i=0; while [ ! -e /tmp/big.gz ] && [ $i -lt 500 ]; do sleep 0.01; i=$((i+1)); done
    stat -c %a /tmp/big.gz; wait; stat -c %a /tmp/big.gz; rm -f /tmp/big*`),
  '600\n600',
);

// ---- the price: Linux calls per file ----
await sh(
  'mkdir src; cd src; i=0; while [ $i -lt 200 ]; do echo $i > f$i; i=$((i+1)); done; zip -q ../m.zip *; mkdir ../t',
);
calls = 0;
await sh('cd t; unzip -q ../m.zip');
const per = calls / 200;
row(
  per <= 8.6 && (await sh('ls t | wc -l')) === '200',
  'unzip of 200 files: at most 8.6 Linux calls per file (smaller is better)',
  per.toFixed(2),
);

console.log(`\n=== SUMMARY ===\n${rows.join('\n')}\nRESULT ${bad ? 'FAIL' : 'OK'} ${rows.length - bad}/${rows.length}`);
host.close();
await vm.stop();
process.exit(bad ? 1 : 0);
