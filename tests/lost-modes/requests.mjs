// Item LOST-MODES, hand-run (see docs/LOST-MODES.md): the requests ids, umask, chmod and chown asked directly, as joe and as root; unzip -X.
const { createKernel, fetchDistro, nodeFs } = await import(process.env.UK + '/dist/node.mjs'); // UK = folder of the unkernel package
const [root, dir, out] = process.argv.slice(2);
const { serveInkWasi } = await import(root + '/inkwasi.js');
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(dir), readOnly: true }, '/mnt/new': { fs: nodeFs(out), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: () => {} });
const x = async (c, user = 'root') => { const r = await vm.exec('sh', ['-c', '. /etc/profile; ' + c], { user, cwd: '/tmp', timeout: 95000 }).catch((e) => ({ stdout: '', stderr: 'exec: ' + e.message })); console.log((r.stdout + r.stderr).slice(-2500)); };
await x('INKSOC_NONET=1 sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/tmp/log 2>&1; adduser -D joe; chmod 1777 /tmp; mkdir /n; cp /mnt/new/*.wasm /n; for p in zip unzip patch; do mv /n/$p.wasm /n/$p; done; cp /mnt/m3/cat/python3 /n/python3; chmod 755 /n /n/*');
await x(`cat > /tmp/ask.py <<'E'
import os, sys
c = os.open('/dev/inksoc', os.O_RDWR)
for q in sys.argv[1:]:
    os.write(c, (q + chr(10)).encode()); print(q, '->', os.read(c, 4096).decode().strip())
E
chmod 644 /tmp/ask.py; echo root > /tmp/rootfile; chmod 644 /tmp/rootfile; echo j > /tmp/joefile; chown joe /tmp/joefile`);
const T = `/n/python3 /tmp/ask.py '{"op":"ids"}' '{"op":"umask"}' '{"op":"umask","mask":63}' '{"op":"umask"}' '{"op":"chmod","fd":3,"path":"tmp/rootfile","mode":511}' '{"op":"chown","fd":3,"path":"tmp/rootfile","uid":1000,"gid":1000}' '{"op":"chmod","fd":3,"path":"tmp/joefile","mode":448}' '{"op":"chown","fd":3,"path":"tmp/joefile","uid":0,"gid":0}' '{"op":"chmod","fd":3,"path":"tmp/none","mode":448}' '{"op":"chmod","fd":77,"mode":448}'; stat -c '%n %a %U' /tmp/rootfile /tmp/joefile`;
await x(T, 'joe'); await x(T);
await x(`cd /tmp; mkdir u; cd u; su joe -c 'cd /tmp; echo q > q; /n/zip -q q.zip q'; /n/unzip -X /tmp/q.zip; base64 /tmp/q.zip; stat -c 'root unzip -X of joe: %U' q; echo r > /tmp/rr; cd /tmp; /n/zip -q rr.zip rr; rm rr; su joe -c 'mkdir jj; cd jj; /n/unzip -X /tmp/rr.zip; echo $?; stat -c "joe unzip -X of root: %U" rr'`);
host.close(); await vm.stop(); process.exit(0);
