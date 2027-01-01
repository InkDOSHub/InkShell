/* The WebAssembly programs of the guest: installs the catalog in Linux, answers the programs' calls (inkwasi.js), finds
   their modules on this site, and runs the Store. */
import { mirrorFetch, KERNEL, DISTRO, CONSOLE_USER } from './uk-env.js?v=11';

const OVERLAY = new URL('overlay.tar?v=229', location.href).href;
const MIRROR_TXT = new URL('catalog/mirror.txt?v=11', location.href).href;

/* what answers the programs' calls: loaded while Linux is being set up for them, not before the prompt */
const loadBridge = () => import('./inkwasi.js?v=128');

/* item M11d: catalog/mirror.txt (SHA256 TAB SIZE TAB PATH) -> Map sha256 -> { size, url }; its text goes to the guest */
async function mirrorList() {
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
export async function keepFiles(shaKeep) {
  // JIT1-ARCHIVE: the kernel of the engine before this one leaves the browser (13 MB)
  try {
    await (await caches.open('inkshell-files-1')).delete(new URL('vendor/unkernel/unkernel.wasm', location.href), {
      ignoreSearch: true,
    });
  } catch (e) {}
  try {
    const { WORKER_URL } = await loadBridge();
    // the scripts and styles of this page too: the first visit loads them before the service worker answers for the page
    const loaded = performance.getEntriesByType('resource').map((x) => x.name);
    const own = loaded.filter((x) => x.startsWith(location.origin) && /\.(m?js|css)\?v=/.test(x));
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
                // a program's Worker asks for these by itself, the page never does
                ...[
                  'inkwasi-worker.js?v=52',
                  'wasi-worker.js?v=146',
                  'dl.js?v=4',
                  'inkvideo.js?v=6',
                  'inkvideo-read.js?v=2',
                  'inkvideo-write.js?v=2',
                  'js.js?v=4',
                  'js-modules.js?v=2',
                ].map((f) => new URL(f, location.href).href),
                // and these only when a folder of the device is opened (uk-files.js)
                // (whole names: tools/check-versions.mjs compares their ?v= with the other places)
                ...[
                  'mnt-common.js?v=3',
                  'mnt-folder.js?v=3',
                  'mnt-list.js?v=3',
                  'mnt-overlay.js?v=4',
                  'mnt-store.js?v=4',
                ].map((f) => new URL(f, location.href).href),
                new URL('mnt-fs.js?v=11', location.href).href,
                ...own,
              ],
              ...(shaKeep && !/[?&]lab=/.test(location.search) ? { shaKeep } : {}),
            }),
        )
        .catch(() => {});
  } catch (e) {}
}

/* item M6: the WebAssembly catalog (apk add) and inkvideo. overlay.tar into the guest, inksoc-uk-setup
     (binfmt_misc -> inkwasi), then this page answers the programs' calls (inkwasi.js). */
async function swReady() {
  const sw = navigator.serviceWorker;
  if (!sw) return false;
  if (sw.controller) return true;
  await Promise.race([sw.ready.catch(() => {}), new Promise((r) => setTimeout(r, 8000))]);
  for (let i = 0; i < 40 && !sw.controller; i++) await new Promise((r) => setTimeout(r, 100));
  if (sw.controller) return true;
  // first visit: the worker is active but does not control this page yet; one reload by itself (only once per tab session)
  try {
    if (!sessionStorage.getItem('ukSwReload') && (await sw.getRegistration())?.active) {
      sessionStorage.setItem('ukSwReload', '1');
      location.reload();
      await new Promise(() => {});
    }
  } catch (e) {}
  return false;
}
// DOOR-CACHE (owner 18/12): a page no service worker controls (XeOS) asks the Hub's server, by this cookie, to let the browser
// keep the terminal's files without a version (this page, the engine's web.mjs) for a day, so it opens with no internet.
// A page the service worker controls clears it (its worker keeps the files; updates come at once).
function rememberNoWorker(sw) {
  try {
    document.cookie =
      'inknosw=' +
      (sw ? '; max-age=0' : '1; max-age=31536000') +
      '; path=/; SameSite=Lax' +
      (location.protocol === 'https:' ? '; Secure' : '');
  } catch (e) {}
}

// item BF1: busybox and the system PATH only. A WebAssembly program saved on the disk in /usr/local/bin (a catalog
// tar, ...) must not run here: until inksoc-uk-setup switches binfmt_misc to inkwasi, unkernel's kwwasi takes it
// (vsock port 1021, nobody serves it: "Connection reset by peer", iPad 2/12)
function setupCommand(host) {
  // SNAP-WASI-60S: no network (?net=0, or the device offline): the set-up skips its mawk install (it waited 20-60 s for nothing)
  const NN = host.query.get('net') === '0' || (typeof navigator !== 'undefined' && navigator.onLine === false) ? 1 : 0;
  return (
    'NN=' +
    NN +
    '; ZR=' +
    (host.zram ? 1 : 0) +
    '; SD=' +
    (host.swapDev || '') +
    '; SM=' +
    host.swapMB +
    "; SY='" +
    host.swapWhy.replace(/[^\w .,:()%/-]/g, '') +
    "'; DR=" +
    (host.info.dataOpfs ? host.dataRoomMB : -1) +
    '; SW=' +
    (!host.swap || host.swapDev || host.swapWhy || !host.lock || host.lock.mode !== 'persistent' ? 0 : 1) +
    '; B=/bin/busybox; D=/run/inksoc-overlay; $B rm -rf $D && $B mkdir -p $D && $B tar -xf - -C $D && ' +
    'PATH=/usr/sbin:/usr/bin:/sbin:/bin INKSOC_ZRAM=$ZR INKSOC_SWAPDEV=$SD INKSOC_SWAPMB=$SM ' +
    'INKSOC_SWAPWHY="$SY" INKSOC_DATAROOM=$DR INKSOC_SWAP=$SW INKSOC_NONET=$NN INKSOC_PAGE_HOST=1 $B sh ' +
    '$D/usr/local/sbin/inksoc-uk-setup $D && $B rm -rf $D'
  );
}

async function runSetup(host, tar, tw) {
  const SETUP = setupCommand(host);
  let res = await host.root(SETUP, [], { input: tar });
  if (res.exitCode !== 0 && host.vm) {
    // once more (a slow disk, a busy guest)
    console.log('inksoc-uk-setup failed, trying again: ' + (res.stderr || res.stdout).trim());
    await new Promise((r) => setTimeout(r, 2000));
    if (!host.vm) return;
    res = await host.root(SETUP, [], { input: tar });
  }
  host.info.wasiSteps.setup = Math.round(performance.now() - tw);
  if (res.exitCode !== 0) throw new Error('inksoc-uk-setup: ' + (res.stderr || res.stdout).trim().split('\n').pop());
}

// WORKER-START: `cat /run/inksoc-wasi-up` tells how often a program's Worker did not start. In the guest's memory, written once at the
// start and again only when one fails.
async function tellWorkers(host, sw) {
  const by = await host.isolatedBy;
  const { restarts = 0, gaveUp = 0 } = host.wasi.stats;
  const line =
    `program Workers: ${restarts} started again, ${gaveUp} given up; ` +
    `service worker: ${sw ? 'yes' : 'no'}; isolated by: ${by}`;
  host.root('echo "$0" > /run/inksoc-wasi-up', [line]).catch(() => {});
}
// who sends the isolation headers. The page asks for a file as the site sent it: sw.js adds them only to pages, scripts and Workers
async function isolatedBy() {
  if (!crossOriginIsolated) return 'nothing';
  const { WORKER_URL } = await loadBridge();
  const r = await fetch(WORKER_URL.href, { signal: AbortSignal.timeout(1000) });
  return r.headers.get('cross-origin-embedder-policy') ? 'the site' : 'sw.js';
}

const appNumber = () =>
  (/app\.js\?v=(\d+)/.exec(globalThis.document?.querySelector('script[src^="app.js?v="]')?.getAttribute('src') || '') ||
    [])[1] || '?';

async function sendMirrorList(host) {
  // item M11d: the mirror list (a few hundred bytes) into the guest, so apk installs stubs for these files
  const ml = await mirrorList().catch((e) => {
    host.info.mirror = { err: String((e && e.message) || e) };
    return null;
  });
  const mst = (host.info.mirror = host.info.mirror || {
    files: ml ? ml.map.size : 0,
    fetched: 0,
    bytes: 0,
    ms: 0,
    bad: 0,
    list: false,
  });
  if (ml && host.query.get('ukmirror') !== '0') {
    const w = await host
      .root('mkdir -p /run/inksoc-mirror && cat > /run/inksoc-mirror/list', [], {
        input: new TextEncoder().encode(ml.text),
      })
      .catch(() => null);
    mst.list = !!(w && w.exitCode === 0);
  }
  return { ml, mst };
}

// what inkwasi.js asks this page for: a program's module, and the catalog's current build of it
function programServices(host, ml, mst) {
  const fetchModule = async (sha) => {
    // the module behind a stub: from this site, never through the guest
    const m = ml && ml.map.get(sha);
    if (!m) return null;
    const u = new URL(m.url, location.href);
    u.searchParams.set('sha', sha.slice(0, 16)); // OFFLINE1: same bytes = same URL, kept by sw.js
    const t = performance.now(),
      r = await mirrorFetch(u.href);
    if (!r.ok) throw new Error(m.url + ': HTTP ' + r.status);
    const b = new Uint8Array(await r.arrayBuffer());
    mst.fetched++;
    mst.bytes += b.length;
    mst.ms += Math.round(performance.now() - t);
    return b;
  };
  // item CAT-UPGRADE: an installed stub names a build the mirror lost (catalog update): the guest's catalog says which one is current
  const catalogSha = async (name) => {
    if (!/^[\w.+-]+$/.test(name)) return null;
    const t = performance.now();
    console.log('[inkwasi] catup catalogSha start ' + name);
    const r = await host.root(
      "busybox cat /etc/inksoc/wasm-catalog.local /etc/inksoc/wasm-catalog 2>/dev/null | busybox awk -F '\\t' -v n=" +
        name +
        " '!/^#/ && $1 == n { print $3; exit }'",
      [],
      { timeout: 20000 },
    );
    // item CATUP-LOOP: wasm-catalog.local is missing on most devices; BusyBox awk stopped at it (exit 1, no output): cat both first
    const sh = r ? (r.stdout || '').trim().split('\n')[0] : '';
    console.log(
      '[inkwasi] catup catalogSha done in ' + Math.round(performance.now() - t) + ' ms, exit ' + (r && r.exitCode),
    );
    return /^[0-9a-f]{64}$/.test(sh) ? sh : null;
  };
  // item CAT-NEWER: the whole guest catalog (name -> sha256) read once per page in the background, for catalogNow
  let catMap = null,
    catLoad = null;
  const catalogNow = (name) => {
    if (!catLoad)
      catLoad = host
        .root(
          'busybox cat /etc/inksoc/wasm-catalog.local /etc/inksoc/wasm-catalog 2>/dev/null | busybox awk -F ' +
            "'\\t' '!/^#/ && NF > 2 && !($1 in s) { s[$1] = 1; print $1 \" \" $3 }'",
          [],
          { timeout: 20000 },
        )
        .then(
          (r) => {
            const m = new Map();
            for (const l of String((r && r.stdout) || '').split('\n')) {
              const [n, h] = l.trim().split(' ');
              if (n && /^[0-9a-f]{64}$/.test(h)) m.set(n, h);
            }
            catMap = m;
          },
          () => {
            catLoad = null;
          },
        );
    return catMap ? catMap.get(name) || null : null;
  };
  const refreshStub = async (name, mirrorOnly) => {
    // "apk add NAME" (stub for the new build) or "apk add --no-mirror NAME" (real file, release URL)
    if (!/^[\w.+-]+$/.test(name)) return { ok: false, msg: 'bad name' };
    const env = mirrorOnly ? 'INKSOC_MIRROR_ONLY=1 ' : 'INKSOC_LIMIT_WAIT=5 INKSOC_RETRY_WAIT=1 INKSOC_APK_TRIES=2 ';
    const r = await host
      .root(
        'f=/tmp/.catup.$$; ' +
          env +
          'apk add ' +
          (mirrorOnly ? '' : '--no-mirror ') +
          name +
          ' > $f 2>&1 < /dev/null; rc=$?; tail -n 2 $f; rm -f $f; exit $rc',
        [],
        { timeout: mirrorOnly ? 60000 : 240000 },
      )
      .catch((e) => ({ exitCode: 1, stdout: String((e && e.message) || e) }));
    const out = (r.stdout || '').trim().split('\n').pop();
    return r.exitCode === 0
      ? { ok: true }
      : { ok: false, msg: out.replace(/^ERROR: /, '').slice(0, 120) || 'offline?' };
  };
  return { fetchModule, catalogSha, catalogNow, refreshStub };
}

function refreshLater(host, mst, catalogNow) {
  // CAT-NEWER: read the catalog once, after the boot work; CAT-NEWER2: then move installed programs (real files too)
  catalogNow(''); // whose build is not the catalog's to the mirror's new one, in the background (mirror only: never a big download)
  // STALE-REFRESH: small programs whose new build is not in the mirror are downloaded too; bigger ones are named in
  // /var/lib/inksoc-wasm/.stale, which the next boot's welcome lines show (never mid-command). REFRESH-QUIET (owner's iPhone 12/12:
  // realbench during the first refresh, sqlite 520 -> 1640 ms on 1 CPU): it starts only after 15 s without terminal output or keys
  // (WebAssembly programs run in page Workers, outside the guest's load average, so the guest cannot tell)
  // PREINSTALL (owner 20/12): git, python3, jq, sqlite3, bash, nano, make, file, xz, zip ready out of the box (~100-byte stubs from
  // the mirror, once per name, about 2 s). Not at boot: it competed with the first commands (CI: the console shell's restart timed
  // out, an apk add of the test met it). PREINSTALL-SOONER (owner's iPhone 20/12: nothing after ~30 s, a 15 s quiet gate plus
  // compat output never left a gap): after 4 s without output or keys, then the refresh after 15 s
  const after = (ms, then) => {
    const f = () => {
      if (!host.vm || host.dead) return;
      if (performance.now() - host.ioAt < ms) {
        setTimeout(f, 1000);
        return;
      }
      then();
    };
    f();
  };
  const refresh = () =>
    host
      .root('INKSOC_MIRROR_ONLY=1 /usr/local/bin/apk wasm-refresh > /dev/null 2>&1 < /dev/null', [], {
        timeout: 600000,
      })
      .catch(() => {});
  if (mst.list)
    after(4000, () =>
      host
        .root('/usr/local/sbin/inksoc-preinstall > /dev/null 2>&1 < /dev/null', [], { timeout: 120000 })
        .catch(() => {})
        .then(() => after(15000, refresh)),
    );
  else after(15000, refresh);
}

// item SH-DEFAULT: /bin/sh = dash (a WebAssembly program, so only now that the host above answers; inksh tests it first and
// keeps BusyBox on any failure). XEOS-DASH (owner 18/12): also without the service worker (XeOS), so every browser runs
// the same /bin/sh (owner's iPad, XeOS: realbench 10/10 under dash). Not with ?sh=busybox. The login shell stays BusyBox ash.
// Without the service worker the page must be cross-origin isolated by the server itself (the Hub sends COOP/COEP; XeOS
// keeps them): a plain local server without them made dash hang in its self-test (30 s per try), so BusyBox there.
async function chooseShell(host, sw) {
  if (host.query.get('sh') !== 'busybox' && (sw || self.crossOriginIsolated === true)) {
    const r = await host.root('/usr/local/bin/inksh auto', [], { timeout: 90000 }).catch((e) => ({
      stdout: '',
      stderr: String((e && e.message) || e),
    }));
    host.info.sh = ((r.stdout || '') + (r.stderr || '')).trim().split('\n').pop();
    console.log('[inksh] ' + host.info.sh);
  } else if (host.vm)
    host
      .root(
        'echo "busybox (' +
          (host.query.get('sh') === 'busybox' ? '?sh=busybox' : 'page not cross-origin isolated') +
          ')" > /run/inksoc-sh',
      )
      .catch(() => {});
}

async function findHome(host) {
  try {
    const h =
      CONSOLE_USER === 'root'
        ? { stdout: '/root' } /* item ROOT: the console's home */
        : await host.root('for d in /home/*/; do [ -d "$d" ] && { echo "${d%/}"; exit; }; done; echo /root');
    host.home = h.stdout.trim() || '/root';
  } catch (e) {}
}

// overlay.tar into the guest, its set-up, then this page answers the programs' calls
export async function setUpPrograms(host) {
  const tw = performance.now();
  const bridge = loadBridge();
  bridge.catch(() => {}); // awaited below
  host.isolatedBy = isolatedBy().catch(() => 'unknown'); // asked now, so that it is there when tellWorkers needs it
  const r = await mirrorFetch(OVERLAY);
  if (!r.ok) throw new Error('overlay.tar: HTTP ' + r.status);
  const tar = new Uint8Array(await r.arrayBuffer());
  const sid = (
    crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)
  ).replace(/-/g, '');
  const ws = (host.info.wasiSteps = { overlay: Math.round(performance.now() - tw) }); // SNAP-WASI-60S: where the time before the host goes (ms)
  const sw = await swReady();
  ws.sw = Math.round(performance.now() - tw);
  rememberNoWorker(sw);
  if (!host.vm) return;
  await runSetup(host, tar, tw);
  if (!host.vm) return;
  const { ml, mst } = await sendMirrorList(host);
  ws.mirror = Math.round(performance.now() - tw);
  if (!host.vm) return;
  const { serveInkWasi } = await bridge;
  if (!host.vm) return;
  const services = programServices(host, ml, mst);
  // NO-WASI (owner's XeOS 01/01: everything hung): a program's Worker waits for the guest through shared memory (an isolated page) or
  // the service worker. github.io sends no isolation headers and XeOS runs no service worker: neither is there, and each program
  // waited for ever. Then the guest is told so (/run/inksoc-no-wasi): BusyBox and Alpine's own builds run instead.
  const canRun = sw || self.crossOriginIsolated === true;
  host.wasi = serveInkWasi(host.vm.vsock, {
    sid: canRun ? sid : '',
    ...services,
    profLog: host.stepProf ? host.stepProf.log : null,
    ...(+host.query.get('wasimods') >= 1 && +host.query.get('wasimods') <= 64
      ? { modules: +host.query.get('wasimods') }
      : {}),
    prof: /[?&]wasiprof=1/.test(location.search),
    profOut: /[?&]wasiprof=1/.test(location.search) ? (x) => host.dim(x) : null,
    wasiWorkerUrl: new URL('wasi-worker.js?v=146', location.href).href,
    log: (x) => console.log('[inkwasi] ' + x),
    onLost: () => host.wasi && canRun && tellWorkers(host, sw),
  });
  host.info.wasi = sw ? 'ready' : 'no service worker';
  // item HOST-WAIT: the guest's grep/sort/gzip/sha*sum dispatcher (inkfast, inksoc-fast) uses the WebAssembly builds only once
  // this host answers (until then BusyBox: dev-check, sha256sum right after a reload failed with 'no WebAssembly host')
  // APP-NUMBER: /run/inksoc-app = the app number of the page that runs (its own app.js?v=, as app/update.js reads it), at every start and
  // after a continued session too (the saved memory brought back the file of the page that saved it); anyone can read it
  host
    .root('touch "$1"; echo "$0" > /run/inksoc-app; chmod 644 /run/inksoc-app', [
      appNumber(),
      canRun ? '/run/inksoc-wasi-up' : '/run/inksoc-no-wasi',
    ])
    .catch(() => {});
  if (canRun) tellWorkers(host, sw); // its line comes when it is known: no program waits for it
  setTimeout(() => refreshLater(host, mst, services.catalogNow), 5000);
  host.info.wasiMs = Math.round(performance.now() - tw);
  host.info.inkwasi = host.wasi.stats;
  // SW-NOTE (owner 18/12): say plainly why, once per start. swReady already reloaded once when a worker was waiting, so here
  // the browser keeps the service worker out (XeOS: WebKit inside an app allows it only for the app's declared sites).
  if (!sw)
    host.out(
      '\x1b[33m' +
        '[this browser does not let the page run its service worker (apps like XeOS allow it only for sites ' +
        'they list): the terminal keeps its files on this device and needs the internet only to open the page' +
        (canRun ? '' : '. Here programs run as Alpine builds, slower than the WebAssembly ones, on 1 core') +
        ']' +
        '\x1b[0m\r\n',
    ); // a yellow warning line, as the others (owner 18/12)
  await chooseShell(host, sw);
  await findHome(host);
}

/* ☰ Store: the same catalog as apk add; Install / Remove run "apk add/del NAME" as root, not in your shell */
async function storeList(host) {
  const r = await host.root(
    'cat /etc/inksoc/wasm-catalog.local /etc/inksoc/wasm-catalog 2>/dev/null; echo @@; ls /var/lib/inksoc-wasm 2>/dev/null',
  );
  const [cat, inst] = r.stdout.split('\n@@\n'),
    have = new Set((inst || '').split('\n').filter(Boolean));
  const seen = new Set(),
    items = [];
  for (const ln of (cat || '').split('\n')) {
    const c = ln.split('\t');
    if (ln[0] === '#' || c.length < 6 || seen.has(c[0])) continue;
    seen.add(c[0]);
    items.push({ name: c[0], size: +c[3] || 0, license: c[4], desc: c[6] || '', installed: have.has(c[0]) });
  }
  return items;
}
// item OFFLINE1: the sha256 (first 16 hex, as in the ?sha= URLs) of every installed catalog program; sw.js drops cached
// modules outside this list, so a big program removed with apk del gives its space back at the next start
export async function keptModules(host) {
  const r = await host.root(
    'cat /etc/inksoc/wasm-catalog.local /etc/inksoc/wasm-catalog 2>/dev/null; echo @@; ls /var/lib/inksoc-wasm 2>/dev/null',
  );
  const [cat, inst] = r.stdout.split('\n@@\n'),
    have = new Set((inst || '').split('\n').filter(Boolean)),
    keep = [];
  if (inst === undefined) throw new Error('no list');
  for (const ln of (cat || '').split('\n')) {
    const c = ln.split('\t');
    if (have.has(c[0]) && /^[0-9a-f]{64}$/.test(c[2] || '')) keep.push(c[2].slice(0, 16));
  }
  return keep;
}
export async function storeSend(host) {
  if (!host.vm || host.info.wasi === 'starting') {
    host.emit({ type: 'store', items: null });
    return;
  }
  const busy = host.store.q.map((j) => j.name);
  if (host.store.job) busy.unshift(host.store.job.name);
  let items = [];
  try {
    items = await storeList(host);
  } catch (e) {}
  host.emit({
    type: 'store',
    items,
    job: host.store.job && { op: host.store.job.op, name: host.store.job.name },
    busy,
    log: host.store.log,
    done: host.store.done,
    ready: !!host.wasi,
  });
}
export async function storePump(host) {
  if (host.store.job || !host.store.q.length || !host.wasi) return;
  const j = (host.store.job = host.store.q.shift());
  host.store.log = '';
  host.store.done = null;
  storeSend(host);
  const tick = setInterval(() => {
    host.root('cat /run/inksoc/store.log 2>/dev/null').then(
      (r) => {
        if (host.store.job === j && r.stdout !== host.store.log) {
          host.store.log = r.stdout;
          storeSend(host);
        }
      },
      () => {},
    );
  }, 1000);
  let rc = 1;
  try {
    const r = await host.root(
      'mkdir -p /run/inksoc; INKSOC_PROGRESS=1 apk "$0" "$1" > /run/inksoc/store.log 2>&1 < /dev/null; e=$?; cat /run/inksoc/store.log; exit $e',
      [j.op, j.name],
      { timeout: 1800000 },
    );
    rc = r.exitCode;
    host.store.log = r.stdout;
  } catch (e) {
    host.store.log += '\n' + ((e && e.message) || e);
  }
  clearInterval(tick);
  host.store.done = { op: j.op, name: j.name, rc };
  host.store.job = null;
  await storeSend(host);
  storePump(host);
}
export async function storeDo(host, m) {
  if ((m.op !== 'add' && m.op !== 'del') || !/^[A-Za-z0-9._+][A-Za-z0-9._+-]*$/.test(m.name || '')) return;
  const items = await storeList(host).catch(() => []); // only catalog names (as inksoc-store)
  const it = items.find((x) => x.name === m.name);
  if (!it || (m.op === 'del' && !it.installed)) return;
  host.store.q.push({ op: m.op, name: m.name });
  storePump(host);
}
