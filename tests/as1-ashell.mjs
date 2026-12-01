// AS1: the a-Shell BSD tools in the catalog (banner ncal col colrm column jot lam look morse rs) on the unkernel kernel, through
// InkShell's bridge (inkwasi.js + wasi.js), like tests/m3-catalog.mjs. Fails only on a crash or a missing tool; where Alpine has a
// tool of the same name (busybox cal, util-linux-misc column/col/colrm/look) the same command runs on both and the differences
// are PRINTED as listed gaps (BSD behaviour), never as failures. Plus the shared shim: an a-Shell program that imports
// ashell_getcwd (strings, a test fixture only, not shipped) must load and run.
// node tests/as1-ashell.mjs DIR   (DIR from tests/m3-prep.sh + cat/strings; needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
let fails = 0;
const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
const rows = [];
const summary = (l) => { console.log(l); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n'); };

const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1536, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: (m) => console.log('[inkwasi] ' + m) });
const sh = async (cmd, timeout = 240000) => {
  let r;
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  const out = strip(r.stdout + r.stderr).replace(/\s+$/, '');
  console.log(`$ ${cmd}\n${out.slice(-2000)}\n(exit ${r.exitCode})`);
  return { out, code: r.exitCode };
};

const setup = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && head -3 /proc/sys/fs/binfmt_misc/inkwasi');
ok(setup.code === 0 && /enabled/.test(setup.out), 'binfmt_misc: .wasm files go to inkwasi');
const NAMES = ['banner', 'ncal', 'col', 'colrm', 'column', 'jot', 'lam', 'look', 'morse', 'rs'];
const add = await sh('apk add ' + NAMES.join(' ') + ' 2>&1 | grep -E "^(OK|ERROR)"', 300000);
for (const n of NAMES) ok(new RegExp('OK: ' + n + ' installed').test(add.out), `apk add ${n} (WebAssembly catalog build)`);

// Linux versions to compare with (soft): busybox cal, util-linux-misc (column col colrm look)
const ul = await sh('apk add --native util-linux-misc 2>&1 | tail -2; which column col colrm look 2>&1 | head');
await sh('printf "apple\\nbanana\\ncherry\\n" > /root/w.txt; printf "1\\n2\\n" > /root/f1; printf "a\\nb\\n" > /root/f2');
const T = [ // [tool, command (WASM), Linux command or null, must match this regexp]
  ['banner', 'banner hi', null, /#/],
  ['ncal', 'ncal 12 2026', 'busybox cal 12 2026', /December|Dec/],
  ['col', "printf 'a\\tb\\n' | col -x", "printf 'a\\tb\\n' | /usr/bin/col -x", /a +b/],
  ['colrm', 'echo abcdef | colrm 2 4', 'echo abcdef | /usr/bin/colrm 2 4', /^aef$/],
  ['column', "printf 'a b\\nccc d\\n' | column -t", "printf 'a b\\nccc d\\n' | /usr/bin/column -t", /a +b\nccc +d/],
  ['jot', 'jot 3', 'seq 3', /^1\n2\n3$/],
  ['lam', 'lam /root/f1 /root/f2', null, /^1a\n2b$/],
  ['look', 'look b /root/w.txt', '/usr/bin/look b /root/w.txt', /^banana$/],
  ['morse', 'echo sos | morse', null, /\S/],
  ['rs', "printf '1 2 3\\n4 5 6\\n' | rs -T", null, /1 4\n2 5\n3 6/],
];
for (const [name, cmd, linux, re] of T) {
  const w = await sh(cmd);
  ok(w.code === 0 && w.out.length > 0 && !/not found|Exec format|LinkError|unreachable/.test(w.out), `${name}: runs (exit 0, output)`);
  if (re && !re.test(w.out)) console.log(`NOTE ${name}: output differs from the expectation ${re} (BSD behaviour?)`);
  let gap = 'no Linux tool to compare';
  if (linux) {
    const l = await sh(linux);
    gap = /MISSING|not found|No such/.test(l.out) ? 'Linux tool not installed' : l.out === w.out ? 'same output as Linux' : 'DIFFERS from Linux (BSD behaviour, listed gap)';
    if (gap.startsWith('DIFFERS')) console.log(`GAP ${name}:\n--- wasm\n${w.out}\n--- linux\n${l.out}`);
  }
  rows.push([name, w.code, gap]);
}

// the shim for the 3 ashell_* imports: strings (a-Shell build, fixture) imports ashell_getcwd
await sh('cp /mnt/m3/cat/strings /usr/local/bin/strings && chmod +x /usr/local/bin/strings && mkdir -p /tmp/sh && cd /tmp/sh && printf "xx hello-ashell-strings yy\\0\\0\\1\\2" > f.bin');
const st = await sh('cd /tmp/sh && strings f.bin');
ok(st.code === 0 && /hello-ashell-strings/.test(st.out), 'shim: a program importing ashell_getcwd (strings) loads and runs');

summary(`### AS1 a-Shell BSD tools on unkernel\n\n| tool | exit | vs Linux |\n|---|---|---|\n` + rows.map((r) => `| ${r[0]} | ${r[1]} | ${r[2]} |`).join('\n') + `\n\nfailures: ${fails}\n`);
host.close();
await vm.stop();
process.exit(fails ? 1 : 0);
