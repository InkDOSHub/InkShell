// What: opens folders of this device under /mnt, and opens them again at the next start.
// Never: write what Linux changed back to the device (mount-changes.js does).
/* Folders of this device under /mnt: the Mount button, what is mounted (`mounted`), and mounting it again at the next start.
   Uses `w` and `term` (terminal.js). What Linux changes in such a folder is in mount-changes.js. */
'use strict';

/* ---- device folders at /mnt/NAME ----
   showDirectoryPicker (Chrome, Edge, Brave on computers; XeOS on iPad adds its own) gives a folder
   that can be read and, where the browser allows it, written. Elsewhere (Safari on iPhone) the
   folder input gives a read-only copy of the files. The worker asks for a file when a program
   opens it (mfetch) and sends back what programs changed (msync). */
const mounted = new Map(); // root -> { dir, files: Map(path -> handle or File), list, ro }
const note = (t) => term.write('\r\n\x1b[2m[' + t + ']\x1b[0m\r\n');
const safeName = (n) => (n || 'folder').replace(/[\/\\\0\n\t]/g, '_').replace(/^\.+/, '') || 'folder';
async function entries(dir) {
  const out = [];
  if (dir.values) {
    for await (const e of dir.values()) out.push(e);
  } else if (dir.entries) {
    for await (const [, e] of dir.entries()) out.push(e);
  }
  return out;
}
async function mountDir(dir) {
  const root = '/mnt/' + safeName(dir.name);
  const files = new Map(),
    lines = [];
  let count = 0;
  const walk = async (d, path) => {
    for (const e of await entries(d)) {
      if (++count > 50000) return;
      const p = path + '/' + safeName(e.name);
      if (e.kind === 'directory') {
        lines.push('D\t' + p);
        await walk(e, p);
      } else {
        let size = 0;
        try {
          size = (await e.getFile()).size;
        } catch (er) {}
        files.set(p, e);
        lines.push('F\t' + p + '\t' + size);
      }
    }
  };
  return { root, dir, src: dir, files, list: '', ro: false }; // unkernel reads the folder itself, in slices (mnt-fs.js)
  // biome-ignore lint/correctness/noUnreachable: not used since unkernel reads the folder itself; to be deleted in its own change
  note('reading the folder list of ' + dir.name + '…');
  await walk(dir, root);
  let ro = true;
  try {
    ro = dir.queryPermission ? (await dir.queryPermission({ mode: 'readwrite' })) === 'denied' : false;
  } catch (er) {
    ro = false;
  }
  if (!ro && !(window.FileSystemFileHandle && FileSystemFileHandle.prototype.createWritable) && !dir.getFileHandle)
    ro = true;
  return { root, dir, files, list: lines.join('\n'), ro };
}
function mountFiles(list) {
  // the folder input: a read-only copy
  const first = list[0] && list[0].webkitRelativePath ? list[0].webkitRelativePath.split('/')[0] : 'folder';
  const root = '/mnt/' + safeName(first),
    files = new Map(),
    dirs = new Set(),
    lines = [];
  for (const f of list) {
    const parts = (f.webkitRelativePath || f.name).split('/').map(safeName);
    parts.shift();
    let p = root;
    for (const d of parts.slice(0, -1)) {
      p += '/' + d;
      if (!dirs.has(p)) {
        dirs.add(p);
        lines.push('D\t' + p);
      }
    }
    p += '/' + parts[parts.length - 1];
    files.set(p, f);
    lines.push('F\t' + p + '\t' + f.size);
  }
  // unkernel: writable overlay in this browser (mnt-fs.js overlayFs), changes leave through Save changes
  return { root, dir: null, src: list, files, list: lines.join('\n'), ro: false, overlay: true };
}
function addMount(m) {
  mounted.set(m.root, m);
  if (!w) $('start').click();
  if (w) {
    w.postMessage({ type: 'mount', root: m.root, list: m.list, src: m.src, overlay: !!m.overlay });
  }
  if (m.noWrite) return;
  if (m.overlay) {
    note(
      m.root +
        ': mounted. Files are read from the device when a program opens them; what programs change stays in this browser. Path to copy: ' +
        m.root +
        '  (Hub menu: paste it when it asks for the folder, or  cd ' +
        m.root +
        '  and press Enter).  Save changes (machine menu) sends the changed files out.',
    );
    return;
  }
  note(
    m.root +
      ': mounted' +
      (m.ro
        ? ', read-only (this browser does not let pages write to device folders; ' +
          '/mnt/browser is writable, stored in this browser; ☰ Files brings results out)'
        : ', changes go back to the folder') +
      '.  Path to copy: ' +
      m.root +
      '  (Hub menu: paste it when it asks for the folder, or  cd ' +
      m.root +
      '  and press Enter alone)',
  );
}
// MNT-REMEMBER (owner 18/12: where the host gives real folders, Linux works as usual): a folder picked with showDirectoryPicker
// (XeOS on iPad, Chrome/Edge on computers) is mounted again at the next start, read and written in place (nothing copied).
// The folder handles are kept in IndexedDB; a host whose handles cannot be stored, or a folder the browser asks about again,
// just is not remounted (one dim line says how). At most 4 folders, the last picked first.
const MNT_DB = 'inkshell-mnt';
const mntDb = (mode, fn) =>
  new Promise((res) => {
    try {
      const rq = indexedDB.open(MNT_DB, 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('dirs');
      rq.onerror = () => res(null);
      rq.onsuccess = () => {
        try {
          const t = rq.result.transaction('dirs', mode),
            st = t.objectStore('dirs');
          const r = fn(st);
          t.oncomplete = () => {
            rq.result.close();
            res(r && 'result' in r ? r.result : true);
          };
          t.onerror = t.onabort = () => {
            rq.result.close();
            res(null);
          };
        } catch (e) {
          rq.result.close();
          res(null);
        }
      };
    } catch (e) {
      res(null);
    }
  });
async function mntRemember(dir) {
  const list = ((await mntDb('readonly', (st) => st.get('list'))) || []).filter((d) => d && d.name !== dir.name);
  if ((await mntDb('readwrite', (st) => st.put([dir, ...list].slice(0, 4), 'list'))) === null)
    console.log('[mount] this browser cannot keep the folder for the next start');
}
let mntRestored = false;
async function mntRestore() {
  if (mntRestored || LAB) return; // the lab opens none of the owner's folders
  mntRestored = true;
  const list = (await mntDb('readonly', (st) => st.get('list'))) || [];
  for (const dir of list) {
    if (!dir || mounted.has('/mnt/' + safeName(dir.name))) continue;
    let p = 'granted';
    try {
      if (dir.queryPermission) p = await dir.queryPermission({ mode: 'readwrite' });
    } catch (e) {
      p = 'granted';
    }
    if (p !== 'granted') {
      note('/mnt/' + safeName(dir.name) + ' was mounted last time: tap Mount and pick it again to reconnect');
      continue;
    }
    try {
      addMount(await mountDir(dir));
    } catch (e) {
      note('/mnt/' + safeName(dir.name) + ' could not be mounted again: ' + ((e && e.message) || e));
    }
  }
}
$('mount').onclick = async () => {
  if (window.showDirectoryPicker) {
    try {
      let dir;
      try {
        dir = await window.showDirectoryPicker({ mode: 'readwrite' });
      } catch (er) {
        if (er && er.name === 'AbortError') throw er;
        dir = await window.showDirectoryPicker();
      } // pickers that take no options
      addMount(await mountDir(dir));
      mntRemember(dir).catch(() => {});
    } catch (er) {
      if (er && er.name !== 'AbortError') note('could not mount: ' + er.message);
    }
  } else {
    $('mountdir').click();
    mountBrowserFolder();
  }
};
// item M14: no showDirectoryPicker (Safari/WebKit): /mnt/browser = a writable folder in this browser (OPFS)
async function mountBrowserFolder() {
  if (mounted.has('/mnt/browser')) return;
  let d = null,
    why = 'OPFS not available';
  try {
    if (navigator.storage && navigator.storage.getDirectory) {
      d = await (await navigator.storage.getDirectory()).getDirectoryHandle('mnt-browser', { create: true });
      // item M14b: prove the write works (WebKit can fail here with UnknownError "out of memory")
      const fh = await d.getFileHandle('.probe', { create: true });
      const wr = await fh.createWritable();
      await wr.write('ok');
      await wr.close();
      await d.removeEntry('.probe');
    }
  } catch (er) {
    d = null;
    why = (er && er.name ? er.name + ': ' : '') + ((er && er.message) || er);
  }
  window.__opfsWhy = d ? '' : why;
  if (d) {
    const m = await mountDir(d);
    m.root = '/mnt/browser';
    addMount(m);
    return;
  }
  // no writable OPFS: /mnt/browser is an empty read-only folder; Exportar/Importar bring files in and out
  addMount({ root: '/mnt/browser', src: [], files: new Map(), list: '', ro: true, noWrite: true });
  console.log('[m14] OPFS write failed: ' + why);
  note('/mnt/browser: read-only here; use Export / Import in the top bar');
}
$('mountdir').onchange = () => {
  const l = [...$('mountdir').files];
  $('mountdir').value = '';
  if (l.length) addMount(mountFiles(l));
};
const rootOf = (p) => {
  for (const r of mounted.keys()) if (p.startsWith(r + '/')) return r;
  return null;
};
