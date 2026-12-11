// DASH-SUB: in dash (WebAssembly) a $(...) of one external command starts that command directly (no new dash), and
// $(echo ...) / $(printf ...) run the builtin in memory; anything else is still a new dash. Checks the results against
// the old way (INK_DASH_SUBNEW=1) and measures 40 $(...) of each kind.
// node tests/dash-sub.mjs DIR   (DIR from tests/m3-prep.sh DIR dash; needs `npm i unkernel@<pinned>`)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
let bad = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) bad++; };
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: () => {} });
const sh = async (cmd) => {
  let r; const t0 = performance.now();
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout: 300000 }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  const out = strip(r.stdout + r.stderr).replace(/\s+$/, '');
  console.log(`$ ${cmd.slice(0, 300)}\n${out.slice(-600)}\n(exit ${r.exitCode})`);
  return { out, code: r.exitCode, ms: performance.now() - t0 };
};
const q = (s) => "'" + s.replace(/'/g, `'\\''`) + "'";
await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && apk add dash 2>&1 | grep -E "^(OK|ERROR)"');
const D = (env, s) => sh(`mkdir -p /tmp/ds && cd /tmp/ds && ${env} /usr/local/bin/dash -c ${q(s)}`);
const cases = [
  ['external, PATH search', 'printf "a\\nb\\n" > f; echo "[$(wc -l < f)]" "[$(basename /x/y.c .c)]"'],
  ['external with a pipe inside: a new dash', 'echo "[$(cat f | wc -l)]"'],
  ['$? of the command, and $? kept before it', 'false; echo "$? $(echo in) $?"; x=$(false); echo "x=$?"; y=$(ls /nonexist 2>/dev/null); echo "y=$?"'],
  ['builtin echo/printf', 'i=3; echo "<$(echo a $i)>" "<$(printf "%s-%d" b 4)>" "<$(echo -n c)>"'],
  ['trailing newlines dropped', 'printf "<%s>\\n" "$(printf "z\\n\\n\\n")"'],
  ['side effects stay in the sub-shell', 'unset v; a=$(echo ${v=set}); echo "a=$a v=${v-unset}"; n=1; b=$(echo $((n=5))); echo "b=$b n=$n"'],
  ['not found = 127', 'x=$(nosuchcmd-xyz 2>/dev/null); echo "nf=$?"'],
  ['function of one external command', 'count() { grep -c "$2" "$1"; }; printf "a\\nab\\n" > g; set -- p q; echo "$(count g a) $(count g b) $1 $2"'],
  ['function of two commands, function that sets a variable: a new dash', 'f2() { echo x; echo y; }; h() { v=1; }; echo "$(f2)"; z=$(h); echo "v=${v-unset}"'],
  ['builtin error message kept', 'v=$(printf "%d" x); echo "[$v]"'],
  ['cd in $(...) does not move the shell', 'cd /tmp/ds; p=$(cd / && pwd); echo "$p $(pwd)"'],
];
const want = {};
for (const [name, s] of cases) {
  const a = await D('INK_DASH_SUBNEW=1', s), b = await D('', s);
  want[name] = a.out;
  ok(a.out === b.out && a.code === b.code && a.out.length > 0, `${name}: same as a new dash` + (a.out === b.out ? '' : ` (new dash: ${JSON.stringify(a.out)}, now: ${JSON.stringify(b.out)})`));
}
ok(want['$? of the command, and $? kept before it'] === '1 in 1\nx=1\ny=1', '$? values as POSIX: "1 in 1", x=1, y=1');
ok(want['side effects stay in the sub-shell'] === 'a=set v=unset\nb=5 n=1', 'assignments inside $(...) do not leak');
// over 1 MB from a builtin: the memory buffer overflows, so a new dash runs it (no extra message)
const big = await D('', 'u=$(printf "%01200000d" 0); echo ${#u}; w=$(printf "%0900000d" 0); echo ${#w}');
ok(big.out === '1200000\n900000', '$(printf) of 1.2 MB (a new dash) and 0.9 MB (memory): right lengths, no message');
const T = {};
for (const [k, body] of [['external', 'basename /a/b'], ['echo', 'echo $i'], ['function', 'count /etc/passwd root']])
  for (const [env, name] of [['INK_DASH_SUBNEW=1', 'old'], ['', 'new'], ['INK_DASH_SUBNEW=1', 'old'], ['', 'new']]) {
    const r = await D(env, `count() { grep -c "$2" "$1"; }; i=0; while [ $i -lt 40 ]; do x=$(${body}); i=$((i+1)); done; echo $x`);
    ok(r.code === 0 && /^(b|39|1)$/.test(r.out), `${name}: 40 x $(${body})`);
    T[k + name] = Math.min(T[k + name] ?? 1e9, r.ms);
  }
const row = (k, body) => `$(${body}): new dash ${(T[k + 'old'] / 40).toFixed(1)} ms -> ${(T[k + 'new'] / 40).toFixed(1)} ms each`;
const l = `=== SUMMARY ===\nDASH-SUB: ${bad ? bad + ' FAIL' : 'OK'}\n40 x $(...) from dash, best of 2, smaller is better\n${row('external', 'basename /a/b')}\n${row('echo', 'echo $i')}\n${row('function', 'count /etc/passwd root')}`;
console.log(l); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n');
host.close(); await vm.stop(); process.exit(bad ? 1 : 0);
