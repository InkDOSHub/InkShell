// Item EMPTY-ARG: a WebAssembly program gets its arguments exactly, the empty ones too. In the guest under Node, one program that writes
// its arguments, twice: as WebAssembly (ARGS_WASM below) and as a BusyBox shell script; both must say the same, started by sh, bash,
// python3, awk, xargs, find, env, a #! line and an execve. Then grep, awk and python3, whose results were wrong.
// usage (from the folder that holds node_modules):
//   sh tests/m3-prep.sh /tmp/m3 dash bash python3 py3-pip grep onetrue-awk
//   node --experimental-wasm-exnref --experimental-wasm-jspi tests/empty-arg.mjs /tmp/m3
// Another checkout's page: ROOT=DIR (and a folder prepared from it for its guest files).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ARGS_WASM } from './args-wasm.mjs';
const unkernel = createRequire(process.cwd() + '/')
  .resolve('unkernel')
  .replace(/dist\/.*/, 'dist/node.mjs');
const { createKernel, fetchDistro, nodeFs } = await import(unkernel);
const root = process.env.ROOT || new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { serveInkWasi } = await import(root + '/inkwasi.js');

const own = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-arg-'));
fs.writeFileSync(own + '/args.wasm', ARGS_WASM);
const vm = await createKernel({
  distro: await fetchDistro('alpine'),
  memoryMiB: 1024,
  mounts: {
    '/mnt/m3': { fs: nodeFs(process.argv[2]), readOnly: true },
    '/mnt/own': { fs: nodeFs(own), readOnly: true },
  },
});
serveInkWasi(vm.vsock, { log: () => {} });
// no input: a program that lost its file names must not wait for the keyboard
const exec = (c, timeout = 20000) =>
  vm
    .exec('sh', ['-c', 'exec </dev/null; . /etc/profile; export PATH=/usr/local/bin:$PATH; ' + c], {
      user: 'root',
      cwd: '/tmp',
      timeout,
    })
    .catch((e) => ({ stdout: '', stderr: 'exec: ' + e.message, exitCode: -1 }));
const sh = async (c, timeout) => {
  const r = await exec(c, timeout);
  return (r.stdout + r.stderr).replace(/\n$/, '');
};
let bad = 0;
const rows = [];
function row(ok, what, note = '') {
  if (!ok) bad++;
  rows.push(`${ok ? 'OK  ' : 'FAIL'} ${what}${ok || !note ? '' : ' [' + note + ']'}`);
  console.log(rows.at(-1));
}

// into a file: the programs that the set-up leaves running would keep the output's pipe open, and exec would not end
const setup = [
  await sh('INKSOC_NONET=1 sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/tmp/log 2>&1', 90000),
];
// /w/args is WebAssembly and /n/args is BusyBox's; each argument in < >, so an empty one shows
setup.push(
  await sh(
    `cp /mnt/m3/wasm-catalog.local /etc/inksoc/
  for p in dash bash python3 grep onetrue-awk; do INKSOC_NONET=1 apk add $p; done
  mkdir /w /n; cp /mnt/own/args.wasm /w/args
  printf '#!/bin/busybox sh\\nprintf "<%%s>" "$0" "$@"\\n' > /n/args
  chmod 755 /w/args /n/args
  for d in w n; do printf "#!/$d/args -x\\n" > /$d/line; chmod 755 /$d/line; done
  printf 'b 1\\na 2\\n\\n' > f`,
    200000,
  ),
);
if (process.env.DEBUG) console.log(setup.join('\n----\n'));

// ---- the same arguments ----
const LISTS = {
  'empty first': "'' a b",
  'in the middle': "a '' b",
  last: "a b ''",
  'two in a row': "a '' '' b",
  'only one, empty': "''",
  'only empty ones': "'' '' ''",
  'none empty': "a 'b  c' d",
  'no arguments': '',
};
const py = (list) => `[${(list.match(/'[^']*'|\S+/g) || []).map((a) => `, "${a.replace(/'/g, '')}"`).join('')}]`;
/** Each way to start P with the arguments of `list`. */
const WAYS = {
  sh: (P, list) => `${P} ${list}`,
  'BusyBox sh': (P, list) => `busybox sh -c "${P} ${list}"`,
  bash: (P, list) => `bash -c "${P} ${list}"`,
  'python3 subprocess': (P, list) =>
    `python3 -c 'import subprocess; print(subprocess.run(["${P}"${py(list).slice(1, -1)}], capture_output=True, text=True).stdout, end="")'`,
  'awk system()': (P, list) => `awk 'BEGIN { system("${P} ${list.replace(/'/g, '\\"')}") }'`,
  xargs: (P, list) => `echo z | busybox xargs ${P} ${list}`,
  'find -exec': (P, list) => `busybox find f -exec ${P} ${list} ';'`,
  'env, no environment': (P, list) => `busybox env -i ${P} ${list}`,
  exec: (P, list) => `(exec ${P} ${list})`,
};
for (const [way, line] of Object.entries(WAYS)) {
  const wrong = [];
  for (const [name, list] of Object.entries(LISTS)) {
    const got = await sh(line('/w/args', list)),
      want = (await sh(line('/n/args', list))).replaceAll('/n/args', '/w/args'),
      count = (list.match(/'[^']*'|\S+/g) || []).length + 1 + (way === 'xargs' ? 1 : 0); // the script itself ran right
    if (got !== want || want.split('<').length - 1 !== count) wrong.push(`${name}: got ${got}, want ${want}`);
  }
  row(!wrong.length, `${way}: ${Object.keys(LISTS).length} lists of arguments as BusyBox's`, wrong.join('; '));
}
const line = await sh("/w/line a '' b ''");
row(line === '</w/args><-x></w/line><a><><b><>', 'a #! line', line);

// ---- the programs ----
const same = async (cmd, want) => {
  const got = await sh(cmd + '; echo "rc $?"');
  row(got === want, cmd, `got ${got.replace(/\n/g, ' / ').slice(0, 200)}`);
};
const grep = await sh('grep -V | busybox head -1; awk -version; type python3');
row(/GNU grep/.test(grep) && /version/.test(grep), `the WebAssembly programs run: ${grep.replace(/\n/g, ', ')}`);
await same("grep -c '' f", '3\nrc 0');
await same("busybox cat f | grep -c ''", '3\nrc 0');
await same("grep a '' f 2>/dev/null", 'f:a 2\nrc 2');
await same("grep -n -e '' -e 'x  y' f", '1:b 1\n2:a 2\n3:\nrc 0');
await same('awk \'BEGIN { print ARGC, "[" ARGV[2] "]", ARGV[3] }\' a \'\' b', '4 [] b\nrc 0');
await same("awk -F '' '{ print NF }' f | busybox head -1", '3\nrc 0');
await same("python3 -c 'import sys; print(sys.argv[1:])' '' a '' ''", "['', 'a', '', '']\nrc 0");
// what follows the arguments stays the environment
await same(
  `INK_T=1 python3 -c 'import os; print(os.environ["INK_T"], [k for k in os.environ if not k], "b" in os.environ)' '' b ''`,
  '1 [] False\nrc 0',
);
await same("python3 -c 'import sys; print(len(sys.argv))' $(busybox seq 20000) ''", '20002\nrc 0');

fs.rmSync(own, { recursive: true });
console.log('=== SUMMARY ===');
console.log(`EMPTY-ARG: ${bad ? bad + ' FAIL' : 'OK'}, ${rows.length} checks`);
for (const r of rows) console.log(r.slice(0, 400));
process.exit(bad ? 1 : 0);
