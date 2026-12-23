// AS2: GNU Awk 5.3.2 built here for WASI (tools/wasm-tools/build.sh b_gawk, release wasm-tools-43) on the unkernel kernel through
// InkShell's bridge (inkwasi.js + wasi.js). Each check: the WebAssembly gawk runs and gives the expected output; Alpine's own gawk
// (/usr/bin/gawk, from DIR/native/gawk.apk of tests/alpine-pkg.sh: the guest has no network) runs the same command and any
// difference but the version text is a FAIL. So is a missing Alpine gawk.
// node tests/as2-gawk.mjs DIR   (DIR from tests/m3-prep.sh and tests/alpine-pkg.sh; needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const lines = [];
let fails = 0;
const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); lines.push((c ? 'OK   ' : 'FAIL ') + msg); if (!c) fails++; };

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

let gaps = 0, same = 0;
try {
  const setup = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && head -3 /proc/sys/fs/binfmt_misc/inkwasi');
  ok(setup.code === 0 && /enabled/.test(setup.out), 'binfmt_misc: .wasm files go to inkwasi');
  const add = await sh('apk add gawk 2>&1 | grep -E "^(OK|ERROR)"; command -v gawk', 300000);
  ok(/OK: gawk installed/.test(add.out) && /\/usr\/local\/bin\/gawk/.test(add.out), 'apk add gawk (WebAssembly catalog build, /usr/local/bin/gawk)');
  const nat = await sh('apk add --native /mnt/m3/native/gawk.apk 2>&1 | tail -2; ls /usr/bin/gawk 2>&1; /usr/bin/gawk --version | head -1', 300000);
  const haveNative = /^\/usr\/bin\/gawk$/m.test(nat.out);
  ok(haveNative, "Alpine's own gawk is installed for the comparison");
  await sh("cd /root && printf 'a,1\\nb,2\\nc,39\\n' > t.csv && printf 'x y\\nz w\\n' > w.txt");
  const T = [ // [name, command, expected output]
    ['--version', 'gawk --version | head -1', /^GNU Awk 5\.3\.2/],
    ['-F, sum (relative path)', "cd /root && gawk -F, '{s+=$2} END{print s, NR}' t.csv", /^42 3$/],
    ['absolute path from another folder', "cd /tmp && gawk '{print $2}' /root/w.txt", /^y\nw$/],
    ['stdin', "printf '3\\n4\\n' | gawk '{s+=$1} END{print s}'", /^7$/],
    ['gensub (gawk only)', `gawk 'BEGIN{print gensub(/(a)(b)/,"\\\\2\\\\1","g","abab")}'`, /^baba$/],
    ['asort + length of array', `gawk 'BEGIN{n=split("c a b",x); asort(x); print x[1] x[2] x[3], length(x)}'`, /^abc 3$/],
    ['strftime (UTC)', `gawk 'BEGIN{print strftime("%Y-%m-%d", 86400, 1)}'`, /^1970-01-02$/],
    ['printf + math', `gawk 'BEGIN{printf "%.3f %d\\n", atan2(0,-1), 2^10}'`, /^3\.142 1024$/],
    ['system() through the host channel', `gawk 'BEGIN{r=system("echo from-sh"); print "rc", r}'`, /^from-sh\nrc 0$/],
    ['"cmd" | getline', `gawk 'BEGIN{"echo piped" | getline v; print v}'`, /^piped$/],
    ['print | "cmd"', `gawk 'BEGIN{print "b\\na" | "sort"; close("sort")}'`, /^a\nb$/],
    ['output to a file', "cd /root && gawk 'BEGIN{print \"saved\" > \"o.txt\"}' && cat o.txt", /^saved$/],
    ['syntax error: message, exit 1', "gawk 'BEGIN{print (}' 2>&1; echo rc=$?", /syntax error[\s\S]*rc=1$/],
  ];
  for (const [name, cmd, re] of T) {
    const w = await sh(cmd);
    ok(re.test(w.out) && !/LinkError|unreachable|Exec format/.test(w.out), `${name} [CI-Node]` + (re.test(w.out) ? '' : ': got ' + JSON.stringify(w.out.slice(0, 120))));
    if (haveNative) {
      const l = await sh(cmd.replace(/\bgawk\b/g, '/usr/bin/gawk'));
      if (l.out === w.out) { same++; continue; }
      gaps++; console.log(`GAP ${name}:\n--- wasm\n${w.out}\n--- alpine\n${l.out}`);
      if (name !== '--version') ok(false, `${name}: same as Alpine's gawk`);
    }
  }
  ok(same + gaps === T.length, `every command also ran in Alpine's gawk (${same + gaps} of ${T.length})`);
} catch (e) { ok(false, 'test ran: ' + (e && e.message)); }
const sum = ['=== SUMMARY ===', ...lines, `vs Alpine gawk: ${same} same, ${gaps} differ (gaps listed in the log)`, `${lines.filter((l) => l.startsWith('OK')).length}/${lines.filter((l) => /^(OK|FAIL)/.test(l)).length} OK`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum + '\n');
host.close();
await vm.stop();
process.exit(fails ? 1 : 0);
