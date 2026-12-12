// SUB-SELF: a dash sub-shell (fork emulation: ink_forkshell asks the host to start "dash" with INK_DASH_STATE) runs the same file
// as the dash that asks, not the first "dash" on PATH. A device that once ran "apk add dash" keeps an older catalog dash in
// /usr/local/bin (before /usr/bin on PATH): every sub-shell of /bin/sh (the current dash) ran that one, without DASH-SUB2's direct
// $(fn ...), so realbench's `script` step started a new dash per $(count ...). Here: that older dash (wasm-tools-53-dashsub) in
// /usr/local/bin, /bin/sh = the overlay's dash; before (INK_NOSUBSELF=1) vs after: outputs identical, after faster.
// node tests/sub-self.mjs DIR   (DIR from tests/m3-prep.sh DIR grep coreutils sort, plus DIR/lua.tgz and DIR/olddash.wasm)
import { appendFileSync, writeFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: () => {} });
const sh = async (cmd) => {
  const t0 = performance.now(); let r;
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout: 150000 }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  return { out: strip(r.stdout + r.stderr).trim(), ms: Math.round(performance.now() - t0) };
};
const inst = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && apk add grep coreutils sort 2>&1 | grep -c "^OK"; ' +
  'cp /mnt/m3/olddash.wasm /usr/local/bin/dash && chmod 755 /usr/local/bin/dash; sh /mnt/m3/overlay/usr/local/bin/inksh auto 2>&1 | tail -n 1');
// realbench's report.sh, as realbench writes it
const prep = await sh(`mkdir -p w && cd w && tar -xzf /mnt/m3/lua.tgz && printf '%s\\n' 'count() { grep -c "$2" "$1"; }' 'for f in "$1"/src/*.c; do' ` +
  `'  n=$(wc -l < "$f"); fn=$(count "$f" '\\''^[a-z].*('\\''); inc=$(count "$f" '\\''^#include'\\'')' '  echo "\${f##*/} $n $fn $inc"' ` +
  `'done | sort -k2 -n -r > files.txt' 'echo "files: $(wc -l < files.txt)"; md5sum < files.txt' > report.sh && echo prep ok`);
console.log(inst.out.replace(/\n/g, ' | '), '|', prep.out);
// [name, command run by /bin/sh (the overlay's dash)]
const C = [
  ['realbench script', `sh -c 'script() { sh report.sh lua-5.4.6; }; out=$(script 2>&1); echo "$out"'`],
  ['sub-shell state', `sh -c 'x=1; f() { echo "f $1 $x"; }; (x=2; f a; cd /tmp; pwd); echo "x=$x $(pwd)"; f b | cat; set -- p q; (echo "$# $2")'`],
  ['pipe + while', `sh -c 'printf "a\\nb\\n" | while read -r l; do echo "<$l>"; done; echo done | { read -r v; echo "$v"; }'`],
  ['exit status', `sh -c '(exit 3); echo $?; (false) || echo or; set -e; (true); echo still'`],
  ['plain dash on PATH', `sh -c 'dash -c "echo \\$0 ok"; command -v dash'`],
];
const res = []; let bad = 0;
for (const [name, cmd] of C) {
  const t = { b: 1e9, a: 1e9, ob: null, oa: null };
  for (let i = 0; i < 2; i++) for (const env of ['INK_NOSUBSELF=1', 'SUBSELF=1']) {
    const r = await sh(`cd w && export ${env} && ${cmd}`); const k = env[0] === 'I' ? 'b' : 'a';
    t[k] = Math.min(t[k], r.ms); if (t['o' + k] === null) t['o' + k] = r.out; else if (t['o' + k] !== r.out) t['o' + k] += ' [UNSTABLE]';
  }
  const fast = name !== 'realbench script' || t.a < t.b * 0.8;
  const ok = t.oa === t.ob && fast && !/UNSTABLE|exec failed|rror|Cannot/.test(t.oa) && (name !== 'realbench script' || /^files: 34/.test(t.oa));
  if (!ok) bad++;
  console.log(`${name}: before ${t.b} ms, after ${t.a} ms | ${t.oa.replace(/\n/g, ' | ').slice(0, 200)}`);
  res.push(`${ok ? 'OK  ' : 'FAIL'} ${name.padEnd(18)} before ${String(t.b).padStart(5)} ms, after ${String(t.a).padStart(5)} ms` +
    (ok ? '' : ` | before: ${t.ob.slice(-160)} | after: ${t.oa.slice(-160)}${fast ? '' : ' | not 20% faster'}`));
}
const l = `=== SUMMARY ===\nSUB-SELF [Node ${process.version}, bridge]: ${bad ? bad + ' FAIL' : 'OK'} (ms, smaller is better; before = INK_NOSUBSELF=1, older dash in /usr/local/bin)\n${res.join('\n')}`;
console.log(l); writeFileSync('sub-self-summary.txt', l + '\n');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n');
host.close(); await vm.stop(); process.exit(bad ? 1 : 0);
