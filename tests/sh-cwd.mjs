// SH-CWD: the folder in which dash (WebAssembly, /bin/sh) starts its programs. After "cd /" they started in the shell's old folder,
// and an ordinary user in a folder that is not theirs (su from /root) could start none. Every case runs in BusyBox ash too, a Linux
// program: both must say the same.
// node tests/sh-cwd.mjs DIR   (DIR from tests/m3-prep.sh DIR dash make; needs `npm i unkernel@<pinned>`)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const vm = await createKernel({
  distro: await fetchDistro('alpine'),
  memoryMiB: 1024,
  mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } },
});
const host = serveInkWasi(vm.vsock, { log: () => {} });
const sh = async (cmd) => {
  try {
    const r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout: 300000 });
    return (r.stdout + r.stderr).replace(/\r/g, '').trim().replace(/\n/g, ' | ');
  } catch (e) {
    return 'exec failed: ' + (e && e.message);
  }
};
const q = (s) => "'" + s.replace(/'/g, `'\\''`) + "'";
await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay > /dev/null 2>&1');
console.log(await sh('cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && apk add dash make 2>&1 | grep -E "^(OK|ERROR)"'));
await sh(
  'adduser -D u1; chmod 700 /root; mkdir -p /tmp/w/sub; echo old > /root/mark; cp /usr/local/bin/dash /usr/bin/dash',
);

const W = 'busybox pwd';
const cases = [
  // name, folder to start in, user, script
  ['cd /, then a program', '/root', 'root', `cd /; ${W}`],
  ['a program sees the right files after cd /', '/root', 'root', 'cd /; busybox ls mark 2>&1 | sed "s/^ls: //"'],
  ['cd / in $(...) and in ( )', '/root', 'root', `echo "$(cd /; ${W})"; (cd /; ${W}); ${W}`],
  ['cd / and back', '/root', 'root', `cd /; ${W}; cd /tmp/w; ${W}; cd ..; cd ..; ${W}; cd /root; ${W}`],
  ['no cd', '/tmp/w', 'root', W],
  ['started in /', '/', 'root', `${W}; cd /tmp; ${W}; cd /; ${W}`],
  [
    'a folder made again with the same name',
    '/tmp/w/sub',
    'root',
    `rmdir /tmp/w/sub; mkdir /tmp/w/sub; cd /tmp/w/sub; touch n; ls /tmp/w/sub; rm n`,
  ],
  ['a program that is not there', '/root', 'root', 'nosuch-xyz 2> /dev/null; echo $?'],
  ['ordinary user in /root', '/root', 'u1', `${W}; id -u; echo "$(id -un)"`],
  ['ordinary user in /root, with a pipe', '/root', 'u1', 'cat /etc/hostname | wc -l'],
];
let bad = 0;
for (const [name, dir, user, script] of cases) {
  const as = (shell) =>
    sh(
      `cd ${dir}; ` + (user === 'root' ? `${shell} -c ${q(script)}` : `su ${user} -c ${q(`${shell} -c ${q(script)}`)}`),
    );
  const want = await as('busybox ash'),
    got = await as('/usr/bin/dash'),
    ok = got === want && want.length > 0;
  if (!ok) bad++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (Linux: ${want})`}`);
}
const o = `=== SUMMARY ===\nSH-CWD: ${cases.length - bad} of ${cases.length} as in Linux\nRESULT ${bad ? 'FAIL' : 'OK'}`;
console.log(o);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, o + '\n');
host.close();
await vm.stop();
process.exit(bad ? 1 : 0);
