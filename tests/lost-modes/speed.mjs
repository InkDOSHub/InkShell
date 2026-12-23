// Item LOST-MODES, hand-run (see docs/LOST-MODES.md): ms for 1,000 files, 6 rounds, smaller is better. B=/o: catalog programs, B=/n: new ones.
const { createKernel, fetchDistro, nodeFs } = await import(process.env.UK + '/dist/node.mjs'); // UK = folder of the unkernel package
const [root, dir, out] = process.argv.slice(2);
const { serveInkWasi } = await import(root + '/inkwasi.js');
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(dir), readOnly: true }, '/mnt/new': { fs: nodeFs(out), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: () => {} });
const x = async (c) => { const t0 = Date.now(); const r = await vm.exec('sh', ['-c', '. /etc/profile; ' + c], { user: 'root', cwd: '/tmp', timeout: 95000 }).catch((e) => ({ stdout: '', stderr: 'exec: ' + e.message })); return [Date.now() - t0, (r.stdout + r.stderr).slice(-300)]; };
await x('INKSOC_NONET=1 sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/tmp/log 2>&1; mkdir /n /o; for p in zip unzip patch; do cp /mnt/new/$p.wasm /n/$p; cp /mnt/m3/cat/$p /o/$p; done; cp /mnt/m3/cat/tar /o/tar; cp /mnt/m3/cat/git /o/git; chmod 755 /n/* /o/*');
await x('mkdir src; cd src; i=0; while [ $i -lt 1000 ]; do echo "file $i" > f$i; i=$((i+1)); done; /o/zip -q ../m.zip *; cd ..; tar cf m.tar src; mkdir g; cd g; export HOME=/tmp; /o/git init -q .; cp ../src/* .; /o/git add .; /o/git -c user.name=t -c user.email=t@t commit -qm a');
const T = { 'unzip 1000': 'rm -rf t; mkdir t; cd t; B/unzip -q ../m.zip', 'zip 1000': 'rm -f n.zip; cd src; B/zip -q ../n.zip *', 'tar x 1000': 'rm -rf t; mkdir t; cd t; /o/tar xf ../m.tar', 'git checkout 1000': 'cd g; rm -f f*; /o/git checkout -q -- .', 'git status': 'cd g; /o/git status -s | wc -l' };
const b = process.env.B;
for (const [n, c] of Object.entries(T)) { const t = []; let o; for (let i = 0; i < 6; i++) { const [ms, q] = await x(c.replace('B/', b + '/') + '; ls /tmp/t 2>/dev/null | wc -l'); t.push(ms); o = q.trim().replace(/\n/g, ' '); } console.log(n, t.sort((a, z) => a - z).join(' '), '|', o); }
host.close(); await vm.stop(); process.exit(0);
