/* The guest's disks in this browser's storage: /data (the saved files; moved from IndexedDB to OPFS once), the swap disk,
   how much space each may take, and the lock that gives /data to one tab at a time. */
import { MiB } from './uk-env.js?v=1';

/* item S3: the swap disk. An SDK "data" disk in OPFS (kwdisk/inkswap<slot>-v1), N GiB + 1 MiB (the guest finds it by that size).
   The SDK's OPFS disk keeps 8 MiB extent files and at most 128 open; a write to an extent that is not open waits for an async
   open and is copied (round 1: a 3 GB program was OOM-killed after 1.6 GB out, +329 MB of page memory per GB). The template
   has one non-zero block in each of the first 128 extents, so the SDK opens them when it formats the disk at boot and the
   first GiB of swap is written synchronously, straight from the guest memory. Not more: every open file reserves quota in
   WebKit (round 3: 8 x 128 open files = QuotaExceededError, which also broke /data in IndexedDB).
   Swap content means nothing after a restart: old folders are removed first, so every start begins empty; a slot whose
   files are open (another tab) is skipped (4 slots). */
const EXT = 8388608;
export function swapTemplate(size) {
  const n = Math.min(128, Math.ceil(size / EXT)),
    t = new Uint8Array(24 + 8 * n + 4096 * n),
    v = new DataView(t.buffer);
  for (let i = 0; i < 8; i++) t[i] = 'KWSPARS1'.charCodeAt(i);
  v.setBigUint64(8, BigInt(size), true);
  v.setUint32(16, 4096, true);
  v.setUint32(20, n, true);
  for (let k = 0; k < n; k++) {
    v.setBigUint64(24 + 8 * k, BigInt((k * EXT) / 4096), true);
    t[24 + 8 * n + 4096 * k] = 1;
  }
  return t;
}
/* item S3 retake: the swap disk never may fill this origin's storage quota. Round 4 [CI-WebKit]: a quota of ~1 GB ran out at
   ~975 MB of swap -> QuotaExceededError -> "Write-error on swap-device" -> OOM kill, and /data's IndexedDB writes aborted too.
   Size = min(the setting, quota - usage - a reserve for /data (max(512 MB, 20% of the quota))), after persist() (asks the
   browser not to evict this storage; Safari may grant more). Below 64 MB: no swap disk (zram only). */
export async function swapPlan(wantMB, freed) {
  let persisted = false,
    quota = 0,
    usage = 0;
  try {
    if (navigator.storage.persist) persisted = await navigator.storage.persist();
  } catch (e) {}
  try {
    const e = await navigator.storage.estimate();
    quota = e.quota || 0;
    usage = e.usage || 0;
  } catch (e) {}
  // item S4 [CI-WebKit]: estimate().usage keeps counting deleted files for a while; the swap files we just removed are not usage
  if (freed > 0 && usage > 0) {
    const was = usage;
    for (let i = 0; i < 3 && usage > was - freed / 2; i++) {
      await new Promise((r) => setTimeout(r, 200));
      try {
        usage = (await navigator.storage.estimate()).usage || 0;
      } catch (e) {
        break;
      }
    }
    if (usage > was - freed / 2) usage = Math.max(0, was - freed); // the estimate did not follow
  }
  const plan = { wantMB, quotaMB: Math.round(quota / MiB), usageMB: Math.round(usage / MiB), persisted };
  if (!quota) return Object.assign(plan, { mb: wantMB, why: 'the setting (this browser gives no storage estimate)' });
  plan.reserveMB = Math.round(Math.max(512 * MiB, quota * 0.2) / MiB);
  const room = Math.floor((quota - usage) / MiB) - plan.reserveMB;
  if (room >= wantMB) return Object.assign(plan, { mb: wantMB, why: 'the setting' });
  const mb = Math.max(0, Math.floor(room / 8) * 8);
  return Object.assign(plan, {
    mb,
    why: `storage quota ${plan.quotaMB} MB, used ${plan.usageMB} MB, ${plan.reserveMB} MB kept for /data`,
  });
}
/* item BOOT-POLISH (PRIV-DETECT): Safari's private tab gives no usable OPFS: creating the swap disk fails with a DOMException
   UnknownError ("The operation failed for an unknown transient reason (e.g. out of memory)"). That raw text told the owner
   nothing (iPhone 9/12). It counts as a private tab only when another signal agrees: a small or unknown storage quota (< 1024 MB)
   or persist() refused. Returns the one-line notice for the terminal; priv = the private-tab case (also kept in info). */
export function swapFailNotice(err, plan, memMB) {
  const msg = String((err && err.message) || err || '').trim();
  const unknown = !!err && (err.name === 'UnknownError' || /transient reason/i.test(msg));
  const p = plan || {};
  const quotaSmall = !p.quotaMB || p.quotaMB < 1024,
    refused = p.persisted === false;
  const priv = unknown && (quotaSmall || refused);
  if (priv)
    return {
      priv,
      text:
        '[private tab? Safari gives no file storage here: no swap disk, memory limited to ' +
        memMB +
        ' MB. Files are lost when the tab closes: use Export (Files window) before closing, or open a normal tab]',
    };
  return {
    priv,
    text:
      '[no swap disk this session: ' +
      (msg || "not in this browser's storage") +
      '; memory limited to ' +
      memMB +
      ' MB]',
  };
}

/* DISK-SAFE: the terminal's words when the saved disk is not in use and /data is in memory. Two cases: the disk is there but
   the engine refused it (DataDiskFormatError: every file is kept, a reload changes nothing), or it could not be opened now. */
export function dataLostNotice(log) {
  const why = log.replace(/^.*persistently: /, '');
  if (/^DataDiskFormatError: /.test(why)) {
    return {
      why,
      text:
        'Your saved disk (/data) could not be read. Nothing was deleted: its files are kept as they were. ' +
        'This session runs in memory: changes made now are NOT saved and your installed programs are missing. ' +
        'Reason: ' +
        why.replace(/^\w+: /, '').slice(0, 200),
    };
  }
  return {
    why,
    text:
      'Your saved disk (/data) could not be opened yet (' +
      why.slice(0, 80) +
      '). ' +
      'Changes made now are NOT saved and your installed programs are missing. Close other InkShell tabs and reload this page.',
  };
}

/* item DATA-OPFS2: true = /data lives in OPFS (kwdisk/kwdata-v1). A saved IndexedDB disk is moved there first with the SDK's
   migrateDataDisk (needs a dedicated worker: datamove-worker.js): blocks are copied in batches of 4 MiB (no whole-disk copy in
   memory), the quota is checked first, IndexedDB is marked " moved=opfs" and its blocks are removed after a good boot on OPFS.
   A failed move (quota, error) keeps IndexedDB (false), with a message; the next boot tries again. Call with the data lock held. */
export async function dataToOpfs(dim) {
  // dim = the engine's dim-line printer
  let had = null;
  try {
    had = localStorage.getItem('inksoc-data-backend');
  } catch (e) {}
  if (had === 'opfs') return true;
  let idb = null; // null = unknown
  try {
    if (indexedDB.databases) idb = (await indexedDB.databases()).some((d) => d.name === 'kwdisk:kwdata-v1');
  } catch (e) {}
  if (idb === false) {
    try {
      localStorage.setItem('inksoc-data-backend', 'opfs');
    } catch (e) {}
    return true;
  } // a new disk
  const r = await new Promise((res) => {
    let w;
    try {
      w = new Worker('datamove-worker.js?v=13', { type: 'module' });
    } catch (e) {
      res({ err: { name: 'Error', message: String((e && e.message) || e) } });
      return;
    }
    let last = 0,
      seen = Date.now();
    // no word from the worker for 60 s (a module that does not load, a stuck file handle): keep IndexedDB this time
    const t0 = Date.now(); // and 180 s in all
    const dog = setInterval(() => {
      if (Date.now() - seen > 60000 || Date.now() - t0 > 180000) {
        clearInterval(dog);
        w.terminate();
        res({ err: { name: 'TimeoutError', message: 'the move did not finish (no answer in 60 s or 180 s in all)' } });
      }
    }, 5000);
    w.onmessage = (e) => {
      const m = e.data || {};
      seen = Date.now();
      if (m.ready) console.log('[datamove] worker ready');
      if (m.log) console.log('[datamove] ' + m.log);
      if (m.err) console.log('[datamove] error: ' + m.err.name + ': ' + m.err.message);
      if (m.p && m.p.total > 256 && Date.now() - last > 3000) {
        last = Date.now();
        dim('[moving /data to faster storage: ' + Math.round((100 * m.p.done) / m.p.total) + '%]');
      }
      if (m.ok || m.err) {
        clearInterval(dog);
        w.terminate();
        res(m);
      }
    };
    w.onerror = (e) => {
      clearInterval(dog);
      w.terminate();
      console.log('[datamove] worker error: ' + (e.message || '?'));
      res({ err: { name: 'Error', message: e.message || 'worker error' } });
    };
    w.postMessage({ go: 1 });
  });
  console.log('[datamove] result: ' + JSON.stringify(r).slice(0, 200));
  if (r.ok) {
    try {
      localStorage.setItem('inksoc-data-backend', 'opfs');
    } catch (e) {}
    dim('[/data moved to faster storage (OPFS): ' + Math.round((r.ok.bytes || 0) / MiB) + ' MB copied]');
    return true;
  }
  const e = r.err || {};
  // nothing to move (no disk, an empty store) or already moved: OPFS from now on
  if (/holds no data disk|moved to OPFS already/.test(e.message || '')) {
    try {
      localStorage.setItem('inksoc-data-backend', 'opfs');
    } catch (x) {}
    return true;
  }
  dim(
    '[/data stays in IndexedDB this time: ' +
      (e.name === 'DataDiskSpaceError'
        ? 'not enough browser storage to move it (' + e.message + ')'
        : e.message || 'move failed') +
      ']',
  );
  return false;
}

/* item DATA-OPFS2: remove the moved IndexedDB copy's blocks (gives the browser storage back) after a good boot on OPFS */
export async function clearMovedIdb() {
  try {
    if (!indexedDB.databases || !(await indexedDB.databases()).some((d) => d.name === 'kwdisk:kwdata-v1')) return;
    const { clearMovedDataDisk } = await import('./vendor/unkernel/web.mjs?v=12');
    const n = await clearMovedDataDisk({ log: (s) => console.log(s) });
    if (n > 0) console.log('[host] data disk: removed ' + n + ' moved blocks from IndexedDB');
  } catch (e) {
    console.log('[host] data disk: IndexedDB copy kept: ' + ((e && e.message) || e));
  }
}
/* item DATA-OPFS: how many MB /data may still grow in this browser: quota - usage - the swap disk about to be made - a margin
   (open OPFS files reserve quota in WebKit, ext4 writes metadata). -1 = no estimate (no limit). */
export async function dataRoom(plan, swapOnDiskMB) {
  let quota = 0,
    usage = 0;
  if (plan && plan.quotaMB) {
    quota = plan.quotaMB * MiB;
    usage = plan.usageMB * MiB;
  } else
    try {
      const e = await navigator.storage.estimate();
      quota = e.quota || 0;
      usage = e.usage || 0;
    } catch (e) {}
  if (!quota) return -1;
  // DATA-ROOM2 (owner XeOS 20/12: quota 9830 MB, swap 7864 MB, /data showed 491 MB free): swapPlan already kept 20% of the quota for
  // /data; taking 15% again here left a quarter of it. With a swap disk on the quota only a small margin is kept (5%).
  const margin = swapOnDiskMB > 0 ? Math.max(128 * MiB, quota * 0.05) : Math.max(128 * MiB, quota * 0.15);
  return Math.max(0, Math.floor((quota - usage - margin) / MiB) - (swapOnDiskMB || 0));
}
/* item S4: give the space back. Swap content means nothing after a restart, but the files keep their size (iOS Settings > Safari >
   Site Data showed ~3.3 GB after a memtest 3G). Only kwdisk/inkswap* is removed, never /data or saved files. Run at boot (before the
   new disk is made) and when the page is really closed (pagehide, not a bfcache hide) after the kernel is stopped. */
export async function swapClean(retries) {
  const top = await navigator.storage.getDirectory();
  let kw;
  try {
    kw = await top.getDirectoryHandle('kwdisk');
  } catch (e) {
    return [];
  }
  let left = [],
    freed = 0;
  const size = async (d) => {
    let n = 0;
    try {
      for await (const [, h] of d.entries()) n += h.kind === 'directory' ? await size(h) : (await h.getFile()).size;
    } catch (e) {}
    return n;
  };
  try {
    for await (const [name, h] of kw.entries())
      if (/^inkswap/.test(name) && h.kind === 'directory') freed += await size(h);
  } catch (e) {}
  left.freed = freed;
  for (let t = 0; t <= (retries || 0); t++) {
    left = [];
    const names = [];
    for await (const name of kw.keys()) if (/^inkswap/.test(name)) names.push(name);
    for (const name of names) {
      try {
        await kw.removeEntry(name, { recursive: true });
      } catch (e) {
        left.push(name);
      }
    }
    if (!left.length) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  left.freed = freed;
  return left;
}
export async function swapDisks(mb) {
  const top = await navigator.storage.getDirectory();
  const kw = await top.getDirectoryHandle('kwdisk', { create: true });
  const left = await swapClean(0);
  const slot = [0, 1, 2, 3].find((i) => !left.some((n) => n.startsWith('inkswap' + i)));
  if (slot === undefined) throw new Error('every swap slot is in use by other tabs');
  const size = mb * MiB + MiB; // + 1 MiB: never the size of a /data disk (whole GiB)
  return [
    {
      kind: 'data',
      backend: 'opfs',
      mode: 'persistent',
      name: 'inkswap' + slot,
      version: 'v1',
      template: swapTemplate(size),
      size,
    },
  ];
}

// one tab owns the persistent disk; another tab gets a copy in memory
// waitMs (TERM-SNAP restore): wait that long for the lock, so the page that saved the session (a reload) has really let go
// of the disks before they are opened again; WebKit CI saw a restored swap disk that could not be read after a quick reload
// DISK-WK: a normal boot also waits a little, so a page that is still closing (reload, close then reopen fast) can let go;
// Chromium CI saw a new tab start on a temporary disk when the old one closed 300 ms after it opened. A real second tab
// waits LOCK_WAIT_MS and then gets the copy in memory (TAB-WARN).
export const LOCK_WAIT_MS = 3000;
// DISK-WK2 (owner's iPhone 21/12): the Web Lock was free but OPFS still answered InvalidStateError for the whole 5 s the
// engine waits by default (Safari had not yet let go of the old page's file handles); wait up to 20 s for /data instead
export const DATA_OPEN_WAIT_MS = 20000;
export function dataLock(waitMs) {
  if (!navigator.locks) return Promise.resolve({ mode: 'persistent', release() {} });
  if (waitMs) {
    const ac = new AbortController(),
      t = setTimeout(() => ac.abort(), waitMs);
    return new Promise((res) => {
      navigator.locks
        .request('inkshell-unkernel-data', { signal: ac.signal }, () => {
          clearTimeout(t);
          return new Promise((rel) => res({ mode: 'persistent', release: rel }));
        })
        .catch(() => {
          clearTimeout(t);
          dataLock().then(res);
        });
    });
  }
  return new Promise((res) => {
    navigator.locks
      .request('inkshell-unkernel-data', { ifAvailable: true }, (lock) => {
        if (!lock) {
          res({ mode: 'snapshot', release() {} });
          return;
        }
        return new Promise((rel) => res({ mode: 'persistent', release: rel }));
      })
      .catch(() => res({ mode: 'snapshot', release() {} }));
  });
}
