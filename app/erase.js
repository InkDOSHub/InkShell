// What: Settings > Erase: deletes the saved Linux and the kept files.
// Never: delete anything before the person confirms, or say "erased" when something is left.
/* Settings > Erase: deletes the saved Linux disk, the saved session, the changes in opened folders and the kept files.
   Uses `stop()` (settings.js) and `overlays()` (mount-changes.js). */
'use strict';

// ERASE-MNT: what Linux changed in opened folders (mnt-fs.js, IndexedDB inkshell-mnt-overlay, one session per tab). A tab that is still
// open holds the lock of its session: its changes stay, and the answer is false. Emptied, not deleted: an open connection blocks a delete.
async function eraseMountChanges() {
  // '' = nothing left, 'tab' = kept for another tab, 'db' = the browser would not do it
  for (const fs of Object.values(overlays())) if (fs.forget) fs.forget(); // a write still running here must not put pieces back
  const req = (r) =>
    new Promise((res, rej) => {
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  for (let i = 0; ; i++) {
    // iOS can lose the connection to a database: try for ~1 s
    try {
      return await eraseMountPieces(req);
    } catch (e) {
      if (i >= 3) return 'db';
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}
async function eraseMountPieces(req) {
  let d,
    r,
    fresh = false;
  try {
    r = indexedDB.open('inkshell-mnt-overlay', 1);
  } catch (e) {
    return '';
  } // storage refused: nothing was ever stored
  r.onupgradeneeded = () => {
    fresh = true;
    r.transaction.abort();
  };
  try {
    d = await req(r);
  } catch (e) {
    if (fresh || (e && e.name === 'SecurityError')) return '';
    throw e;
  } // fresh: it was never made
  try {
    const L = 'inkshell-mnt-',
      busy = !(navigator.locks && navigator.locks.query)
        ? []
        : await navigator.locks.request('inkshell-erase', async () => {
            const held = (await navigator.locks.query()).held,
              me = held.find((l) => l.name === 'inkshell-erase').clientId;
            return held
              .filter((l) => l.name.startsWith(L) && l.clientId !== me)
              .map((l) => l.name.slice(L.length) + ':');
          });
    const t = d.transaction('ext', 'readwrite'),
      st = t.objectStore('ext'),
      end = new Promise((res, rej) => {
        t.oncomplete = res;
        t.onabort = () => rej(t.error);
      });
    end.catch(() => {});
    if (!busy.length) await req(st.clear());
    else for (const k of await req(st.getAllKeys())) if (!busy.some((s) => k.startsWith(s))) st.delete(k);
    const left = await req(st.count());
    await end;
    return left ? 'tab' : '';
  } finally {
    d.close();
  }
}
$('erase').onclick = () => {
  // item BF1/DATA-OPFS2: the saved disk is IndexedDB kwdisk:kwdata-v1 and/or OPFS kwdisk/kwdata-v1; the next start makes it again from the template
  if (
    !confirm(
      'Erase the saved Linux disk of this browser (/data, installed programs, your changes) and start again ' +
        'from a clean Alpine? Changes made inside opened folders and not saved out are erased too. Copy files ' +
        'you need first with the Files window or Save changes.',
    )
  )
    return;
  let held = false,
    mnt = '';
  stop(false)
    .then(
      () =>
        new Promise((res) => {
          try {
            const r = indexedDB.deleteDatabase('kwdisk:kwdata-v1');
            r.onsuccess = r.onerror = r.onblocked = () => res();
          } catch (e) {
            res();
          }
        }),
    )
    .then(async () => {
      // item DATA-OPFS: /data in OPFS too; ERASE: also the saved session (a copy of the old Linux's memory)
      const rm = async (dir, name) => {
        // the stopped kernel or another tab may still hold a file: try for ~3 s
        let top;
        try {
          top = await navigator.storage.getDirectory();
        } catch (e) {
          return true;
        } // no OPFS (a private window): nothing there
        for (let i = 0; ; i++) {
          try {
            let d = top;
            if (dir) d = await d.getDirectoryHandle(dir);
            await d.removeEntry(name, { recursive: true });
            return true;
          } catch (e) {
            if (e && e.name === 'NotFoundError') return true; // nothing there
            if (i >= 10) return false;
            await new Promise((r) => setTimeout(r, 300));
          }
        }
      };
      const snap = await rm('', 'inkshell-snap'),
        disk = await rm('kwdisk', 'kwdata-v1');
      mnt = await eraseMountChanges();
      held = !snap || !disk;
    })
    .then(() => {
      try {
        const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
        if (sw) sw.postMessage({ erased: true });
      } catch (e) {}
      return self.caches ? caches.delete('inkshell-files-1') : null;
    })
    .catch(() => {}) // item OFFLINE1: kept kernel, image and programs: a clean start fetches them again
    .then(() => {
      try {
        localStorage.removeItem('uk-disk-engine');
        localStorage.removeItem('inksoc-data-backend');
      } catch (e) {}
      $('data-text').textContent = held
        ? 'NOT everything was erased: something of the old Linux is still in use in this browser. Close other InkShell tabs, then press Erase again.'
        : mnt === 'tab'
          ? 'NOT everything was erased: another InkShell tab has a folder open, and its changes were kept. Close that tab, then press Erase again.'
          : mnt
            ? 'NOT everything was erased: the browser did not let InkShell delete the changes made inside opened ' +
              'folders. Reload this page, then press Erase again.'
            : 'Saved disk erased: the next start makes a clean one.';
    });
};
