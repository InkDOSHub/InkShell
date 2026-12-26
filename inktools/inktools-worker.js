// What: runs one InkTools program and then ends, so its memory comes back.
// Never: run a second program, or delete the files of a page that is still open.
/* InkTools worker (item INKTOOLS1): one program run per Worker, then the page ends the Worker, so the browser gets all
   of its memory back (iPad: a run of ImageMagick can use hundreds of MB).
   Item INKTOOLS-OPFS: the files the page gives stay Blobs/Files (read in 1 MB pieces with FileReaderSync, never copied
   whole), and a file the program writes moves to one disk file of this run once it passes 4 MB (OPFS, folder
   inktools/<page>-<run>). Big outputs come back as Blobs made of slices of that disk file: no copy in memory. The page
   holds a Web Lock "inktools-<page>" while it lives; a run deletes the folders of pages that hold none any more.
   Without OPFS (e.g. a private window) or FileReaderSync, everything stays in memory as before. MIT, part of InkShell. */
'use strict';
// self.INKTOOLS_BASE: set by inktools.js when the page is on another origin (the Worker then starts from a blob)
importScripts((self.INKTOOLS_BASE || '') + 'inktools-core.js?v=5');

async function clean(top, page) { // folders of closed pages (their Blobs are gone with them)
  let held = null;
  try { const q = await navigator.locks.query(); held = new Set((q.held || []).map((l) => l.name)); } catch (e) {}
  const names = []; for await (const [name] of top.entries()) names.push(name);
  for (const name of names) {
    const p = name.split('-')[0];
    if (p === page) continue;
    const stale = held ? !held.has('inktools-' + p) : parseInt(p.slice(1), 10) < Date.now() - 864e5; // no Web Locks: older than a day
    if (stale) await top.removeEntry(name, { recursive: true }).catch(() => {});
  }
}

self.onmessage = async (e) => {
  const { module, args, files, stdin, env, page, run } = e.data;
  let fh = null, h = null, dir = null, top = null, why = '';
  const rs = typeof FileReaderSync !== 'undefined' ? new FileReaderSync() : null;
  try { // one disk file per run
    const root = await navigator.storage.getDirectory();
    top = await root.getDirectoryHandle('inktools', { create: true });
    await clean(top, page);
    dir = await top.getDirectoryHandle(page + '-' + run, { create: true });
    fh = await dir.getFileHandle('disk', { create: true });
    h = await fh.createSyncAccessHandle(); h.truncate(0);
  } catch (err) { why = 'no OPFS: ' + (err && (err.name + ' ' + err.message) || err); if (h) try { h.close(); } catch (x) {} h = null; }
  if (!rs) why += (why ? '; ' : '') + 'no FileReaderSync';
  if (!rs) for (const k of Object.keys(files)) if (files[k] instanceof Blob) files[k] = new Uint8Array(await files[k].arrayBuffer());
  let r;
  try {
    r = self.InkWasi.run(module, { args, files, stdin, env, store: h, onRead: (d, t, o) => self.postMessage({ progress: [d, t, o] }),
      readBlob: rs && ((b, s, t) => new Uint8Array(rs.readAsArrayBuffer(b.slice(s, t)))) });
  } catch (err) { r = { code: 1, stdout: new Uint8Array(0), stderr: new TextEncoder().encode('[InkTools: ' + (err && err.message || err) + ']\n'), files: {} }; }
  let disk = null, used = false;
  if (h) { try { h.flush(); h.close(); } catch (x) {} }
  for (const [k, v] of Object.entries(r.files)) {
    if (!v || !v.blocks) continue;
    used = true;
    if (!disk) disk = await fh.getFile();
    r.files[k] = new Blob(v.blocks.map((at, i) => disk.slice(at, at + Math.min(v.block, v.size - i * v.block))));
  }
  if (dir && !used) await top.removeEntry(page + '-' + run, { recursive: true }).catch(() => {});
  r.disk = used; r.why = why;
  const t = [r.stdout.buffer, r.stderr.buffer].concat(Object.values(r.files).filter((u) => u instanceof Uint8Array).map((u) => u.buffer));
  self.postMessage(r, t);
};
