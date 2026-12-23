// What:  TOOLS-DEFAULT: which program answers to awk, diff, cmp, diff3, sdiff and sed in the guest: the catalog's WebAssembly build
//        once the host answers, mawk or BusyBox before, Alpine's own gawk/diffutils when installed on purpose; and what a call costs.
// Never: needs the network of the guest; and never fails on a time, only prints it.
// node tests/tools-default.mjs DIR   (DIR from tests/m3-prep.sh DIR onetrue-awk diffutils cmp diff3 sdiff sed; needs `npm i unkernel@<pinned>`)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const plain = (s) =>
  String(s)
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\r/g, '');
let bad = 0;
const ok = (c, m) => {
  console.log((c ? 'PASS ' : 'FAIL ') + m);
  if (!c) bad++;
};
const vm = await createKernel({
  distro: await fetchDistro('alpine'),
  memoryMiB: 1024,
  mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } },
});
const host = serveInkWasi(vm.vsock, { log: () => {} });
const sh = async (cmd) => {
  const t0 = performance.now();
  let r;
  try {
    r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/tmp', timeout: 300000 });
  } catch (e) {
    r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 };
  }
  const out = plain(r.stdout + r.stderr).trimEnd();
  console.log(`$ ${cmd.slice(0, 300)}\n${out.slice(-700)}\n(exit ${r.exitCode})`);
  return { out, code: r.exitCode, ms: performance.now() - t0 };
};
const which = (n) => sh(`${n} --version 2>&1 | head -1`).then((r) => r.out);
// mawk is installed by hand: the set-up's own install would hide a set-up that fails without it
const setup = 'INKSOC_NONET=1 sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay > /tmp/setup.log 2>&1';
await sh(setup + '; echo $?; tail -3 /tmp/setup.log');

// 1. nothing installed yet: Alpine's programs answer, and nothing is installed behind the user's back
await sh('printf "a b\\nc d\\n" > f; printf "a b\\nc e\\n" > g');
const before = await sh(`awk '{print $2}' f; diff f g | head -1; cmp f g; sed s/a/X/ f | head -1`);
ok(/^b\nd\n--- f\nf g differ: \S+ 7, line 2\nX b$/.test(before.out), 'before any install: BusyBox answers');

// 2. the catalog's builds installed
await sh('cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && apk add onetrue-awk diffutils sed 2>&1 | tail -2');
ok(/^awk version 20/.test(await which('awk')), 'awk = one-true-awk');
for (const n of ['diff', 'cmp', 'diff3', 'sdiff'])
  ok(new RegExp(`^${n} \\(GNU diffutils\\) 3\\.12`).test(await which(n)), `${n} = GNU diffutils 3.12`);
const same = await sh(
  'diff -y -W 20 f g; echo f | xargs -I{} diff --label x --label y -u {} g; find f -exec diff -c {} g \\; | wc -l',
);
ok(/c e/.test(same.out) && /--- x\n\+\+\+ y/.test(same.out), 'diff from xargs and find is the same GNU diff');
const sed = await sh(
  `printf 'foo bar\\n' | sed 's/\\bfoo\\b/X/'; printf '1\\n2\\n3\\n' | sed '1,2c t'; echo ax | sed '/x/{s/a/b/}'`,
);
ok(sed.out === 'X bar\nt\n3\nbx', "sed = Alpine's, also with the catalog's uutils sed installed");
// apk looks each name up with awk, many times: with the catalog's awk there, making the 12 programs ready took 7.4 s, not 2 s
const inApk = await sh(
  `cp /usr/local/bin/awk /tmp/awk.real; printf '#!/bin/sh\necho x >> /tmp/awk.calls\nexec /tmp/awk.real "$@"\n' > /usr/local/bin/awk; ` +
    `awk 1 /dev/null; wc -l < /tmp/awk.calls; apk info onetrue-awk | head -1; wc -l < /tmp/awk.calls; mv /tmp/awk.real /usr/local/bin/awk`,
);
ok(/^1\nonetrue-awk \[wasm\].*\n1$/.test(inApk.out), 'apk itself does not start the WebAssembly awk');
const pipe = await sh(
  `awk 'BEGIN { print "x" > "/dev/stderr"; print "y" > "/dev/null"; "echo z" | getline a; print a; system("echo s") }'`,
);
ok(pipe.out.split('\n').sort().join() === 's,x,z', 'awk: /dev/stderr, /dev/null, getline from a command, system()');

// 3. INKSOC_BUSYBOX=1, and a script that runs before the page's host answers
const bb = await sh('INKSOC_BUSYBOX=1 awk --version 2>&1 | head -1; INKSOC_BUSYBOX=1 diff --version 2>&1 | head -1');
ok(!/version 20|GNU diffutils/.test(bb.out), 'INKSOC_BUSYBOX=1: BusyBox');
const early = await sh(
  `mv /run/inksoc-wasi-up /run/up; awk '{print $1}' f; diff f g | tail -1; cmp -s f f && echo same; ` +
    'awk --version 2>&1 | head -1; mv /run/up /run/inksoc-wasi-up',
);
ok(
  /^a\nc\n\+c e\nsame\n/.test(early.out) && !/version 20/.test(early.out),
  'before the host answers (boot): awk, diff and cmp work',
);

// 4. a second boot changes nothing; removing the programs gives the old ones back
const links = 'ls -li --full-time /usr/local/sbin | grep -E " (awk|diff|cmp|diff3|sdiff|sed) "';
const l1 = await sh(links);
await sh('/usr/local/sbin/inksoc-tool-links');
ok(l1.out.split('\n').length === 6 && (await sh(links)).out === l1.out, 'the 6 links are not written again');

// 5. cost of a call, best of 3 (smaller is better)
const T = {};
const loop = (c) => `i=0; while [ $i -lt 30 ]; do ${c} > /dev/null; i=$((i+1)); done`;
for (let k = 0; k < 3; k++)
  for (const [name, c] of [
    ['awk now', `awk '{print}' f`],
    ['BusyBox awk', `busybox awk '{print}' f`],
    ['diff now', 'diff f f'],
    ['BusyBox diff', 'busybox diff f f'],
  ])
    T[name] = Math.min(T[name] ?? 1e9, (await sh(loop(c))).ms / 30);

// 6. Alpine's own, asked for with apk add --native, wins; without it the catalog is back. No network here: a script stands for
//    the package's program (gawk brings /usr/bin/gawk and makes /usr/bin/awk a link to it)
const own = async (n) => (await sh(`/usr/local/sbin/inksoc-tool-links; ${n} --version`)).out;
await sh(
  `cp /etc/apk/world world; for n in gawk diff; do printf '#!/bin/sh\\necho own %s\\n' $n > $n; chmod 755 $n; done`,
);
await sh('ls -l /usr/bin/awk /usr/bin/diff; mv diff /usr/bin/diff; mv gawk /usr/bin/gawk; ln -sf gawk /usr/bin/awk');
ok(
  /^diff \(GNU/.test(await own('diff')),
  "a diff of Alpine's that nobody asked for (not in world): the catalog's stays",
);
await sh('printf "gawk\\ndiffutils\\n" >> /etc/apk/world');
ok(
  (await own('awk')) === 'own gawk' && (await own('diff')) === 'own diff',
  "Alpine's gawk and diffutils, asked for, win",
);
ok(/^cmp \(GNU/.test(await own('cmp')), 'a name the package did not bring stays with the catalog');
await sh('cp world /etc/apk/world; for n in awk diff; do ln -sf /bin/busybox /usr/bin/$n; done');
ok(
  /^awk version 20/.test(await own('awk')) && /^diff \(GNU/.test(await own('diff')),
  "after their removal: the catalog's",
);

await sh('apk del onetrue-awk diffutils 2>&1 | tail -2');
const after = await sh(`awk '{print $2}' f; diff f g | head -1`);
ok(after.out === 'b\nd\n--- f', 'after apk del: BusyBox answers again');

const cost = Object.entries(T).map(([k, v]) => `${k} ${v.toFixed(1)}`);
const sum = `=== SUMMARY ===\nTOOLS-DEFAULT: ${bad ? bad + ' FAIL' : 'OK'}\nms per call from sh, best of 3 x 30, smaller is better: ${cost.join(', ')}`;
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum + '\n');
host.close();
await vm.stop();
process.exit(bad ? 1 : 0);
