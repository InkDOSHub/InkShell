// STALE-REFRESH + STALE-DASH: the page's boot refresh (INKSOC_MIRROR_ONLY=1 apk wasm-refresh) skipped every program whose new build
// is not in the page mirror, so a program installed from its release page kept its first build (owner's iPhone 12/12: an old dash in
// /usr/local/bin ran every script sub-shell, ahead of the current /usr/bin/dash on PATH). Here, the iPhone's state:
//   dash   = an older build (wasm-tools-53) in /usr/local/bin, its apk record naming that build and path;
//   grep   = installed, its record naming an older build (small: must be downloaded by the refresh);
//   python3 = a record naming an older build (big, not in the mirror: only named in /run/inksoc-stale).
// Then the boot steps: inksoc-uk-setup (migration), inksh auto, the refresh. Checks the result and that dash still works.
// node tests/stale-refresh.mjs DIR   (DIR from tests/m3-prep.sh DIR grep coreutils dash, plus DIR/olddash.wasm)
import { appendFileSync, writeFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: () => {} });
const sh = async (cmd) => {
  const t0 = performance.now(); let r;
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout: 200000 }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  return { out: strip(r.stdout + r.stderr).trim(), ms: Math.round(performance.now() - t0) };
};
const OLD = '0000000000000000000000000000000000000000000000000000000000000000';
const DB = '/var/lib/inksoc-wasm';
const prep = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && ' +
  'apk add grep 2>&1 | grep -c "^OK"; sh /mnt/m3/overlay/usr/local/bin/inksh auto 2>&1 | tail -n 1; ' +
  // the iPhone's state
  `cp /mnt/m3/olddash.wasm /usr/local/bin/dash && chmod 755 /usr/local/bin/dash && printf '%s\\n/usr/local/bin/dash\\n' "$(sha256sum /mnt/m3/olddash.wasm | cut -d' ' -f1)" > ${DB}/dash; ` +
  `mkdir -p /var/cache/kw-apk && echo '#1 2' > /var/cache/kw-apk/APKINDEX.test.tar.gz.cmds; ` + // KWAPK-GREP: the empty list GNU grep left
  `sed -i '1s/.*/${OLD}/' ${DB}/grep; printf '${OLD}\\n/usr/local/bin/python3\\n' > ${DB}/python3; ` +
  // python3 is not in this test's catalog copy: take its real entry (url unused: only named, never downloaded)
  `grep '^python3\t' /mnt/m3/overlay/etc/inksoc/wasm-catalog >> /etc/inksoc/wasm-catalog.local; ` +
  'command -v dash; ls -l /usr/local/bin/dash | cut -c1-1; head -n1 ' + DB + '/grep | cut -c1-8');
console.log('prep:', prep.out.replace(/\n/g, ' | '));
// the boot steps of a new page version
const boot = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/; ' +
  `grep '^python3\t' /mnt/m3/overlay/etc/inksoc/wasm-catalog >> /etc/inksoc/wasm-catalog.local; ` +
  'sh /mnt/m3/overlay/usr/local/bin/inksh auto 2>&1 | tail -n 1; INKSOC_MIRROR_ONLY=1 /usr/local/bin/apk wasm-refresh 2>&1 | tail -n 3; echo "rc=$?"');
console.log('boot:', boot.out.replace(/\n/g, ' | '));
const st = await sh(`echo "link=$(readlink /usr/local/bin/dash)"; echo "dashsame=$(cmp -s /usr/bin/dash /usr/lib/inksoc/dash.wasm && echo yes)"; ` +
  `echo "dashdb=$(sed -n 2p ${DB}/dash) $( [ "$(head -n1 ${DB}/dash)" = "$(sha256sum /usr/lib/inksoc/dash.wasm | cut -d' ' -f1)" ] && echo cur)"; ` +
  `echo "grepdb=$( [ "$(head -n1 ${DB}/grep)" = "$(awk -F '\\t' '$1 == "grep" { print $3 }' /etc/inksoc/wasm-catalog.local)" ] && echo cur)"; ` +
  `echo "grepfile=$( [ "$(sha256sum /usr/local/bin/grep | cut -d' ' -f1)" = "$(head -n1 ${DB}/grep)" ] && echo ok)"; ` +
  'echo "stale=$(cat /var/lib/inksoc-wasm/.stale 2>/dev/null | tr "\\n" " ")"; echo "py=$([ -e /usr/local/bin/python3 ] && echo there || echo none)"; ' +
  'echo "kwapk=$(grep -c "zcat \\"\\$1\\" | grep -aF cmd:" /etc/kw-apk-install) $([ -e /var/cache/kw-apk/APKINDEX.test.tar.gz.cmds ] && echo kept || echo dropped) $(printf "p:a\\000\\ncmd:x\\n" | grep -aF cmd: | tr -d "\\000")"; ' +
  'dash -c \'x=$(echo hi); echo "run-$x $(grep -c root /etc/passwd)"\'; echo "sh: $(sh -c "echo \\$((6*7))")"');
console.log('state:', st.out.replace(/\n/g, ' | '));
const want = [
  ['old dash -> link to /usr/bin/dash', /link=\/usr\/bin\/dash/],
  ['/usr/bin/dash = overlay build', /dashsame=yes/],
  ['dash record = /usr/bin/dash, current build', /dashdb=\/usr\/bin\/dash cur/],
  ['small program refreshed (grep record)', /grepdb=cur/],
  ['small program file = its record', /grepfile=ok/],
  ['big program only named (stale list)', /stale=python3 /],
  ['big program not downloaded', /py=none/],
  ['dash runs', /run-hi 1/],
  ['/bin/sh runs', /sh: 42/],
  ['KWAPK-GREP: not-found installer reads the binary index as text, empty list dropped', /kwapk=1 dropped cmd:x/],
];
const res = []; let bad = 0;
for (const [name, re] of want) { const ok = re.test(st.out); if (!ok) bad++; res.push(`${ok ? 'OK  ' : 'FAIL'} ${name}`); }
const l = `=== SUMMARY ===\nSTALE-REFRESH [Node ${process.version}, bridge]: ${bad ? bad + ' FAIL' : 'OK'} (boot refresh ${boot.ms} ms)\n${res.join('\n')}${bad ? '\nstate: ' + st.out.replace(/\n/g, ' | ') : ''}`;
console.log(l); writeFileSync('stale-refresh-summary.txt', l + '\n');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n');
host.close(); await vm.stop(); process.exit(bad ? 1 : 0);
