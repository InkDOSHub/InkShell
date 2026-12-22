// PY-PROC: subprocess in the catalog's python3 (overlay/etc/inksoc/python/inksoc_proc.py + the host channel in wasi.js), in an
// unkernel guest under Node: files and pipes as stdin/stdout, more data than a pipe holds, timeouts, errors (tests/py-proc.py).
// node tests/py-proc.mjs DIR   (DIR from "sh tests/m3-prep.sh DIR python3 py3-pip gzip grep sort hashtools"; needs `npm i unkernel@<pinned>`)
import { appendFileSync, copyFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
copyFileSync(new URL('./py-proc.py', import.meta.url), DIR + '/py-proc.py');
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
serveInkWasi(vm.vsock, { log: (m) => console.log('[inkwasi] ' + m) });
const sh = async (cmd, timeout) => {
  let r; try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout }); } catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message) }; }
  return (r.stdout + r.stderr).replace(/\r/g, '').trim();
};
await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/', 120000);
const add = await sh('apk add python3 gzip grep sort hashtools 2>&1 | grep -E "^(OK|ERROR)"', 300000); console.log(add);
// in the background with a log: a test that hangs still shows what came before
await sh('(python3 /mnt/m3/py-proc.py > /tmp/log 2>&1; echo END >> /tmp/log) > /dev/null 2>&1 &', 20000);
let log = '';
for (let i = 0; i < 90 && !/^END$/m.test(log); i++) { await new Promise((r) => setTimeout(r, 2000)); log = await sh('cat /tmp/log', 20000); }
console.log(log);
const ok = (log.match(/^OK /gm) || []).length, bad = log.split('\n').filter((l) => l.startsWith('FAIL '));
const all = /^DONE$/m.test(log) && !bad.length && ok > 0;
const sum = ['=== SUMMARY ===', ...bad, ...(/^DONE$/m.test(log) ? [] : ['FAIL the script did not finish; last line: ' + log.split('\n').at(-1)]), ...log.split('\n').filter((l) => l.startsWith('INFO')), `RESULT ${all ? 'OK' : 'FAIL'}: PY-PROC OK ${ok} FAIL ${bad.length}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
process.exit(all ? 0 : 1);
