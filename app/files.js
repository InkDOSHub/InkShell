// What: the Files panel: lists folders; opens, edits and deletes a file.
// Never: delete outside the person's own folders, or show a file name as HTML.
/* The Files panel: lists the folders of Linux; opens, saves, edits and deletes a file.
   Uses `w` (terminal.js), the opened folders (mounts.js, mount-changes.js), `dlView` (file-transfer.js). */
'use strict';

/* ---- Files: a page like Settings that lists your Linux files ----
   No prompt() (apps like XeOS may not show it) and no click from a script after the file
   arrives (Safari drops it once the tap is too old): the file is read first, then the person
   taps Save (a real link) or Save to Files / Share (the system sheet). */
let dlPath = null,
  dlRow = null,
  dlUrl = null,
  dlOpenPick = null; // dlOpenPick: the file of 'open FILE'
const dlReq = (path) => {
  if (w) w.postMessage({ type: 'ls', path });
};
const human = (n) =>
  n < 1024
    ? n + ' B'
    : n < 1048576
      ? (n / 1024).toFixed(1) + ' KB'
      : n < 1073741824
        ? (n / 1048576).toFixed(1) + ' MB'
        : (n / 1073741824).toFixed(2) + ' GB';
// SEC1: html is shown as text (a guest file as text/html would run its scripts in this page's origin, shared with the Hub apps)
const MIME = {
  txt: 'text/plain',
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  zip: 'application/zip',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  csv: 'text/csv',
  json: 'application/json',
  html: 'text/plain',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const mimeOf = (n) => MIME[(n.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
const ICON = (id) => '<svg aria-hidden="true"><use href="#' + id + '"></use></svg>';
let dlHome = null;
function dlSide() {
  const nav = $('dl-side');
  nav.textContent = '';
  const h = document.createElement('h4');
  h.textContent = 'Favorites';
  nav.append(h);
  const add = (icon, label, path) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = ICON(icon);
    b.append(label);
    if (dlPath === path) b.className = 'on';
    b.onclick = () => dlReq(path);
    nav.append(b);
  };
  if (dlHome) {
    add('ic-home', dlHome.split('/').pop() || 'Home', dlHome);
    add('ic-side-folder', 'Output', dlHome + '/Output');
    add('ic-side-folder', 'Inbox', dlHome + '/Inbox');
  }
  for (const r of mounted.keys()) add('ic-side-folder', r.split('/').pop(), r);
  add('ic-disk', 'Linux (/)', '/');
}
function dlShow(m) {
  if ($('dl').hidden) return;
  if (m.home) dlHome = m.home;
  dlPath = m.path;
  dlRow = null;
  $('dl-acts').hidden = true;
  $('dl-path').textContent = m.path === '/' ? 'Linux (/)' : m.path.split('/').filter(Boolean).join('  ›  ');
  $('dl-up').disabled = m.path === '/';
  dlSide();
  const g = $('dl-list');
  g.textContent = '';
  const msg = (t) => {
    const d = document.createElement('div');
    d.className = 'vazio';
    d.textContent = t;
    g.append(d);
  };
  if (!m.items) {
    msg('Linux is starting…');
    return;
  }
  if (!m.items.length) {
    msg('Empty folder');
    return;
  }
  const join = (n) => (m.path === '/' ? '' : m.path) + '/' + n;
  for (const it of m.items) {
    const p = join(it.name);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'item';
    b.innerHTML = ICON(it.dir ? 'ic-folder' : 'ic-file');
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = it.name;
    b.append(n);
    if (!it.dir) {
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = human(it.size || 0);
      b.append(t);
    }
    b.onclick = () => {
      if (b.dataset.held) {
        delete b.dataset.held;
        return;
      }
      it.dir ? dlReq(p) : dlPick(p, b);
    };
    if (dlCanDelete(p)) {
      b.oncontextmenu = (ev) => {
        ev.preventDefault();
        dlMenu(p, it, ev.clientX, ev.clientY);
      };
      let t = null; // touch: hold the icon (iPhone/iPad without a mouse)
      b.addEventListener(
        'touchstart',
        (ev) => {
          const q = ev.touches[0];
          t = setTimeout(() => {
            t = null;
            b.dataset.held = '1';
            dlMenu(p, it, q.clientX, q.clientY);
          }, 550);
        },
        { passive: true },
      );
      const stop = () => {
        if (t) {
          clearTimeout(t);
          t = null;
        }
      };
      b.addEventListener('touchmove', stop, { passive: true });
      b.addEventListener('touchend', stop);
      b.addEventListener('touchcancel', stop);
    }
    g.append(b);
    if (dlOpenPick === p) {
      dlOpenPick = null;
      b.scrollIntoView({ block: 'nearest' });
      dlPick(p, b);
    }
  }
  if (dlOpenPick && dlOpenPick.replace(/\/[^/]*$/, '') === (m.path === '/' ? '' : m.path)) {
    const p = dlOpenPick;
    dlOpenPick = null;
    dlPick(p, document.createElement('div'));
  } // a hidden file (ls leaves dot files out)
}
// Only your own files can be deleted (home folder, /root, /tmp, inside mounted folders); the worker checks it again.
function dlCanDelete(p) {
  if (rootOf(p)) return true;
  return [dlHome, '/root', '/tmp'].some((r) => r && p.startsWith(r + '/'));
}
function dlMenu(path, it, x, y) {
  const mnu = $('dl-menu');
  mnu.textContent = '';
  const t = document.createElement('div');
  t.className = 't';
  t.textContent = it.name;
  mnu.append(t);
  if (!it.dir) {
    const o = document.createElement('button');
    o.type = 'button';
    o.textContent = 'Save…';
    o.onclick = () => {
      mnu.hidden = true;
      const el = [...$('dl-list').children].find(
        (c) => c.querySelector('.n') && c.querySelector('.n').textContent === it.name,
      );
      dlPick(path, el || document.createElement('div'));
    };
    mnu.append(o);
  }
  const d = document.createElement('button');
  d.type = 'button';
  d.className = 'perigo';
  d.textContent = it.dir ? 'Delete folder' : 'Delete';
  d.onclick = () => {
    if (!d.classList.contains('sim')) {
      d.classList.add('sim');
      d.textContent = 'Tap again to delete' + (rootOf(path) ? ' (also on the device)' : '');
      return;
    }
    mnu.hidden = true;
    if (w) w.postMessage({ type: 'rm', path });
  };
  mnu.append(d);
  mnu.hidden = false;
  const r = mnu.getBoundingClientRect();
  mnu.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  mnu.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
}
document.addEventListener(
  'pointerdown',
  (ev) => {
    const mnu = $('dl-menu');
    if (!mnu.hidden && !mnu.contains(ev.target)) mnu.hidden = true;
  },
  true,
);
$('dl-up').onclick = () => {
  if (dlPath && dlPath !== '/') dlReq(dlPath.replace(/\/[^/]*$/, '') || '/');
};
// FILES-EDITED: the picked file itself, only while Linux has not changed it (a writable overlay keeps the changes apart from it);
// null = ask Linux for it
function pickedFile(path) {
  const root = rootOf(path),
    mt = mounted.get(root),
    fs = overlays()[root];
  if (fs && fs.changes().some((c) => root + c.path === path)) return null;
  return (mt && mt.files.get(path)) || null;
}
async function dlPick(path, el) {
  for (const o of $('dl-list').querySelectorAll('.item.on')) o.classList.remove('on');
  el.classList.add('on');
  dlRow = { path, el };
  const box = $('dl-acts');
  box.hidden = false;
  box.textContent = 'Reading…';
  const h = pickedFile(path);
  if (h) {
    // a file of a mounted folder: the page already has it
    try {
      dlReady(path, h.getFile ? await h.getFile() : h);
      return;
    } catch (er) {}
  }
  if (w) w.postMessage({ type: 'get', path, to: 'dl' });
}
function dlGot(m) {
  if (!dlRow || dlRow.path !== m.path) return;
  if (!m.data) {
    $('dl-acts').textContent = 'Could not read this file.';
    return;
  }
  const name = m.name || m.path.split('/').pop() || 'file';
  dlReady(m.path, new File([m.data], name, { type: mimeOf(name) }), name);
}
function dlReady(path, f, nm0) {
  const box = $('dl-acts');
  if (!dlRow || dlRow.path !== path) return;
  nudgeMarkExport();
  const name = nm0 || path.split('/').pop() || 'file';
  const file = f instanceof File && f.name === name ? f : new File([f], name, { type: mimeOf(name) });
  if (dlUrl) URL.revokeObjectURL(dlUrl);
  dlUrl = URL.createObjectURL(file);
  box.textContent = '';
  const nm = document.createElement('span');
  nm.className = 'nome';
  nm.textContent = name + ' · ' + human(file.size);
  box.append(nm);
  let canShare = false;
  try {
    canShare = !!(navigator.share && navigator.canShare && navigator.canShare({ files: [file] }));
  } catch (er) {}
  if (canShare) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sec';
    b.textContent = 'Save to Files / Share';
    b.onclick = () => {
      navigator.share({ files: [file] }).catch(() => {});
    };
    box.append(b);
  }
  const a = document.createElement('a');
  a.href = dlUrl;
  a.download = name;
  a.textContent = 'Save';
  box.append(a);
  const v = document.createElement('button');
  v.type = 'button';
  v.className = 'sec';
  v.id = 'dl-view';
  v.textContent = 'View';
  v.onclick = () => dlView(file);
  box.append(v);
  const e = document.createElement('button');
  e.type = 'button';
  e.className = 'sec';
  e.id = 'dl-edit';
  e.textContent = 'Edit';
  e.onclick = () => dlEdit(path);
  box.append(e);
}
// Edit: back to the terminal with  nano '<path>'  typed (no Enter: the person may change the editor or the command)
function dlEdit(path) {
  $('dl').hidden = true;
  fit();
  term.focus();
  send("nano '" + path.replace(/'/g, "'\\''") + "'");
}
function openFiles(path) {
  if (!w) $('start').click();
  $('about').hidden = true;
  $('dl').hidden = false;
  $('dl-list').textContent = '';
  $('dl-acts').hidden = true;
  dlReq(path || dlPath);
}
$('down').onclick = () => openFiles();
// FILES-UI: "Select file" (was the file key, FILE-PICK): files of this device -> ~/Inbox, their paths typed in the terminal
$('dl-pick').onclick = () => {
  pickType = true;
  impDir = null;
  $('dl').hidden = true;
  fit();
  $('file').click();
};
$('dl-x').onclick = () => {
  $('dl').hidden = true;
  fit();
  term.focus();
};
