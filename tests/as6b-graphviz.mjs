// AS6b: Graphviz 12.0.0 (the a-Shell build reused unchanged: dot with every layout, gvpr, tred, ccomps...) and graphviz-fonts on the
// unkernel kernel through InkShell's bridge (inkwasi.js + wasi.js: AT_FDCWD of the a-Shell libc, DOTFONTPATH for dot). Checks: apk add
// graphviz installs the other tools and the fonts; dot reads named files (relative, absolute) and stdin, writes -o, exits 0 with no font
// error; layouts by argv[0]; a syntax error exits non-zero; the stream tools run.
// node tests/as6b-graphviz.mjs DIR   (DIR from tests/m3-prep.sh; needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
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

const setup = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && head -3 /proc/sys/fs/binfmt_misc/inkwasi');
ok(setup.code === 0 && /enabled/.test(setup.out), 'binfmt_misc: .wasm files go to inkwasi');
const add = await sh('apk add graphviz 2>&1 | grep -E "^(OK|ERROR)"; ls /usr/local/bin/neato /usr/local/bin/gv2gxl /usr/share/fonts/graphviz/TimesNewRoman.ttf', 400000);
ok(/OK: graphviz installed/.test(add.out) && /OK: graphviz-fonts installed/.test(add.out) && /OK: tred installed/.test(add.out) && !/ERROR|No such/.test(add.out), 'apk add graphviz (dot, layout links, fonts, the other tools along)');

await sh(`cd /root && printf 'digraph G { a -> b; b -> c; a -> c; }\\n' > a.dot && printf 'digraph { a -> }\\n' > bad.dot && printf 'digraph { node [fontname="Helvetica"]; x -> y; }\\n' > h.dot`);
const ver = await sh('dot -V');
ok(ver.code === 0 && /graphviz version 12/.test(ver.out), 'dot -V');
let svgMs = null;
const T = [ // [name, command, must match, exit expected 0 or 'nonzero']
  ['dot -Tsvg (relative path)', 'cd /root && dot -Tsvg a.dot', /<svg[\s\S]*<\/svg>/, 0],
  ['dot -Tsvg (absolute path, other folder)', 'cd /tmp && dot -Tsvg /root/a.dot', /<\/svg>/, 0],
  ['dot stdin', 'cat /root/a.dot | dot -Tsvg', /<\/svg>/, 0],
  ['dot -o file', 'cd /root && rm -f o.svg && dot -Tsvg -o o.svg a.dot && grep -c "class=\\"node\\"" o.svg', /^3$/, 0],
  ['dot -Tpng', 'cd /root && dot -Tpng a.dot | head -c 4 | od -An -c', /P\s+N\s+G/, 0],
  ['dot fontname Helvetica', 'cd /root && dot -Tsvg h.dot', /font-family="Helvetica/, 0],
  ['neato -Tplain (layout by name)', 'cd /root && neato -Tplain a.dot', /^graph /, 0],
  ['circo -Tplain', 'cd /root && circo -Tplain a.dot', /^graph /, 0],
  ['dot syntax error', 'cd /root && dot -Tsvg bad.dot', /syntax error/, 'nonzero'],
  ['tred', 'cd /root && tred a.dot', /a -> b;[\s\S]*b -> c;/, 0],
  ['ccomps -v', 'cd /root && ccomps -v a.dot', /1 components/, 0],
  ['gc', 'cd /root && gc a.dot', /3\s+3/, 0],
  ['gvpr', "cd /root && gvpr 'BEG_G{printf(\"%d\\n\", nNodes($G))}' a.dot", /^3$/, 0],
  ['gv2gxl | gxl2gv (one module, by name)', 'cd /root && gv2gxl a.dot | gxl2gv', /a -> b/, 0],
];
for (const [name, cmd, re, want] of T) {
  const w = await sh(cmd);
  if (name.startsWith('dot -Tsvg (rel')) svgMs = w.ms;
  const codeOk = want === 0 ? w.code === 0 : w.code !== 0 && w.code < 126;
  const clean = !/not found|Exec format|LinkError|unreachable|Bad file descriptor|Could not (find|open|read) font/.test(w.out);
  ok(codeOk && clean && re.test(w.out), `${name} (exit ${w.code})` + (codeOk && clean ? '' : ': ' + w.out.split('\n').filter((l) => !/^\s*</.test(l)).slice(-2).join(' | ').slice(0, 120)));
}
const fails = res.filter((r) => !r[0]).length;
const sum = ['=== SUMMARY ===', `AS6b graphviz on unkernel: ${res.length - fails}/${res.length} OK; dot -Tsvg of 3 nodes ${svgMs} ms (incl. guest exec) [CI-Node]`,
  ...res.filter((r) => !r[0]).map((r) => 'FAIL ' + r[1]).slice(0, 12)];
console.log(sum.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum.join('\n') + '\n');
host.close();
await vm.stop();
process.exit(fails ? 1 : 0);
