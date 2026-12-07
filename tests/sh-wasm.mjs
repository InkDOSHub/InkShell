// SH-WASM (measure): dash 0.5.12 as WebAssembly (release wasm-tools-46) vs the BusyBox sh of the guest, on the unkernel kernel
// through InkShell's bridge (inkwasi.js + wasi.js). Measures the same shell loop in both, and lists which shell features work
// without fork (simple external commands start through the host channel; pipes, $(...), subshells and & are expected to fail).
// Fails only when dash is missing, crashes, or the loop result is wrong: the feature list is the finding, not a failure.
// node tests/sh-wasm.mjs DIR   (DIR from tests/m3-prep.sh; needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const N = 20000; // loop turns: BusyBox sh in the guest takes seconds, dash a fraction
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const res = [], feat = [];
const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); res.push([c, msg]); };

const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1536, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: (m) => console.log('[inkwasi] ' + m) });
const sh = async (cmd, timeout = 240000) => {
  let r; const t0 = Date.now();
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  const out = strip(r.stdout + r.stderr).replace(/\s+$/, '');
  console.log(`$ ${cmd}\n${out.slice(-1500)}\n(exit ${r.exitCode}, ${Date.now() - t0} ms)`);
  return { out, code: r.exitCode, ms: Date.now() - t0 };
};
const q = (s) => "'" + s.replace(/'/g, `'\\''`) + "'";

const setup = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && head -3 /proc/sys/fs/binfmt_misc/inkwasi');
ok(setup.code === 0 && /enabled/.test(setup.out), 'binfmt_misc: .wasm files go to inkwasi');
const add = await sh('apk add dash 2>&1 | grep -E "^(OK|ERROR)"', 400000);
ok(/OK: dash installed/.test(add.out), 'apk add dash (WebAssembly catalog build)');

// the same loop: a counter, arithmetic, test and a case per turn (the shell's own work, no programs started)
const loop = `i=0; s=0; while [ $i -lt ${N} ]; do i=$((i+1)); case $i in *7) s=$((s+i));; esac; done; echo $s`;
const want = String(Array.from({ length: N }, (_, k) => k + 1).filter((v) => v % 10 === 7).reduce((a, b) => a + b, 0));
const bb = await sh(`busybox sh -c ${q(loop)}`, 600000);
const da = await sh(`dash -c ${q(loop)}`, 600000);
ok(bb.code === 0 && bb.out.endsWith(want), `BusyBox sh loop ${N} (${bb.ms} ms)`);
ok(da.code === 0 && da.out.endsWith(want), `dash (WebAssembly) loop ${N} (${da.ms} ms)` + (da.code === 0 && da.out.endsWith(want) ? '' : ': ' + da.out.slice(-120)));
const start = await sh('dash -c true');

// what works without fork: [name, script, must match]; a miss is listed, not failed
await sh(`cd /root && printf 'a\\nb\\n' > f.txt`);
const F = [
  ['builtins (echo, printf, test, case, function)', 'f(){ printf "%s-" "$1"; }; f x; [ -n y ] && echo ok', /^x-ok$/],
  ['simple external command (ls)', 'ls /root/f.txt', /^\/root\/f\.txt$/],
  ['external with relative path after cd', 'cd /root && cat f.txt', /^a\nb$/],
  ['exit status of an external command', 'false; echo $?', /^1$/],
  ['command not found = 127', 'nosuchcmd 2>/dev/null; echo $?', /127$/],
  ['redirect builtin output > file', 'cd /root && echo hi > r.txt && busybox cat r.txt', /^hi$/],
  ['pipe a | b', 'echo abc | tr a x', /^xbc$/],
  ['command substitution $(...)', 'echo $(echo sub)', /^sub$/],
  ['subshell ( ... )', '(echo inner)', /^inner$/],
  ['background & + wait', 'sleep 0 & wait; echo done', /^done$/],
  ['here-document', 'cat <<EOF\nheredoc\nEOF', /^heredoc$/],
];
for (const [name, cmd, re] of F) {
  const w = await sh(`dash -c ${q(cmd)}`, 60000);
  const good = re.test(w.out);
  feat.push([good, name]);
  console.log((good ? 'WORKS ' : 'NO    ') + name + (good ? '' : ': ' + w.out.split('\n').slice(-1)[0].slice(0, 100)));
}
const fails = res.filter((r) => !r[0]).length;
const speed = bb.ms && da.ms ? (bb.ms / da.ms).toFixed(1) + 'x' : '?';
const sum = ['=== SUMMARY ===', `SH-WASM measure: ${res.length - fails}/${res.length} OK [CI-Node]`,
  `loop ${N}: BusyBox sh ${bb.ms} ms, dash WASM ${da.ms} ms = dash ${speed} faster (incl. guest exec); dash -c true ${start.ms} ms`,
  `without fork: ${feat.filter((f) => f[0]).length}/${feat.length} work`,
  'works: ' + feat.filter((f) => f[0]).map((f) => f[1]).join('; '),
  'not yet: ' + feat.filter((f) => !f[0]).map((f) => f[1]).join('; '),
  ...res.filter((r) => !r[0]).map((r) => 'FAIL ' + r[1]).slice(0, 8)];
console.log(sum.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum.join('\n') + '\n');
host.close();
await vm.stop();
process.exit(fails ? 1 : 0);
