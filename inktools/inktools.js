// What: runs qpdf, ImageMagick or 7-Zip from any web page, without Linux.
// Never: send the person's files anywhere.
/* InkTools (item INKTOOLS1): the command-line tools of InkShell's WebAssembly catalog, without Linux or a terminal.
   Any web page, PWA or app that shows web pages (e.g. XeOS) can run qpdf, ImageMagick or 7-Zip on files the person
   picks, all inside the browser: nothing is uploaded, nothing native runs. Docs: docs/INKTOOLS.md.

     <script src="https://hub.inkdos.workers.dev/InkShell/inktools/inktools.js"></script>   (or a copy of the folder)
     const r = await InkTools.run('qpdf', ['--empty', '--pages', 'a.pdf', 'b.pdf', '--', 'out.pdf'], { files: { 'a.pdf': fileA, 'b.pdf': fileB } });
     // r.code (0 = ok), r.stdout / r.stderr (text), r.files: { 'out.pdf': Blob } (files the program created or changed)

   Files may be File, Blob, ArrayBuffer or Uint8Array; names may have folders ("in/a.pdf"). A File/Blob is read in pieces
   and a big output is written to the browser's private disk (OPFS), so files much bigger than the tab's memory work
   (item INKTOOLS-OPFS); r.disk says the run used it. Output Blobs stay valid while the page is open (or until
   InkTools.clear()). Each run gets a fresh
   Worker that is ended afterwards (all memory back). Programs are fetched once from this folder (mods/), checked
   against their SHA-256 and kept compiled for the page's lifetime; InkShell's service worker keeps them offline.
   MIT, part of InkShell (github.com/InkDOSHub/InkShell). The programs keep their own licenses: THIRD_PARTY_LICENSES.md. */
(function (G) {
  'use strict';
  const here = (G.document && G.document.currentScript && G.document.currentScript.src) || G.location.href;
  const BASE = new URL('./', here).href;
  // name: [file in mods/, sha256 (the release asset of InkShell's wasm-tools build), size, license]
  const TOOLS = {
    qpdf: ['qpdf.wasm', '6d49f60894af2421e9991ab28905e47ec972691a316e5de018c3249bd8eae571', 6583149, 'Apache-2.0 (qpdf 11.9.1)'],
    magick: ['magick.wasm', '6b0991c7d6c19010de10790d10b20f74d7a80604b4b31e752aeb89531aab3f60', 5469573, 'ImageMagick License (7.1.1-41)'],
    '7zz': ['7zz.wasm', '825461d123f2087ba02a41881a53d5bb7b60eb562be9571d5b4d0b9a39a50504', 2115894, 'LGPL-2.1-or-later + BSD (7-Zip 24.08)'],
  };
  const ALIAS = { convert: 'magick', identify: 'magick', mogrify: 'magick', '7z': '7zz' };
  // A page on another origin (e.g. a Hub app loading InkTools from the terminal's origin) may not start a Worker
  // from this folder directly: start it from a blob that loads the same scripts by absolute URL.
  function newWorker() {
    const url = BASE + 'inktools-worker.js?v=6';
    if (!G.location || new URL(BASE).origin === G.location.origin) return new Worker(url);
    const src = 'self.INKTOOLS_BASE=' + JSON.stringify(BASE) + ';importScripts(' + JSON.stringify(url) + ');';
    return new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  }
  const mods = new Map();
  // this page's id: its runs' disk folders are inktools/<page>-<n>; the Web Lock tells other pages it is still open
  const PAGE = 'p' + Date.now() + 'x' + Math.random().toString(36).slice(2, 8); let runs = 0;
  try { G.navigator.locks.request('inktools-' + PAGE, () => new Promise(() => {})).catch(() => {}); } catch (e) {}
  const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

  function load(name, onProgress) {
    const t = TOOLS[name];
    if (!t) return Promise.reject(new Error('InkTools: no program "' + name + '" (' + Object.keys(TOOLS).join(', ') + ')'));
    if (!mods.has(name)) {
      const p = (async () => {
        const r = await fetch(BASE + 'mods/' + t[0] + '?sha=' + t[1].slice(0, 16));
        if (!r.ok) throw new Error('InkTools: ' + t[0] + ': HTTP ' + r.status);
        let buf;
        if (onProgress && r.body && r.body.getReader) {
          const rd = r.body.getReader(), parts = []; let got = 0;
          for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; onProgress(got, t[2]); }
          const u = new Uint8Array(got); let o = 0; for (const v of parts) { u.set(v, o); o += v.length; } buf = u.buffer;
        } else buf = await r.arrayBuffer();
        if (G.crypto && G.crypto.subtle) { const h = hex(await G.crypto.subtle.digest('SHA-256', buf)); if (h !== t[1]) throw new Error('InkTools: ' + t[0] + ' does not match its SHA-256'); }
        return WebAssembly.compile(buf);
      })();
      p.catch(() => mods.delete(name));
      mods.set(name, p);
    }
    return mods.get(name);
  }

  async function bytes(v, blobOk) {
    if (blobOk && typeof Blob !== 'undefined' && v instanceof Blob) return v; // read in pieces by the worker
    if (v instanceof Uint8Array) return v.slice();
    if (v instanceof ArrayBuffer) return new Uint8Array(v.slice(0));
    if (v && typeof v.arrayBuffer === 'function') return new Uint8Array(await v.arrayBuffer());
    if (typeof v === 'string') return new TextEncoder().encode(v);
    throw new Error('InkTools: a file must be a File, Blob, ArrayBuffer, Uint8Array or string');
  }

  // run(program, args, { files, stdin, env, onProgress(gotBytes, totalBytes), onRun(readBytes, inputBytes, writtenBytes) }) -> { code, stdout, stderr, files: {name: Blob} }
  async function run(prog, args, opt) {
    opt = opt || {};
    const name = ALIAS[prog] || prog;
    const module = await load(name, opt.onProgress);
    const files = {}, moves = [];
    for (const [k, v] of Object.entries(opt.files || {})) { files[k] = await bytes(v, true); if (files[k] instanceof Uint8Array) moves.push(files[k].buffer); }
    const stdin = opt.stdin != null ? await bytes(opt.stdin) : null;
    const w = newWorker();
    try {
      const r = await new Promise((ok, bad) => {
        w.onmessage = (e) => { if (e.data && e.data.progress) { if (opt.onRun) try { opt.onRun(e.data.progress[0], e.data.progress[1], e.data.progress[2]); } catch (x) {} } else ok(e.data); };
        w.onerror = (e) => { e.preventDefault && e.preventDefault(); bad(new Error('InkTools: ' + (e.message || 'the worker failed'))); };
        w.postMessage({ module, args: [prog].concat(args || []), files, stdin, env: opt.env, page: PAGE, run: ++runs }, moves);
      });
      const td = new TextDecoder(), out = {};
      for (const [k, u] of Object.entries(r.files)) out[k] = u instanceof Blob ? u : new Blob([u]);
      return { code: r.code, stdout: td.decode(r.stdout), stderr: td.decode(r.stderr), files: out, disk: !!r.disk, why: r.why || '' };
    } finally { w.terminate(); }
  }

  // deletes this page's disk files (output Blobs of earlier runs stop working)
  async function clear() {
    try {
      const top = await (await G.navigator.storage.getDirectory()).getDirectoryHandle('inktools');
      for await (const [name] of top.entries()) if (name.startsWith(PAGE + '-')) await top.removeEntry(name, { recursive: true }).catch(() => {});
    } catch (e) {}
  }

  G.InkTools = { run, load, clear, programs: () => Object.keys(TOOLS).concat(Object.keys(ALIAS)), info: (n) => TOOLS[ALIAS[n] || n] || null, version: 2 };
})(typeof self !== 'undefined' ? self : this);
