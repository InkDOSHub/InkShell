// AS3a: bat, sd, numbat, age (+ age-keygen), minisign, json2csv (a-Shell builds reused unchanged, release wasm-tools-45) on the unkernel
// kernel through InkShell's bridge (inkwasi.js + wasi.js). Each: apk add, --version, one real task (age: encrypt + decrypt round trip,
// minisign: sign + verify). Fails only on a crash, a missing tool or a wrong result.
// node tests/as3a-tools.mjs DIR   (DIR from tests/m3-prep.sh; needs `npm i unkernel@<pinned>`; GitHub Actions only)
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

const setup = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && head -3 /proc/sys/fs/binfmt_misc/inkwasi');
ok(setup.code === 0 && /enabled/.test(setup.out), 'binfmt_misc: .wasm files go to inkwasi');
const add = await sh('apk add bat sd numbat age minisign json2csv 2>&1 | grep -E "^(OK|ERROR)"', 400000);
for (const n of ['bat', 'sd', 'numbat', 'age', 'age-keygen', 'minisign', 'json2csv']) ok(new RegExp('OK: ' + n + ' installed').test(add.out), `apk add ${n} (WebAssembly catalog build)`);
await sh(`cd /root && printf 'hello world\\n' > t.txt && printf '{"a":1,"b":"x"}\\n{"a":2,"b":"y"}\\n' > j.json`);
const T = [ // [name, command, must match]
  ['bat --version', 'bat --version', /^bat 0\.26/],
  ['bat file (not a terminal: plain)', 'cd /root && bat --color=never t.txt', /^hello world$/],
  ['bat -n -l json', 'cd /root && bat --color=never -n -l json j.json', /1\s.*"a":1/],
  ['sd stdin', 'echo "hello world" | sd world there', /^hello there$/],
  ['sd in place on a file', 'cd /root && cp t.txt s.txt && sd -F hello bye s.txt && cat s.txt', /^bye world$/],
  ['numbat units', "numbat -e '2 m + 30 cm -> cm'", /230 cm/],
  ['age-keygen + age encrypt/decrypt', 'cd /tmp && rm -f k.txt e.age && age-keygen -o k.txt 2>&1 && age -r "$(age-keygen -y k.txt)" -o e.age /root/t.txt && age -d -i k.txt e.age', /hello world$/],
  ['minisign -G/-S/-V', 'cd /root && rm -f k.pub k.sec t.txt.minisig && minisign -G -W -p k.pub -s k.sec && minisign -S -s k.sec -m t.txt && minisign -V -p k.pub -m t.txt', /Signature and comment signature verified/],
  ['json2csv', 'cd /root && json2csv -k a,b -i j.json', /^1,x\n2,y$/],
];
let batMs = null;
for (const [name, cmd, re] of T) {
  const w = await sh(cmd);
  if (name === 'bat --version') batMs = w.ms;
  const clean = !/not found|Exec format|LinkError|unreachable|Bad file descriptor/.test(w.out);
  ok(w.code === 0 && clean && re.test(w.out), `${name} (exit ${w.code})` + (w.code === 0 && clean && re.test(w.out) ? '' : ': ' + w.out.split('\n').slice(-2).join(' | ').slice(0, 120)));
}
const fails = res.filter((r) => !r[0]).length;
const sum = ['=== SUMMARY ===', `AS3a tools on unkernel: ${res.length - fails}/${res.length} OK; bat --version ${batMs} ms (5.4 MB module, incl. guest exec) [CI-Node]`,
  ...res.filter((r) => !r[0]).map((r) => 'FAIL ' + r[1]).slice(0, 12)];
console.log(sum.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum.join('\n') + '\n');
host.close();
await vm.stop();
process.exit(fails ? 1 : 0);
