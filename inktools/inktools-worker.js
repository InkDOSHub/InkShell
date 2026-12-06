/* InkTools worker (item INKTOOLS1): one program run per Worker, then the page ends the Worker, so the browser gets all
   of its memory back (iPad: a run of ImageMagick can use hundreds of MB). MIT, part of InkShell. */
'use strict';
importScripts('inktools-core.js?v=2');
self.onmessage = (e) => {
  const { module, args, files, stdin, env } = e.data;
  let r;
  try { r = self.InkWasi.run(module, { args, files, stdin, env }); }
  catch (err) { r = { code: 1, stdout: new Uint8Array(0), stderr: new TextEncoder().encode('[InkTools: ' + (err && err.message || err) + ']\n'), files: {} }; }
  const t = [r.stdout.buffer, r.stderr.buffer].concat(Object.values(r.files).map((u) => u.buffer));
  self.postMessage(r, t);
};
