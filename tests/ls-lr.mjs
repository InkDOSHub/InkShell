// LS-LR: uutils `coreutils ls -lR` stopped at the first subfolder ("not listing already-listed directory"): upstream's WASI FileInformation
// compared file type and size, so folders of the same size were "the same". tools/wasm-tools/patches/coreutils/fileinfo-wasi.patch compares device + inode.
// Checks (Linux guest only, no browser): ls -lR exits 0 and lists the same names as BusyBox; two folders have different inode numbers
// through the WASM bridge (and the same as BusyBox sees); cp -r of the tree gives an identical copy (diff -r) and keeps the files of the same size apart.
// node tests/ls-lr.mjs DIR   (DIR from tests/m3-prep.sh with coreutils; needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { writeFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: () => {} });
const sh = async (cmd, timeout = 120000) => {
  let r;
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; export HOME=/root LC_ALL=C; ' + cmd], { user: 'root', cwd: '/root', timeout }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  return { out: strip(r.stdout + r.stderr).trim(), code: r.exitCode };
};
const must = async (cmd, to) => { const r = await sh(cmd, to); console.log(`$ ${cmd.slice(0, 200)}\n${r.out.slice(-600)}\n(exit ${r.code})`); return r; };
const res = [];
const ok = (c, m) => { res.push([!!c, m]); };

const setup = await must('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && apk add coreutils 2>&1 | grep -E "^(OK|ERROR)|rror"', 600000);
ok(/OK/.test(setup.out), 'apk add coreutils');
await must('coreutils ls /etc > /dev/null'); // compile once

for (const B of ['/root', '/tmp']) {
  const T = `${B}/lslr`;
  // 3 nested levels; folders a, b and files f1, f2 have the same size on purpose (the old heuristic: type + size)
  const mk = await must(`rm -rf ${T} ${T}2; mkdir -p ${T}/a/a1/a2 ${T}/b/b1 ${T}/c && echo one > ${T}/f1 && echo two > ${T}/f2 && echo aaa > ${T}/a/x && echo bbb > ${T}/a/a1/y && echo ccc > ${T}/a/a1/a2/z && echo ddd > ${T}/b/b1/w && echo ok`);
  if (!/ok$/.test(mk.out)) { ok(false, `${B}: tree made`); continue; }
  const lr = await must(`coreutils ls -lR ${T} > ${B}/lr.out 2> ${B}/lr.err; echo "exit $?"; cat ${B}/lr.err`);
  ok(/exit 0/.test(lr.out) && !/already-listed/.test(lr.out), `${B}: coreutils ls -lR exit 0, no loop error (${lr.out.split('\n')[0]})`);
  const names = (c) => `${c} -lR ${T} | awk 'NF>=9 {print $NF} /:$/ {print}' | sort | tr '\\n' ' '`;
  const w = await sh(names('coreutils ls')), b = await sh(names('busybox ls'));
  ok(w.out && w.out === b.out, `${B}: ls -lR names equal to BusyBox (${w.out.split(' ').length - 1} names)`);
  if (w.out !== b.out) console.log(`WASM:    ${w.out}\nBusyBox: ${b.out}`);
  const iw = await sh(`coreutils ls -id ${T}/a ${T}/b ${T}/c | awk '{print $1}' | tr '\\n' ' '`), ib = await sh(`busybox ls -id ${T}/a ${T}/b ${T}/c | awk '{print $1}' | tr '\\n' ' '`);
  const n = iw.out.trim().split(' ');
  ok(n.length === 3 && new Set(n).size === 3 && iw.out === ib.out, `${B}: inode numbers of 3 folders through WASM differ and equal BusyBox ([${iw.out.trim()}] vs [${ib.out.trim()}])`);
  const cp = await must(`coreutils cp -r ${T} ${T}2; echo "exit $?"; busybox diff -r ${T} ${T}2 && echo same`);
  ok(/exit 0/.test(cp.out) && /same$/.test(cp.out), `${B}: coreutils cp -r then diff -r clean`);
}
const fails = res.filter((r) => !r[0]).length;
const out = ['=== SUMMARY ===', ...res.map(([p, m]) => `${p ? 'OK  ' : 'FAIL'} ${m} [CI-Node]`), fails ? `RESULT: ${fails} FAIL` : 'RESULT: all OK'];
console.log(out.join('\n'));
writeFileSync('ls-lr-summary.txt', out.join('\n') + '\n');
host.close();
process.exit(fails ? 1 : 0);
