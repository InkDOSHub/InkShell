// DUP-HERE: a copy of a descriptor (dup, dup2) is made in the bridge's host, without a Linux call. dash's redirects of builtins,
// saved and given back outputs, pipes, children: outputs identical before (INK_NODUPHERE=1) and after, and equal to BusyBox sh;
// calls per turn of a loop fewer. Same guest, through InkShell's own bridge (serveInkWasi) in Node.
// node tests/dup-here.mjs DIR   (DIR from tests/m3-prep.sh DIR dash grep coreutils sed)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const vm = await createKernel({
  distro: await fetchDistro('alpine'),
  memoryMiB: 1024,
  mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } },
});
let prof = [];
const host = serveInkWasi(vm.vsock, { log: () => {}, profOut: (l) => prof.push(l) });
const sh = async (cmd, timeout = 120000) => {
  let r;
  try {
    r = await vm.exec('sh', ['-c', `. /etc/profile; ${cmd}`], { user: 'root', cwd: '/root', timeout });
  } catch (e) {
    r = { stdout: '', stderr: `exec failed: ${e?.message}`, exitCode: -1 };
  }
  return `${r.stdout}${r.stderr}rc=${r.exitCode}`.trim();
};
const quoted = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
console.log(
  await sh(
    `sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/ &&
    apk add dash grep coreutils sed 2>&1 | grep -E "^(OK|ERROR)"; mkdir -p w; seq 1 2000 > w/n`,
    400000,
  ),
);

// [name, script]: run by dash before, by dash after and by BusyBox sh, in a new folder
const CASES = [
  ['builtin < file', ': < ../n && echo in; read a < ../n; echo $a'],
  ['builtin > file', 'echo one > f; echo two >> f; printf "%s\\n" three >> f; cat f'],
  ['>&2 inside 2>file', '{ echo e >&2; echo o; } 2> e; cat e'],
  ['swap 1 and 2, builtin', '{ echo o; echo e >&2; } 3>&1 1>&2 2>&3 3>&- | sed s/^/pipe:/'],
  ['swap 1 and 2, child', 'busybox sh -c "echo o; echo e >&2" 3>&1 1>&2 2>&3 3>&- | sed s/^/pipe:/'],
  ['swap 1 and 2, twice', 'exec 3>&1 1>&2 2>&3 3>&-; busybox sh -c "echo o; echo e >&2" 2> e2; cat e2 >&2'],
  ['2>&1 >file, child', 'busybox sh -c "echo o; echo e >&2" 2>&1 > f | sed s/^/pipe:/; cat f'],
  ['>file 2>&1, child', 'busybox sh -c "echo o; echo e >&2" > f 2>&1; cat f'],
  ['exec > file and back', 'exec 3>&1 > f; echo x; busybox echo y; exec 1>&3 3>&-; echo back; cat f'],
  ['exec > file, 3 closed first', 'exec 3>&1 > f; echo x; exec 3>&-; echo y; busybox echo z; cat f >&2'],
  ['exec 3>&1 1>&-, 3 closed', 'exec 3>&1 1>&-; echo x >&3; exec 3>&-; echo y > f; busybox cat f >&2'],
  [
    '1 closed, file takes its number',
    'exec 1>&-; exec 4> f; busybox echo a >&4; exec 1>&4; busybox echo b; echo c; cat f >&2',
  ],
  ['read loop', 'n=0; while read -r l; do n=$((n + l)); done < ../n; echo $n'],
  ['a child reads on', '{ read -r a; busybox head -n 1; read -r b; echo $a $b; } < s'],
  ['a child reads on, WebAssembly', '{ read -r a; sed -n 1p; } < s; echo $a'],
  ['exec 3<file, child on 0', 'exec 3< s; read -r a <&3; busybox head -c 4 <&3; read -r b <&3; echo $a $b'],
  [
    'background child shares the place',
    '{ read -r a; (busybox head -c 4 > h) & wait; read -r b; echo $a $b; } < s; cat h',
  ],
  [
    'two numbers, one place',
    'exec 4> f 5>&4; echo a >&4; echo b >&5; busybox echo c >&4; exec 4>&-; echo d >&5; exec 5>&-; cat f',
  ],
  ['read and write on one file', 'cp s f; exec 3<> f; read -r a <&3; echo ZZZ >&3; exec 3>&-; cat f; echo $a'],
  ['a pipe ends', 'echo hi | { cat; echo end; }; x=$(echo in; echo err 2>&1 >/dev/null); echo $x'],
  ['pipe held by exec', 'busybox sh -c "exec sleep 0" | cat; { exec 1>&-; } | cat; echo done'],
  ['/dev/stdout, /dev/stderr', '{ echo a > /dev/stdout; echo b > /dev/stderr; } > f 2> g; cat f g'],
  ['/dev/stdin', 'cat /dev/stdin < s; { read -r a < /dev/stdin; echo $a; } < s'],
  [
    'test of /dev/stdin',
    '[ -p /dev/stdin ] && echo pipe; { [ -f /dev/stdin ] && echo file; } < s; echo x | { [ -p /dev/stdin ] && echo pipe; }',
  ],
  ['[ -t ]', '{ [ -t 0 ] && echo tty || echo no; } < s'],
  ['here-document', 'read -r a << E\nhello\nE\necho $a; cat << E\nx $a\nE'],
  ['full disk', '{ echo x > /dev/full; } 2>/dev/null; echo "after"'],
  ['bad descriptor', '{ echo x >&7; } 2>/dev/null; echo "rc $?"'],
  [
    'many redirects',
    'i=0; while [ $i -lt 1500 ]; do echo $i > f; read -r a < f; i=$((i+1)); done; echo $a; exec 9> z; echo ok >&9; cat z',
  ],
  ['sub-shell', '(exec > f; echo in; busybox echo child); echo out; cat f'],
  ['eval and dot', 'echo "echo \\$1; read -r q; echo \\$q" > s1; set -- arg; . ./s1 < s > f; cat f'],
  ['trap at exit', 'trap "echo bye" EXIT; exec > f; echo x; exec >&2; cat f'],
];
let bad = 0;
const rows = [];
for (const [name, script] of CASES) {
  const run = (shell) =>
      sh(`rm -rf w/t; mkdir w/t; cd w/t; printf "one\\ntwo\\nthree\\n" > s; ${shell} -c ${quoted(script)}`),
    before = await run('INK_NODUPHERE=1 /usr/local/bin/dash'),
    after = await run('/usr/local/bin/dash'),
    busybox = await run('busybox sh');
  // the cases that already differ from BusyBox today are only reported
  const same = after === busybox || (after === before && before !== busybox);
  if (!same) bad++;
  const change = after === before ? 'as before, not as BusyBox' : 'changed',
    detail = ` (${change}) after ${JSON.stringify(after)} before ${JSON.stringify(before)} BusyBox ${JSON.stringify(busybox)}`;
  rows.push(`${same ? 'OK  ' : 'FAIL'} ${name}${after === busybox ? '' : detail}`);
  console.log(rows.at(-1));
}

// bridge calls in one turn of a loop: the program's own loop of 300 turns, 25 programs, the last full block of 20
const calls = async (body, env) => {
  prof = [];
  await sh(
    `cd w; ${env} echo 'exec 3> o; i=0; while [ $i -lt 300 ]; do ${body}; i=$((i+1)); done' > l; for n in $(busybox seq 45); do /usr/local/bin/dash l; done`,
  );
  const v = prof.map((l) => /\(([\d.]+) calls,/.exec(l)).filter(Boolean);
  return v.length ? +v.at(-1)[1] / 300 : NaN;
};
for (const [body, most] of [
  [': < /etc/hostname', 1.3],
  ['echo >&3', 1.3],
  ['echo x > /dev/null', 3.3],
  ['read a < /etc/hostname', 1.3],
]) {
  const before = await calls(body, 'export INK_NODUPHERE=1;'),
    after = await calls(body, ''),
    ok = after <= most && after < before;
  if (!ok) bad++;
  rows.push(
    `${ok ? 'OK  ' : 'FAIL'} ${body}: ${before.toFixed(2)} -> ${after.toFixed(2)} calls in one turn (at most ${most})`,
  );
}
const result = bad ? `FAIL ${bad} of ${rows.length}` : `OK ${rows.length} of ${rows.length}`,
  head = `DUP-HERE [Node ${process.version}, bridge]: calls, smaller is better; before = INK_NODUPHERE=1`,
  text = `=== SUMMARY ===\n${head}\n${rows.join('\n')}\nRESULT ${result}`;
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
host.close();
await vm.stop();
process.exit(bad ? 1 : 0);
