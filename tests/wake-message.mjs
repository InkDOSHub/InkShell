// WAKE-MESSAGE: a program's Worker wakes the page with a message for each Linux call, and the page never waits with Atomics.waitAsync
// (in WebKit that made a call 2.4 times as long). Counts the waits on a program's shared memory during 300 calls, and runs what could
// lose a wake-up: a program with nothing to ask for 3 s, a killed program, many short ones, pipes. Node, through InkShell's bridge.
// The time itself: tests/call-cost.mjs in WebKit.
// node tests/wake-message.mjs DIR   (DIR from tests/m3-prep.sh DIR dash grep coreutils)
import { appendFileSync } from 'node:fs';

// before the kernel and the bridge load: they use Atomics.waitAsync too, on words of their own; a program's channel has 8
const real = Atomics.waitAsync;
let waits = 0;
Atomics.waitAsync = (words, ...rest) => {
  if (words.length === 8) waits++;
  return real.call(Atomics, words, ...rest);
};
const { createKernel, fetchDistro, nodeFs } = await import('unkernel');
const { serveInkWasi } = await import('../inkwasi.js');

const vm = await createKernel({
  distro: await fetchDistro('alpine'),
  memoryMiB: 1024,
  mounts: { '/mnt/m3': { fs: nodeFs(process.argv[2]), readOnly: true } },
});
const host = serveInkWasi(vm.vsock, { log: () => {} });
const sh = async (cmd, timeout = 60000) => {
  try {
    const r = await vm.exec('sh', ['-c', `. /etc/profile; ${cmd}`], { user: 'root', cwd: '/root', timeout });
    return `${r.stdout}${r.stderr}`.trim();
  } catch (e) {
    return `exec failed: ${e?.message}`;
  }
};
const setup =
  'sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/';
console.log(await sh(`${setup} && apk add dash grep coreutils 2>&1 | grep -E "^(OK|ERROR)"`, 400000));

const rows = [];
let bad = 0;
const check = (ok, text) => {
  if (!ok) bad++;
  rows.push(`${ok ? 'OK  ' : 'FAIL'} ${text}`);
  console.log(rows.at(-1));
};
const D = '/usr/local/bin/dash';
const same = async (name, cmd, want) => {
  const got = await sh(cmd);
  check(got === want, `${name}: ${JSON.stringify(got.slice(-160))}`);
};
await sh(`${D} -c :`);
waits = 0;
const n = await sh(`${D} -c 'i=0; while [ $i -lt 300 ]; do [ -e /tmp/none$i ]; i=$((i+1)); done; echo $i'`);
check(n === '300' && waits === 0, `300 calls: ${waits} waits with Atomics.waitAsync (0 is right), the loop said ${n}`);
await same('nothing to ask for 3 s', `${D} -c 'i=0; busybox sleep 3; echo awake'`, 'awake');
await same('waits for its input for 3 s', `{ busybox sleep 3; echo late; } | ${D} -c 'read -r a; echo $a'`, 'late');
await same(
  'killed, and the next one runs',
  `{ ${D} -c 'while :; do :; done' & p=$!; busybox sleep 1; kill -9 $p; wait $p; echo $?; ${D} -c 'echo next'; } 2>/dev/null`,
  '137\nnext',
);
await same('40 short programs', `i=0; while [ $i -lt 40 ]; do ${D} -c "echo $i"; i=$((i+1)); done | grep -c .`, '40');
await same('three programs in a pipe', `seq 1 20000 | grep 7 | wc -l`, '6878');
check(host.stats.running === 0, `programs still running at the end: ${host.stats.running}`);

const text = `=== SUMMARY ===\nWAKE-MESSAGE [Node ${process.version}, bridge]\n${rows.join('\n')}\nRESULT ${bad ? `FAIL ${bad}` : 'OK'} of ${rows.length}`;
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
host.close();
await vm.stop();
process.exit(bad ? 1 : 0);
