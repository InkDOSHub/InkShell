/* The saved session: the running machine is written to this browser when the page leaves the screen, and the next start
   offers to continue it. */
import { decodeSnapshot } from './vendor/unkernel/web.mjs?v=12';

/* TERM-SNAP (owner 17/12: a closed tab, a locked screen or a left app must not lose the terminal's work). On leaving the
   screen the running machine is saved with the unkernel SDK snapshot (memory + device state; the disks keep their own
   data, checked by generation at restore) in OPFS inkshell-snap/. The next start offers to continue it. Measured
   [CI-WebKit]: 23-25 ms and a 29-31 MB file for an idle shell, 2.9 s and 264 MB with 500 MB of data in memory and swap;
   continued in 9-10.5 s from the reload with shell variables, folder, background programs and the swapped data intact.
   The swap disk of a saved session is kept (not cleaned at boot or pagehide) until it is continued or discarded. */
const SNAP_DIR = 'inkshell-snap';
export async function snapMeta() {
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
export async function snapPartialDrop() {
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
export async function snapLoad() {
  const d = await (await navigator.storage.getDirectory()).getDirectoryHandle(SNAP_DIR);
  return decodeSnapshot(new Uint8Array(await (await (await d.getFileHandle('snap.bin')).getFile()).arrayBuffer()));
}
export async function snapDrop() {
  try {
    await (await navigator.storage.getDirectory()).removeEntry(SNAP_DIR, { recursive: true });
  } catch (e) {}
}
export async function snapWrite(bytes, meta) {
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
