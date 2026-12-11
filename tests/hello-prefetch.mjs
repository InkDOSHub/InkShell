// HELLO-PREFETCH: a WebAssembly program's first questions (its folder, "/" opened, fstat + F_GETFL + is-a-terminal of 0-2) come
// from ONE call of the guest stub (nr 1002) instead of ~5. Same output with and without it (INK_NOPREFETCH=1 = the old calls)
// for stdin/stdout as pipe, file, /dev/null and closed, relative paths in the folder; measures calls and ms per program.
// node tests/hello-prefetch.mjs DIR   (DIR from tests/m3-prep.sh DIR dash grep coreutils; needs `npm i unkernel@<pinned>`)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
let bad = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) bad++; };
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
let prof = [];
const host = serveInkWasi(vm.vsock, { log: () => {}, prof: true, profOut: (l) => prof.push(l) });
const sh = async (cmd) => {
  let r; const t0 = performance.now();
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout: 300000 }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  const out = strip(r.stdout + r.stderr).replace(/\s+$/, '');
  console.log(`$ ${cmd.slice(0, 300)}\n${out.slice(-600)}\n(exit ${r.exitCode})`);
  return { out, code: r.exitCode, ms: performance.now() - t0 };
};
const q = (s) => "'" + s.replace(/'/g, `'\\''`) + "'";
await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && apk add dash grep coreutils 2>&1 | grep -E "^(OK|ERROR)"');
const D = (env, s) => sh(`mkdir -p /tmp/hp/sub && cd /tmp/hp && ${env} /usr/local/bin/dash -c ${q(s)}`);
const cases = [
  ['stdin pipe, stdout pipe', 'printf "a\\nb\\n" | wc -l | cat'],
  ['stdin file, stdout file', 'printf "a\\nb\\n" > f; wc -l < f > o; cat o'],
  ['relative paths in the folder and a sub-folder', 'cp f sub/g; grep -c a f; cd sub && wc -l ../f g'],
  ['/dev/null and closed stdin/stderr', 'wc -l < /dev/null; grep -c a f <&- 2>&-; echo "st=$?"'],
  ['$(...) and ls of the folder', 'echo "[$(wc -l < f)]"; ls'],
];
for (const [name, s] of cases) {
  const a = await D('INK_NOPREFETCH=1', s), b = await D('', s);
  ok(a.out === b.out && a.code === b.code && a.out.length > 0, `${name}: same output` + (a.out === b.out ? '' : ` (old: ${JSON.stringify(a.out)}, new: ${JSON.stringify(b.out)})`));
}
const T = {}, C = {};
for (const [env, name] of [['INK_NOPREFETCH=1', 'old'], ['', 'new'], ['INK_NOPREFETCH=1', 'old'], ['', 'new']]) {
  prof = [];
  const r = await D(env, 'i=0; while [ $i -lt 40 ]; do wc -l < f > /dev/null; i=$((i+1)); done');
  ok(r.code === 0, `${name}: 40 x wc -l < f from dash`);
  T[name] = Math.min(T[name] ?? 1e9, r.ms);
  const m = prof.map((l) => /run [\d.]+ \(([\d.]+) calls/.exec(l)).filter(Boolean).map((x) => +x[1]);
  if (m.length) C[name] = m[m.length - 1];
}
const l = `=== SUMMARY ===\nHELLO-PREFETCH: ${bad ? bad + ' FAIL' : 'OK'}\n40 x wc -l < f from dash, best of 2, smaller is better: old ${(T.old / 40).toFixed(1)} ms, ${C.old ?? '?'} calls -> new ${(T.new / 40).toFixed(1)} ms, ${C.new ?? '?'} calls per program`;
console.log(l); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n');
host.close(); await vm.stop(); process.exit(bad ? 1 : 0);
