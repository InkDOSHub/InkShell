// SQLITE-SAFARI: realbench step 8 (one sqlite3 call: .import of a 100k-row CSV + 3 queries) fails on the page in WebKit
// and Chromium ("call_indirect to a signature that does not match" / "null function or function signature mismatch"),
// though plain Node WASI runs the same sqlite3.wasm fine. Runs realbench's own mklog + db functions through the real
// bridge (serveInkWasi) in Node, with the output to the terminal, to a file and inside $(...).
// node tests/sqlite-step.mjs DIR   (DIR from tests/m3-prep.sh DIR sqlite onetrue-awk; needs `npm i unkernel@<pinned>`)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
let bad = 0; const rows = [];
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const logs = [];
const host = serveInkWasi(vm.vsock, { log: (s) => { if (/indirect|signature|trap|error/i.test(String(s))) logs.push(String(s).slice(0, 300)); } });
const sh = async (cmd) => {
  let r; const t0 = performance.now();
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout: 600000 }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  const out = strip(r.stdout + r.stderr).replace(/\s+$/, '');
  console.log(`$ ${cmd.slice(0, 200)}\n${out.slice(-800)}\n(exit ${r.exitCode})`);
  return { out, code: r.exitCode, ms: Math.round(performance.now() - t0) };
};
await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && apk add sqlite onetrue-awk 2>&1 | grep -E "^(OK|ERROR)"');
await sh('R=/mnt/m3/overlay/usr/local/bin/realbench; mkdir -p /root/w && cd /root/w && { sed -n "/^mklog()/,/^}/p" $R; sed -n "/^db()/,/^}/p" $R; } > fn.sh && . ./fn.sh && mklog > /dev/null; wc -l access.log; awk "{ gsub(/\\"/, \\"\\", \\$6); print \\$1 \\",\\" \\$6 \\",\\" \\$7 \\",\\" \\$9 \\",\\" \\$10 }" access.log | head -2');
const CASES = [
  ['db() to the terminal', 'rm -f log.db; db'],
  ['db() to a file', 'rm -f log.db; db > o.txt 2>&1; cat o.txt'],
  ['db() inside $(...) as realbench', 'rm -f log.db; out=$(db 2>&1); printf "%s\\n" "$out"'],
];
for (const [name, c] of CASES) {
  const n0 = logs.length;
  const r = await sh(`cd /root/w && . ./fn.sh && ${c}`);
  const ok = /^100000,/m.test(r.out) && /^404,/m.test(r.out);
  if (!ok) bad++;
  rows.push(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${r.ms} ms${ok ? '' : ' | ' + r.out.split('\n').slice(-2).join(' / ').slice(0, 200) + (logs.length > n0 ? ' | ' + logs.slice(n0).join(' | ').slice(0, 200) : '')}`);
}
const l = `=== SUMMARY ===\nSQLITE-STEP [Node ${process.version}]: ${bad ? bad + ' FAIL' : 'OK'}\n${rows.join('\n')}`;
console.log(l); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n');
host.close(); await vm.stop(); process.exit(bad ? 1 : 0);
