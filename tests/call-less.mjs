// CALL-LESS: a program does not wait for the close of a pipe it made, and does not ask Linux what that pipe is. Calls that dash waits
// for per $(command); outputs identical before (INK_NOCALLLESS=1), after and in BusyBox sh; the other end of a closed pipe sees its end
// at once; 1,500 pipes in one script leave no descriptor open. Same guest, through InkShell's own bridge (serveInkWasi) in Node.
// node tests/call-less.mjs DIR   (DIR from tests/m3-prep.sh DIR dash grep coreutils sed)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const vm = await createKernel({
  distro: await fetchDistro('alpine'),
  memoryMiB: 1024,
  mounts: { '/mnt/m3': { fs: nodeFs(process.argv[2]), readOnly: true } },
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
    apk add dash grep coreutils sed 2>&1 | grep -E "^(OK|ERROR)"; mkdir -p w; seq 1 30000 > w/n`,
    400000,
  ),
);

const rows = [];
let bad = 0;
const check = (ok, text) => {
  if (!ok) bad++;
  rows.push(`${ok ? 'OK  ' : 'FAIL'} ${text}`);
  console.log(rows.at(-1));
};
const DASH = '/usr/local/bin/dash';
const CASES = [
  ['$(child)', 'x=$(busybox echo a b); echo "[$x]"'],
  ['$(builtin)', 'x=$(echo a; echo b); echo "[$x]"'],
  ['$(nothing)', 'x=$(busybox true); echo "[$x] $?"; x=$(busybox false); echo "$?"'],
  ['much output', 'x=$(busybox cat ../n); echo ${#x}'],
  ['$( ) in $( )', 'x=$(busybox echo $(busybox echo $(busybox echo deep))); echo $x'],
  ['three in a pipe', 'busybox cat ../n | grep 7 | busybox wc -l'],
  ['WebAssembly on both sides', 'cat ../n | sed -n 5p'],
  ['a loop at the end of a pipe', 'busybox seq 3 | while read -r a; do echo "<$a>"; done'],
  ['a loop at the start', 'for i in 1 2 3; do echo $i; done | busybox cat'],
  ['the reader leaves first', 'busybox cat ../n | busybox head -n 1; echo $?'],
  [
    'the reader leaves first, builtin writes',
    'i=0; while [ $i -lt 3000 ]; do echo $i; i=$((i+1)); done 2>/dev/null | busybox head -n 1',
  ],
  ['a writer in the background', 'x=$(busybox sleep 1 & echo now); echo $x; wait'],
  ['here-document', 'busybox cat << E\na $(busybox echo b)\nE'],
  ['long here-document', 'busybox cat << E | busybox wc -c\n$(busybox cat ../n)\nE'],
  ['pipe on 3', 'busybox echo x | { exec 3<&0; busybox cat <&3; }'],
  ['a file after a pipe', 'x=$(busybox echo 1); echo $x > f; x=$(busybox cat f); echo $x >> f; busybox cat f'],
  [
    '1,500 pipes',
    'i=0; while [ $i -lt 1500 ]; do x=$(echo $i); i=$((i+1)); done; echo $x; busybox ls /proc/self/fd | busybox wc -l',
  ],
];
for (const [name, script] of CASES) {
  const run = (shell) => sh(`rm -rf w/t; mkdir w/t; cd w/t; ${shell} -c ${quoted(script)}`),
    before = await run(`INK_NOCALLLESS=1 ${DASH}`),
    after = await run(DASH),
    busybox = await run('busybox sh'),
    ok = after === before && after === busybox;
  check(
    ok,
    name +
      (ok
        ? ''
        : `: after ${JSON.stringify(after)} before ${JSON.stringify(before)} BusyBox ${JSON.stringify(busybox)}`),
  );
}

// The shell closes the write end of a pipe and makes no call for 3 s of its own work: the reader must see the end long before
const late = await sh(
  `cd w; ${DASH} -c 'busybox echo a | { busybox cat; busybox date +%s; }; i=0; while [ $i -lt 3000000 ]; do i=$((i+1)); done; busybox date +%s' > d; cat d`,
);
const [, seen, end] = late.split('\n').map(Number);
check(
  end - seen >= 1,
  `the end of a pipe is seen while the shell is busy: ${end - seen} s before the shell ends (1 or more is right)`,
);

// calls that a program waits for: the last full block of 20 programs
const calls = async (cmd, env) => {
  prof = [];
  await sh(`cd w; ${env} for n in $(busybox seq 45); do ${cmd}; done`, 400000);
  const v = prof.map((l) => /\(([\d.]+) calls,/.exec(l)).filter(Boolean);
  return v.length ? +v.at(-1)[1] : NaN;
};
await sh(`echo 'i=0; while [ $i -lt 300 ]; do x=$(busybox true); i=$((i+1)); done' > w/l`);
for (const [name, cmd, turns, less] of [
  ['one turn of x=$(busybox true)', `${DASH} l`, 300, 3],
  ['sed -n 1p FILE', '/usr/local/bin/sed -n 1p n', 1, 1],
]) {
  const before = (await calls(cmd, 'export INK_NOCALLLESS=1;')) / turns,
    after = (await calls(cmd, '')) / turns;
  check(
    before - after >= less,
    `${name}: ${before.toFixed(2)} -> ${after.toFixed(2)} calls to wait for (${less} fewer or more)`,
  );
}
const result = bad ? `FAIL ${bad} of ${rows.length}` : `OK ${rows.length} of ${rows.length}`,
  head = `CALL-LESS [Node ${process.version}, bridge]: calls, smaller is better; before = INK_NOCALLLESS=1`,
  text = `=== SUMMARY ===\n${head}\n${rows.join('\n')}\nRESULT ${result}`;
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
host.close();
await vm.stop();
process.exit(bad ? 1 : 0);
