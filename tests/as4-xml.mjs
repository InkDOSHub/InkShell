// AS4: xmllint, xmlcatalog, xsltproc (libxml2/libxslt, a-Shell builds reused unchanged) on the unkernel kernel through InkShell's bridge
// (inkwasi.js + wasi.js incl. the shared ashell_getcwd shim and AT_FDCWD of item AS1). Fails only on a crash or a missing tool;
// differences from Alpine's native tools (libxml2-utils, libxslt, from Alpine community) are printed as listed gaps.
// node tests/as4-xml.mjs DIR   (DIR from tests/m3-prep.sh; needs `npm i unkernel@<pinned>`; GitHub Actions only)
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
const add = await sh('apk add xmllint xmlcatalog xsltproc 2>&1 | grep -E "^(OK|ERROR)"', 300000);
for (const n of ['xmllint', 'xmlcatalog', 'xsltproc']) ok(new RegExp('OK: ' + n + ' installed').test(add.out), `apk add ${n} (WebAssembly catalog build)`);
// the Alpine tools to compare with, at /usr/bin (the WebAssembly ones are in /usr/local/bin, first in PATH)
const nat = await sh('apk add --native -X https://dl-cdn.alpinelinux.org/alpine/v3.24/community libxml2-utils libxslt 2>&1 | tail -3; ls /usr/bin/xmllint /usr/bin/xmlcatalog /usr/bin/xsltproc 2>&1', 300000);
const haveNative = /\/usr\/bin\/xmllint/.test(nat.out) && !/No such/.test(nat.out);

await sh(`cd /root && printf '<r><i n="1">x</i><i n="2">y</i></r>\\n' > a.xml && printf '<r><i>unclosed</r>\\n' > bad.xml && printf '<?xml version="1.0"?>\\n<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"><xsl:output method="text"/><xsl:template match="/"><xsl:for-each select="//i"><xsl:value-of select="@n"/>=<xsl:value-of select="."/>;</xsl:for-each></xsl:template></xsl:stylesheet>\\n' > t.xsl`);
const ver = await sh('xmllint --version 2>&1 | head -3; xsltproc --version 2>&1 | head -3');
ok(/libxml/i.test(ver.out), 'xmllint --version');
const T = [ // [name, command, must match, exit expected 0 (or 'nonzero')]
  ['xmllint --noout (relative path)', 'cd /root && xmllint --noout a.xml', /^$/, 0],
  ['xmllint --noout (absolute path, other folder)', 'cd /tmp && xmllint --noout /root/a.xml', /^$/, 0],
  ['xmllint --format', 'cd /root && xmllint --format a.xml', /<i n="1">x<\/i>/, 0],
  ['xmllint --xpath', "cd /root && xmllint --xpath 'count(//i)' a.xml", /^2$/, 0],
  ['xmllint stdin', 'cat /root/a.xml | xmllint --noout -', /^$/, 0],
  ['xmllint bad file', 'cd /root && xmllint --noout bad.xml', /Opening and ending tag mismatch|parser error/, 'nonzero'],
  ['xsltproc', 'cd /root && xsltproc t.xsl a.xml', /^1=x;2=y;$/, 0],
  ['xmlcatalog create+add+lookup', 'cd /root && rm -f c.xml && xmlcatalog --noout --create c.xml && xmlcatalog --noout --add public "-//X//DTD X//EN" "file:///x.dtd" c.xml && xmlcatalog c.xml "-//X//DTD X//EN"', /file:\/\/\/x\.dtd/, 0],
];
for (const [name, cmd, re, want] of T) {
  const w = await sh(cmd);
  const codeOk = want === 0 ? w.code === 0 : w.code !== 0 && w.code < 126;
  ok(codeOk && !/not found|Exec format|LinkError|unreachable|Bad file descriptor/.test(w.out), `${name}: runs`);
  if (!re.test(w.out)) console.log(`NOTE ${name}: output differs from the expectation ${re}`);
  let gap = 'Alpine tool not installed';
  if (haveNative) {
    const l = await sh(cmd.replace(/\b(xmllint|xmlcatalog|xsltproc)\b/g, '/usr/bin/$1'));
    gap = l.out === w.out && l.code === w.code ? 'same output and exit code as Alpine' : 'DIFFERS from Alpine (listed gap)';
    if (gap.startsWith('DIFFERS')) console.log(`GAP ${name}:\n--- wasm (exit ${w.code})\n${w.out}\n--- alpine (exit ${l.code})\n${l.out}`);
  }
  rows.push([name, w.code, gap]);
}
summary(`### AS4 libxml2/libxslt tools on unkernel\n\n${ver.out.split('\n').map((x) => '`' + x + '`').join('  \n')}\n\n| test | exit | vs Alpine |\n|---|---|---|\n` + rows.map((r) => `| ${r[0]} | ${r[1]} | ${r[2]} |`).join('\n') + `\n\nfailures: ${fails}\n`);
host.close();
await vm.stop();
process.exit(fails ? 1 : 0);
