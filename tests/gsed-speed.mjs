const { createKernel, fetchDistro, nodeFs } = await import(process.env.UK + '/dist/node.mjs'); // GNU sed 4.9 as catalog program against BusyBox sed, hand-run. args: folder of m3-prep.sh whose wasm-catalog.local names gsed.wasm as sed
import { serveInkWasi } from '../inkwasi.js';
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(process.argv[2]), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: () => {} });
const x = async (c, q) => { const t = performance.now(); const r = await vm.exec('sh', ['-c', '. /etc/profile; ' + c], { user: 'root', cwd: '/tmp', timeout: 300000 }); const ms = performance.now() - t; if (!q) console.log('$ ' + c + '\n' + r.stdout + r.stderr + '(' + r.exitCode + ')'); return ms; };
await x('INKSOC_NONET=1 sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/; apk add sed; G=/usr/local/bin/sed; $G --version | head -1');
const G = '/usr/local/bin/sed';
await x(`echo a | ${G} 'e echo hi'; echo 'echo run' | ${G} 's/run/ran/e'; echo b | ${G} '1w /dev/stdout'; printf 'x\\n' > f; ${G} 'r f' f`);
await x(`echo a > s; chmod 755 s; chown 1000:1000 s; ${G} -i s/a/b/ s; ls -l s; cat s; echo a > s2; chmod 755 s2; sed -i s/a/b/ s2; ls -l s2; ls`);
await x(`seq 1 200000 > big`, 1);
const T = {};
for (let k = 0; k < 7; k++) for (const [n, p] of [['BusyBox', '/bin/sed'], ['GNU wasm', G]]) for (const [w, c] of [['tiny x60', `i=0; while [ $i -lt 60 ]; do echo a | ${p} s/a/b/ >/dev/null; i=$((i+1)); done`], ['200k lines', `${p} 's/9/x/g' big > /dev/null`], ['pipe', `cat big | ${p} 's/9/x/g' | wc -l`]]) (T[w + ' ' + n] ??= []).push(await x(c, 1));
for (const [n, a] of Object.entries(T)) console.log(n, a.sort((p, q) => p - q)[3].toFixed(0), 'ms');
host.close(); await vm.stop(); process.exit(0);
