// What: removes, once, the running-Linux snapshot that earlier versions saved (SESSION-OFF, owner 26/12).
// Never: write a session snapshot again: every page load starts Linux fresh; /data keeps the files.
/* SESSION-OFF (owner 26/12: "eliminar essa tag e manter sempre abrindo uma versão nova, quem quiser a anterior que salve o
   trabalho pelo export"). TERM-SNAP saved the running machine in OPFS inkshell-snap/ (29-264 MB) when the page left the
   screen and offered "Continue" at the next start. Gone: the page starts Linux fresh each time, like a new terminal window
   (files and installed programs on /data stay, programs run again). A snapshot left by an older version is deleted here at
   boot; with none there this only looks (no write). */
const SNAP_DIR = 'inkshell-snap';
export async function dropOldSession(host) {
  try {
    const top = await navigator.storage.getDirectory();
    try {
      await top.getDirectoryHandle(SNAP_DIR);
    } catch (e) {
      return; // none (the usual case)
    }
    await top.removeEntry(SNAP_DIR, { recursive: true });
    host.info.oldSessionDropped = true;
  } catch (e) {
    host.info.oldSessionDropped = 'error: ' + ((e && e.message) || e); // held by another tab: tried again next start
  }
}
