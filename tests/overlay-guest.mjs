// OVERLAY-GUEST: the overlay fixes of #785 in an unkernel guest under Node (tests/overlay-guest.sh; no page, no internet).
// node tests/overlay-guest.mjs DIR   (DIR from "sh tests/m3-prep.sh DIR sort grep gzip hashtools python3 py3-pip"; needs `npm i unkernel@<pinned>`)
import { appendFileSync, copyFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
copyFileSync(new URL('./overlay-guest.sh', import.meta.url), DIR + '/overlay-guest.sh');
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
serveInkWasi(vm.vsock, { log: (m) => console.log('[inkwasi] ' + m) });
const sh = async (cmd, timeout) => {
  let r; try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout }); } catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message) }; }
  return (r.stdout + r.stderr).replace(/\r/g, '').trim();
};
await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/', 120000);
// the programs that grep, gzip, plutil... fetch by themselves at the first use: from the local catalog, there is no network here
console.log(await sh('apk add grep gzip hashtools python3 2>&1 | grep -E "^(OK|ERROR)"', 120000));
// not awaited, with a log: a test that hangs still shows what came before. Not with "&" in the guest: SIGINT would be ignored
sh('sh /mnt/m3/overlay-guest.sh > /tmp/log 2>&1; echo END >> /tmp/log', 310000);
let log = '';
for (let i = 0; i < 160 && !/^END$/m.test(log); i++) { await new Promise((r) => setTimeout(r, 2000)); const l = await sh('cat /tmp/log', 20000); if (l.startsWith(log)) process.stdout.write(l.slice(log.length)); log = l; }
console.log();
const ok = (log.match(/^OK /gm) || []).length, bad = log.split('\n').filter((l) => l.startsWith('FAIL '));
const all = /^DONE$/m.test(log) && !bad.length && ok > 0;
const sum = ['=== SUMMARY ===', ...bad, ...(/^DONE$/m.test(log) ? [] : ['FAIL the script did not finish; last line: ' + log.split('\n').at(-1)]), ...log.split('\n').filter((l) => l.startsWith('INFO')), `RESULT ${all ? 'OK' : 'FAIL'}: OVERLAY-GUEST OK ${ok} FAIL ${bad.length}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
process.exit(all ? 0 : 1);
