/* Service worker. Two jobs:
   1. WebAssembly programs: the module runs in its own Worker (wasi-worker.js) and makes each WASI call a synchronous
      request to "__wasi?s=SESSION". This worker passes it to the engine's worker over BroadcastChannel
      "inkshell-wasi-SESSION" and answers with its reply.
   2. Item OFFLINE1: the page works without the network and starts faster. Same-site files with a version in the URL
      (?v=N: the kernel, the Alpine image, overlay.tar, the scripts) or a content hash (?sha=: catalog modules behind
      apk stubs, e.g. python3 31 MB) never change: served from this browser's cache, fetched once. Other small same-site
      files (index.html, chunks without a version) come from the cache at once and are refreshed in the background
      (item BOOT-4G: the page is told when the new copy differs); the first visit goes to the network.
      A byte range of a cached file (the SDK reads the Alpine image in ranges) is cut from the cached copy.
   Old versions of a file are dropped when a new one is stored. ?nocache=1 on the page URL is not needed: a new
   version always has a new ?v=. */
'use strict';
const chans = new Map(), wait = new Map();
let next = 1;
function chan(sid) {
  let c = chans.get(sid);
  if (!c) {
    c = new BroadcastChannel('inkshell-wasi-' + sid);
    c.onmessage = (e) => { const r = wait.get(e.data.id); if (r) { wait.delete(e.data.id); r(e.data.body); } };
    chans.set(sid, c);
  }
  return c;
}
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return;
  if (u.pathname.endsWith('/__wasi') && e.request.method === 'POST') { e.respondWith(wasiCall(e.request, u)); return; }
  if (e.request.method !== 'GET' || u.pathname.endsWith('/sw.js')) return;
  if (u.searchParams.has('v') || u.searchParams.has('sha')) e.respondWith(fixed(e.request, u));
  else if (e.request.mode === 'navigate' || /\.(m?js|css|html|txt|svg)$/.test(u.pathname) || u.pathname.endsWith('/')) { let fin; e.waitUntil(new Promise((r) => { fin = r; })); e.respondWith(fresh(e.request, u, fin)); } // waitUntil must run in the event task, so the refresh is tied to this promise
});

// the page names its big versioned files after a start (the first visit was not controlled yet): keep the missing ones
self.addEventListener('message', (e) => {
  if (e.data && e.data.erased) { blobs.clear(); return; } // Settings > Erase deleted the cache
  const list = e.data && Array.isArray(e.data.keep) ? e.data.keep : [];
  e.waitUntil((async () => {
    const c = await cacheOpen().catch(() => null);
    if (!c) return;
    if (Array.isArray(e.data.shaKeep)) { // big catalog modules: drop the ones no installed program uses (apk del)
      const want = new Set(e.data.shaKeep);
      for (const k of await c.keys()) { const sh = new URL(k.url).searchParams.get('sha'); if (sh && !want.has(sh)) { blobs.delete(k.url); await c.delete(k); } }
    }
    for (const href of list) {
      let u; try { u = new URL(href, location.href); } catch (x) { continue; }
      if (u.origin !== location.origin || !(u.searchParams.has('v') || u.searchParams.has('sha'))) continue;
      if (!await c.match(u.href).catch(() => null)) await keep(c, u).catch(() => {});
    }
  })());
});

async function wasiCall(req, u) {
  const body = await req.arrayBuffer();
  const id = next++;
  const got = new Promise((r) => wait.set(id, r));
  chan(u.searchParams.get('s') || '').postMessage({ id, body });
  // the engine answers within ~15 s (a "pending" reply when the call still waits: the module asks again)
  const t = new Promise((r) => setTimeout(() => r(null), 30000));
  const res = await Promise.race([got, t]);
  wait.delete(id);
  if (!res) return new Response('no answer from the engine', { status: 504 });
  return new Response(res, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
}

// item OFFLINE1
const CACHE = 'inkshell-files-1';
const busy = new Set(), blobs = new Map(); // whole-file fetches running; cached files already read (ranges)
const cacheOpen = () => caches.open(CACHE);

// a file that never changes under this URL: cache first; a range is cut from the cached whole file
async function fixed(req, u) {
  const c = await cacheOpen().catch(() => null);
  const hit = c && await c.match(u.href).catch(() => null);
  const range = req.headers.get('range');
  if (hit) return range ? slice(hit, range, u.href) : hit;
  blobs.delete(u.href); // not cached (Erase deleted the cache): a blob read before belongs to the deleted copy
  if (range) { // first time: answer the range from the network and keep the whole file for next time
    if (c) keep(c, u).catch(() => {});
    return fetch(req);
  }
  const r = await fetch(req);
  if (c && r.ok && r.status === 200) { const copy = r.clone(); store(c, u, copy).catch(() => {}); }
  return r;
}

async function keep(c, u) {
  if (busy.has(u.href)) return;
  busy.add(u.href);
  try { const r = await fetch(u.href); if (r.ok && r.status === 200) await store(c, u, r); } finally { busy.delete(u.href); }
}

async function store(c, u, r) {
  await c.put(u.href, r);
  blobs.delete(u.href); // read the new copy, never one from a deleted cache (WebKit: its bytes are gone)
  for (const k of await c.keys()) { // older versions of the same file
    const o = new URL(k.url);
    if (o.pathname === u.pathname && o.href !== u.href && (o.searchParams.has('v') || o.searchParams.has('sha'))) { blobs.delete(o.href); await c.delete(k); }
  }
}

async function slice(r, range, href) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  let b = blobs.get(href);
  if (!b) { b = await r.blob(); blobs.set(href, b); }
  const size = b.size;
  const h = new Headers(r.headers); h.delete('content-encoding'); // the cached body is already decoded (BOOT-SAFE)
  if (!m || (!m[1] && !m[2])) { h.set('content-length', String(size)); return new Response(b, { status: 200, headers: h }); }
  const a = m[1] ? +m[1] : Math.max(0, size - +m[2]);
  const z = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  if (a >= size || a > z) return new Response(null, { status: 416, headers: { 'content-range': 'bytes */' + size } });
  h.set('content-range', `bytes ${a}-${z}/${size}`); h.set('content-length', String(z - a + 1)); h.set('accept-ranges', 'bytes');
  return new Response(b.slice(a, z + 1), { status: 206, headers: h });
}

// item BOOT-4G: a small file that may change (the page itself, unversioned chunks): stale-while-revalidate. The cached copy is
// served at once (no round trip: on 4G that was most of the start); a background fetch refreshes it, and when the new copy
// differs the page is told once ("a new version is ready"). No cached copy (first visit, Erase): the network, as before.
// Kept under its path only (index.html?mem=512 and index.html share one copy).
const told = new Set();
async function fresh(req, u, fin) {
  const key = u.origin + u.pathname;
  const hit = await cacheOpen().then((c) => c.match(key)).catch(() => null);
  const go = async () => {
    const r = await (hit ? fetch(u.origin + u.pathname + u.search, { cache: 'no-store' }) : fetch(req)); // background refresh: a plain request (the navigate request is for the page load only)
    if (r.ok && r.status === 200 && !req.headers.get('range')) {
      const copy = r.clone();
      try {
        const c = await cacheOpen();
        if (hit && !told.has(key)) {
          const [a, b] = await Promise.all([hit.clone().arrayBuffer(), r.clone().arrayBuffer()]);
          if (!same(a, b)) { told.add(key); notify(); }
        }
        await c.put(key, copy);
      } catch (x) { console.warn('sw refresh', x && x.message); }
    }
    return r;
  };
  if (!hit) return go().finally(fin);
  go().catch(() => {}).finally(fin);
  return hit;
}
function same(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a), y = new Uint8Array(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}
function notify() { self.clients.matchAll({ type: 'window' }).then((l) => { for (const c of l) c.postMessage({ newVersion: true }); }).catch(() => {}); }
