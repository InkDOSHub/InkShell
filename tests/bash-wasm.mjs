// BASH-WASM: GNU bash 5.3 as WebAssembly (catalog "bash", tools/wasm-tools/bash) with fork emulation: external commands start
// through the host channel, a sub-shell is a new bash with the command's text and this shell's state, $(one command) and
// $(echo/printf ...) need no new bash. Here: "apk add bash" from the catalog, then bash features with known outputs, and the time
// of a loop and of $(...) next to /bin/sh (the overlay's dash). Outputs must match; times are reported.
// node tests/bash-wasm.mjs DIR   (DIR from tests/m3-prep.sh DIR grep coreutils bash)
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
const inst = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && ' +
  'apk add grep coreutils bash 2>&1 | grep -c "^OK"; sh /mnt/m3/overlay/usr/local/bin/inksh auto 2>&1 | tail -n 1; ls -l /bin/bash | cut -c1-10; ' +
  'head -c 4 /usr/local/bin/bash | od -An -c | tr -d " "');
console.log('install:', inst.out.replace(/\n/g, ' | '));
const res = []; let bad = 0;
const check = (name, ok, ms, out, want) => {
  if (!ok) bad++;
  console.log(`${name}: ${ms} ms | ${out.replace(/\n/g, ' | ').slice(0, 300)}`);
  res.push(`${ok ? 'OK  ' : 'FAIL'} ${name.padEnd(20)} ${String(ms).padStart(6)} ms${ok ? '' : ` | got: ${out.replace(/\n/g, ' | ').slice(-200)} | want: ${want}`}`);
};
check('installed', /\\0asm/.test(inst.out) && /^l/m.test(inst.out), 0, inst.out, 'a WebAssembly /usr/local/bin/bash, /bin/bash a link');
// [name, bash script (single-quoted for bash -c), expected output]
const C = [
  ['external + 127', `echo a | grep a; nosuchcmd 2>/dev/null; echo "st=$?"`, 'a\nst=127'],
  ['comsub', `x=$(grep -c root /etc/passwd); y=$(echo hi there); z=$(printf "%s-%s" a b); echo "$x|$y|$z"`, '1|hi there|a-b'],
  ['function comsub', `f() { echo "f$1"; }; c() { grep -c "$1" /etc/passwd; }; echo "$(f 1)$(c root)$(c nosuch)"`, 'f110'],
  ['arith + nested', `echo $(( $(seq 10 | wc -l) * 2 ))`, '20'],
  ['arrays', `a=(x y z); declare -A m=([k]=v); (echo "\${#a[@]} \${a[1]} \${m[k]}"); echo "\${a[@]:1}" | cat`, '3 y v\ny z'],
  ['sub-shell state', `x=1; f() { echo "f $1 $x"; }; (x=2; f a; cd /tmp; pwd); echo "x=$x $(pwd)"; f b | cat; set -- p q; (echo "$# $2")`, 'f a 2\n/tmp\nx=1 /root\nf b 1\n2 q'],
  ['pipe + while', `n=; printf "a\\nb\\n" | while read -r l; do n=$l; echo "<$l>"; done; echo "n=$n"; shopt -s lastpipe 2>/dev/null; echo ok`, '<a>\n<b>\nn=\nok'],
  ['exit + set -e', `(exit 4); echo $?; (false) || echo or; set -e; false || true; echo still`, '4\nor\nstill'],
  ['background', `sleep 0.1 & p=$!; wait $p; echo "w=$? $([ "$p" -gt 0 ] && echo pid)"`, 'w=0 pid'],
  ['redirect + here', `cat <<EOF > /tmp/bw.txt\nl1 $((1+1))\nEOF\nwhile read -r a b; do echo "$a:$b"; done < /tmp/bw.txt; [[ -s /tmp/bw.txt && abc == a* ]] && echo match`, 'l1:2\nmatch'],
  ['pids', `[ "$$" != 42 ] && [ "$BASHPID" = "$$" ] && (s=$BASHPID; [ "$s" != "$$" ] && echo sub) && echo main`, 'sub\nmain'],
  ['exec', `(exec -a other sh -c "exit 7"); echo "st=$?"; (exec -a ls /bin/busybox -d /); echo in | (exec cat) | cat; ` +
    `(exec /nosuch) 2>/dev/null; echo "st=$?"; (exec echo f > /tmp/bw.e); cat /tmp/bw.e`, 'st=7\n/\nin\nst=127\nf'],
  ['sub-shell options', `set -o pipefail; shopt -s nullglob; (shopt -q nullglob && echo null; false | true; echo $?)`, 'null\n1'],
  ['pipefail', `false | true; echo "$? \${PIPESTATUS[*]}"; set -o pipefail; sh -c "exit 3" | cat; echo $?; true | cat; echo $?`, '0 1 0\n3\n0'],
  ['pipe closed early', `yes | head -n 1; echo "\${PIPESTATUS[1]}"`, 'y\n0'],
  ['shebang /bin/bash', `printf '#!/bin/bash\\necho "s \${BASH_VERSINFO[0]} $1"\\n' > /tmp/bw.sh; chmod +x /tmp/bw.sh; /tmp/bw.sh x`, 's 5 x'],
];
for (const [name, script, want] of C) {
  const q = script.replace(/'/g, `'\\''`);
  let r = await sh(`bash -c '${q}'`);
  const r2 = await sh(`bash -c '${q}'`); if (r2.ms < r.ms && r2.out === r.out) r = r2;
  check(name, r.out === want, r.ms, r.out, want.replace(/\n/g, ' | '));
}
// speed next to /bin/sh (dash): same script, same output
const S = [
  ['loop 20000', `i=0; while [ $i -lt 20000 ]; do i=$((i+1)); done; echo $i`],
  ['20 x $(grep)', `i=0; while [ $i -lt 20 ]; do n=$(grep -c root /etc/passwd); i=$((i+1)); done; echo $n`],
  ['20 x $(f)', `f() { grep -c "$1" /etc/passwd; }; i=0; while [ $i -lt 20 ]; do n=$(f root); i=$((i+1)); done; echo $n`],
];
const sp = [];
for (const [name, script] of S) {
  const q = script.replace(/'/g, `'\\''`); const t = {};
  for (const s of ['bash', 'sh']) { const a = await sh(`${s} -c '${q}'`); const b = await sh(`${s} -c '${q}'`); t[s] = { ms: Math.min(a.ms, b.ms), out: a.out }; }
  const ok = t.bash.out === t.sh.out && !/rror|exec failed/.test(t.bash.out);
  if (!ok) bad++;
  console.log(`${name}: bash ${t.bash.ms} ms (${t.bash.out}), sh ${t.sh.ms} ms (${t.sh.out})`);
  sp.push(`${ok ? 'OK  ' : 'FAIL'} ${name.padEnd(20)} bash ${String(t.bash.ms).padStart(6)} ms, sh ${String(t.sh.ms).padStart(6)} ms${ok ? '' : ` | bash: ${t.bash.out.slice(-120)} | sh: ${t.sh.out.slice(-120)}`}`);
}
const l = `=== SUMMARY ===\nBASH-WASM [Node ${process.version}, bridge]: ${bad ? bad + ' FAIL' : 'OK'} (ms, smaller is better)\n${res.join('\n')}\n${sp.join('\n')}`;
console.log(l); writeFileSync('bash-wasm-summary.txt', l + '\n');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n');
host.close(); await vm.stop(); process.exit(bad ? 1 : 0);
