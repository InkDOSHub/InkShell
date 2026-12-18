// AS3d: sg (ast-grep 0.51.3) and betterleaks (a-Shell builds reused unchanged, release wasm-tools-64-sg) on the unkernel kernel through InkShell's bridge
// (inkwasi.js + wasi.js): apk add, --version, sg search + rewrite of JS, betterleaks finds planted secrets (exit 1) and a clean folder (exit 0). Fails on a crash, a missing tool
// or a wrong result. node tests/as3d-sg.mjs DIR   (DIR from tests/m3-prep.sh DIR sg betterleaks; needs `npm i unkernel@<pinned>`)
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
const add = await sh('apk add sg betterleaks 2>&1 | grep -E "^(OK|ERROR)"', 400000);
ok(/OK: sg installed/.test(add.out) && /OK: betterleaks installed/.test(add.out), 'apk add sg betterleaks (WebAssembly catalog builds)');
// the secrets are put together at run time (printf %s%s), so no secret-shaped text is in the repository
await sh(`mkdir -p /root/js /root/leak /root/clean && cd /root && printf 'function f(x) {\\n  console.log(x + 1);\\n  return x;\\n}\\nconsole.log("hi");\\n' > js/a.js && printf 'GITHUB_TOKEN=%s%s\\n' ghp_ 8xKq2Lm9Rt4Vw7Yz1Bc3Df5Gh6Jk0Np2Qs8Tu > leak/.env && printf 'password = "%s"\\n' Zk8pQ2vN7xR4tW9mL3sB > leak/app.py && printf 'hello\\n' > clean/readme.txt`);
const T = [
  ['sg --version', 'sg --version', /^ast-grep 0\.51\.3$/],
  ['sg search', "cd /root/js && sg run -p 'console.log($A)' -l js a.js | busybox grep -c 'console.log'", /^2$/],
  // -U (write the change into the file) fails in this build ("Function not implemented"): the preview is what works
  ['sg rewrite preview', "cd /root/js && sg run -p 'console.log($A)' -r 'logger.info($A)' -l js a.js | busybox grep -c '+.*logger.info'", /^2$/],
  ['betterleaks finds the secrets (exit 1)', 'cd /root && betterleaks dir leak --no-banner --no-color 2>&1; echo "rc=$?"', /leaks found: [1-9]\d*[\s\S]*rc=1/],
  ['betterleaks clean folder (exit 0)', 'cd /root && betterleaks dir clean --no-banner --no-color 2>&1; echo "rc=$?"', /no leaks found[\s\S]*rc=0/],
];
let verMs = null;
for (const [name, cmd, re] of T) {
  const w = await sh(cmd);
  if (name === 'sg --version') verMs = w.ms;
  const clean = !/not found|Exec format|LinkError|unreachable|Bad file descriptor/.test(w.out);
  ok(w.code === 0 && clean && re.test(w.out), `${name} (exit ${w.code})` + (w.code === 0 && clean && re.test(w.out) ? '' : ': ' + w.out.split('\n').slice(-2).join(' | ').slice(0, 120)));
}
const fails = res.filter((r) => !r[0]).length;
const sum = ['=== SUMMARY ===', `AS3d sg and betterleaks on unkernel: ${fails ? 'FAIL' : 'OK'} ${res.length - fails}/${res.length}; sg --version ${verMs} ms (46.3 MB module, incl. guest exec, smaller is better) [CI-Node]`,
  ...res.filter((r) => !r[0]).map((r) => 'FAIL ' + r[1]).slice(0, 12)];
console.log(sum.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum.join('\n') + '\n');
host.close();
await vm.stop();
process.exit(fails ? 1 : 0);
