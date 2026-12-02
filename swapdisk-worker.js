/* Item T1 (prototype): the worker side of swapdisk.js. One file in the origin private file system, written and read
   with a synchronous access handle (only in a dedicated worker). Buffers come from the page's fixed pool and go back
   (transferred both ways): nothing is allocated per request but the small message object. Own code, MIT. */
'use strict';
let h = null;
self.onmessage = async (e) => {
  const m = e.data;
  if (m.op === 'open') {
    try {
      const root = await navigator.storage.getDirectory();
      const fh = await root.getFileHandle(m.name, { create: true });
      h = await fh.createSyncAccessHandle();
      h.truncate(0); // swap content means nothing after a restart; the file grows (sparse) as pages are written
      self.postMessage({ id: m.id });
    } catch (err) { self.postMessage({ id: m.id, err: String(err && err.message || err) }); }
    return;
  }
  try {
    const u = new Uint8Array(m.buf, 0, m.len);
    if (m.op === 'w') h.write(u, { at: m.off });
    else if (m.op === 'r') { const n = h.read(u, { at: m.off }); if (n < m.len) u.fill(0, Math.max(0, n)); }
    self.postMessage({ id: m.id, buf: m.buf }, [m.buf]);
  } catch (err) { self.postMessage({ id: m.id, buf: m.buf, err: String(err && err.message || err) }, [m.buf]); }
};
