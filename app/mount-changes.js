// What: writes what Linux changes under /mnt back to the device, or keeps it for Save changes.
// Never: drop a change without telling the person.
/* What Linux reads from and changes in the folders of /mnt: written back to the device, or, where the browser cannot do that,
   kept here and given out by Save changes.
   Uses `mounted`, `rootOf` and `note` (mounts.js), `w` (terminal.js). */
'use strict';

/* ---- Save changes (B3): a mount without a real bridge keeps the guest's changes in an overlay (mnt-fs.js);
   this lists them and sends them out: Share sheet where the browser has it, else a download (one file or a .tar) ---- */
const overlays = () => (window.__uk && window.__uk.overlays) || {};
/* SEC-PERSIST: when this browser's storage fails, an overlay keeps the changes only in memory (mnt-store.js): lost when the
   tab closes. One yellow line when it starts, a mark on the Save changes button while it lasts (the store tries again), and
   one line when a confirmed write to the browser's storage took every change back. */
const SAVE_TEXT = 'Save changes of mounted folders';
const unsafe = new Set(); // roots whose changes live only in memory now
function watchStorage(b) {
  const all = overlays();
  for (const root of unsafe) if (!all[root]) unsafe.delete(root); // unmounted or erased
  for (const [root, fs] of Object.entries(all)) {
    const mem = !!fs.storage && fs.storage() === 'memory';
    if (mem && !unsafe.has(root)) {
      unsafe.add(root);
      term.write(
        '\r\n\x1b[33m[' +
          root +
          ': browser storage failed (full or unavailable). Changes are only in memory and are LOST when ' +
          'this tab closes. Use Save changes to keep them.]\x1b[0m\r\n',
      );
    } else if (!mem && unsafe.delete(root))
      term.write('\r\n\x1b[2m[' + root + ': changes are stored in this browser again]\x1b[0m\r\n');
    if (mem && fs.retry) fs.retry().catch(() => {}); // at most once per 15 s inside the store
  }
  if (!b) return;
  const bad = unsafe.size > 0,
    text = bad ? '⚠ Save changes: NOT kept in this browser' : SAVE_TEXT;
  if (b.textContent === text) return;
  b.textContent = text;
  b.style.color = bad ? '#ffd60a' : '';
  b.title = bad
    ? 'Browser storage failed: changes of ' + [...unsafe].join(', ') + ' are only in memory until it works again'
    : '';
}
const refreshSave = () => {
  const b = $('msave');
  if (b) b.hidden = !Object.keys(overlays()).length;
  watchStorage(b);
};
setInterval(refreshSave, 2000);
function tarOf(items) {
  // ustar, files only; items = [{ name, data: Uint8Array }]
  // CLEANUP-TAR: a name over 100 bytes (long, or accented: UTF-8 bytes) goes in a POSIX pax "path" record before its file
  // (GNU tar, bsdtar on macOS/iOS, BusyBox read it); the old prefix split counted characters, not bytes, and cut names
  const enc = new TextEncoder(),
    parts = [];
  const oct = (n, w) => n.toString(8).padStart(w - 1, '0') + '\0';
  const pad = (n) => new Uint8Array((512 - (n % 512)) % 512);
  const head = (name, size, type) => {
    const h = new Uint8Array(512);
    h.set(name.subarray(0, 100), 0);
    h.set(enc.encode(oct(0o644, 8)), 100);
    h.set(enc.encode(oct(0, 8)), 108);
    h.set(enc.encode(oct(0, 8)), 116);
    h.set(enc.encode(oct(size, 12)), 124);
    h.set(enc.encode(oct(Math.floor(Date.now() / 1000), 12)), 136);
    h.set(enc.encode('        '), 148);
    h[156] = type;
    h.set(enc.encode('ustar\0' + '00'), 257);
    let sum = 0;
    for (const b of h) sum += b;
    h.set(enc.encode(sum.toString(8).padStart(6, '0') + '\0 '), 148);
    return h;
  };
  for (const it of items) {
    const nm = enc.encode(it.name.replace(/^\/+/, ''));
    if (nm.length > 100) {
      // record = "LEN path=NAME\n", LEN counts its own digits
      const body = ' path=' + it.name.replace(/^\/+/, '') + '\n',
        bl = enc.encode(body).length;
      let n = bl + 1;
      while (String(n).length + bl !== n) n++;
      const rec = enc.encode(n + body);
      parts.push(
        head(enc.encode('PaxHeader/' + (it.name.split('/').pop() || 'file')).subarray(0, 100), rec.length, 120),
        rec,
        pad(rec.length),
      );
    }
    parts.push(head(nm, it.data.length, 48), it.data, pad(it.data.length));
  }
  parts.push(new Uint8Array(1024));
  return new Blob(parts, { type: 'application/x-tar' });
}
async function saveChanges() {
  const all = Object.entries(overlays());
  const ch = [];
  for (const [root, fs] of all) for (const c of fs.changes()) ch.push({ root, fs, ...c, full: root + c.path });
  let box = $('msave-box');
  if (!box) {
    box = document.createElement('div');
    box.id = 'msave-box';
    box.style.cssText =
      'position:fixed;inset:0;z-index:50;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px';
    document.body.appendChild(box);
  }
  box.style.display = 'flex';
  box.textContent = ''; // inline display:flex beats the hidden attribute, so show/hide by style
  box.onclick = (ev) => {
    if (ev.target === box) {
      box.style.display = 'none';
      term.focus();
    }
  };
  const card = document.createElement('div');
  card.style.cssText =
    'background:#1c1c1e;color:#eee;max-width:560px;width:100%;max-height:80vh;overflow:auto;border-radius:12px;padding:16px;font:14px system-ui,sans-serif';
  const h = document.createElement('div');
  h.style.cssText = 'font-weight:600;margin-bottom:8px';
  h.textContent = 'Changes in mounted folders';
  const pre = document.createElement('pre');
  pre.id = 'msave-list';
  pre.style.cssText = 'white-space:pre-wrap;font:12px ui-monospace,monospace;margin:0 0 12px';
  const files = ch.filter((c) => !c.dir && c.kind !== 'deleted');
  pre.textContent = changesText(ch);
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
  const mk = (t, f) => {
    const b = document.createElement('button');
    b.className = 'ink-btn';
    b.type = 'button';
    b.textContent = t;
    b.onclick = f;
    row.appendChild(b);
    return b;
  };
  const msg = document.createElement('div');
  msg.id = 'msave-msg';
  msg.style.cssText = 'margin-top:8px;font-size:12px;opacity:.8';
  const out = (mode) =>
    sendChanges(files, mode, (text) => {
      msg.textContent = text;
    });
  if (files.length) {
    mk(navigator.canShare ? 'Share / Save to Files' : 'Download', () => out('share'));
    if (files.length > 1 || navigator.canShare) mk('Download as .tar', () => out('tar'));
  }
  mk('Close', () => {
    box.style.display = 'none';
    term.focus();
  });
  card.append(h, pre, row, msg);
  box.appendChild(card);
}
/** Sends the changed files out: the share sheet, or a download; one file as it is, more than one as a .tar. */
async function sendChanges(files, mode, say) {
  try {
    const items = [];
    for (const c of files) items.push({ name: c.full.replace(/^\/mnt\//, ''), blob: await c.fs.blobOf(c.path) });
    let file;
    if (items.length === 1 && mode !== 'tar') file = new File([items[0].blob], items[0].name.split('/').pop());
    else {
      const datas = [];
      for (const it of items) datas.push({ name: it.name, data: new Uint8Array(await it.blob.arrayBuffer()) });
      file = new File([tarOf(datas)], 'mounted-changes.tar', { type: 'application/x-tar' });
    }
    if (mode === 'share' && navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: file.name });
      say('Shared ' + file.name + '.');
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    say('Downloaded ' + file.name + (mode === 'share' ? ' (this browser has no share sheet for files)' : '') + '.');
  } catch (er) {
    if (!(er && er.name === 'AbortError')) say('Could not save: ' + ((er && er.message) || er));
  }
}
function changesText(ch) {
  return ch.length
    ? ch
        .map((c) => c.kind.padEnd(9) + c.full + (c.kind === 'deleted' || c.dir ? '' : '  (' + c.size + ' bytes)'))
        .join('\n') +
        (ch.some((c) => c.kind === 'deleted')
          ? '\n(deleted files cannot be sent: delete them in the Files app by hand)'
          : '')
    : 'Nothing changed.';
}
$('msave').onclick = () => {
  $('st') && ($('st').hidden = true);
  saveChanges();
};
const mntStats = { read: 0, written: 0 }; // bytes read from and written to device folders (tests check them)
async function mountFetch(paths) {
  for (const ln of paths) {
    const [p, off, len] = ln.split('\t');
    if (len !== undefined) {
      // a piece of a big file: only that slice is read from the device
      const m = mounted.get(rootOf(p)),
        a = +off,
        n = +len;
      let data = new ArrayBuffer(0);
      for (let k = 0; k < 3; k++) {
        // a write back in progress may hold the file a moment: try again before giving up
        try {
          const h = m && m.files.get(p);
          const f = h && (h.getFile ? await h.getFile() : h);
          if (f) data = await f.slice(a, a + n).arrayBuffer();
          else note(p + ': not found in the device folder');
          break;
        } catch (er) {
          if (k === 2) note(p + ': could not read (' + er.message + ')');
          else await new Promise((r) => setTimeout(r, 300));
        }
      }
      mntStats.read += data.byteLength;
      if (w) w.postMessage({ type: 'mdata', name: p, off: a, len: n, data }, [data]);
      continue;
    }
    const m = mounted.get(rootOf(p));
    let data = new ArrayBuffer(0);
    try {
      const h = m && m.files.get(p);
      const f = h && (h.getFile ? await h.getFile() : h);
      if (f) data = await f.arrayBuffer();
      else note(p + ': not found in the device folder');
    } catch (er) {
      note(p + ': could not read (' + er.message + ')');
    }
    mntStats.read += data.byteLength;
    if (w) w.postMessage({ type: 'put', name: p, data }, [data]);
  }
}
async function dirFor(m, path, create) {
  // the device folder holding path
  let d = m.dir;
  for (const s of path
    .slice(m.root.length + 1)
    .split('/')
    .slice(0, -1))
    d = await d.getDirectoryHandle(s, { create });
  return d;
}
let roWarned = false,
  syncQ = Promise.resolve();
const ranges = new Map();
let rangeId = 0; // pieces of Linux files asked from the worker
const wRange = (path, off, len) =>
  new Promise((res) => {
    if (!w) return res(null);
    const id = ++rangeId;
    ranges.set(id, res);
    w.postMessage({ type: 'range', id, path, off, len });
  });
const PIECE = 4 * 1048576;
let opfsRoot = null;
async function inOpfs(fh) {
  try {
    opfsRoot = opfsRoot || (await navigator.storage.getDirectory());
    return !!(await opfsRoot.resolve(fh));
  } catch (er) {
    return false;
  }
}
// an OPFS file: the worker writes the changed ranges with a sync access handle (createWritable would copy the file first)
const wPart = (o, fh) =>
  new Promise((res) => {
    if (!w) return res(null);
    const id = ++rangeId;
    ranges.set(id, res);
    try {
      w.postMessage({ type: 'mwrite', id, path: o.path, size: o.size, ranges: o.ranges, fh });
    } catch (er) {
      ranges.delete(id);
      res(null);
    }
  });
/** What Linux changed in a mounted folder, done in the device folder: one entry for each kind of change (o.op). */
const folderChange = {
  async mkdir(m, o) {
    await dirFor(m, o.path + '/x', true);
  },
  async write(m, o, base) {
    const fh = await (await dirFor(m, o.path, true)).getFileHandle(base, { create: true });
    const wr = await fh.createWritable();
    await wr.write(o.data);
    await wr.close();
    m.files.set(o.path, fh);
  },
  wbig: writeWholeFile,
  wpart: writeChangedParts,
  async move(m, o, base) {
    const src = m.files.get(o.from);
    if (src && src.move) await src.move(await dirFor(m, o.path, true), base);
    else {
      // copy, then remove the old one
      const f = src.getFile ? await src.getFile() : src;
      const fh = await (await dirFor(m, o.path, true)).getFileHandle(base, { create: true });
      const wr = await fh.createWritable();
      await wr.write(f);
      await wr.close();
      await (await dirFor(m, o.from, false)).removeEntry(o.from.split('/').pop());
      m.files.set(o.path, fh);
      m.files.delete(o.from);
      return;
    }
    m.files.set(o.path, src);
    m.files.delete(o.from);
  },
  async remove(m, o, base) {
    await (await dirFor(m, o.path, false)).removeEntry(base, { recursive: !!o.dir });
    m.files.delete(o.path);
  },
};
async function writeWholeFile(m, o, base) {
  // a big file: written in 4 MB pieces as the worker hands them, never whole in memory
  const fh = await (await dirFor(m, o.path, true)).getFileHandle(base, { create: true });
  const wr = await fh.createWritable({ keepExistingData: false });
  try {
    for (let off = 0, size = o.size; off < size; ) {
      const r = await wRange(o.path, off, PIECE);
      if (!r || !r.data) throw new Error('Linux did not give the file');
      size = r.size;
      if (!r.data.byteLength) break;
      await wr.write({ type: 'write', position: off, data: r.data });
      off += r.data.byteLength;
      mntStats.written += r.data.byteLength;
    }
    await wr.close();
  } catch (er) {
    try {
      await wr.abort();
    } catch (e2) {}
    throw er;
  }
  m.files.set(o.path, fh);
}
async function writeChangedParts(m, o, base) {
  // a big file changed in places: only those ranges are written, then the size if it changed
  const fh = await (await dirFor(m, o.path, true)).getFileHandle(base, { create: true });
  const r = (await inOpfs(fh)) ? await wPart(o, fh) : null;
  if (r && r.err) throw new Error(r.err);
  if (r) mntStats.written += r.n;
  else await writeRanges(o, fh);
  m.files.set(o.path, fh);
}
async function writeRanges(o, fh) {
  // a folder from showDirectoryPicker: keepExistingData (the browser may copy the file to its own swap file first)
  const size0 = (await fh.getFile()).size;
  const wr = await fh.createWritable({ keepExistingData: true });
  try {
    for (const [a, len] of o.ranges)
      for (let off = a; off < a + len; ) {
        const q = await wRange(o.path, off, Math.min(PIECE, a + len - off));
        if (!q || !q.data) throw new Error('Linux did not give the file');
        if (!q.data.byteLength) break;
        await wr.write({ type: 'write', position: off, data: q.data });
        off += q.data.byteLength;
        mntStats.written += q.data.byteLength;
      }
    if (size0 !== o.size) await wr.truncate(o.size);
    await wr.close();
  } catch (er) {
    try {
      await wr.abort();
    } catch (e2) {}
    throw er;
  }
}
async function mountSync(root, ops) {
  const m = mounted.get(root);
  if (!m) return;
  if (m.ro || !m.dir) {
    if (!roWarned) {
      roWarned = true;
      note(root + ' is read-only here: changes stay in Linux only (☰ Files brings them out)');
    }
    return;
  }
  for (const o of ops) {
    try {
      await folderChange[o.op]?.(m, o, o.path.split('/').pop());
    } catch (er) {
      if (er && er.name === 'NotFoundError' && o.op === 'remove') continue;
      note(o.path + ': could not ' + o.op + ' in the device folder (' + (er && er.message) + ')');
      if (er instanceof TypeError) {
        m.ro = true;
        note(root + ': this browser cannot write to the folder; it is read-only from now on');
        return;
      }
    }
  }
}
