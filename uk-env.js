/* What the start of Linux (unkernel.js) and its parts (uk-*.js) all need: which browser this is, the switches of the page's
   address, which kernel and Alpine image to load, and mirrorFetch, which keeps the page's files where no service worker does. */

// CLEANUP-UA: one browser test for the whole file (it was written 4 ways; the vk clip one missed Chrome/Firefox on iOS,
// which are WebKit too). IOS_DEV: iPhone/iPad, also the iPad that sends a Mac user agent; WEBKIT_UA: any WebKit engine.
export const IOS_DEV =
  /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const WEBKIT_UA =
  IOS_DEV || (/AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg|Firefox|OPR/.test(navigator.userAgent));
export const UK_VERSION = '0.3.0-261211-8c60aa6'; // = vendor/unkernel/VERSION; item BF1: which engine last used the saved disk (localStorage uk-disk-engine)
// SNAP-SHA (iPad in the Hub: "disk wda was changed by another program after the snapshot"): the saved session knew the image by
// its HTTP validator (etag), which the Hub's server gives differently between loads. Known by its SHA-256 (sha256sum of the file;
// change it with the image) the session continues from any copy.
export const DISTRO_SHA = '562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc';
// plain erofs bytes; the .gz name keeps GitHub Pages from gzipping Range answers (BOOT-SAFE). ?v=: kept by sw.js
// (OFFLINE1); bump when the image changes
export const DISTRO = new URL('vendor/unkernel/alpine.erofs.gz?v=3', location.href).href;
// item S2: the npm bundle with its kernel rebuilt with CONFIG_SWAP=y (vendor/unkernel/KERNEL); ?v= so browsers drop the old one
// item JIT-BUILD/JIT2 (owner 21/12): ?jit2=1 boots vendor/unkernel-jit2/unkernel.wasm (built from upstream source + newer JIT,
// tools/jit2/), ?jit2=0 the other one; without either, Settings > Danger zone > Engine, and without a choice there DEFAULT_ENGINE.
// A saved session continues with the kernel that saved it (uk-session.js)
const DEFAULT_ENGINE = 'jit2'; // since app 529; changing it is the owner's decision
const KERNELS = { jit1: 'vendor/unkernel/unkernel.wasm?v=4', jit2: 'vendor/unkernel-jit2/unkernel.wasm?v=3' };
export const engineAsked = (settings) => {
  const flag = new URLSearchParams(location.search).get('jit2');
  if (flag === '1') return 'jit2';
  if (flag === '0') return 'jit1';
  return Object.hasOwn(KERNELS, settings.engine) ? settings.engine : DEFAULT_ENGINE;
};
export const kernelUrl = (engine) => new URL(KERNELS[engine], location.href);
// JIT2 A/B: ?jit2=1&kwemu=ldarc=0,spin=0 (or . between words) adds kwemu.ldarc=0 kwemu.spin=0 to the kernel command line (kwemu reads them:
// tools/jit2/patches 0003/0004 switches); only on JIT2, only name=number words
export const jit2Args = (engine) =>
  engine === 'jit2'
    ? (new URLSearchParams(location.search).get('kwemu') || '')
        .split(/[,.]/)
        .filter((w) => /^[a-z0-9_]+=[0-9]+$/.test(w))
        .map((w) => ' kwemu.' + w)
        .join('')
    : '';
// ICD-VKWIN: how much a guest Vulkan program may have on its way to the page before its write waits, in MiB. This is the default with
// ?vk=1 (0 = the engine's own 256 KiB); ?vkwin=N (1-16) asks for another, ?vkwin=0 for 256 KiB.
const VKWIN_DEFAULT = 0;
// Linux takes the smaller of the two ends, so both are raised: here (createKernel's vsock
// bufferSize, one number for every vsock connection; the other programs' own end stays at 256 KiB, so nothing changes for them)
// and in the guest's Vulkan driver (kw.vkwin on the kernel command line, vendor/kwvk-icd/vk-win.patch)
const vkwinOf = (n) => (n >= 1 ? Math.min(16, Math.floor(n)) : 0);
export const VKWIN_ASKED = vkwinOf(+new URLSearchParams(location.search).get('vkwin')); // a page for measuring: bench/gfxtest is put in the guest
// query: the address with the remembered ?vk=1 (rememberGraphics)
export const vulkanWindow = (query) => (query.has('vkwin') ? VKWIN_ASKED : query.get('vk') === '1' ? VKWIN_DEFAULT : 0);
// a page for bench/gfxtest without the saved disk (docs/DEVICE-CHECK.md)
export const GFXTEST = VKWIN_ASKED > 0 || /[?&]jittail=/.test(location.search);
export const TESTPAGE = /[?&]data=0(&|$)/.test(location.search) && GFXTEST;
// item ROOT (owner 6/12: "A", the terminal opens as root, no password): the kernel's own command line (custom section
// "unkernel.cmdline" of unkernel.wasm, read with tools in the ROOT PR; check it again when the kernel changes) plus
// kw.user=, which `kwbox tty login` reads for the console's user. ?user=NAME keeps another one (e.g. ?user=user).
export const BOOT_CMDLINE = 'console=hvc0 rdinit=/init';
/* item TZ (owner 10/12: the guest showed UTC): the browser's time zone for the guest. kw.tzname = IANA name (used when the
   guest has /usr/share/zoneinfo/<name>, apk add tzdata), kw.tz = POSIX TZ for the current offset (musl needs no tzdata). */
export function tzArgs() {
  try {
    const m = -new Date().getTimezoneOffset(),
      a = Math.abs(m),
      hh = String(Math.floor(a / 60)).padStart(2, '0'),
      mm = a % 60;
    const name = (Intl.DateTimeFormat().resolvedOptions().timeZone || '').replace(/[^A-Za-z0-9_+\/-]/g, '');
    const label = (m < 0 ? '-' : '+') + hh + (mm ? String(mm).padStart(2, '0') : '');
    const posix =
      '<' + label + '>' + (m > 0 ? '-' : '') + Math.floor(a / 60) + (mm ? ':' + String(mm).padStart(2, '0') : '');
    return ' kw.tz=' + posix + (name ? ' kw.tzname=' + name : '');
  } catch {
    return '';
  }
}
export const CONSOLE_USER =
  (new URLSearchParams(location.search).get('user') || 'root').replace(/[^a-z0-9_-]/g, '') || 'root';
// DOOR-CACHE (owner 18/12: XeOS downloaded everything again at every reload): with no service worker controlling the page,
// the page itself keeps its versioned files (?v=, ?sha=: the bytes never change) in the Cache Storage the service worker
// uses, and reads them from there first, as sw.js does. Written once per version; older versions of the file are dropped.
export async function mirrorFetch(href) {
  href = String(href);
  if ((navigator.serviceWorker && navigator.serviceWorker.controller) || typeof caches === 'undefined')
    return fetch(href);
  let c = null;
  try {
    c = await caches.open('inkshell-files-1');
    const hit = await c.match(href);
    if (hit) return hit;
  } catch (e) {
    c = null;
  }
  const r = await fetch(href);
  if (c && r.ok && r.status === 200) {
    try {
      await c.put(href, r.clone());
      const u = new URL(href);
      for (const k of await c.keys()) {
        const o = new URL(k.url);
        if (o.pathname === u.pathname && o.href !== u.href && (o.searchParams.has('v') || o.searchParams.has('sha')))
          await c.delete(k);
      }
    } catch (e) {}
  }
  return r;
}
export const MiB = 1048576;
// item MEM-RELOAD: the engine yields to the event loop through setImmediate where there is one, else through a MessageChannel of its
// own. This is the same MessageChannel turn, but the page can run the waiting ones at once when it is left (returned function).
export function pageYields() {
  const ch = new MessageChannel(),
    waiting = [];
  ch.port1.onmessage = () => {
    const f = waiting.shift();
    if (f) f();
  };
  self.setImmediate = (f) => {
    waiting.push(f);
    ch.port2.postMessage(0);
  };
  return () => {
    for (const f of waiting.splice(0)) f();
  };
}

export function noSupport(why) {
  // the x86 engine left the page (X86-OUT): no other engine to offer
  const d = document.createElement('div');
  d.id = 'uk-nosupport';
  d.style.cssText =
    'position:fixed;left:12px;right:12px;bottom:72px;z-index:50;padding:12px ' +
    '14px;border-radius:10px;background:#2a1d00;color:#ffd27a;font:14px/1.4 system-ui,sans-serif';
  d.textContent =
    'This browser cannot run the unkernel engine (' +
    why +
    '). It needs WebAssembly JSPI: Chrome or Edge 137+, Firefox 153+, Safari 27 or iPadOS 27. ';
  document.body.appendChild(d);
}
// a system PATH for commands of the page, so no program of the user answers instead
export const PATH = 'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin; ';
