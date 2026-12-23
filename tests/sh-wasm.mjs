// SH-WASM / SH-WASM2: dash 0.5.12 as WebAssembly (release wasm-tools-49) vs the BusyBox sh of the guest, on the unkernel kernel
// through InkShell's bridge (inkwasi.js + wasi.js). Measures the same shell loop in both, and lists which shell features work
// without fork: commands, redirection, pipes and here-documents through the host channel, sub-shells ($(...), ( ), &, builtins
// in a pipe) as a new dash with the command's text and the shell state (SH-WASM2b), and the same POSIX snippets in both shells.
// node tests/sh-wasm.mjs DIR   (DIR from tests/m3-prep.sh; needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const N = 20000; // loop turns: BusyBox sh in the guest takes seconds, dash a fraction
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const res = [];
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
// cost of a sub-shell: 20 $(...) in a loop (BusyBox forks; dash starts a new dash each time)
const subl = 'i=0; while [ $i -lt 20 ]; do x=$(echo $i); i=$((i+1)); done; echo $x';
const bbs = await sh(`busybox sh -c ${q(subl)}`, 120000), das = await sh(`dash -c ${q(subl)}`, 120000);
ok(das.code === 0 && das.out.endsWith('19'), `dash: 20 $(...) in a loop (${das.ms} ms)` + (das.out.endsWith('19') ? '' : ': ' + das.out.slice(-100)));

// features without fork: [name, script, must match]; SH-WASM2a (host channel) and SH-WASM2b (sub-shell = a new dash)
await sh(`cd /root && printf 'a\\nb\\n' > f.txt`);
const F = [
  ['builtins (echo, printf, test, case, function)', 'f(){ printf "%s-" "$1"; }; f x; [ -n y ] && echo ok', /^x-ok$/, 1],
  ['simple external command (ls)', 'ls /root/f.txt', /^\/root\/f\.txt$/, 1],
  ['external with relative path after cd', 'cd /root && cat f.txt', /^a\nb$/, 1],
  ['exit status of an external command', 'busybox false; echo $?', /^1$/, 1],
  ['command not found = 127', 'nosuchcmd 2>/dev/null; echo $?', /^127$/, 1],
  ['redirect > file and 2>/dev/null', 'cd /root && echo hi > r.txt && ls nosuch 2>/dev/null; cat r.txt', /^hi$/, 1],
  ['pipe a | b | c', 'printf "b\\na\\nc\\n" | sort | tr a-z A-Z', /^A\nB\nC$/, 1],
  ['here-document', 'cat <<EOF\nheredoc\nEOF', /^heredoc$/, 1],
  ['exec replaces the shell', 'exec echo viaexec', /^viaexec$/, 1],
  ['command substitution $(...)', 'echo $(echo sub)', /^sub$/, 1],
  ['subshell ( ... ) | cmd', '(echo inner) | cat', /^inner$/, 1],
  ['background & + wait', 'sleep 0 & wait; echo done', /^done$/, 1],
  ['$(...) nested, with a function and $@', 'f(){ echo "F$1"; }; set -- a b; echo $(f $(echo $2))', /^Fb$/, 1],
  ['sub-shell keeps $$ and $?, not its variables', 'x=1; (x=2); false; s=$(echo $?); [ "$(echo $$)" = "$$" ] && echo "$x $s same"', /^1 1 same$/, 1],
  ['exit status of ( exit 3 ) and cd inside ( )', 'cd /tmp; (cd / && exit 3); echo "$? $(pwd)"', /^3 \/tmp$/, 1],
  ['builtin loop writing 20000 lines into a pipe', 'i=0; while [ $i -lt 20000 ]; do echo line$i; i=$((i+1)); done | wc -l', /^\s*20000$/, 1],
  ['pipeline with & and $!', 'printf "a\\n" | cat > /tmp/bg.txt & p=$!; wait $p; cat /tmp/bg.txt; [ -n "$p" ] && echo pid', /^a\npid$/, 1],
  ['interactive prompt: PS1 escapes written out (\\w -> ~)', "cd /root && unset ENV && echo 'echo hi' | PS1='\\[\\033[36m\\]\\w \\$ ' dash -i 2>&1 | tr -d '\\033'", /\[36m~ # hi/, 1],
  ['here-document bigger than a pipe write (5000 bytes)', 'cat <<EOF | wc -c\n' + 'x'.repeat(5000) + '\nEOF', /^\s*5001$/, 1],
];
for (const [name, cmd, re, must] of F) {
  const w = await sh(`dash -c ${q(cmd)}`, 60000);
  const good = re.test(w.out);
  ok(good || !must, `dash: ${name}` + (good ? '' : ': ' + w.out.split('\n').slice(-1)[0].slice(0, 100)));
}
// a lazy install that fails (this folder has grep and gzip, not sort) is tried once per boot: later calls do not wait for it
await sh('echo a | sort', 200000);
const again = await sh('echo a | sort', 200000);
ok(again.out === 'a' && again.ms < 10000, `sort after its install failed: BusyBox at once (${again.ms} ms)`);

// the same POSIX snippets in BusyBox sh and dash: same output
const C = [
  'echo a b  c', 'x=5; echo $((x*3+1))', 'for i in 1 2 3; do printf "%s," $i; done; echo', 'case abc in a*) echo A;; *) echo B;; esac',
  'f(){ echo "f:$1:$#"; }; f one two', 'set -- a b c; shift; echo "$@" $#', 's="hello world"; echo ${s#hello } ${#s} ${s%%o*}',
  '[ 3 -gt 2 ] && echo yes || echo no', 'i=0; while [ $i -lt 5 ]; do i=$((i+1)); done; echo $i', 'printf "%05d|%-4s|%x\\n" 42 ab 255',
  'echo hi > /tmp/c1 && cat /tmp/c1', 'printf "b\\na\\nc\\n" | sort | tr a-z A-Z', 'ls /etc/inksoc | grep -c catalog',
  'cd /tmp && pwd && ls c1', '{ echo out; echo err >&2; } 2>/dev/null', 'cat <<EOF\nline $((1+1))\nEOF',
  'read a b <<EOF\nx y\nEOF\necho $b$a', 'nosuch 2>/dev/null; echo $?', 'false | true; echo $?',
  'printf "3\\n1\\n2\\n" | while read n; do echo n$n; done', 'unset x; echo ${x:-def} ${x:=set} $x',
  'echo $(( 7 / 2 )) $(( 7 % 3 )) $(( 1 << 4 ))', "trap 'echo bye' EXIT; echo main", 'IFS=:; set -- a:b:c; echo $2',
  'test -f /etc/passwd && echo file; wc -l < /etc/passwd | tr -d " " | grep -c .',
  'echo $(echo a $(echo b)) `echo c`', 'x=$(printf "%s" "a  b"); echo "[$x]"', '(cd / && pwd); pwd', 'echo x | read v; echo "v=$v"',
  'f(){ echo in-f; }; f | tr a-z A-Z', 'for i in 1 2 3; do echo $i; done | sort -r | head -1', '{ echo b; echo a; } | sort',
  "set -- 'a b' c; for x in \"$@\"; do printf '[%s]' \"$x\"; done; echo", 'echo "${#}:$(echo "$*")"',
];
let same = 0; const diff = [];
for (const c of C) {
  const a = await sh(`busybox sh -c ${q(c)}`, 60000), b = await sh(`dash -c ${q(c)}`, 60000);
  if (a.out === b.out && a.code === b.code) same++; else diff.push(c.split('\n')[0].slice(0, 40));
}
ok(same === C.length, `same output as BusyBox sh: ${same}/${C.length}` + (diff.length ? ' (differ: ' + diff.join(' ; ') + ')' : ''));

const fails = res.filter((r) => !r[0]).length;
const speed = bb.ms && da.ms ? (bb.ms / da.ms).toFixed(1) + 'x' : '?';
const sum = ['=== SUMMARY ===', `SH-WASM2: ${res.length - fails}/${res.length} OK [CI-Node]`,
  `loop ${N}: BusyBox sh ${bb.ms} ms, dash WASM ${da.ms} ms = dash ${speed} faster (incl. guest exec); dash -c true ${start.ms} ms`,
  `same output as BusyBox sh: ${same}/${C.length} snippets`,
  `20 $(...) in a loop: BusyBox sh ${bbs.ms} ms, dash ${das.ms} ms (a sub-shell = a new dash: ~${Math.round(das.ms / 20)} ms each)`,
  ...res.filter((r) => !r[0]).map((r) => 'FAIL ' + r[1]).slice(0, 8)];
console.log(sum.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum.join('\n') + '\n');
host.close();
await vm.stop();
process.exit(fails ? 1 : 0);
