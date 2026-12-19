// REACH F5/F6: COLORTERM=truecolor in the login profile and a valid /etc/machine-id (32 hex digits, kept across runs of the setup).
// node tests/env-f5f6.mjs DIR   (DIR from tests/m3-prep.sh DIR; needs `npm i unkernel@<pinned>`)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';

const DIR = process.argv[2];
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const sh = async (cmd) => { const r = await vm.exec('sh', ['-c', cmd], { user: 'root', cwd: '/root', timeout: 120000 }); return (r.stdout + r.stderr).trim(); };
await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay');
const ct = await sh('. /etc/profile; echo "$COLORTERM"');
const id1 = await sh('cat /etc/machine-id');
await sh('sh /usr/local/sbin/inksoc-uk-setup');
const id2 = await sh('cat /etc/machine-id');
const rows = [
  [ct === 'truecolor', `COLORTERM after login profile: "${ct}"`],
  [/^[0-9a-f]{32}$/.test(id1), `/etc/machine-id: "${id1}"`],
  [id1 === id2, 'machine-id kept when the setup runs again'],
];
const ok = rows.filter((r) => r[0]).length;
const out = rows.map(([g, t]) => (g ? 'OK   ' : 'FAIL ') + t).join('\n') + `\n=== SUMMARY ===\nENV-F5F6: ${ok === rows.length ? 'OK' : 'FAIL'} ${ok}/${rows.length} (bigger is better) [CI-Node]`;
console.log(out);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
await vm.stop(); process.exit(ok === rows.length ? 0 : 1);
