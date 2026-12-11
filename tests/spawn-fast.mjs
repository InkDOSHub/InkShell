// SPAWN-FAST: dash (WebAssembly) starts each external command with ONE call of the guest stub (nr 1001: fork, dup2, chdir,
// execve over PATH in the guest) instead of one bridge call each. Measures 60 external commands from dash, with and without it
// (INK_NOFASTSPAWN=1 = the old calls), and checks pipes, redirection, cwd, PATH search, "not found" and exit codes.
// node tests/spawn-fast.mjs DIR   (DIR from tests/m3-prep.sh DIR dash; needs `npm i unkernel@<pinned>`)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
let bad = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) bad++; };
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: () => {} });
const sh = async (cmd) => {
  let r; const t0 = performance.now();
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout: 300000 }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  const out = strip(r.stdout + r.stderr).replace(/\s+$/, '');
  console.log(`$ ${cmd}\n${out.slice(-800)}\n(exit ${r.exitCode})`);
  return { out, code: r.exitCode, ms: performance.now() - t0 };
};
const q = (s) => "'" + s.replace(/'/g, `'\\''`) + "'";
await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && apk add dash 2>&1 | grep -E "^(OK|ERROR)"');
const D = (env, s) => sh(`cd /tmp && ${env} /usr/local/bin/dash -c ${q(s)}`);
const checks = `mkdir -p /tmp/sf && cd /tmp/sf && echo a > f && cat f | tr a b; ls nothing-here 2>/dev/null; echo "st=$?"; pwd; ` +
  `nosuchcmd 2>/dev/null; echo "nf=$?"; sh -c 'exit 7'; echo "ex=$?"; echo x | wc -c > g; cat g`;
for (const [env, name] of [['', 'fast'], ['INK_NOFASTSPAWN=1', 'old']]) {
  const r = await D(env, checks);
  ok(/^b\nst=1\n\/tmp\/sf\nnf=127\nex=7\n2$/.test(r.out), `${name}: pipe, redirect, cwd, not found = 127, exit code`);
}
const T = {};
for (const [cmd, tag] of [['/bin/true', 'path'], ['uname >/dev/null', 'PATH search']])
  for (const [env, name] of [['', 'fast'], ['INK_NOFASTSPAWN=1', 'old'], ['', 'fast'], ['INK_NOFASTSPAWN=1', 'old']]) {
    const r = await D(env, `i=0; while [ $i -lt 60 ]; do ${cmd}; i=$((i+1)); done`); ok(r.code === 0, `${name}: 60 x ${cmd}`);
    T[tag + name] = Math.min(T[tag + name] ?? 1e9, r.ms);
  }
const row = (tag) => `${tag}: old ${T[tag + 'old'].toFixed(0)} ms, fast ${T[tag + 'fast'].toFixed(0)} ms (${(T[tag + 'old'] / 60).toFixed(1)} -> ${(T[tag + 'fast'] / 60).toFixed(1)} ms each)`;
const l = `=== SUMMARY ===\nSPAWN-FAST: ${bad ? bad + ' FAIL' : 'OK'}\n60 external commands from dash, best of 2, smaller is better\n${row('path')}\n${row('PATH search')}`;
console.log(l); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n');
host.close(); await vm.stop(); process.exit(bad ? 1 : 0);
