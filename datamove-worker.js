// item DATA-OPFS2: moves the saved /data disk from IndexedDB to OPFS with the SDK's migrateDataDisk. It needs a dedicated
// worker (OPFS synchronous file handles). Messages: { log }, { p: { done, total } }, then { ok } or { err: { name, message } }.
import { migrateDataDisk } from './vendor/unkernel/web.mjs?v=12';
onmessage = async () => {
  postMessage({ ready: 1 });
  try {
    const r = await migrateDataDisk({
      log: (s) => postMessage({ log: s }),
      onProgress: (p) => postMessage({ p }),
      waitMs: 20000,
    });
    postMessage({ ok: { blocks: r.blocks, bytes: r.bytes, kept: r.kept } });
  } catch (e) {
    postMessage({ err: { name: (e && e.name) || 'Error', message: String((e && e.message) || e) } });
  }
};
