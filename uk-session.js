// What: saves the running Linux when the page leaves the screen, and continues it.
// Never: replace a saved session by one whose /data is only in memory.
/* The saved session: the running machine is written to this browser when the page leaves the screen, and the next start
   offers to continue it. */
import { decodeSnapshot, encodeSnapshot } from './vendor/unkernel/web.mjs?v=13';
import { engineAsked, MiB, VKWIN_ASKED, IOS_DEV, UK_VERSION, WEBKIT_UA } from './uk-env.js?v=5';

/* TERM-SNAP (owner 17/12: a closed tab, a locked screen or a left app must not lose the terminal's work). On leaving the
   screen the running machine is saved with the unkernel SDK snapshot (memory + device state; the disks keep their own
   data, checked by generation at restore) in OPFS inkshell-snap/. The next start offers to continue it. Measured
   [CI-WebKit]: 23-25 ms and a 29-31 MB file for an idle shell, 2.9 s and 264 MB with 500 MB of data in memory and swap;
   continued in 9-10.5 s from the reload with shell variables, folder, background programs and the swapped data intact.
   The swap disk of a saved session is kept (not cleaned at boot or pagehide) until it is continued or discarded. */
const SNAP_DIR = 'inkshell-snap';
async function snapMeta() {
  try {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle(SNAP_DIR);
    const meta = JSON.parse(await (await (await d.getFileHandle('snap.json')).getFile()).text());
    const f = await (await d.getFileHandle('snap.bin')).getFile();
    return f.size === meta.bytes ? meta : null; // the state file is written last: a save cut short has none (or the old size)
  } catch (e) {
    return null;
  }
}
// SNAP-PARTIAL (DASH-BG, 19/12): a page closed or killed while saving leaves snap.bin without snap.json (written last). snapMeta
// then offers nothing, and the cut-short file stayed on the device for good ([CI-WebKit] s4: ~10 MB left after a close right
// after memtest). Removed at boot once it has not changed for 30 s (another tab may still be writing it).
async function snapPartialDrop() {
  try {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle(SNAP_DIR);
    try {
      await d.getFileHandle('snap.json');
      return 0;
    } catch (e) {}
    let f = null;
    try {
      f = await (await d.getFileHandle('snap.bin')).getFile();
    } catch (e) {}
    if (f && Date.now() - f.lastModified < 30000) return 0;
    await snapDrop();
    return f ? f.size : -1;
  } catch (e) {
    return 0;
  }
}
async function snapLoad() {
  const d = await (await navigator.storage.getDirectory()).getDirectoryHandle(SNAP_DIR);
  return decodeSnapshot(new Uint8Array(await (await (await d.getFileHandle('snap.bin')).getFile()).arrayBuffer()));
}
export async function snapDrop() {
  try {
    await (await navigator.storage.getDirectory()).removeEntry(SNAP_DIR, { recursive: true });
  } catch (e) {}
}
async function snapWrite(bytes, meta) {
  const d = await (await navigator.storage.getDirectory()).getDirectoryHandle(SNAP_DIR, { create: true });
  try {
    await d.removeEntry('snap.json');
  } catch (e) {}
  const a = await (await d.getFileHandle('snap.bin', { create: true })).createWritable();
  await a.write(bytes);
  await a.close();
  meta.bytes = bytes.byteLength;
  const b = await (await d.getFileHandle('snap.json', { create: true })).createWritable();
  await b.write(JSON.stringify(meta));
  await b.close();
}

// CLEANUP-STORAGE: storage access can throw (cookies blocked: SecurityError); unguarded here it stopped the boot for good
const noRestore = () => {
  try {
    return !!sessionStorage.getItem('uk-norestore');
  } catch (e) {
    return false;
  }
};

// TERM-SNAP: a saved session is offered first (the page asks; ?ukrestore=1 says yes, ?ukrestore=0 skips it). Continuing
// needs the same memory, cores and kernel as when it was saved, whatever the address or Settings ask for (snap.json `kernel`; a
// session saved by an older version of the page has none or 'default': JIT1).
export async function offerSavedSession(host, start) {
  start.restoring = null;
  start.engineAsked = start.engine = engineAsked(start.settings);
  if (
    host.query.get('ukrestore') !== '0' &&
    host.query.get('data') !== '0' &&
    navigator.storage &&
    navigator.storage.getDirectory &&
    !noRestore()
  ) {
    const meta = await snapMeta();
    if (meta) {
      const yes =
        host.query.get('ukrestore') === '1'
          ? true
          : await new Promise((res) => {
              host.snapAnswer = res;
              host.emit({ type: 'snap-ask', at: meta.at });
            });
      if (yes) {
        start.restoring = meta;
        start.mem = meta.mem;
        start.cpus = meta.cpus;
        start.engine = meta.kernel === 'jit2' ? 'jit2' : 'jit1';
        host.info.restoring = { at: meta.at, mb: Math.round(meta.bytes / MiB) };
      } else await snapDrop();
    } else host.info.snapPartial = await snapPartialDrop();
  }
  try {
    sessionStorage.removeItem('uk-norestore');
  } catch (e) {}
}

export async function loadSavedSession(host, start) {
  start.restore = undefined;
  start.restoredBoot = false; // restoredBoot: the machine came from a saved session (the snapshot itself is let go once it runs)
  if (start.restoring) {
    const tr = performance.now();
    try {
      start.restore = await snapLoad();
      host.info.restoring.loadMs = Math.round(performance.now() - tr);
    } catch (e) {
      start.restoring = null;
      start.restore = undefined;
      host.dim('[the saved session could not be read (' + ((e && e.message) || e) + '): starting fresh]');
      await snapDrop();
    }
  }
}

// the page and the user learn that this machine is a continued session
export function tellRestored(host, start) {
  if (start.restoredBoot) {
    host.keepSwap = true;
    host.emit({ type: 'restored', at: start.restoring.at });
    if (start.snd !== start.sndAsk)
      host.dim(
        '[this session was saved with' +
          (start.snd ? '' : 'out') +
          ' sound: the sound change (?snd) applies at the next fresh start]',
      );
  }
  if (start.restoredBoot && start.engine !== start.engineAsked)
    host.dim(
      start.engine === 'jit2'
        ? '[continued session: it runs on JIT2, which saved it; JIT1 starts with the next fresh start]'
        : '[continued session: it runs on JIT1, which saved it; JIT2 starts with the next fresh start]',
    );
  if (start.restoredBoot && VKWIN_ASKED) host.dim('[continued session: ?vkwin applies at the next fresh start]');
}

// TERM-SNAP: save the machine when the page leaves the screen (lock, app switch, Control Center, tab switch): the last
// moment iOS lets a page run. Skipped when nothing reached or left the console since the last save and no command runs.
// The snapshot is only good while the disks stay as they were, so on iPhone/iPad (which freeze a hidden page anyway)
// the kernel is held at the snapshot until the page is shown again: killed while away = continued exactly. On computers
// it runs on (a hidden tab keeps working there; the close question protects it). ?ukhold=1 holds everywhere (tests).
// SNAP-STALE (iPad: "disk wdb was written after the snapshot"): a program or the kernel itself can write a disk with nothing on
// the console (a background job, the ext4 journal). The snapshot only fits the disks as they were, so a save is skipped
// only when no block write happened since it: the kernel's block write count (in a Worker, posted every 500 ms).
function sessionSaver(host, start, me, lock) {
  let snapBusy = false,
    snapAt = 0,
    snapW = -1;
  const diskW = () => {
    try {
      const b = me.stats().block;
      return b && typeof b.writes === 'number' ? b.writes : -1;
    } catch (e) {
      return -1;
    }
  };
  return async () => {
    if (host.info.dataNotAttached) return 'skip'; // DISK-SAFE: a session with /data in memory never replaces a saved one
    if (
      snapBusy ||
      host.vm !== me ||
      host.dead ||
      !lock ||
      lock.mode !== 'persistent' ||
      host.query.get('ukrestore') === '0'
    )
      return 'skip';
    if (snapAt && host.ioAt < snapAt && !host.cmdBusy && snapW >= 0) {
      await new Promise((r) => setTimeout(r, 600)); // the Worker's counts are up to 500 ms old
      if (diskW() === snapW && host.ioAt < snapAt && !host.cmdBusy) return 'same';
    }
    if (snapBusy || host.vm !== me || host.dead) return 'skip';
    snapBusy = true;
    const t = performance.now();
    let mb = 0;
    const hold = (IOS_DEV || host.query.get('ukhold') === '1') && document.hidden;
    // the kernel stands still while commit runs: the count read at its end is the one of the snapshot (a fast commit waits for
    // the Worker's next count)
    const commit = async (s) => {
      const t1 = performance.now();
      const b = encodeSnapshot(s);
      mb = Math.round(b.byteLength / MiB);
      await snapWrite(b, {
        at: Date.now(),
        mem: start.mem,
        cpus: start.cpus,
        snd: start.snd,
        swap: host.info.swapSpecs,
        engine: UK_VERSION,
        kernel: start.engine,
      });
      const left = 700 - (performance.now() - t1);
      if (left > 0) await new Promise((r) => setTimeout(r, left));
      snapW = diskW();
    };
    const back = (s, sig) =>
      new Promise((res) => {
        if (!hold) {
          res('continue');
          return;
        }
        const go = () => {
          if (!document.hidden) {
            document.removeEventListener('visibilitychange', go);
            res('continue');
          }
        };
        document.addEventListener('visibilitychange', go);
        sig.addEventListener('abort', () => res('continue'), { once: true });
        host.info.snapHeld = true;
      });
    try {
      try {
        await me.snapshot({ commit, hold: back });
      } catch (e) {
        if (e && e.name === 'SnapshotCommitError') throw e;
        await new Promise((r) => setTimeout(r, 400));
        await me.snapshot({ commit, hold: back });
      } // a disk request in flight: once more
      snapAt = performance.now();
      host.keepSwap = true;
      host.info.snap = {
        ms: Math.round(performance.now() - t),
        mb,
        held: hold,
        n: ((host.info.snap && host.info.snap.n) || 0) + 1,
      };
      return 'saved';
    } catch (e) {
      host.info.snap = 'error: ' + ((e && e.message) || e);
      return 'error';
    } finally {
      snapBusy = false;
      host.info.snapHeld = false;
    }
  };
}

export function saveOnLeaving(host, start, me, lock) {
  const snapSave = sessionSaver(host, start, me, lock);
  host.info.snapSave = snapSave;
  // SNAP-SAFARI (owner 18/12): the session is saved on leaving the screen only where the browser closes the page to free memory
  // and gives no other way out: Safari (WebKit with no folder picker; iPhone, iPad, Mac) and Android. A host that gives real
  // folders (XeOS on iPad) and computer browsers run Linux as usual: no save, no hold, no disk writes. Checked when the page
  // leaves the screen (XeOS may add its picker after the page loads). ?uksnap=1 or ?ukhold=1: everywhere (tests).
  const snapHere = () =>
    host.query.get('uksnap') === '1' ||
    host.query.get('ukhold') === '1' ||
    (WEBKIT_UA && !window.showDirectoryPicker) ||
    /Android/.test(navigator.userAgent);
  host.info.snapHere = snapHere;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && snapHere()) snapSave();
  });
}
