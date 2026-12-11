// FAST-DISPATCH: grep/sort/gzip/sha*sum in /usr/local/sbin are links to the native inkfast, which execs the WebAssembly build
// directly (one exec) instead of the BusyBox sh script inksoc-fast; the script still decides the rare cases. Checks the choices
// and measures 30 x grep from dash through inkfast and through the script.
// node tests/fast-dispatch.mjs DIR   (DIR from tests/m3-prep.sh DIR dash grep gzip; needs `npm i unkernel@<pinned>`)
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
  console.log(`$ ${cmd.slice(0, 300)}\n${out.slice(-600)}\n(exit ${r.exitCode})`);
  return { out, code: r.exitCode, ms: performance.now() - t0 };
};
const q = (s) => "'" + s.replace(/'/g, `'\\''`) + "'";
await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && apk add dash grep gzip 2>&1 | grep -E "^(OK|ERROR)"');
const l = await sh('readlink /usr/local/sbin/grep; readlink /usr/local/sbin/sort; mkdir -p /tmp/old && ln -sf /usr/local/sbin/inksoc-fast /tmp/old/grep');
ok(/^\/usr\/lib\/inksoc\/inkfast\n\/usr\/lib\/inksoc\/inkfast$/.test(l.out), 'grep and sort link to /usr/lib/inksoc/inkfast');
const g = await sh('printf "a\\nab\\nb\\n" > /tmp/f; grep -c a /tmp/f; grep -V | head -1; INKSOC_BUSYBOX=1 grep -V 2>&1 | head -1; echo /tmp/f | xargs grep -c b');
ok(/^2\n.*GNU grep.*\n(?!.*GNU).*\n2$/.test(g.out), 'grep -c = 2 (GNU grep, WebAssembly); INKSOC_BUSYBOX=1 -> BusyBox; from xargs -> works');
const z = await sh('cd /tmp && printf hello > z && gzip -f z && gzip -t z.gz && echo t-ok && gzip -dc z.gz && echo && zcat z.gz');
ok(/^t-ok\nhello\nhello$/.test(z.out), 'gzip, gzip -t (script -> BusyBox), gzip -dc, zcat');
const s = await sh('printf "b\\na\\n" | sort; printf x | sha256sum');
ok(/^a\nb\n2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881/.test(s.out), 'sort and sha256sum (not installed: the script, BusyBox or a lazy install) still answer');
const T = {};
for (const [g2, name] of [['grep', 'inkfast'], ['/tmp/old/grep', 'script'], ['grep', 'inkfast'], ['/tmp/old/grep', 'script']]) {
  const r = await sh(`cd /tmp && /usr/local/bin/dash -c ${q(`i=0; while [ $i -lt 30 ]; do ${g2} -c a f >/dev/null; i=$((i+1)); done`)}`);
  ok(r.code === 0, `${name}: 30 x grep from dash`); T[name] = Math.min(T[name] ?? 1e9, r.ms);
}
const sum = `=== SUMMARY ===\nFAST-DISPATCH: ${bad ? bad + ' FAIL' : 'OK'}\n30 x grep -c from dash, best of 2, smaller is better: script ${(T.script / 30).toFixed(1)} ms -> inkfast ${(T.inkfast / 30).toFixed(1)} ms each`;
console.log(sum); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum + '\n');
host.close(); await vm.stop(); process.exit(bad ? 1 : 0);
