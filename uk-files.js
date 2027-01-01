// What: the engine's half of the Files panel, and the folders under /mnt.
// Never: replace a file that exists when it imports, or hold a whole uploaded file in memory.
/* Files between the page and the guest: the Files window (list, download, upload, remove) and this device's folders
   mounted at /mnt/NAME. */
import { PATH, CONSOLE_USER } from './uk-env.js?v=11';

/* ☰ Files and the upload button: your files, read and written by small root commands */
const userPath = (host, p) => [host.home, '/root', '/tmp', '/mnt'].some((r) => p.startsWith(r + '/'));
async function listFolder(host, path) {
  // FILES-UI: "~/Output" (inkmenu results) and "~/Inbox" (picked files) are made on first use
  const mk = /^~\/(Output|Inbox)$/.test(path || '');
  if (path && path.startsWith('~/')) path = host.home + path.slice(1);
  path = (path || host.home).replace(/\/+$/, '') || '/';
  if (mk)
    // a failed mkdir: an empty folder only, the list below shows what is there
    await host.root('mkdir -p -- "$0" && chown "$(stat -c %u:%g -- "$1")" -- "$0"', [path, host.home]).catch(() => {});
  let items = [];
  try {
    // stat's separator "/" cannot be in a name
    const r = await host.root('cd -- "$0" || exit 1; stat -L -c "%F/%s/%n" -- * .[!.]* ..?* 2>/dev/null; exit 0', [
      path,
    ]);
    for (const ln of r.stdout.split('\n')) {
      const a = ln.indexOf('/'),
        b = ln.indexOf('/', a + 1);
      if (a < 0 || b < 0) continue;
      const name = ln.slice(b + 1);
      if (!name) continue;
      items.push(ln.slice(0, a) === 'directory' ? { name, dir: true } : { name, size: +ln.slice(a + 1, b) || 0 });
    }
  } catch (e) {
    items = []; // a read only: the panel shows an empty list
  }
  items.sort((x, y) => (y.dir ? 1 : 0) - (x.dir ? 1 : 0) || x.name.localeCompare(y.name));
  return { path, items, home: host.home };
}
async function getFile(host, m) {
  // item M14: stdout is collected as Blob pieces (no maxBuffer, no one big Uint8Array)
  let data = null;
  try {
    const L = (x) => console.log('[m14] get ' + x);
    L('spawn');
    // item M14b: a folder is exported as a .tar (busybox tar in the guest), a file as it is
    const isDir =
      (await host.vm.exec('test', ['-d', m.path], { user: 'root', timeout: 20000 }).catch(() => ({ exitCode: 1 })))
        .exitCode === 0;
    if (isDir) {
      const i = m.path.replace(/\/+$/, '').lastIndexOf('/');
      m.name = m.path.replace(/\/+$/, '').slice(i + 1) + '.tar';
      m.argv = ['tar', ['-C', m.path.slice(0, i) || '/', '-c', '--', m.path.replace(/\/+$/, '').slice(i + 1)]];
    }
    const p = await (m.argv
      ? host.vm.spawn(m.argv[0], m.argv[1], { user: 'root', pty: false })
      : host.vm.spawn('cat', ['--', m.path], { user: 'root', pty: false }));
    L('spawned');
    const parts = [],
      rd = p.stdout.getReader(),
      er = p.stderr.getReader();
    p.stdin
      .getWriter()
      .close()
      .catch(() => {}); // like exec(): the program sees EOF on stdin
    er.read().then(
      function f(x) {
        if (!x.done) return er.read().then(f);
      },
      () => {}, // stderr is only drained; the exit code below decides
    );
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      parts.push(value);
      if (parts.length >= 16) parts.splice(0, parts.length, new Blob(parts));
    }
    L('stdout done, ' + parts.length);
    const end = await p.ended;
    L('ended ' + JSON.stringify(end));
    if (end.type === 'exit' && end.code === 0) data = new Blob(parts);
  } catch (e) {
    console.log('[m14] get failed: ' + ((e && e.message) || e));
  }
  host.emit({ type: 'file', path: m.path, name: m.name, data, to: m.to });
}

// DISK-RESTORE: Import of a .tar made by Export (one top folder, no '..' or absolute names) unpacks it in one step. A top
// folder named like the destination goes back to where it came from (root.tar into /root -> /). A file that
// already exists is kept, never replaced (an old backup cannot overwrite newer work: they go to tar -X;
// BusyBox tar -k stops at the first one). The .tar copy in Linux is removed
// when done (the original stays on the device); any other .tar stays as it is.
async function unpackTar(host, p) {
  const r = await host
    .root(
      String.raw`l=$(busybox tar -tf "$0") || exit 3; t=$(echo "$l" | busybox sed 's#^\./##' | busybox cut -d/ -f1 | busybox sort -u)
[ -n "$t" ] && [ "$(echo "$t" | busybox wc -l)" = 1 ] && [ "$t" != .. ] && [ "$t" != . ] || exit 4
echo "$l" | busybox grep -qE '(^|/)\.\.(/|$)|^/' && exit 4
d=$(dirname -- "$0"); x=$d; [ "$t" = "$(basename -- "$d")" ] && x=$(dirname -- "$d")
X=$(mktemp) || exit 5; cd -- "$x" || exit 5
echo "$l" | while IFS= read -r f; do case $f in */) ;; *) { [ -e "$f" ] || [ -L "$f" ]; } && echo "$f" ;; esac; done > "$X"
k=$(busybox wc -l < "$X"); e=$(busybox tar -xf "$0" -X "$X" 2>&1); r=$?; rm -f -- "$X"
[ $r = 0 ] || { echo "$e" | busybox tail -1; exit 5; }
rm -f -- "$0"; [ "$x" = / ] && x=; echo "$x/$t"; echo "$k"`,
      [p],
      { timeout: 600000 },
    )
    .catch(() => null); // null = not unpacked: the .tar itself stays in Linux (saySavedFile names it), nothing is lost
  if (r && r.exitCode === 0) {
    const [to, kept] = r.stdout.trim().split('\n');
    return { to, kept: +kept || 0 };
  }
  if (r && r.exitCode === 5) return { err: (r.stdout + r.stderr).trim().split('\n').pop() };
  return null;
}

// item M14: a File goes into the guest in 1 MiB slices through a pipe (never whole in memory)
async function putBigFile(host, m, p) {
  let ok = false;
  try {
    const pr = await host.vm.spawn(
      '/bin/busybox',
      [
        'sh',
        '-c',
        PATH +
          'd=$(dirname -- "$0"); n=; [ -d "$d" ] || n=1; mkdir -p -- "$d" && cat > "$0" && chown "$(stat ' +
          '-c %u:%g -- "$1")" -- "$0" && { [ -z "$n" ] || case $d in "$1"/*) chown "$(stat -c %u:%g -- "$1")" -- "$d" ;; esac; }',
        p,
        host.home,
      ],
      { user: 'root', pty: false },
    );
    pr.stdout.pipeTo(new WritableStream()).catch(() => {}); // output is only drained; the exit code decides ok
    pr.stderr.pipeTo(new WritableStream()).catch(() => {});
    const w = pr.stdin.getWriter();
    for (let off = 0; off < m.file.size; off += 1 << 20)
      await w.write(new Uint8Array(await m.file.slice(off, off + (1 << 20)).arrayBuffer()));
    await w.close();
    const end = await pr.ended;
    ok = end.type === 'exit' && end.code === 0;
  } catch (e) {} // ok stays false: put-done tells the page, which says "could not be saved in Linux"
  const unpack = ok && m.unpack ? await unpackTar(host, p) : null;
  host.emit({ type: 'put-done', name: m.name, path: p, ok, unpack });
}

async function putFile(host, m) {
  if (!m.name.startsWith('/') && host.home === '/root') {
    // FILE-PICK: a file right after boot, before the set-up found the user's home
    if (CONSOLE_USER !== 'root')
      try {
        const h = await host.root('for d in /home/*/; do [ -d "$d" ] && { echo "${d%/}"; exit; }; done; echo /root');
        host.home = h.stdout.trim() || '/root';
      } catch (e) {} // the file still goes to /root, under its path
  }
  const p = m.name.startsWith('/') ? m.name : host.home + '/' + m.name;
  if (m.file) {
    await putBigFile(host, m, p);
    return;
  }
  const r = await host
    .root(
      'mkdir -p -- "$(dirname -- "$0")" && cat > "$0" && chown "$(stat -c %u:%g -- "$1")" -- "$0"',
      [p, host.home],
      { input: new Uint8Array(m.data), timeout: 600000 },
    )
    .catch((e) => ({ exitCode: -1, stderr: String((e && e.message) || e) }));
  // DATA-WRITE-ERRORS: this path said nothing when the copy failed; the original on the device is left as it was
  if (!r || r.exitCode !== 0)
    host.out(
      '\x1b[33m[' +
        p +
        ': could not be saved in Linux (' +
        (((r && r.stderr) || '').trim().split('\n').pop() || 'exit ' + (r && r.exitCode)) +
        '); the original on this device is unchanged]\x1b[0m\r\n',
    );
}

async function removeFile(host, m) {
  const parent = m.path.replace(/\/[^/]*$/, '') || '/';
  let ok = false;
  if (userPath(host, m.path) && !/(^|\/)\.\.?(\/|$)/.test(m.path))
    ok = await host.root('rm -rf -- "$0"', [m.path]).then(
      (r) => r.exitCode === 0,
      () => false,
    );
  host.emit({ type: 'ls', ...(await listFolder(host, parent)), removed: ok ? m.path : null });
}

export async function fileJob(host, m) {
  if (m.type === 'ls') host.emit({ type: 'ls', ...(await listFolder(host, m.path)) });
  else if (m.type === 'get') await getFile(host, m);
  else if (m.type === 'put') await putFile(host, m);
  else if (m.type === 'rm') await removeFile(host, m);
}

/* a folder of this device at /mnt/NAME (item M4: File.slice reads, writes of the changed pieces only) */
export async function mountFolder(host, m) {
  if (!m.src || host.mounted.has(m.root)) return;
  host.mounted.add(m.root);
  try {
    const { hostMount } = await import('./mnt-fs.js?v=11'); // only now: most starts open no folder (kept offline: uk-programs.js)
    const spec = hostMount(m.src, {
      overlay: !!m.overlay,
      warn: (t) => host.out('\x1b[33m[' + m.root + ': ' + t + ']\x1b[0m\r\n'), // DATA-WRITE-ERRORS: yellow like DISK-SAFE
    });
    if (spec.fs.overlay) (host.info.overlays = host.info.overlays || {})[m.root] = spec.fs; // Save changes (app.js) lists and exports what the guest changed
    await host.root('mkdir -p -- "$0"', [m.root]);
    await host.vm.mount(m.root, spec.fs, { readOnly: spec.readOnly });
    host.info.mounts = [...host.mounted];
  } catch (e) {
    host.mounted.delete(m.root);
    host.dim('[' + m.root + ': could not mount (' + ((e && e.message) || e) + ')]');
  }
}
