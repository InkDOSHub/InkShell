// The first file of a program's Worker in a page: it loads inkwasi-worker.js with import(), nothing else.
// WORKER-START: on a site that does not send the isolation headers itself (GitHub Pages: sw.js adds them) WebKit blocks the static imports of
// all but one of the module Workers that load together ("blocked by Cross-Origin-Embedder-Policy", 45 of 60 when 4 do); with import() none.
const early = []; // what the page sent before inkwasi-worker.js listens
self.onmessage = (e) => early.push(e);
import('./inkwasi-worker.js?v=50').then(
  () => early.forEach((e) => self.onmessage(e)),
  (e) => {
    setTimeout(() => {
      throw e; // the page's onerror (inkwasi-run.js) starts another Worker
    });
  },
);
