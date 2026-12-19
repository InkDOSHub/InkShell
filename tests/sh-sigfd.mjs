// SH-SIG: signals and file descriptors in the default /bin/sh (dash as WebAssembly) vs BusyBox sh, on the unkernel kernel
// through InkShell's bridge. Each snippet runs in both shells; the report says which fail only in dash (REACH F1/F2/F3).
// node tests/sh-sigfd.mjs DIR   (DIR from tests/m3-prep.sh DIR dash; needs `npm i unkernel@<pinned>`)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1536, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: () => {} });
const sh = async (cmd, timeout = 240000) => {
  let r; try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  return { out: strip(r.stdout + r.stderr).replace(/\s+$/, ''), code: r.exitCode };
};
const q = (s) => "'" + s.replace(/'/g, `'\\''`) + "'";
await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/');
const add = await sh('apk add dash 2>&1 | grep -E "^(OK|ERROR)"', 400000); console.log(add.out);
const T = [
  ['exec 3>file, write, close', 'cd /tmp && exec 3>f3; echo three >&3; exec 3>&-; cat f3', /^three$/],
  ['exec 5>file', 'cd /tmp && exec 5>f5; echo five >&5; exec 5>&-; cat f5', /^five$/],
  ['exec 9>file, child writes to fd 9', 'cd /tmp && exec 9>f9; busybox sh -c "echo child >&9"; exec 9>&-; cat f9', /^child$/, 'open'],
  ['cmd 3>file (one command)', 'cd /tmp && { echo brace >&3; } 3>fb; cat fb', /^brace$/],
  ['exec 3<file read', 'cd /tmp && printf "line\\n" > r3; exec 3<r3; read x <&3; echo "$x"', /^line$/],
  ['dup 3>&1', 'exec 3>&1; echo dup >&3', /^dup$/],
  ['flock on fd 9', 'cd /tmp && exec 9>lk; flock 9 && echo locked', /^locked$/, 'open'],
  ['trap EXIT', 'trap "echo bye" EXIT; true', /^bye$/],
  ['trap on kill -USR1 $$', 'trap "echo caught" USR1; kill -USR1 $$; echo after', /caught[\s\S]*after/],
  ['trap on kill -TERM $$', 'trap "echo term" TERM; kill -TERM $$; echo after', /term[\s\S]*after/],
  ['kill -TERM $$ without trap ends the shell', 'kill -TERM $$; echo not-here', /^(?![\s\S]*not-here)/],
  ['kill -0 $$ (is it alive)', 'kill -0 $$ && echo alive', /^alive$/],
  ['kill a background job', 'sleep 30 & p=$!; kill $p; wait $p; echo "rc=$?"', /(^|\n)rc=143$/m],
];
const rows = []; let dashOnly = 0, broken = 0; // 'open' = known gap (child fd inheritance): reported, not a CI failure
for (const [name, s, re, open] of T) {
  const b = await sh('busybox sh -c ' + q(s), 60000), d = await sh('dash -c ' + q(s), 60000);
  const bo = re.test(b.out), dok = re.test(d.out); if (bo && !dok) { dashOnly++; if (!open) broken++; }
  rows.push(`${bo ? 'OK  ' : 'FAIL'} busybox | ${dok ? 'OK  ' : 'FAIL'} dash | ${name}` + (dok ? '' : (open ? ' [open]' : '') + ' — dash: ' + JSON.stringify(d.out.slice(-80))));
}
console.log(rows.join('\n'));
const sum = ['=== SUMMARY ===', `SH-SIG measure: ${broken ? 'FAIL' : 'OK'} ${T.length - dashOnly}/${T.length} (failing only in dash: ${dashOnly}, of them known open: ${dashOnly - broken}; smaller is better) [CI-Node]`];
console.log(sum.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, rows.join('\n') + '\n' + sum.join('\n') + '\n');
host.close(); await vm.stop(); process.exit(broken ? 1 : 0);
