// What: files between this device and Linux: upload, drop, Export, Import, View.
// Never: list folders (files.js does).
/* Files between this device and Linux: upload, drop, Export, Import, and View, which hands a file to an InkDOS Hub app.
   Uses `w` and `send` (terminal.js) and the Files panel (files.js). */
'use strict';

// A file from the InkOS Finder (Hub assets/inkos-bridge.js): same as the upload
// button. Linux starts if it is not running; the worker keeps the file until
// the system is up.
window.addEventListener('inkos:file', async (e) => {
  const f = e.detail;
  if (!(f instanceof File)) return;
  e.preventDefault();
  if (!w) $('start').click();
  upFile(f);
});
// item M14: on unkernel the File itself goes to the engine, which copies it into the guest in 1 MiB slices (no whole-file ArrayBuffer)
async function upFile(f, dir, unpack) {
  // unpack (Import): a .tar made by Export is unpacked in Linux (DISK-RESTORE)
  const to = dir ? dir.replace(/\/+$/, '') + '/' + f.name : f.name;
  if (w) {
    w.postMessage({ type: 'put', name: to, file: f, unpack: !!unpack && /\.tar$/i.test(f.name) });
    term.write('\r\n\x1b[2m[' + f.name + ' → ' + (dir ? to : 'your home folder') + ', in slices…]\x1b[0m\r\n');
    return;
  }
  const data = await f.arrayBuffer();
  if (w) w.postMessage({ type: 'put', name: f.name, data }, [data]);
  term.write('\r\n\x1b[2m[' + f.name + ' → your home folder]\x1b[0m\r\n');
}
let impDir = null; // destination folder of Import (null = home folder)
/* item FILE-PICK (owner iPad 6/12: inkmenu asks to "drag the folder here", no way to reach a PDF of the iPad): the "file" key
   (a picker of this device: Files app, iCloud, photos) and a drop of files on the terminal (dragged from the Files app) copy
   them to ~/Inbox and type their paths at the cursor, quoted, without Enter. inkmenu takes a file path as its folder. */
let pickType = false,
  typeWait = null;
async function typeFiles(fs, dir) {
  // dir: an absolute folder (the get command), else ~/Inbox
  fs = [...fs].filter((f) => f instanceof File);
  if (!fs.length) return;
  if (!w) $('start').click();
  typeWait = { left: fs.length, paths: [], bad: [], print: !!dir }; // get (owner iPad 10/12): print the paths; typed at the prompt, Enter ran the PDF
  term.write(
    '\x1b[2m[' + (fs.length === 1 ? fs[0].name : fs.length + ' files') + ' → ' + (dir || '~/Inbox') + '…]\x1b[0m',
  );
  for (const f of fs)
    w.postMessage({
      type: 'put',
      name: (dir ? dir.replace(/\/+$/, '') + '/' : 'Inbox/') + f.name.replace(/[\/\x00]/g, '_'),
      file: f,
    });
}
$('file').onchange = async () => {
  const dir = impDir,
    typing = pickType;
  impDir = null;
  pickType = false;
  const fs = [...$('file').files];
  $('file').value = '';
  if (typing) {
    await typeFiles(fs, typeof typing === 'string' ? typing : null);
    term.focus();
    return;
  }
  for (const f of fs) await upFile(f, dir, true);
  send('');
};
{
  const box = $('term');
  box.addEventListener('dragover', (e) => {
    if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });
  box.addEventListener('drop', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    typeFiles(e.dataTransfer.files);
    term.focus();
  });
}
// View: the InkDOS Hub viewers (same origin as this page on the Hub). Same hand-off as the Hub's file launcher
// (inicio/lancador.js): the file goes to IndexedDB and the viewer page opens with the id in the address.
const VIEW_EXT = {
  pdf: ['inkdos', 'pdf'],
  epub: ['inkdos', 'epub'],
  docx: ['inkdos', 'documents'],
  doc: ['inkdos', 'documents'],
  rtf: ['inkdos', 'documents'],
  odt: ['inkdos', 'documents'],
  xlsx: ['inkdos', 'spreadsheets'],
  xls: ['inkdos', 'spreadsheets'],
  csv: ['inkdos', 'spreadsheets'],
  tsv: ['inkdos', 'spreadsheets'],
  ods: ['inkdos', 'spreadsheets'],
  pptx: ['inkdos', 'presentations'],
  ppt: ['inkdos', 'presentations'],
  odp: ['inkdos', 'presentations'],
  jpg: ['hub', 'foto'],
  jpeg: ['hub', 'foto'],
  png: ['hub', 'foto'],
  gif: ['hub', 'foto'],
  webp: ['hub', 'foto'],
  heic: ['hub', 'foto'],
  avif: ['hub', 'foto'],
  bmp: ['hub', 'foto'],
  svg: ['hub', 'foto'],
  mp4: ['hub', 'video'],
  mov: ['hub', 'video'],
  m4v: ['hub', 'video'],
  webm: ['hub', 'video'],
  mkv: ['hub', 'video'],
  mp3: ['hub', 'musica'],
  m4a: ['hub', 'musica'],
  aac: ['hub', 'musica'],
  wav: ['hub', 'musica'],
  ogg: ['hub', 'musica'],
  flac: ['hub', 'musica'],
  opus: ['hub', 'musica'],
};
for (const x of [
  'txt',
  'md',
  'markdown',
  'log',
  'ini',
  'cfg',
  'conf',
  'toml',
  'xml',
  'json',
  'yaml',
  'yml',
  'srt',
  'vtt',
  'sha256',
  'md5',
])
  VIEW_EXT[x] = ['inkdos', 'txt'];
function dlIdb(db, store, key, val) {
  return new Promise((ok, no) => {
    const rq = indexedDB.open(db, 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore(store);
    rq.onerror = () => no(rq.error);
    rq.onsuccess = () => {
      const d = rq.result,
        tx = d.transaction(store, 'readwrite');
      tx.objectStore(store).put(val, key);
      tx.oncomplete = () => {
        d.close();
        ok();
      };
      tx.onerror = tx.onabort = () => {
        d.close();
        no(tx.error);
      };
    };
  });
}
async function dlView(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase(),
    r = VIEW_EXT[ext];
  let tab = null;
  try {
    tab = window.open('', '_blank');
  } catch (er) {} // opened on the tap; the address comes after the file is stored
  const fallback = () => {
    if (tab) tab.location.replace(dlUrl);
    else $('dl-acts').append(' (allow pop-ups to view)');
  }; // plain browser viewer
  if (!r) {
    fallback();
    return;
  }
  try {
    const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10),
      data = await file.arrayBuffer();
    const rec = { name: file.name, type: file.type || '', lastModified: Date.now(), data, at: Date.now() };
    let url;
    if (r[0] === 'inkdos') {
      await dlIdb('inkdos-launch-handoff', 'files', id, rec);
      url = '/inkdos/apps/' + r[1] + '/index.html?suite=1#inkdos-launch=' + id;
    } else {
      await dlIdb('inkdoshub-entrada', 'arquivos', id, { arquivos: [rec], at: Date.now() });
      url = '/apps/' + r[1] + '/#ink-arquivos=' + id;
    }
    if (tab) tab.location.replace(url);
    else location.href = url;
  } catch (er) {
    fallback();
  }
}
// Export / Import (same Files panel + same upload code; for browsers where /mnt is read-only)
$('exp').onclick = () => {
  $('about').hidden = true;
  const p = (
    prompt(
      'Export: path of a file or folder in Linux (a folder comes out as a .tar)',
      ((!$('dl').hidden && dlPath) || dlHome || '/root') + '/',
    ) || ''
  ).trim();
  if (!p) return;
  if (!w) $('start').click();
  $('dl').hidden = false;
  $('dl-list').textContent = '';
  dlPick(p.replace(/(.)\/+$/, '$1'), document.createElement('div'));
};
$('imp').onclick = () => {
  // into the folder open in Files, else the home folder (polish 6/12: one button, no question)
  $('about').hidden = true;
  impDir = (!$('dl').hidden && dlPath) || null;
  if (!w) $('start').click();
  $('file').click();
};
