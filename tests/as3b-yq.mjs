// AS3b: yq 4.54.3 (a-Shell build reused unchanged, release wasm-tools-62-yq) on the unkernel kernel through InkShell's bridge
// (inkwasi.js + wasi.js): apk add, --version, read a path, YAML -> JSON, in-place edit, stdin. Fails on a crash, a missing tool
// or a wrong result. node tests/as3b-yq.mjs DIR   (DIR from tests/m3-prep.sh DIR yq; needs `npm i unkernel@<pinned>`)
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
const add = await sh('apk add yq 2>&1 | grep -E "^(OK|ERROR)"', 400000);
ok(/OK: yq installed/.test(add.out), 'apk add yq (WebAssembly catalog build)');
await sh(`cd /root && printf 'a:\\n  b: [1, 2]\\n  name: old\\n' > t.yml`);
const T = [
  ['yq --version', 'yq --version', /version v4\.54\.3/],
  ['read a path', "cd /root && yq '.a.b[1]' t.yml", /^2$/],
  ['YAML -> JSON', 'cd /root && yq -o json -I 0 t.yml', /^\{"a":\{"b":\[1,2\],"name":"old"\}\}$/],
  ['in-place edit', "cd /root && yq -i '.a.name = \"new\"' t.yml && grep name t.yml", /name: new/],
  ['stdin', "printf 'x: 5\\n' | yq '.x * 2'", /^10$/],
];
let verMs = null;
for (const [name, cmd, re] of T) {
  const w = await sh(cmd);
  if (name === 'yq --version') verMs = w.ms;
  const clean = !/not found|Exec format|LinkError|unreachable|Bad file descriptor/.test(w.out);
  ok(w.code === 0 && clean && re.test(w.out), `${name} (exit ${w.code})` + (w.code === 0 && clean && re.test(w.out) ? '' : ': ' + w.out.split('\n').slice(-2).join(' | ').slice(0, 120)));
}
const fails = res.filter((r) => !r[0]).length;
const sum = ['=== SUMMARY ===', `AS3b yq on unkernel: ${fails ? 'FAIL' : 'OK'} ${res.length - fails}/${res.length}; yq --version ${verMs} ms (28.3 MB module, incl. guest exec, smaller is better) [CI-Node]`,
  ...res.filter((r) => !r[0]).map((r) => 'FAIL ' + r[1]).slice(0, 12)];
console.log(sum.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum.join('\n') + '\n');
host.close();
await vm.stop();
process.exit(fails ? 1 : 0);
