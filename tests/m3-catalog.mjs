// M3: InkShell's WebAssembly catalog on the unkernel kernel (Node 24), through InkShell's own bridge
// (inkwasi.js host + guest inkwasi, wasi.js runModule), not unkernel's kwwasi.
// node tests/m3-catalog.mjs DIR   (DIR from tests/m3-prep.sh; needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
let fails = 0;
const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
const summary = (l) => { console.log(l); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n'); };

const t0 = performance.now();
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1536, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
console.log(`boot ${((performance.now() - t0) / 1000).toFixed(1)} s`);
const host = serveInkWasi(vm.vsock, { log: (m) => console.log('[inkwasi] ' + m) });
const sh = async (cmd, timeout = 240000) => {
  const t = performance.now();
  let r;
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  const ms = performance.now() - t, out = strip(r.stdout + r.stderr).trim();
  console.log(`$ ${cmd}  (${ms.toFixed(0)} ms)\n${out.slice(-3000)}\n(exit ${r.exitCode})`);
  return { out, code: r.exitCode, ms };
};

// the overlay pieces + binfmt_misc -> inkwasi; the catalog read from the mount
const setup = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && head -3 /proc/sys/fs/binfmt_misc/inkwasi; ls /proc/sys/fs/binfmt_misc');
ok(setup.code === 0 && /enabled/.test(setup.out) && /interpreter \/usr\/lib\/inksoc\/inkwasi/.test(setup.out), 'binfmt_misc: .wasm files go to /usr/lib/inksoc/inkwasi');

const add = await sh('apk add python3 jq grep sed make git vim less clang 2>&1 | grep -E "^(OK|ERROR)"', 600000);
for (const n of ['python3', 'py3-pip', 'jq', 'grep', 'sed', 'make', 'git', 'vim', 'less', 'clang'])
  ok(new RegExp('OK: ' + n.replace('+', '\\+') + ' installed').test(add.out), `apk add ${n} (WebAssembly catalog build)`);

const T = [];
const py = await sh(`python3 -c "import PIL, subprocess; print(PIL.__version__, subprocess.run(['echo','ok'],capture_output=True).stdout)"`);
ok(py.code === 0 && /11\.3\.0 b'ok\\n'/.test(py.out), "python3: import PIL + subprocess.run(['echo','ok']) -> b'ok\\n'");
T.push(['python3 PIL + subprocess (first run: module sent + compiled)', py.ms]);

const gr = await sh(`printf 'a\\nb\\nab\\n' | grep -c a; grep -V | head -1`);
ok(/^2\n.*GNU grep/m.test(gr.out), 'grep -c a = 2, GNU grep (WebAssembly)');
const se = await sh(`echo hello | sed 's/l/L/g'`);
ok(se.out === 'heLLo', 'sed s/l/L/g');
const jq = await sh(`echo '{"a":[1,2,3]}' | jq -c '.a|map(.*2)'`);
ok(jq.out === '[2,4,6]', 'jq map');

const mk = await sh(`mkdir -p /tmp/mk && cd /tmp/mk && echo A > a.txt && echo B > b.txt && printf 'all: out.txt\\nout.txt: a.txt b.txt\\n\\tcat a.txt b.txt > out.txt\\n' > Makefile && make -s && cat out.txt`);
ok(mk.code === 0 && /A\nB$/.test(mk.out), 'make: 2-file Makefile, recipe through sh');

const cc = await sh(`mkdir -p /tmp/cc && cd /tmp/cc && printf '#include <stdio.h>\\nint main(void){puts("hi clang");return 0;}\\n' > hello.c && clang hello.c -o hello && ./hello`, 400000);
ok(cc.code === 0 && /hi clang$/.test(cc.out), 'clang hello.c -o hello && ./hello');
T.push(['clang hello.c -o hello && ./hello (first run)', cc.ms]);

const gt = await sh(`rm -rf /tmp/g && mkdir /tmp/g && cd /tmp/g && git init -q && echo x > f && git add f && git -c user.name=t -c user.email=t@t commit -qm first-commit && git log --oneline | cat`);
ok(gt.code === 0 && /first-commit/.test(gt.out), 'git init/add/commit/log');

const vi = await sh(`printf 'hello world\\n' > /tmp/v.txt && vim -es -c '%s/world/vim/' -c 'wq' /tmp/v.txt; cat /tmp/v.txt`);
ok(/hello vim$/.test(vi.out), 'vim -es :s + :wq');
const le = await sh(`printf 'l1\\nl2\\n' > /tmp/l.txt && less /tmp/l.txt | cat`);
ok(/l1\nl2$/.test(le.out), 'less (not a terminal: copies)');

// the number: python3 -c pass start, warm (module compiled), against an exec of sh alone
const base = [], pys = [];
for (let i = 0; i < 3; i++) base.push((await sh('true')).ms);
for (let i = 0; i < 5; i++) { const r = await sh('python3 -c pass'); if (r.code === 0) pys.push(r.ms); }
const min = (a) => Math.min(...a);
ok(pys.length === 5, 'python3 -c pass x5');
const pyMs = min(pys) - min(base);
summary(`### M3 catalog on unkernel (inkwasi bridge)\n\n| measure | ms |\n|---|---|\n` +
  T.map(([k, v]) => `| ${k} | ${v.toFixed(0)} |`).join('\n') +
  `\n| exec of \`sh -c true\` (best of 3) | ${min(base).toFixed(0)} |\n| \`python3 -c pass\` (best of 5, warm) | ${min(pys).toFixed(0)} |\n| **python3 -c pass minus the exec** | **${pyMs.toFixed(0)}** |\n` +
  `\nhost stats: ${JSON.stringify(host.stats)}; failures: ${fails}\n`);
host.close();
await vm.stop();
process.exit(fails ? 1 : 0);
