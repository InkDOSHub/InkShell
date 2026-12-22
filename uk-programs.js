/* The WebAssembly programs of the guest: installs the catalog in Linux, answers the programs' calls (inkwasi.js), finds
   their modules on this site, and runs the Store. */
import { WORKER_URL } from './inkwasi.js?v=59';
import { mirrorFetch, KERNEL, DISTRO } from './uk-env.js?v=1';

export const OVERLAY = new URL('overlay.tar?v=196', location.href).href;
const MIRROR_TXT = new URL('catalog/mirror.txt?v=10', location.href).href;

/* item M11d: catalog/mirror.txt (SHA256 TAB SIZE TAB PATH) -> Map sha256 -> { size, url }; its text goes to the guest */
export async function mirrorList() {
  const r = await mirrorFetch(MIRROR_TXT);
  if (!r.ok) throw new Error('catalog/mirror.txt: HTTP ' + r.status);
  const text = await r.text(),
    map = new Map();
  for (const ln of text.split('\n')) {
    const c = ln.split('\t');
    if (ln[0] === '#' || c.length < 3 || !/^[0-9a-f]{64}$/.test(c[0])) continue;
    map.set(c[0], { size: +c[1], url: new URL(c[2].trim(), r.url).href });
  }
  return { text, map };
}
/* item OFFLINE1: after a good start, ask sw.js to keep the big versioned files (on a first visit the page was not
   under the service worker yet when they were fetched); next starts and offline starts read them from this browser */
export function keepFiles(shaKeep) {
  try {
    const sw = navigator.serviceWorker;
    if (sw)
      sw.ready
        .then(
          (r) =>
            r.active &&
            r.active.postMessage({
              keep: [
                KERNEL.href,
                DISTRO,
                OVERLAY,
                MIRROR_TXT,
                new URL('inkdos-setup.sh?v=1', location.href).href,
                WORKER_URL.href,
                new URL('wasi-worker.js?v=132', location.href).href,
              ],
              ...(shaKeep ? { shaKeep } : {}),
            }),
        )
        .catch(() => {});
  } catch (e) {}
}
