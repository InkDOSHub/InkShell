// What: the service worker: keeps the page's files for offline use and passes on the calls of WebAssembly programs.
// Never: fetch a newer version by itself: only Settings > Update does.
/* Service worker. Two jobs:
   1. WebAssembly programs: the module runs in its own Worker (wasi-worker.js) and makes each WASI call a synchronous
      request to "__wasi?s=SESSION". This worker passes it to the engine's worker over BroadcastChannel
      "inkshell-wasi-SESSION" and answers with its reply.
   2. Item OFFLINE1: the page works without the network and starts faster. Same-site files with a version in the URL
      (?v=N: the kernel, the Alpine image, overlay.tar, the scripts) or a content hash (?sha=: catalog modules behind
      apk stubs, e.g. python3 31 MB) never change: served from this browser's cache, fetched once. Other small same-site
      files (index.html, chunks without a version) also come from the cache first, on every network (item BOOT-INSTALLED: only
      Settings > UPDATE brings a newer copy); the first visit goes to the network.
      A byte range of a cached file (the SDK reads the Alpine image in ranges) is cut from the cached copy.
   Old versions of a file are dropped when a new one is stored. ?nocache=1 on the page URL is not needed: a new
   version always has a new ?v=. */
'use strict';
const chans = new Map(),
  wait = new Map();
let next = 1;
function chan(sid) {
  let c = chans.get(sid);
  if (!c) {
    c = new BroadcastChannel('inkshell-wasi-' + sid);
    c.onmessage = (e) => {
      const r = wait.get(e.data.id);
      if (r) {
        wait.delete(e.data.id);
        r(e.data.body);
      }
    };
    chans.set(sid, c);
  }
  return c;
}
// SW-SWITCH: no skipWaiting(). A new version of this file waits until the page is closed. When it took over at once, that was in the middle of
// the page's start, and a file asked for at that moment could stay without an answer or an error for ever (Chromium: a program that never
// started, /bin/sh stuck for 30 s; WebKit: item BOOT-LOAD in app.js). So a page can run for a while with the service worker of an older
// version: what the two say to each other must stay the same. The first visit has nothing to wait for. A page that
// is not isolated asks for the change at once (`take`).
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
// UPD-MIN (owner exception 26/12: "no taps on the iPad"; the owner allowed G to raise UPD_MIN to update the devices whenever
// needed; otherwise BOOT-INSTALLED, owner 10/12, holds). An installed page older than build UPD_MIN (its app.js?v=, compared as a
// number) is refreshed once when this file is installed: the fresh page and its versioned files (no-store, as Settings > Update
// fetches them), written only when every one arrived; offline keeps the old copy. Reload 1 installs this file (no skipWaiting),
// reload 2 serves the new build. A copy at UPD_MIN or newer: nothing is fetched, ever. Install runs only when this file changes,
// so a UPD_MIN above what the site serves fetches once per install, never in a loop.
const UPD_MIN = 547;
self.addEventListener('install', (e) => e.waitUntil(updMin().catch(() => {})));
async function updMin() {
  const c = await cacheOpen(),
    get = (u) =>
      fetch(u + (u.includes('?') ? '&' : '?') + 'upd=' + Date.now(), {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'x-ink-update': '1' },
      }).then((r) => {
        if (r.status === 404) return null; // not on this site (a test or local copy without the Hub's files): skipped, as Update does
        if (r.status !== 200) throw new Error(u + ' ' + r.status);
        return r;
      });
  for (const k of await c.keys()) {
    const u = new URL(k.url);
    if (u.search || u.origin !== location.origin || !(u.pathname.endsWith('/') || u.pathname.endsWith('.html')))
      continue;
    const old = await c.match(k).then((r) => r.text());
    const m = /app\.js\?v=(\d+)/.exec(old);
    if (!m || +m[1] >= UPD_MIN) continue; // at UPD_MIN or newer: nothing
    const page = await get(u.href);
    if (!page) continue;
    const html = await page.text(),
      dir = new URL('.', u.href).href,
      refs = new Set(),
      got = new Map();
    const grab = (t, from) => {
      for (const x of t.matchAll(/["'(=]\s*([\w./-]+\.(?:m?js|css|tar|svg)\?v=[\w.-]+)/g)) {
        const f = new URL(x[1], x[1].startsWith('.') ? from : dir);
        if (f.origin === location.origin) refs.add(f.href);
      }
    };
    grab(html, dir);
    for (const f of refs) {
      const hit = await c.match(f).catch(() => null);
      const r = hit || (await get(f)); // all or nothing: offline or a server error keeps the old copy
      if (!r) continue;
      if (/\.m?js\?/.test(f)) grab(await r.clone().text(), f);
      if (!hit) got.set(f, r);
    }
    for (const [f, r] of got) await c.put(f, r);
    await c.put(u.href, new Response(html, { headers: { 'content-type': 'text/html' } })); // last: the page changes when all arrived
    const now = new Map([...got.keys()].map((f) => [new URL(f).pathname, f])); // older versions of what arrived: no use now
    for (const o of await c.keys()) {
      const x = new URL(o.url);
      if (x.searchParams.has('v') && now.has(x.pathname) && now.get(x.pathname) !== o.url) await c.delete(o);
    }
  }
}
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return;
  if (u.pathname.endsWith('/__wasi') && e.request.method === 'POST') {
    e.respondWith(wasiCall(e.request, u));
    return;
  }
  if (
    e.request.method !== 'GET' ||
    u.pathname.endsWith('/sw.js') ||
    e.request.headers.get('x-ink-update') ||
    u.searchParams.has('upd')
  )
    return; // Settings > UPDATE (app.js) sends this header and ?upd=: straight to the network
  const d = e.request.destination,
    sc = d === 'worker' || d === 'script' ? (r) => scriptCoep(r) : (r) => r;
  if (u.searchParams.has('v') || u.searchParams.has('sha')) e.respondWith(fixed(e.request, u).then(sc));
  else if (
    e.request.mode === 'navigate' ||
    /\.(m?js|css|html|txt|svg)$|\/VERSION$/.test(u.pathname) ||
    u.pathname.endsWith('/')
  )
    e.respondWith(fresh(e.request, u).then(sc));
});

// the page names its versioned files (scripts, kernel, image) after a start (the first visit was not controlled yet): keep the missing ones
self.addEventListener('message', (e) => {
  if (e.data && e.data.take) {
    self.skipWaiting(); // app.js: a page that is not isolated
    return;
  }
  if (e.data && e.data.erased) {
    blobs.clear();
    return;
  } // Settings > Erase deleted the cache
  const list = e.data && Array.isArray(e.data.keep) ? e.data.keep : [];
  e.waitUntil(
    (async () => {
      const c = await cacheOpen().catch(() => null);
      if (!c) return;
      if (Array.isArray(e.data.shaKeep)) {
        // big catalog modules: drop the ones no installed program uses (apk del)
        const want = new Set(e.data.shaKeep);
        for (const k of await c.keys()) {
          const sh = new URL(k.url).searchParams.get('sha');
          if (sh && !want.has(sh)) {
            blobs.delete(k.url);
            await c.delete(k);
          }
        }
      }
      const have = new Set((await c.keys()).map((k) => k.url));
      for (const href of list) {
        let u;
        try {
          u = new URL(href, location.href);
        } catch (x) {
          continue;
        }
        if (u.origin !== location.origin || !(u.searchParams.has('v') || u.searchParams.has('sha'))) continue;
        if (!have.has(u.href)) await keep(c, u).catch(() => {});
      }
    })(),
  );
});

async function wasiCall(req, u) {
  const body = await req.arrayBuffer();
  const id = next++;
  const got = new Promise((r) => wait.set(id, r));
  chan(u.searchParams.get('s') || '').postMessage({ id, body });
  // the engine answers within ~15 s (a "pending" reply when the call still waits: the module asks again)
  let timer;
  const t = new Promise((r) => {
    timer = setTimeout(() => r(null), 30000);
  });
  const res = await Promise.race([got, t]);
  clearTimeout(timer);
  wait.delete(id); // REPLY-MEM: a timer left running kept the answer (up to 2 MB) in memory for 30 s
  if (!res) return new Response('no answer from the engine', { status: 504, headers: { 'x-ink-late': '1' } });
  return new Response(res, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
}

// item OFFLINE1
const CACHE = 'inkshell-files-1';
const busy = new Set(),
  blobs = new Map(); // files being written; cached files already read (ranges)
const cacheOpen = () => caches.open(CACHE);

// a file that never changes under this URL: cache first; a range is cut from the cached whole file
async function fixed(req, u) {
  const c = await cacheOpen().catch(() => null);
  const hit = c && (await c.match(u.href).catch(() => null));
  const range = req.headers.get('range');
  if (hit) return range ? slice(hit, range, u.href) : hit;
  blobs.delete(u.href); // not cached (Erase deleted the cache): a blob read before belongs to the deleted copy
  if (range) {
    // first time: answer the range from the network and keep the whole file for next time
    if (c) keep(c, u).catch(() => {});
    return fetch(req);
  }
  // MODULES-ONCE: a catalog module is big; without no-store the browser's HTTP cache writes it to the disk a second time.
  // No cache here (a private window): the HTTP cache may still keep it.
  const r = await fetch(req, c && u.searchParams.has('sha') ? { cache: 'no-store' } : {});
  if (c && r.ok && r.status === 200) {
    const copy = r.clone();
    once(c, u, () => copy)
      .then((used) => used || copy.body.cancel()) // do not hold its bytes
      .catch(() => {});
  }
  return r;
}

// One writer at a time for each file, and the first copy stays: a second one is a download and a write for nothing, and WebKit
// can then hold the file twice (10 MB for the image). `get` gives the answer to keep; it is not called when there is a copy.
async function once(c, u, get) {
  if (busy.has(u.href)) return false;
  busy.add(u.href);
  try {
    if (await c.match(u.href)) return false;
    const r = await get();
    if (r.ok && r.status === 200) await store(c, u, r);
    return true;
  } finally {
    busy.delete(u.href);
  }
}
const keep = (c, u) => once(c, u, () => fetch(u.href));

async function store(c, u, r) {
  await c.put(u.href, r);
  blobs.delete(u.href); // read the new copy, never one from a deleted cache (WebKit: its bytes are gone)
  for (const k of await c.keys()) {
    // older versions of the same file
    const o = new URL(k.url);
    if (o.pathname === u.pathname && o.href !== u.href && (o.searchParams.has('v') || o.searchParams.has('sha'))) {
      blobs.delete(o.href);
      await c.delete(k);
    }
  }
}

async function slice(r, range, href) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  let b = blobs.get(href);
  if (!b) {
    b = await r.blob();
    blobs.set(href, b);
  }
  const size = b.size;
  const h = new Headers(r.headers);
  h.delete('content-encoding'); // the cached body is already decoded (BOOT-SAFE)
  if (!m || (!m[1] && !m[2])) {
    h.set('content-length', String(size));
    return new Response(b, { status: 200, headers: h });
  }
  const a = m[1] ? +m[1] : Math.max(0, size - +m[2]);
  const z = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  if (a >= size || a > z) return new Response(null, { status: 416, headers: { 'content-range': 'bytes */' + size } });
  h.set('content-range', `bytes ${a}-${z}/${size}`);
  h.set('content-length', String(z - a + 1));
  h.set('accept-ranges', 'bytes');
  return new Response(b.slice(a, z + 1), { status: 206, headers: h });
}

// item BOOT-INSTALLED (owner 10/12): the page counts as an installed app. A small file that may change (the page itself,
// unversioned chunks) comes from the cache at once on every network, never refreshed in the background and never announced.
// The only way to a newer copy is Settings > UPDATE (app.js), which fetches with cache 'no-store' (not handled here) and
// writes the cache. No cached copy (first visit, Erase): the network, and the copy is kept.
// Kept under its path only (index.html?mem=512 and index.html share one copy).
async function fresh(req, u) {
  const key = u.origin + u.pathname;
  const coi = req.mode === 'navigate' && u.searchParams.get('coi') !== '0'; // COI-DEFAULT: every page answer isolated (?coi=0 = off)
  const hit = await cacheOpen()
    .then((c) => c.match(key))
    .catch(() => null);
  if (hit) return coi ? withCoi(hit) : hit;
  const r = await fetch(req);
  if (r.ok && r.status === 200 && !req.headers.get('range')) {
    const copy = r.clone();
    cacheOpen()
      .then((c) => c.put(key, copy))
      .catch(() => {});
  }
  return coi ? withCoi(r) : r;
}
// COI-TEST: a script or Worker served here carries the isolation headers the site sends anyway (Cloudflare copy, _headers /*),
// so a cross-origin isolated page can start its program Workers even from an older cached copy without them
function scriptCoep(r) {
  if (!r || r.type === 'opaque' || r.headers.get('cross-origin-embedder-policy')) return r;
  const h = new Headers(r.headers);
  h.set('cross-origin-embedder-policy', 'require-corp');
  if (!h.get('cross-origin-resource-policy')) h.set('cross-origin-resource-policy', 'same-origin');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}
// COI-DEFAULT (owner iPhone v302 with ?coi=1: SharedArrayBuffer path, start 4.5 -> 0.2 ms, run 10.1 -> 4.4 ms): the
// page answered with the cross-origin isolation headers set here, in case WebKit drops
// them for a page served by the service worker (owner iPhone v301: the WASM bridge used the service-worker path, not SharedArrayBuffer)
function withCoi(r) {
  const h = new Headers(r.headers);
  h.set('cross-origin-opener-policy', 'same-origin');
  h.set('cross-origin-embedder-policy', 'require-corp');
  h.set('cross-origin-resource-policy', 'same-origin');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}
