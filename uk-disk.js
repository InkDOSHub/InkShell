/* The guest's disks in this browser's storage: /data (the saved files; moved from IndexedDB to OPFS once), the swap disk,
   how much space each may take, and the lock that gives /data to one tab at a time. */
import { MiB, WEBKIT_UA, IOS_DEV, CHROMIUM_UA } from './uk-env.js?v=2';

/* item S3: the swap disk. An SDK "data" disk in OPFS (kwdisk/inkswap<slot>-v1), N GiB + 1 MiB (the guest finds it by that size).
   The SDK's OPFS disk keeps 8 MiB extent files and at most 128 open; a write to an extent that is not open waits for an async
   open and is copied (round 1: a 3 GB program was OOM-killed after 1.6 GB out, +329 MB of page memory per GB). The template
   has one non-zero block in each of the first 128 extents, so the SDK opens them when it formats the disk at boot and the
   first GiB of swap is written synchronously, straight from the guest memory. Not more: every open file reserves quota in
   WebKit (round 3: 8 x 128 open files = QuotaExceededError, which also broke /data in IndexedDB).
   Swap content means nothing after a restart: old folders are removed first, so every start begins empty; a slot whose
   files are open (another tab) is skipped (4 slots). */
const EXT = 8388608;
function swapTemplate(size) {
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
async function swapPlan(wantMB, freed) {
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
  if (/unfinished copy \(migrated\)/.test(why)) {
    // the move was cut off at its end, and an older page noted it as done: the next start looks again and repairs it
    try {
      localStorage.removeItem('inksoc-data-backend');
    } catch (e) {}
    return {
      why,
      text:
        'Moving your saved disk (/data) to the faster storage was cut off. Nothing was deleted. ' +
        'Changes made now are NOT saved: reload this page to finish the move.',
    };
  }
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
   memory), the quota is checked first, IndexedDB is marked " moved=opfs" and its blocks are removed in a later start (clearMovedIdb).
   A failed move (quota, error) keeps IndexedDB (false), with a message; the next boot tries again. Call with the data lock held. */
async function dataToOpfs(dim, keepIdb) {
  // dim = the engine's dim-line printer; keepIdb (?dataidb=1) = repair a move that was cut off, but do not move
  let had = null;
  try {
    had = localStorage.getItem('inksoc-data-backend');
  } catch (e) {}
  if (had === 'opfs') return true;
  try {
    localStorage.removeItem(OLD_DISK); // a move, or one whose end this page did not see: the old copy waits for a good start again
  } catch (e) {}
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
      w = new Worker('datamove-worker.js?v=14', { type: 'module' });
    } catch (e) {
      res({ err: { name: 'Error', message: String((e && e.message) || e) } });
      return;
    }
    let last = 0,
      seen = Date.now();
    // no word from the worker for 60 s (a module that does not load, a stuck file handle): keep IndexedDB this time. No limit in
    // all: a big disk (1 GB takes about 12 s here) would be given up after minutes, and tried again at every start
    const dog = setInterval(() => {
      if (Date.now() - seen > 60000) {
        clearInterval(dog);
        w.terminate();
        res({ err: { name: 'TimeoutError', message: 'the move did not finish (no answer in 60 s)' } });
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
    w.postMessage({ keep: !!keepIdb });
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
    if (keepIdb) dim(MOVED_BEFORE);
    return true;
  }
  if (e.name === 'Kept') return false;
  dim(
    '[/data stays in IndexedDB this time: ' +
      (e.name === 'DataDiskSpaceError'
        ? 'not enough browser storage to move it (' + e.message + ')'
        : e.message || 'move failed') +
      ']',
  );
  return false;
}

/* item DATA-OPFS2: remove the moved IndexedDB copy's blocks (gives the browser storage back). Never in the start that moved the disk
   (G2, 23/12): the first good start on OPFS only notes itself, a later good one removes them. Good: Linux writes and syncs a file
   on /data, and ext4 has counted no error since the disk was made. The mark: none, 'started', 'cleared' (nothing left to do). */
const OLD_DISK = 'inksoc-data-old';
const DATA_GOOD =
  'd=$(awk \'$2 == "/data" { print $1 }\' /proc/mounts) && echo ok > /data/.inksoc-check && sync && rm /data/.inksoc-check && ' +
  '[ "$(cat /sys/fs/ext4/${d##*/}/errors_count)" = 0 ]';

export async function clearMovedIdb(host) {
  try {
    const mark = localStorage.getItem(OLD_DISK);
    if (mark === 'cleared') return;
    if (!indexedDB.databases || !(await indexedDB.databases()).some((d) => d.name === 'kwdisk:kwdata-v1')) return;
    const good = await host.vm.exec('/bin/busybox', ['sh', '-c', DATA_GOOD], { user: 'root', timeout: 60000 });
    if (good.exitCode !== 0) {
      console.log('[host] data disk: the check of /data failed: the IndexedDB copy is kept');
      return;
    }
    if (mark !== 'started') {
      localStorage.setItem(OLD_DISK, 'started');
      console.log('[host] data disk: /data is good; the IndexedDB copy is kept until the next start');
      return;
    }
    const { clearMovedDataDisk } = await import('./vendor/unkernel/web.mjs?v=13');
    const n = await clearMovedDataDisk({ log: (s) => console.log(s) });
    localStorage.setItem(OLD_DISK, 'cleared');
    if (n > 0) console.log('[host] data disk: removed ' + n + ' moved blocks from IndexedDB');
  } catch (e) {
    console.log('[host] data disk: IndexedDB copy kept: ' + ((e && e.message) || e));
  }
}
/* item DATA-OPFS: how many MB /data may still grow in this browser: quota - usage - the swap disk about to be made - a margin
   (open OPFS files reserve quota in WebKit, ext4 writes metadata). -1 = no estimate (no limit). */
async function dataRoom(plan, swapOnDiskMB) {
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
async function swapClean(retries) {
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
async function swapDisks(mb) {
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
const LOCK_WAIT_MS = 3000;
// DISK-WK2 (owner's iPhone 21/12): the Web Lock was free but OPFS still answered InvalidStateError for the whole 5 s the
// engine waits by default (Safari had not yet let go of the old page's file handles); wait up to 20 s for /data instead
const DATA_OPEN_WAIT_MS = 20000;
function dataLock(waitMs) {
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

async function removeOldSwap(host, start) {
  // TERM-SNAP: continuing needs the swap disk of the saved session as it was, so it is not cleaned at this boot
  if (start.wantSwapDisk && !start.restoring) {
    const left = await swapClean(0).catch(() => []);
    host.info.swapCleanLeft = left.length;
    start.swapFreed = left.freed || 0;
    try {
      const h = JSON.parse(localStorage.getItem('inksoc-swap-last') || 'null');
      localStorage.removeItem('inksoc-swap-last');
      if (h && Date.now() - h.at < 3600000) start.swapFreed = Math.max(start.swapFreed, (h.mb || 0) * MiB);
    } catch (e) {}
  } // item S4: before the plan counts the usage (old swap files are garbage)
  // item SWAP-SHRINK: with the swap disk off (Settings swap off, ?swapdisk=0, a non-WebKit browser) the old swap files of an
  // earlier session were never removed (iPad XeOS: 14.49 GB kept after memtest 11G with swap then turned off). Remove them
  // here too; a file still open by another tab stays (removeEntry fails) and is tried again next boot.
  if (!start.wantSwapDisk && host.query.get('data') !== '0' && navigator.storage && navigator.storage.getDirectory) {
    const gone = await swapClean(0).catch(() => null);
    if (gone && gone.freed >= 64 * MiB)
      host.dim('[old swap files removed: ' + Math.round(gone.freed / MiB) + ' MB given back to this device]');
    host.info.swapCleanOff = gone ? Math.round((gone.freed || 0) / MiB) : -1;
  }
}

// no OPFS (private window, ...): the S2 swap file on /data, capped by the same quota plan (INKSOC_SWAPMB)
async function openSwapDisks(host, start) {
  start.swapSpecs =
    start.restoring && start.restoring.swap && start.restoring.swap.length
      ? start.restoring.swap.map((x) => ({
          kind: 'data',
          backend: 'opfs',
          mode: 'persistent',
          name: x.name,
          version: 'v1',
          template: swapTemplate(x.size),
          size: x.size,
        }))
      : start.swapPlan && start.swapPlan.mb >= 64
        ? await swapDisks(start.swapPlan.mb).catch((e) => {
            const n = swapFailNotice(e, start.swapPlan, start.mem);
            host.info.privateTab = n.priv;
            host.dim(n.text);
            host.swapWhy = '';
            return null;
          })
        : null;
}

// item S3: the swap DISK (WebKit, where the swap file on /data left ~1 byte of page memory per byte swapped, S2/T1):
// an SDK disk kept in this browser's private file system (OPFS). Its synchronous file handles exist only in a worker,
// so with it the kernel runs in a Web Worker (1 CPU is enough, no isolation needed): each swap write then goes from the
// guest memory straight to the file, synchronously (no buffer per write, and no write waits for the page's event loop:
// in the page a 3 GB program was OOM-killed, T1). Size: Settings > Memory (default 8 GB); ?swapdisk=0/1 and ?swapgb=N win.
export async function planSwap(host, start) {
  const sdq = host.query.get('swapdisk');
  start.wantSwapDisk =
    host.swap &&
    (sdq ? sdq !== '0' : WEBKIT_UA) &&
    host.query.get('data') !== '0' &&
    !!(navigator.storage && navigator.storage.getDirectory);
  start.swapGiB = Math.max(1, Math.min(32, parseInt(host.query.get('swapgb'), 10) || start.settings.swapGiB || 8));
  host.swapMB = start.swapGiB * 1024;
  start.swapFreed = 0;
  await removeOldSwap(host, start);
  start.swapPlan = start.wantSwapDisk ? await swapPlan(host.swapMB, start.swapFreed) : null;
  if (start.swapPlan) {
    host.swapMB = start.swapPlan.mb;
    host.swapWhy = start.swapPlan.why;
    try {
      localStorage.setItem('inksoc-swap-last', JSON.stringify({ mb: start.swapPlan.mb, at: Date.now() }));
    } catch (e) {} // item S4: the previous session's swap files are gone but WebKit's estimate() lags; next boot subtracts this
    try {
      localStorage.setItem('inksoc-swap-eff', JSON.stringify(Object.assign({ at: Date.now() }, start.swapPlan)));
    } catch (e) {} // Settings > Memory shows it
  }
  await openSwapDisks(host, start);
  if (start.swapPlan && start.swapPlan.mb < 64) {
    host.swapWhy = 'only ' + start.swapPlan.mb + ' MB left: ' + start.swapPlan.why;
    host.dim('[no swap disk: ' + host.swapWhy + '; zram only]');
  }
  host.swapDev = start.swapSpecs ? start.swapSpecs[0].size / 512 : 0;
  host.info.swapSpecs = start.swapSpecs ? start.swapSpecs.map((x) => ({ name: x.name, size: x.size })) : [];
}

function storedBackend() {
  try {
    return localStorage.getItem('inksoc-data-backend');
  } catch (e) {
    return null;
  }
}
// item DATA-OPFS2: /data in OPFS (kwdisk/kwdata-v1) instead of IndexedDB, by default in WebKit (Safari, iPad, iPhone).
// STAB-BIG [CI-WebKit]: 1 GB written to ~ on the IndexedDB disk = page 4.1-5.6 GB, 2-3.5 MB/s, then a read-only remount;
// in OPFS 0.7-1.0 GB, 18-31 MB/s. An existing IndexedDB disk is moved first (the SDK's migrateDataDisk, in a worker, after
// the lock below). ?dataopfs=1 forces OPFS, ?dataopfs=0 keeps IndexedDB. The OPFS disk needs the kernel in a Worker.
// item DISK-CHROME: Chromium too, so every browser has the same disk. Local Chromium, IndexedDB -> OPFS: delete 2 files of 1 GB
// 69-79 s -> 0.7 s, copy 1 GB and check it 67 -> 20 s, 3,000 small files 720 -> 531 ms. Firefox stays on IndexedDB (not tested).
// ?dataidb=1 is the way back for one release: a disk that was not moved yet stays in IndexedDB. The move itself is one way (the
// engine's rule), so a disk that was moved stays where its files are, and the terminal says so.
const MOVED_BEFORE = '[?dataidb=1: your saved files were already moved to the faster storage; Linux uses them there]';
/** The engine marked the disk in IndexedDB as moved, whether the move ended or not (datamove-worker.js finds out). */
async function idbMarkedMoved() {
  try {
    const { dataDiskInfo } = await import('./vendor/unkernel/web.mjs?v=13');
    return !!(await dataDiskInfo()).fenced;
  } catch (e) {
    return false;
  }
}
export async function planData(host, start) {
  let dq = host.query.get('dataopfs');
  if (host.query.get('dataidb') === '1') {
    if (storedBackend() === 'opfs') host.dim(MOVED_BEFORE);
    else if (await idbMarkedMoved()) start.keepIdb = true;
    else dq = '0';
  }
  start.opfsData =
    host.query.get('data') !== '0' &&
    !!(navigator.storage && navigator.storage.getDirectory) &&
    (dq === '1' || (dq !== '0' && (WEBKIT_UA || CHROMIUM_UA)));
  // item DATA-OPFS: the browser may let this site store less than /data shows free (CI WebKit: ~1-2 GB; past it a write
  // fails with QuotaExceededError and ext4 remounts /data read-only). The guest gets the room in MB (INKSOC_DATAROOM) and
  // holds the rest in a reserve file, so a big write ends with "No space left on device" and /data stays writable.
  // the OPFS disk only (IndexedDB has its own limits)
  host.dataRoomMB = start.opfsData ? await dataRoom(start.swapPlan, start.swapSpecs ? start.swapPlan.mb : 0) : -1;
  host.info.dataRoom = host.dataRoomMB;
}

/* item DISK-CHROME: the engine copies a disk in IndexedDB for a second tab, but not one in OPFS (Safari's second tab started
   empty). The page makes that copy itself. An iPhone or iPad copies less: the tab's memory is small and Linux already uses most. */
async function copyForThisTab(host, disk) {
  if (storedBackend() !== 'opfs') return; // the saved disk is still in IndexedDB: the engine's own copy
  const limit = IOS_DEV ? 64 * MiB : disk.snapshotLimit;
  disk.snapshotLimit = -1; // never the emptied IndexedDB disk
  const t = performance.now();
  let copy;
  try {
    copy = await (await import('./uk-disk-copy.js?v=1')).copySavedDisk(limit);
  } catch (e) {
    console.log('[disk copy] ' + ((e && e.message) || e));
    copy = { why: 'failed' }; // the tab starts all the same
  }
  host.info.diskCopy = { why: copy.why || '', bytes: copy.bytes || 0, ms: Math.round(performance.now() - t) };
  if (copy.image) disk.template = copy.image;
  else if (copy.why === 'big')
    host.dim('[your saved files are more than ' + limit / MiB + ' MB: not copied to this tab]');
  else if (copy.why === 'busy') host.dim('[the other tab is writing its files: they were not copied to this tab]');
  else if (copy.why === 'failed') host.dim('[your saved files could not be copied to this tab]');
}

// /data: one tab owns it (the lock); false = the page reloads, because another tab has the disks of the saved session
export async function openDisks(host, start) {
  start.disks = [];
  if (host.query.get('data') !== '0') {
    host.info.bootStep = 'dataLock';
    const tl = performance.now();
    host.lock = host.memData
      ? { mode: 'snapshot', release() {} }
      : await dataLock(start.restoring ? 15000 : LOCK_WAIT_MS);
    if (start.restoring) {
      host.info.restoring.lockMs = Math.round(performance.now() - tl);
      host.info.restoring.lock = host.lock.mode;
      if (host.lock.mode !== 'persistent') {
        // another tab owns the disks: the saved session cannot be continued safely here
        host.out(
          '\r\n\x1b[33m[The saved session is open in another tab. Starting fresh here; your files are kept.]\x1b[0m\r\n',
        );
        try {
          sessionStorage.setItem('uk-norestore', '1');
        } catch (e) {}
        setTimeout(() => location.reload(), 2500);
        return false;
      }
    }
    host.info.bootStep = 'dataToOpfs ' + host.lock.mode;
    // in memory (another tab, or BF1): a copy of the saved disk when it is at most 256 MiB, else a fresh /data
    const disk = {
      kind: 'data',
      template: 'bundled',
      mode: host.lock.mode,
      ...(host.lock.mode !== 'persistent' ? { snapshotLimit: 268435456 } : {}),
    };
    // the saved disk only grows (unkernel relabels it, the guest resizes its file system)
    if (start.settings.diskGiB > 0) disk.size = start.settings.diskGiB * 1073741824;
    // item DATA-OPFS/DATA-OPFS2: /data in OPFS (written from the kernel Worker, no page copy of the written blocks); needs the
    // persistent lock (OPFS has no in-memory copy mode). dataToOpfs moves a saved IndexedDB disk first.
    if (start.opfsData && host.lock.mode === 'persistent' && (await dataToOpfs(host.dim, start.keepIdb))) {
      disk.backend = 'opfs';
      disk.waitMs = DATA_OPEN_WAIT_MS;
      host.info.dataOpfs = true;
    }
    if (disk.mode === 'snapshot' && start.opfsData) await copyForThisTab(host, disk);
    start.disks.push(disk);
    // TAB-WARN (owner 10/12: one Safari tab per terminal): yellow, not dim, and what it means for the person's work
    if (host.lock.mode !== 'persistent' && !host.memData)
      host.out(
        '\x1b[33m[This terminal is already open in another tab: that tab keeps your saved disk. Changes made ' +
          'in THIS tab are NOT saved. Close the other tab and reload this one to work on your saved files.]\x1b[0m\r\n',
      );
  }
  return true;
}

// the list for the engine, and what window.__uk tells about it
export function listDisks(host, start) {
  host.swapIdx = start.swapSpecs ? start.swapSpecs.map((x, k) => start.disks.length + k) : [];
  if (start.swapSpecs) start.disks.push(...start.swapSpecs); // after /data: the guest finds them by their size (inksoc-uk-setup)
  host.info.swap = Object.assign(
    { disk: start.swapSpecs ? start.swapSpecs.length : 0, worker: start.worker, zram: host.zram },
    start.swapPlan || {},
  );
  host.info.bootStep = 'createKernel';
  host.info.bootDisks = start.disks.map((d) => ({
    kind: d.kind,
    backend: d.backend || '',
    size: d.size ? Math.round(d.size / MiB) : 0,
    mode: d.mode || '',
  }));
  host.info.bootUk = {
    mem: start.mem,
    cpus: start.cpus,
    worker: start.worker,
    smp: start.smp,
    diskGiB: start.settings.diskGiB || 0,
    swapGiB: start.swapGiB,
    swapMB: host.swapMB,
    zram: host.zram,
    dataRoomMB: host.dataRoomMB,
  };
}

// item S3: the swap disk must be the OPFS file; when the SDK could not open it, it gives a disk in memory instead: no swapon then
export function checkSwapDisk(host, start) {
  if (start.swapSpecs) {
    const di = (host.vm.disks || [])[host.swapIdx[0]];
    host.info.swap.backend = di ? di.backend || 'memory' : '?';
    if (di && di.backend !== 'opfs') {
      host.swapDev = 0;
      host.swapWhy = '';
      const n = swapFailNotice(di.notice ? { message: di.notice } : null, start.swapPlan, start.mem);
      host.info.privateTab = n.priv;
      host.dim(n.text);
    }
  }
}

// item S4: page really closed/reloaded (not kept in the back-forward cache): stop the kernel (frees its open files), then delete the swap files
export function removeSwapOnLeaving(host, start) {
  if (start.swapSpecs)
    addEventListener('pagehide', (ev) => {
      if (ev.persisted || host.keepSwap) return;
      if (!host.vm) return;
      try {
        host.vm.stop();
      } catch (e) {}
      swapClean(20).catch(() => {});
    });
}
