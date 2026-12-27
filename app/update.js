// What: Settings > Update: finds and installs a newer version of the page.
// Never: download an update before the person asks.
/* Settings > Update: which version is installed, whether there is a newer one, and installing it. The page runs from its copy
   in this browser (sw.js), so this is the only way to a newer one. The version is the number in `app.js?v=`.
   Uses `$` (terminal.js). */
'use strict';

// item BOOT-INSTALLED (owner 10/12): the page runs from its installed copy (sw.js, cache first on every network). Settings > UPDATE is
// the one way to a newer copy: fresh index.html and the versioned files it names (cache 'no-store'), put into the service
// worker's cache only when all of them arrived (offline: the old copy stays), then a reload.
const SWCACHE = 'inkshell-files-1';
const verOf = (t) => {
  const m = /app\.js\?v=(\d+)/.exec(t || '');
  return m ? +m[1] : 0;
};
// Asked when it is needed, not when this file runs: index.html loads app.js after this file, so its tag is not there yet
// (item UPD-ZERO: this was always 0, so Settings said "build 0" and the red dot never went away). 0 = not known yet.
const updInstalled = () => verOf((document.querySelector('script[src^="app.js?v="]') || { outerHTML: '' }).outerHTML);
const updFrom =
  navigator.serviceWorker && navigator.serviceWorker.controller
    ? "this browser's installed copy"
    : 'the network (first visit or no service worker)'; // UPD-DOT: shows whether a reload kept the installed copy
const relOf = (t) => {
  const m = /name="inkshell-release" content="([^"]+)"/.exec(t || '');
  return m ? m[1] : '';
}; // item BETA-1
const relName = (r, v) => (r ? r + ' (build ' + v + ')' : String(v || '?'));
const showInstalled = () => {
  const rel = relName(relOf(document.documentElement.outerHTML.slice(0, 4000)), updInstalled());
  $('upd-ver').textContent = 'Installed version: ' + rel + ' (this page came from ' + updFrom + ')';
  $('about-ver').textContent = 'Version ' + rel + '. Changes: CHANGELOG.md in the source code.';
};
document.addEventListener('DOMContentLoaded', showInstalled); // the whole page is read
const updFetch = (u) =>
  fetch(u + (u.includes('?') ? '&' : '?') + 'upd=' + Date.now(), {
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { 'x-ink-update': '1' },
  }).then((r) => {
    if (!r.ok || r.status !== 200) throw new Error(u + ' ' + r.status);
    return r;
  });
async function updCheck() {
  // only when the user taps "Check" (a reload never downloads anything): the new version number and the approximate size
  const note = $('upd-note');
  note.textContent = 'Checking...';
  try {
    const t = await (await updFetch(location.pathname)).text();
    const v = verOf(t),
      dir = new URL('.', location.href).href,
      c = self.caches ? await caches.open(SWCACHE) : null;
    let bytes = 0,
      n = 0;
    for (const m of t.matchAll(/["'(=]\s*((?:\.\/)?[\w./-]+\.(?:m?js|css|tar|svg))\?v=(\d+)/g)) {
      const u = new URL(m[1].replace(/^\.\//, '') + '?v=' + m[2], dir).href;
      if (c && (await c.match(u).catch(() => null))) continue;
      const h = await fetch(u, { method: 'HEAD', cache: 'no-store', headers: { 'x-ink-update': '1' } }).catch(
        () => null,
      );
      if (h && h.ok) {
        n++;
        bytes += +h.headers.get('content-length') || 0;
      }
    }
    const size = bytes
      ? ' (about ' +
        (bytes < 1048576 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB') +
        ' to download)'
      : '';
    if (v && v !== updInstalled())
      note.textContent = 'New version available: ' + relName(relOf(t), v) + size + '. Tap Update now to install it.';
    else note.textContent = 'You have the latest version' + (n ? ' (some files changed' + size + ')' : '') + '.';
  } catch (e) {
    note.textContent = 'Cannot check now (offline?). Your installed version keeps working.';
  }
}
$('upd-chk').onclick = updCheck;
// item BOOT-INSTALLED (owner 10/12): UPDATE first in Settings, and a red dot on the Settings button when a newer version exists
// (one small index.html request per visit, a few seconds after boot, only online; the files themselves only on "Update now")
let updLast = 0;
const updDot = async () => {
  // item UPD-DOT: after boot, and again when the tab comes back to the screen (phones keep tabs open for days)
  if (navigator.onLine === false || Date.now() - updLast < 600000) return;
  updLast = Date.now();
  try {
    const t = await (await updFetch(location.pathname)).text(),
      v = verOf(t),
      vn = relName(relOf(t), v),
      now = updInstalled();
    if (now && v > now) {
      window.__inkUpd = v;
      for (const el of [$('settings'), document.querySelector('#ukbar [data-k=menu]')])
        if (el) el.classList.add('has-upd');
      $('settings').title = 'New version ' + vn;
      $('upd-note').textContent =
        'New version available: ' + vn + '. Tap Update now to install it (Check shows its size).';
    }
  } catch (e) {}
};
setTimeout(updDot, 8000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') updDot();
});
// Settings > Update now, and the `inkupdate` command (item INK-UPDATE-OSC): fresh index.html and the versioned files it names, kept
// only when all arrived. same = false: a page that has the newest version already is left as it is (no reload). say(text): progress.
async function updRun(say, same = true) {
  if (!self.caches) throw new Error('no cache in this browser');
  const html = await updFetch(location.pathname).then((r) => r.text());
  const v = verOf(html);
  // every served file's change goes up to app.js?v= (tools/check-versions.mjs): the same number = nothing new to fetch
  if (!same && v && v === updInstalled()) return { v, n: 0, same: true };
  const dir = new URL('.', location.href).href,
    got = new Map(),
    c = await caches.open(SWCACHE);
  // Every file with a version, from the page down: a script names the next ones (page > app.js > unkernel.js > the engine), and a
  // Set also hands out what is added while it is read. "./x" in a script is next to that script, any other name is next to the page.
  const refs = new Set();
  const grab = (t, from) => {
    for (const m of t.matchAll(/["'(=]\s*([\w./-]+\.(?:m?js|css|tar|svg)\?v=[\w.-]+)/g)) {
      const u = new URL(m[1], m[1].startsWith('.') ? from : dir);
      if (u.origin === location.origin) refs.add(u.href); // same origin only
    }
  };
  grab(html, dir);
  say('Updating to ' + relName(relOf(html), v) + '...');
  for (const u of refs) {
    // versioned files are immutable under their URL: fetch only those not kept yet. index.html arrived, so we are online: a file
    // that does not arrive here is fetched at its first use instead
    const hit = await c.match(u).catch(() => null);
    const resp = hit || (await updFetch(u).catch(() => null));
    if (!resp) continue;
    if (/\.m?js\?/.test(u)) grab(await resp.clone().text(), u);
    if (!hit) got.set(u, resp);
  }
  // SEC-INVENTORY2: a script or style kept without a version (sw.js fresh(): cache-first until an update) is fetched anew here,
  // or it would stay old for good: vendor/wland's own imports (client.mjs?v= imports ./engine.mjs), hub/catppuccin.css
  for (const k of await c.keys()) {
    const old = new URL(k.url);
    if (old.origin !== location.origin || old.search || !/\.(m?js|css)$/.test(old.pathname)) continue;
    const resp = await updFetch(old.href).catch(() => null); // offline or gone: the kept copy stays
    if (resp) got.set(old.href, resp);
  }
  for (const [u, resp] of got) await c.put(u, resp);
  await c.put(
    new URL(location.pathname, location.origin).href,
    new Response(html, { headers: { 'content-type': 'text/html' } }),
  ); // last: the page only changes when everything arrived
  // the older versions of what arrived are of no use now (sw.js does the same for a file that it stores itself)
  const now = new Map([...got.keys()].map((u) => [new URL(u).pathname, u]));
  for (const k of await c.keys()) {
    const old = new URL(k.url);
    if (old.searchParams.has('v') && now.has(old.pathname) && now.get(old.pathname) !== k.url) await c.delete(k);
  }
  try {
    sessionStorage.setItem('upd-last', 'ok ' + got.size + ' files');
  } catch (e) {}
  return { v, n: got.size, same: false };
}
const updFail = (e) => {
  try {
    sessionStorage.setItem('upd-last', 'fail ' + ((e && e.message) || e));
  } catch (x) {}
  return (
    'Could not update (' + ((e && e.message) || e) + '). Your installed version is kept; try again with a connection.'
  );
};
$('upd-btn').onclick = async () => {
  const note = $('upd-note'),
    btn = $('upd-btn');
  btn.disabled = true;
  note.textContent = 'Updating...';
  try {
    await updRun((t) => (note.textContent = t));
    note.textContent = 'Updated. Reloading...';
    setTimeout(() => location.reload(), 300);
  } catch (e) {
    note.textContent = updFail(e);
    btn.disabled = false;
  }
};
// item INK-UPDATE-OSC (owner 26/12: updates with nobody at the device): `inkupdate` in the shell is the person's ask. Any text shown in
// the terminal can carry an escape sequence, so a secret stands in for the tap: at every start the page makes a 128-bit code, kept in
// /run/inksoc-updkey (root only, tmpfs) through unkernel.js; `inkupdate` reads it and sends it back (OSC 1337 InkUpdate=CODE). A wrong
// or missing code gets silence; each use makes a new one. It updates only to a different app.js?v=, at most once per 10 min.
let updKey = '';
function updKeyNew() {
  updKey = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  if (w) w.postMessage({ type: 'updkey', key: updKey });
}
const updSame = (a, b) => {
  // constant time: the time of a wrong code says nothing about how much of it was right
  if (typeof a !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};
function inkUpdate(v) {
  if (!updKey || !updSame(v, updKey)) return;
  // D547 INKUPDATE-SSH: the answer also goes to /run/inksoc-updres, tagged with the start of this (now used) code, so an inkupdate run
  // from an SSH or other non-console shell prints it there too
  const tag = updKey.slice(0, 8);
  updKeyNew();
  const say = (t) => {
    term.write('\r\n\x1b[2m[' + t + ']\x1b[0m\r\n');
    if (w) w.postMessage({ type: 'updres', tag, text: t });
  };
  let at = 0;
  try {
    at = +sessionStorage.getItem('upd-at') || 0;
  } catch (e) {}
  if (Date.now() - at < 600000) {
    say('inkupdate: the page updated less than 10 min ago; try again later');
    return;
  }
  updRun(() => {}, false).then(
    (r) => {
      if (r.same) return say('inkupdate: already latest (build ' + r.v + ')');
      try {
        sessionStorage.setItem('upd-at', String(Date.now()));
      } catch (e) {}
      say('inkupdate: updating to build ' + r.v + ' (' + r.n + ' new files), reloading');
      setTimeout(() => location.reload(), 1500);
    },
    (e) => say('inkupdate: ' + updFail(e)),
  );
}
