// item DATA-OPFS2: moves the saved /data disk from IndexedDB to OPFS with the SDK's migrateDataDisk. It needs a dedicated
// worker (OPFS synchronous file handles). It hears { keep: true } to only repair. Messages: { log }, { p: { done, total } },
// then { ok } or { err: { name, message } }.
import { DATA_DISK_FENCE, dataDiskInfo, dataDiskStore, migrateDataDisk } from './vendor/unkernel/web.mjs?v=13';

const WAIT_MS = 20000;

/** Waits until no worker of a closed tab still has the new disk open: only then its header stays as it is. */
async function nobodyWrites() {
  const root = await navigator.storage.getDirectory();
  for (const end = Date.now() + WAIT_MS; ; ) {
    try {
      const dir = await (await root.getDirectoryHandle('kwdisk')).getDirectoryHandle('kwdata-v1');
      (await (await dir.getFileHandle('meta')).createSyncAccessHandle()).close();
      return;
    } catch (e) {
      if (e.name === 'NotFoundError') return;
      if (Date.now() > end) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

/* The SDK marks the old disk as moved, then finishes the new one (it writes everything out: seconds for a big disk). A tab closed
   between the two left both unusable: the old one "was moved", the new one is "an unfinished copy". Nothing was deleted, so the
   mark is taken back and the move can start again. The page holds the lock of the data disk. */
async function repairCutMove() {
  const old = await dataDiskInfo();
  if (!old.fenced || old.fencedFor !== 'migrating') return;
  await nobodyWrites();
  const moved = await dataDiskInfo({ backend: 'opfs' });
  const { store } = dataDiskStore(0);
  try {
    if (moved.complete)
      await store.putMeta({ fenced: 'migrated' }); // only this last note was missing
    else if (old.blocks > 0 && (!moved.exists || moved.origin === 'migrated')) {
      await store.relabel(old.identity, old.identity.slice(0, -DATA_DISK_FENCE.length), { fenced: undefined });
      postMessage({ log: 'the last move was cut off at its end: the old disk is in use again' });
    }
  } finally {
    await store.close();
  }
}

onmessage = async (e) => {
  postMessage({ ready: 1 });
  try {
    await repairCutMove();
    if (e.data.keep && !(await dataDiskInfo()).fenced) {
      postMessage({ err: { name: 'Kept', message: 'kept in IndexedDB' } });
      return;
    }
    const r = await migrateDataDisk({
      log: (s) => postMessage({ log: s }),
      onProgress: (p) => postMessage({ p }),
      waitMs: WAIT_MS,
    });
    postMessage({ ok: { blocks: r.blocks, bytes: r.bytes, kept: r.kept } });
  } catch (e) {
    postMessage({ err: { name: (e && e.name) || 'Error', message: String((e && e.message) || e) } });
  }
};
