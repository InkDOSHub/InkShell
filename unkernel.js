/* The unkernel engine (item M2; the page's default engine since item M6, where the browser has WebAssembly JSPI):
   a real Linux kernel compiled to WebAssembly (npm unkernel, vendored in vendor/unkernel/) boots Alpine (aarch64)
   on this page's thread. It is the only engine since item X86-OUT (the old x86-64 engine InkSoC left the page).
   app.js talks to it like to worker.js: boot() returns { post(msg), stop() } and answers through emit({ type, ... }).
   Messages: start, key, resize, save, store / store-do (☰ Store), ls / get / put / rm (☰ Files, upload),
   mount ({ root, src }: a folder of this device at /mnt/NAME, read in slices by mnt-fs.js, item M4).
   On boot: overlay.tar goes into the guest and inksoc-uk-setup installs the WebAssembly catalog (apk add) and
   inkvideo; their programs run through InkShell's bridge (inkwasi.js, item M3) in Workers whose calls go
   through the service worker (sw.js, the page is not cross-origin isolated).
   Item M11d: big catalog .wasm files are also served by this site (catalog/, GitHub Pages, same origin; list in
   catalog/mirror.txt). The page writes that list to /run/inksoc-mirror/list; apk then installs a small stub (a .wasm
   with only a custom section: sha256, size, name) instead of downloading the module through the guest network, and
   inkwasi.js fetches the real module from the mirror here, checks its sha256 and compiles it: the 31 MB never goes
   through the guest channels (each byte that does leaves 2-3 bytes of garbage in WebKit, M16).
   Page parameters: ?mem=MiB (default 384), ?net=0, ?wisp=wss://..., ?data=0 (no persistent disk), ?ukmirror=0 (no
   stubs: apk downloads in the guest, as before). */
import {
  createKernel,
  checkSupport,
  ConsoleRouter,
  encodeSnapshot,
  decodeSnapshot,
  formatProfile,
  createAudioOut,
} from './vendor/unkernel/web.mjs?v=12';
import { serveInkWasi, WORKER_URL } from './inkwasi.js?v=60';
import { hostMount } from './mnt-fs.js?v=6';
import { install as gcProbe } from './gcprobe.js?v=15';
import { install as relayMux } from './relaymux.js?v=2';

// CLEANUP-UA: one browser test for the whole file (it was written 4 ways; the vk clip one missed Chrome/Firefox on iOS,
// which are WebKit too). IOS_DEV: iPhone/iPad, also the iPad that sends a Mac user agent; WEBKIT_UA: any WebKit engine.
const IOS_DEV =
  /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const WEBKIT_UA =
  IOS_DEV || (/AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg|Firefox|OPR/.test(navigator.userAgent));
const UK_VERSION = '0.3.0-261211-8c60aa6'; // = vendor/unkernel/VERSION; item BF1: which engine last used the saved disk (localStorage uk-disk-engine)
const HUB_WISP = 'wss://hub.inkdos.workers.dev/net/wisp/'; // the old InkDOS Hub relay: still a known value, not a default
const PUBLIC_WISP = 'wss://wisp.mercurywork.shop/v86/';
const ANURA_WISP = 'wss://anura.pro/';
const OWN_WISP = 'wss://wisp.feitores-varanda-0a.workers.dev/'; // item R1: our relay (relay/worker.js, Cloudflare Worker, own account)
// item R1: default relays in order of preference; the page tries them one by one (the SDK would race them instead)
const DEFAULT_RELAYS = [OWN_WISP, ANURA_WISP, PUBLIC_WISP];
const RELAY_PROBE_MS = 4000;
// item R4: our relay wants a short token (POST /token after an invisible Turnstile check). Any failure: that relay is skipped
// and the next one (anura, mercurywork) is used exactly as before, so the terminal never depends on Turnstile.
const OWN_RELAY_HOST = /(^|\.)feitores-varanda-0a\.workers\.dev$/; // wisp (production) and wisp-ci (CI test Worker)
const TS_SITEKEY = '0x4AAAAAAGeWfmyO-G3-w2yV'; // public Turnstile sitekey, widget inkshell-wisp (invisible)
const TS_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const TOKEN_WAIT_MS = 12000;
const NET_WAIT_MS = 1200; // item BOOT-4G: how long the boot waits for the relay pick before starting with the public relays
// SNAP-SHA (iPad in the Hub: "disk wda was changed by another program after the snapshot"): the saved session knew the image by
// its HTTP validator (etag), which the Hub's server gives differently between loads. Known by its SHA-256 (sha256sum of the file;
// change it with the image) the session continues from any copy.
const DISTRO_SHA = '562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc';
// plain erofs bytes; the .gz name keeps GitHub Pages from gzipping Range answers (BOOT-SAFE). ?v=: kept by sw.js
// (OFFLINE1); bump when the image changes
const DISTRO = new URL('vendor/unkernel/alpine.erofs.gz?v=3', location.href).href;
// item S2: the npm bundle with its kernel rebuilt with CONFIG_SWAP=y (vendor/unkernel/KERNEL); ?v= so browsers drop the old one
// item JIT-BUILD/JIT2 (owner 21/12): ?jit2=1 boots vendor/unkernel-jit2/unkernel.wasm (built from upstream source + newer JIT,
// tools/jit2/); without the flag nothing changes. With it, saved sessions are neither restored nor saved (another kernel)
const JIT2 = new URLSearchParams(location.search).get('jit2') === '1';
// JIT2 A/B: ?jit2=1&kwemu=ldarc=0,spin=0 (or . between words) adds kwemu.ldarc=0 kwemu.spin=0 to the kernel command line (kwemu reads them:
// tools/jit2/patches 0003/0004 switches); only with ?jit2=1, only name=number words
const jit2Args = () =>
  JIT2
    ? (new URLSearchParams(location.search).get('kwemu') || '')
        .split(/[,.]/)
        .filter((w) => /^[a-z0-9_]+=[0-9]+$/.test(w))
        .map((w) => ' kwemu.' + w)
        .join('')
    : '';
// ICD-VKWIN (opt-in, for measuring): ?vkwin=N (MiB, 1-16) = how much a guest Vulkan program may have on its way to the page before
// its write waits; without it 256 KiB. Linux takes the smaller of the two ends, so both are raised: here (createKernel's vsock
// bufferSize, one number for every vsock connection; the other programs' own end stays at 256 KiB, so nothing changes for them)
// and in the guest's Vulkan driver (kw.vkwin on the kernel command line, vendor/kwvk-icd/vk-win.patch)
const VKWIN = ((n) => (n >= 1 ? Math.min(16, Math.floor(n)) : 0))(+new URLSearchParams(location.search).get('vkwin'));
// JIT-COST B2: ?jittail=N must prove itself. Runs in the page and, as text, in each engine Worker: whether this browser takes
// WebAssembly tail calls at all, and how many of the first 2,000 modules the engine's JIT really compiled hold one
// (return_call_indirect, type 0, table 0, end: jitcore.zig's only chain exit). `say` gets { can, mods, tail }.
function tailProof(say) {
  const W = WebAssembly,
    M = W.Module,
    st = {
      can: W.validate(
        new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 6, 1, 4, 0, 18, 0, 11]),
      ),
      mods: 0,
      tail: 0,
    };
  function Module(b, ...rest) {
    const m = new M(b, ...rest),
      u = b instanceof Uint8Array ? b : null;
    if (u && u.length < 65536) {
      st.mods++;
      for (let i = u.indexOf(0x13); i >= 0; i = u.indexOf(0x13, i + 1))
        if (u[i + 1] === 0 && u[i + 2] === 0 && u[i + 3] === 11) {
          st.tail++;
          break;
        }
      if (st.mods === 2000 && W.Module === Module) W.Module = M;
      if (st.mods % (st.mods < 100 ? 10 : 100) === 0) say(st);
    }
    return m;
  }
  Module.prototype = M.prototype;
  Object.setPrototypeOf(Module, M);
  W.Module = Module;
  say(st);
}
// a page for bench/gfxtest without the saved disk (docs/DEVICE-CHECK.md)
const TESTPAGE = /[?&]data=0(&|$)/.test(location.search) && (VKWIN > 0 || /[?&]jittail=/.test(location.search));
const KERNEL = new URL(
  JIT2 ? 'vendor/unkernel-jit2/unkernel.wasm?v=3' : 'vendor/unkernel/unkernel.wasm?v=4',
  location.href,
);
// item ROOT (owner 6/12: "A", the terminal opens as root, no password): the kernel's own command line (custom section
// "unkernel.cmdline" of unkernel.wasm, read with tools in the ROOT PR; check it again when the kernel changes) plus
// kw.user=, which `kwbox tty login` reads for the console's user. ?user=NAME keeps another one (e.g. ?user=user).
const BOOT_CMDLINE = 'console=hvc0 rdinit=/init';
/* item TZ (owner 10/12: the guest showed UTC): the browser's time zone for the guest. kw.tzname = IANA name (used when the
   guest has /usr/share/zoneinfo/<name>, apk add tzdata), kw.tz = POSIX TZ for the current offset (musl needs no tzdata). */
function tzArgs() {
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
const CONSOLE_USER = (new URLSearchParams(location.search).get('user') || 'root').replace(/[^a-z0-9_-]/g, '') || 'root';
const OVERLAY = new URL('overlay.tar?v=197', location.href).href;
const MIRROR_TXT = new URL('catalog/mirror.txt?v=10', location.href).href;
// DOOR-CACHE (owner 18/12: XeOS downloaded everything again at every reload): with no service worker controlling the page,
// the page itself keeps its versioned files (?v=, ?sha=: the bytes never change) in the Cache Storage the service worker
// uses, and reads them from there first, as sw.js does. Written once per version; older versions of the file are dropped.
async function mirrorFetch(href) {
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

/* item S3: the swap disk. An SDK "data" disk in OPFS (kwdisk/inkswap<slot>-v1), N GiB + 1 MiB (the guest finds it by that size).
   The SDK's OPFS disk keeps 8 MiB extent files and at most 128 open; a write to an extent that is not open waits for an async
   open and is copied (round 1: a 3 GB program was OOM-killed after 1.6 GB out, +329 MB of page memory per GB). The template
   has one non-zero block in each of the first 128 extents, so the SDK opens them when it formats the disk at boot and the
   first GiB of swap is written synchronously, straight from the guest memory. Not more: every open file reserves quota in
   WebKit (round 3: 8 x 128 open files = QuotaExceededError, which also broke /data in IndexedDB).
   Swap content means nothing after a restart: old folders are removed first, so every start begins empty; a slot whose
   files are open (another tab) is skipped (4 slots). */
const EXT = 8388608;
function swapTemplate(size) {
  const n = Math.min(128, Math.ceil(size / EXT)),
    t = new Uint8Array(24 + 8 * n + 4096 * n),
    v = new DataView(t.buffer);
  for (let i = 0; i < 8; i++) t[i] = 'KWSPARS1'.charCodeAt(i);
  v.setBigUint64(8, BigInt(size), true);
  v.setUint32(16, 4096, true);
  v.setUint32(20, n, true);
  for (let k = 0; k < n; k++) {
    v.setBigUint64(24 + 8 * k, BigInt((k * EXT) / 4096), true);
    t[24 + 8 * n + 4096 * k] = 1;
  }
  return t;
}
/* item S3 retake: the swap disk never may fill this origin's storage quota. Round 4 [CI-WebKit]: a quota of ~1 GB ran out at
   ~975 MB of swap -> QuotaExceededError -> "Write-error on swap-device" -> OOM kill, and /data's IndexedDB writes aborted too.
   Size = min(the setting, quota - usage - a reserve for /data (max(512 MB, 20% of the quota))), after persist() (asks the
   browser not to evict this storage; Safari may grant more). Below 64 MB: no swap disk (zram only). */
const MiB = 1048576;
async function swapPlan(wantMB, freed) {
  let persisted = false,
    quota = 0,
    usage = 0;
  try {
    if (navigator.storage.persist) persisted = await navigator.storage.persist();
  } catch (e) {}
  try {
    const e = await navigator.storage.estimate();
    quota = e.quota || 0;
    usage = e.usage || 0;
  } catch (e) {}
  // item S4 [CI-WebKit]: estimate().usage keeps counting deleted files for a while; the swap files we just removed are not usage
  if (freed > 0 && usage > 0) {
    const was = usage;
    for (let i = 0; i < 3 && usage > was - freed / 2; i++) {
      await new Promise((r) => setTimeout(r, 200));
      try {
        usage = (await navigator.storage.estimate()).usage || 0;
      } catch (e) {
        break;
      }
    }
    if (usage > was - freed / 2) usage = Math.max(0, was - freed); // the estimate did not follow
  }
  const plan = { wantMB, quotaMB: Math.round(quota / MiB), usageMB: Math.round(usage / MiB), persisted };
  if (!quota) return Object.assign(plan, { mb: wantMB, why: 'the setting (this browser gives no storage estimate)' });
  plan.reserveMB = Math.round(Math.max(512 * MiB, quota * 0.2) / MiB);
  const room = Math.floor((quota - usage) / MiB) - plan.reserveMB;
  if (room >= wantMB) return Object.assign(plan, { mb: wantMB, why: 'the setting' });
  const mb = Math.max(0, Math.floor(room / 8) * 8);
  return Object.assign(plan, {
    mb,
    why: `storage quota ${plan.quotaMB} MB, used ${plan.usageMB} MB, ${plan.reserveMB} MB kept for /data`,
  });
}
/* item BOOT-POLISH (PRIV-DETECT): Safari's private tab gives no usable OPFS: creating the swap disk fails with a DOMException
   UnknownError ("The operation failed for an unknown transient reason (e.g. out of memory)"). That raw text told the owner
   nothing (iPhone 9/12). It counts as a private tab only when another signal agrees: a small or unknown storage quota (< 1024 MB)
   or persist() refused. Returns the one-line notice for the terminal; priv = the private-tab case (also kept in info). */
export function swapFailNotice(err, plan, memMB) {
  const msg = String((err && err.message) || err || '').trim();
  const unknown = !!err && (err.name === 'UnknownError' || /transient reason/i.test(msg));
  const p = plan || {};
  const quotaSmall = !p.quotaMB || p.quotaMB < 1024,
    refused = p.persisted === false;
  const priv = unknown && (quotaSmall || refused);
  if (priv)
    return {
      priv,
      text:
        '[private tab? Safari gives no file storage here: no swap disk, memory limited to ' +
        memMB +
        ' MB. Files are lost when the tab closes: use Export (Files window) before closing, or open a normal tab]',
    };
  return {
    priv,
    text:
      '[no swap disk this session: ' +
      (msg || "not in this browser's storage") +
      '; memory limited to ' +
      memMB +
      ' MB]',
  };
}
/* item DATA-OPFS2: true = /data lives in OPFS (kwdisk/kwdata-v1). A saved IndexedDB disk is moved there first with the SDK's
   migrateDataDisk (needs a dedicated worker: datamove-worker.js): blocks are copied in batches of 4 MiB (no whole-disk copy in
   memory), the quota is checked first, IndexedDB is marked " moved=opfs" and its blocks are removed after a good boot on OPFS.
   A failed move (quota, error) keeps IndexedDB (false), with a message; the next boot tries again. Call with the data lock held. */
/* item STEPPROF (?wasiprof=2, measurement only): where the time of each realbench step goes. inkwasi.js logs every
   WebAssembly program (connection, first call, exit, end, bridge calls and their wait, module fetch + compile); this
   watches the terminal for realbench's lines (header, download, one line per step) and, at its REALBENCH line, prints
   per step: wall time; "no-program" = wall minus the time any WebAssembly program other than a shell was alive (BusyBox
   emulated in the kernel, the shell itself, fork/exec, pipes); the WebAssembly shells started in the step (dash for
   $(...)) and their own compute; and summed over the other programs: start (connection to first call, compile
   included), compile, calls to Linux and the time waiting on them, compute (run minus calls), end. Programs of a pipeline overlap, so
   the sums can exceed the wall time. All times are page time (performance.now), ms. */
function makeStepProf(print) {
  const NR = {
    0: 'read',
    1: 'write',
    3: 'close',
    7: 'poll',
    17: 'pread64',
    18: 'pwrite64',
    42: 'connect',
    44: 'sendto',
    45: 'recvfrom',
    4: 'stat',
    5: 'fstat',
    8: 'lseek',
    16: 'ioctl',
    22: 'pipe',
    32: 'dup',
    33: 'dup2',
    59: 'execve',
    61: 'wait4',
    72: 'fcntl',
    79: 'getcwd',
    217: 'getdents64',
    257: 'openat',
    262: 'newfstatat',
    263: 'unlinkat',
    293: 'pipe2',
    1000: 'statbatch',
    1001: 'spawn',
    1002: 'prefetch',
    1003: 'openread',
  };
  const log = [],
    SH = /^-?(sh|dash|bash|ash)$/,
    dec = new TextDecoder(),
    STEP = /^(download|extract|explore|edit|git|build|logs|python|sqlite|backup|script)\s+(\S+)/;
  let part = '',
    marks = null;
  const r = (x) => Math.round(x);
  const report = () => {
    const rows = [
      '=== STEPPROF v2 (ms; page clock' +
        (new URLSearchParams(location.search).get('wasimods')
          ? ', wasimods=' + new URLSearchParams(location.search).get('wasimods')
          : '') +
        ') ===',
      'step wall no-program | shells: n alive-outside-calls (includes waiting for children) | programs: n start compile calls:wait compute end [most run]',
    ];
    let T = null;
    const calls = ['calls by kind: name count/ms(ms of the calls over 1 ms)'],
      TK = {};
    for (let i = 1; i < marks.length; i++) {
      const a = marks[i - 1].t,
        b = marks[i].t,
        all = log.filter((x) => x.t0 >= a && x.t0 < b),
        ps = all.filter((x) => !SH.test(x.name)),
        shs = all.filter((x) => SH.test(x.name));
      // union of program lifetimes inside [a, b]
      const iv = ps
        .map((x) => [Math.max(a, x.t0), Math.min(b, x.end)])
        .filter((v) => v[1] > v[0])
        .sort((x, y) => x[0] - y[0]);
      let alive = 0,
        cs = -1,
        ce = -1;
      for (const [s0, e0] of iv) {
        if (s0 > ce) {
          if (ce > cs) alive += ce - cs;
          cs = s0;
          ce = e0;
        } else ce = Math.max(ce, e0);
      }
      if (ce > cs) alive += ce - cs;
      const sum = (f) => ps.reduce((t, x) => t + f(x), 0);
      const v = {
        wall: b - a,
        lin: b - a - alive,
        shn: shs.length,
        shc: shs.reduce((t, x) => t + Math.max(0, x.exit - x.first - x.cms), 0),
        n: ps.length,
        start: sum((x) => x.first - x.t0),
        comp: sum((x) => x.comp),
        cn: sum((x) => x.cn),
        wait: sum((x) => x.cms),
        comp2: sum((x) => Math.max(0, x.exit - x.first - x.cms)),
        end: sum((x) => x.end - x.exit),
      };
      if (marks[i].name !== 'download') {
        T = T || { wall: 0, lin: 0, shn: 0, shc: 0, n: 0, start: 0, comp: 0, cn: 0, wait: 0, comp2: 0, end: 0 };
        for (const k in T) T[k] += v[k];
      }
      // STEPPROF-SPLIT: the step's calls by kind (all its programs, shells too): name count/ms, and the ms of the calls over 1 ms
      // (a read of a pipe waits there for the program writing it: that wait is the other program's work, not bridge cost)
      const byNr = {};
      for (const x of all)
        for (const k in x.nr || {}) {
          const o = byNr[k] || (byNr[k] = [0, 0, 0]),
            y = x.nr[k];
          o[0] += y[0];
          o[1] += y[1];
          o[2] += y[2];
        }
      const kinds = Object.entries(byNr)
        .sort((x, y) => y[1][1] - x[1][1])
        .slice(0, 5)
        .map(([k, o]) => `${NR[k] || k} ${o[0]}/${r(o[1])}(${r(o[2])})`)
        .join(', ');
      for (const k in byNr) {
        const o = TK[k] || (TK[k] = [0, 0, 0]);
        o[0] += byNr[k][0];
        o[1] += byNr[k][1];
        o[2] += byNr[k][2];
      }
      calls.push(`  ${marks[i].name} calls: ${kinds}`);
      const top = Object.entries(all.reduce((m, x) => ((m[x.name] = (m[x.name] || 0) + 1), m), {}))
        .sort((x, y) => y[1] - x[1])
        .slice(0, 4)
        .map(([k, n]) => k + 'x' + n)
        .join(' ');
      rows.push(
        `${marks[i].name} ${r(v.wall)} ${r(v.lin)} | ${v.shn} ${r(v.shc)} | ${v.n} ${r(v.start)} ${r(v.comp)} ` +
          `${v.cn}:${r(v.wait)} ${r(v.comp2)} ${r(v.end)}${top ? ' [' + top + ']' : ''}`,
      );
    }
    if (T)
      rows.push(
        `total-of-steps ${r(T.wall)} ${r(T.lin)} | ${T.shn} ${r(T.shc)} | ${T.n} ${r(T.start)} ${r(T.comp)} ${T.cn}:${r(T.wait)} ${r(T.comp2)} ${r(T.end)}`,
      );
    calls.push(
      '  all steps: ' +
        Object.entries(TK)
          .sort((x, y) => y[1][1] - x[1][1])
          .slice(0, 8)
          .map(([k, o]) => `${NR[k] || k} ${o[0]}/${r(o[1])}(${r(o[2])})`)
          .join(', '),
    );
    rows.push(...calls, '=== END ===');
    for (const x of rows) print(x);
  };
  const line = (l) => {
    l = l.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
    const t = performance.now();
    if (/^realbench v\d/.test(l)) {
      marks = [{ name: 'header', t }];
      return;
    }
    if (!marks) return;
    const m = STEP.exec(l);
    if (m) marks.push({ name: m[1], t });
    else if (/^REALBENCH v\d/.test(l)) {
      const mk = marks;
      marks = null;
      if (mk.length > 1) {
        marks = mk;
        report();
        marks = null;
      }
    }
  };
  return {
    log,
    out(b) {
      part += dec.decode(b, { stream: true });
      let i;
      while ((i = part.indexOf('\n')) >= 0) {
        line(part.slice(0, i));
        part = part.slice(i + 1);
      }
      if (part.length > 4096) part = part.slice(-4096);
    },
  };
}

/* DISK-SAFE: the terminal's words when the saved disk is not in use and /data is in memory. Two cases: the disk is there but
   the engine refused it (DataDiskFormatError: every file is kept, a reload changes nothing), or it could not be opened now. */
export function dataLostNotice(log) {
  const why = log.replace(/^.*persistently: /, '');
  if (/^DataDiskFormatError: /.test(why)) {
    return {
      why,
      text:
        'Your saved disk (/data) could not be read. Nothing was deleted: its files are kept as they were. ' +
        'This session runs in memory: changes made now are NOT saved and your installed programs are missing. ' +
        'Reason: ' +
        why.replace(/^\w+: /, '').slice(0, 200),
    };
  }
  return {
    why,
    text:
      'Your saved disk (/data) could not be opened yet (' +
      why.slice(0, 80) +
      '). ' +
      'Changes made now are NOT saved and your installed programs are missing. Close other InkShell tabs and reload this page.',
  };
}

async function dataToOpfs(dim) {
  // dim = the engine's dim-line printer
  let had = null;
  try {
    had = localStorage.getItem('inksoc-data-backend');
  } catch (e) {}
  if (had === 'opfs') return true;
  let idb = null; // null = unknown
  try {
    if (indexedDB.databases) idb = (await indexedDB.databases()).some((d) => d.name === 'kwdisk:kwdata-v1');
  } catch (e) {}
  if (idb === false) {
    try {
      localStorage.setItem('inksoc-data-backend', 'opfs');
    } catch (e) {}
    return true;
  } // a new disk
  const r = await new Promise((res) => {
    let w;
    try {
      w = new Worker('datamove-worker.js?v=13', { type: 'module' });
    } catch (e) {
      res({ err: { name: 'Error', message: String((e && e.message) || e) } });
      return;
    }
    let last = 0,
      seen = Date.now();
    // no word from the worker for 60 s (a module that does not load, a stuck file handle): keep IndexedDB this time
    const t0 = Date.now(); // and 180 s in all
    const dog = setInterval(() => {
      if (Date.now() - seen > 60000 || Date.now() - t0 > 180000) {
        clearInterval(dog);
        w.terminate();
        res({ err: { name: 'TimeoutError', message: 'the move did not finish (no answer in 60 s or 180 s in all)' } });
      }
    }, 5000);
    w.onmessage = (e) => {
      const m = e.data || {};
      seen = Date.now();
      if (m.ready) console.log('[datamove] worker ready');
      if (m.log) console.log('[datamove] ' + m.log);
      if (m.err) console.log('[datamove] error: ' + m.err.name + ': ' + m.err.message);
      if (m.p && m.p.total > 256 && Date.now() - last > 3000) {
        last = Date.now();
        dim('[moving /data to faster storage: ' + Math.round((100 * m.p.done) / m.p.total) + '%]');
      }
      if (m.ok || m.err) {
        clearInterval(dog);
        w.terminate();
        res(m);
      }
    };
    w.onerror = (e) => {
      clearInterval(dog);
      w.terminate();
      console.log('[datamove] worker error: ' + (e.message || '?'));
      res({ err: { name: 'Error', message: e.message || 'worker error' } });
    };
    w.postMessage({ go: 1 });
  });
  console.log('[datamove] result: ' + JSON.stringify(r).slice(0, 200));
  if (r.ok) {
    try {
      localStorage.setItem('inksoc-data-backend', 'opfs');
    } catch (e) {}
    dim('[/data moved to faster storage (OPFS): ' + Math.round((r.ok.bytes || 0) / MiB) + ' MB copied]');
    return true;
  }
  const e = r.err || {};
  // nothing to move (no disk, an empty store) or already moved: OPFS from now on
  if (/holds no data disk|moved to OPFS already/.test(e.message || '')) {
    try {
      localStorage.setItem('inksoc-data-backend', 'opfs');
    } catch (x) {}
    return true;
  }
  dim(
    '[/data stays in IndexedDB this time: ' +
      (e.name === 'DataDiskSpaceError'
        ? 'not enough browser storage to move it (' + e.message + ')'
        : e.message || 'move failed') +
      ']',
  );
  return false;
}
/* item DATA-OPFS2: remove the moved IndexedDB copy's blocks (gives the browser storage back) after a good boot on OPFS */
/* item OFFLINE1: after a good start, ask sw.js to keep the big versioned files (on a first visit the page was not
   under the service worker yet when they were fetched); next starts and offline starts read them from this browser */
function keepFiles(shaKeep) {
  try {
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
                ...['wasi-worker.js?v=133', 'dl.js?v=2', 'inkvideo.js?v=3', 'js.js?v=2'].map(
                  (f) => new URL(f, location.href).href,
                ),
                ...own,
              ],
              ...(shaKeep ? { shaKeep } : {}),
            }),
        )
        .catch(() => {});
  } catch (e) {}
}

async function clearMovedIdb() {
  try {
    if (!indexedDB.databases || !(await indexedDB.databases()).some((d) => d.name === 'kwdisk:kwdata-v1')) return;
    const { clearMovedDataDisk } = await import('./vendor/unkernel/web.mjs?v=12');
    const n = await clearMovedDataDisk({ log: (s) => console.log(s) });
    if (n > 0) console.log('[host] data disk: removed ' + n + ' moved blocks from IndexedDB');
  } catch (e) {
    console.log('[host] data disk: IndexedDB copy kept: ' + ((e && e.message) || e));
  }
}
/* item DATA-OPFS: how many MB /data may still grow in this browser: quota - usage - the swap disk about to be made - a margin
   (open OPFS files reserve quota in WebKit, ext4 writes metadata). -1 = no estimate (no limit). */
async function dataRoom(plan, swapOnDiskMB) {
  let quota = 0,
    usage = 0;
  if (plan && plan.quotaMB) {
    quota = plan.quotaMB * MiB;
    usage = plan.usageMB * MiB;
  } else
    try {
      const e = await navigator.storage.estimate();
      quota = e.quota || 0;
      usage = e.usage || 0;
    } catch (e) {}
  if (!quota) return -1;
  // DATA-ROOM2 (owner XeOS 20/12: quota 9830 MB, swap 7864 MB, /data showed 491 MB free): swapPlan already kept 20% of the quota for
  // /data; taking 15% again here left a quarter of it. With a swap disk on the quota only a small margin is kept (5%).
  const margin = swapOnDiskMB > 0 ? Math.max(128 * MiB, quota * 0.05) : Math.max(128 * MiB, quota * 0.15);
  return Math.max(0, Math.floor((quota - usage - margin) / MiB) - (swapOnDiskMB || 0));
}
// item MEM-RELOAD: the engine yields to the event loop through setImmediate where there is one, else through a MessageChannel of its
// own. This is the same MessageChannel turn, but the page can run the waiting ones at once when it is left (returned function).
function pageYields() {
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
/* item S4: give the space back. Swap content means nothing after a restart, but the files keep their size (iOS Settings > Safari >
   Site Data showed ~3.3 GB after a memtest 3G). Only kwdisk/inkswap* is removed, never /data or saved files. Run at boot (before the
   new disk is made) and when the page is really closed (pagehide, not a bfcache hide) after the kernel is stopped. */
async function swapClean(retries) {
  const top = await navigator.storage.getDirectory();
  let kw;
  try {
    kw = await top.getDirectoryHandle('kwdisk');
  } catch (e) {
    return [];
  }
  let left = [],
    freed = 0;
  const size = async (d) => {
    let n = 0;
    try {
      for await (const [, h] of d.entries()) n += h.kind === 'directory' ? await size(h) : (await h.getFile()).size;
    } catch (e) {}
    return n;
  };
  try {
    for await (const [name, h] of kw.entries())
      if (/^inkswap/.test(name) && h.kind === 'directory') freed += await size(h);
  } catch (e) {}
  left.freed = freed;
  for (let t = 0; t <= (retries || 0); t++) {
    left = [];
    const names = [];
    for await (const name of kw.keys()) if (/^inkswap/.test(name)) names.push(name);
    for (const name of names) {
      try {
        await kw.removeEntry(name, { recursive: true });
      } catch (e) {
        left.push(name);
      }
    }
    if (!left.length) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  left.freed = freed;
  return left;
}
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
async function snapDrop() {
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
async function swapDisks(mb) {
  const top = await navigator.storage.getDirectory();
  const kw = await top.getDirectoryHandle('kwdisk', { create: true });
  const left = await swapClean(0);
  const slot = [0, 1, 2, 3].find((i) => !left.some((n) => n.startsWith('inkswap' + i)));
  if (slot === undefined) throw new Error('every swap slot is in use by other tabs');
  const size = mb * MiB + MiB; // + 1 MiB: never the size of a /data disk (whole GiB)
  return [
    {
      kind: 'data',
      backend: 'opfs',
      mode: 'persistent',
      name: 'inkswap' + slot,
      version: 'v1',
      template: swapTemplate(size),
      size,
    },
  ];
}

// one tab owns the persistent disk; another tab gets a copy in memory
// waitMs (TERM-SNAP restore): wait that long for the lock, so the page that saved the session (a reload) has really let go
// of the disks before they are opened again; WebKit CI saw a restored swap disk that could not be read after a quick reload
// DISK-WK: a normal boot also waits a little, so a page that is still closing (reload, close then reopen fast) can let go;
// Chromium CI saw a new tab start on a temporary disk when the old one closed 300 ms after it opened. A real second tab
// waits LOCK_WAIT_MS and then gets the copy in memory (TAB-WARN).
const LOCK_WAIT_MS = 3000;
// DISK-WK2 (owner's iPhone 21/12): the Web Lock was free but OPFS still answered InvalidStateError for the whole 5 s the
// engine waits by default (Safari had not yet let go of the old page's file handles); wait up to 20 s for /data instead
const DATA_OPEN_WAIT_MS = 20000;
function dataLock(waitMs) {
  if (!navigator.locks) return Promise.resolve({ mode: 'persistent', release() {} });
  if (waitMs) {
    const ac = new AbortController(),
      t = setTimeout(() => ac.abort(), waitMs);
    return new Promise((res) => {
      navigator.locks
        .request('inkshell-unkernel-data', { signal: ac.signal }, () => {
          clearTimeout(t);
          return new Promise((rel) => res({ mode: 'persistent', release: rel }));
        })
        .catch(() => {
          clearTimeout(t);
          dataLock().then(res);
        });
    });
  }
  return new Promise((res) => {
    navigator.locks
      .request('inkshell-unkernel-data', { ifAvailable: true }, (lock) => {
        if (!lock) {
          res({ mode: 'snapshot', release() {} });
          return;
        }
        return new Promise((rel) => res({ mode: 'persistent', release: rel }));
      })
      .catch(() => res({ mode: 'snapshot', release() {} }));
  });
}

// item SEC3: ?wisp= in the address is a relay chosen by whoever made the link, so only wss:// is accepted; a relay
// that is not one of ours gets a visible (non-blocking) banner and a note in the terminal. Invalid values are ignored.
export function relayFromQuery(raw) {
  if (!raw) return { url: DEFAULT_RELAYS[0], list: DEFAULT_RELAYS, custom: false, rejected: false };
  let u = null;
  try {
    u = new URL(raw);
  } catch (e) {}
  if (!u || u.protocol !== 'wss:' || !u.hostname)
    return { url: DEFAULT_RELAYS[0], list: DEFAULT_RELAYS, custom: false, rejected: true };
  const href = u.href;
  if (DEFAULT_RELAYS.includes(href) || href === HUB_WISP)
    return { url: href, list: [href], custom: false, rejected: false };
  return { url: href, list: [href], custom: true, rejected: false, host: u.host };
}
// item R1: the first relay of the list whose WebSocket opens and sends the Wisp CONTINUE packet within RELAY_PROBE_MS.
// None answers: the first one (the SDK then reports "unavailable" as before). Returns { url, skipped: [urls that failed] }.
export async function pickRelay(list) {
  const skipped = [];
  if (list.length < 2) return { url: list[0], skipped };
  for (const url of list) {
    const ok = await new Promise((res) => {
      let ws, t;
      const fin = (v) => {
        clearTimeout(t);
        try {
          ws.close();
        } catch (e) {}
        res(v);
      };
      try {
        ws = new WebSocket(url);
      } catch (e) {
        res(false);
        return;
      }
      ws.binaryType = 'arraybuffer';
      t = setTimeout(() => fin(false), RELAY_PROBE_MS);
      ws.onerror = () => fin(false);
      ws.onclose = () => fin(false);
      ws.onmessage = (e) => {
        const b = new Uint8Array(e.data);
        fin(b.length >= 9 && b[0] === 3);
      };
    });
    if (ok) return { url, skipped };
    skipped.push(url);
  }
  return { url: list[0], skipped };
}
let tsLoad = null;
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  return (
    tsLoad ||
    (tsLoad = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = TS_SCRIPT;
      s.async = true;
      s.onload = () => (window.turnstile ? res(window.turnstile) : rej(new Error('Turnstile did not load')));
      s.onerror = () => {
        tsLoad = null;
        s.remove();
        rej(new Error('Turnstile script blocked'));
      };
      document.head.appendChild(s);
    }))
  );
}
function turnstileResponse(sitekey) {
  return loadTurnstile().then(
    (ts) =>
      new Promise((res, rej) => {
        const box = document.createElement('div');
        box.style.cssText = 'position:fixed;left:0;bottom:0;width:0;height:0;overflow:hidden';
        document.body.appendChild(box);
        let id = null,
          done = false;
        const end = (f, v) => {
          if (done) return;
          done = true;
          try {
            if (id != null) ts.remove(id);
          } catch (e) {}
          box.remove();
          f(v);
        };
        try {
          id = ts.render(box, {
            sitekey,
            retry: 'never',
            'refresh-expired': 'never',
            callback: (r) => end(res, r),
            'error-callback': (c) => {
              end(rej, new Error('Turnstile error ' + c));
              return true;
            },
            'timeout-callback': () => end(rej, new Error('Turnstile timeout')),
            'unsupported-callback': () => end(rej, new Error('Turnstile unsupported')),
          });
        } catch (e) {
          end(rej, e);
        }
      }),
  );
}
// ?tsk= (tests only): one of Cloudflare's documented dummy sitekeys; their responses pass only the CI Worker (test secret)
function sitekey() {
  const k = new URLSearchParams(location.search).get('tsk');
  return k && /^[123]x0{20}[AB]{2}$/.test(k) ? k : TS_SITEKEY;
}
const relayTokens = new Map(); // relay url -> { url (with ?t=), exp (s) }; reused until 60 s before it expires
const relayFails = new Map(); // relay url -> { at, err } of the last failed try
const relayAsks = new Map(); // relay url -> the token request in flight (started early in begin(), awaited at the relay pick)
export function relayWithToken(url, left = 60) {
  // left: how many seconds the saved token must still be good for
  const c = relayTokens.get(url);
  if (c && c.exp - Date.now() / 1000 > left) return Promise.resolve(c.url);
  const f = relayFails.get(url);
  if (f && Date.now() - f.at < 30000) return Promise.reject(f.err); // the early try failed moments ago: no second wait
  if (!relayAsks.has(url))
    relayAsks.set(
      url,
      askToken(url)
        .catch((err) => {
          relayFails.set(url, { at: Date.now(), err });
          throw err;
        })
        .finally(() => relayAsks.delete(url)),
    );
  return relayAsks.get(url);
}
async function askToken(url) {
  let timer;
  const work = (async () => {
    const response = await turnstileResponse(sitekey());
    const t = new URL(url);
    t.protocol = 'https:';
    t.pathname = '/token';
    t.search = '';
    const r = await fetch(t.href, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ response }),
    });
    if (!r.ok) throw new Error('/token HTTP ' + r.status);
    const j = await r.json();
    if (!j || typeof j.token !== 'string') throw new Error('/token gave no token');
    const u = new URL(url);
    u.searchParams.set('t', j.token);
    relayTokens.set(url, { url: u.href, exp: +j.exp || 0 });
    return u.href;
  })();
  try {
    return await Promise.race([
      work,
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error('no token within ' + TOKEN_WAIT_MS / 1000 + ' s')), TOKEN_WAIT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const ownRelay = (url) => {
  try {
    return OWN_RELAY_HOST.test(new URL(url).hostname);
  } catch (e) {
    return false;
  }
};
// our relays get their token; one that cannot (Turnstile blocked, /token refused, timeout) is dropped from the list
export async function tokenizeRelays(list, note) {
  const out = [];
  for (const url of list) {
    if (!ownRelay(url)) {
      out.push(url);
      continue;
    }
    try {
      out.push(await relayWithToken(url));
      note(null);
    } catch (e) {
      note(String((e && e.message) || e));
    }
  }
  return out.length ? out : [ANURA_WISP, PUBLIC_WISP];
}
const bare = (u) => {
  try {
    const x = new URL(u);
    x.search = '';
    return x.href;
  } catch (e) {
    return u;
  }
};
// item B1: text for the network label from the relay actually in use (own / public fallback / custom)
export function relayLabel(url) {
  let h = '';
  try {
    h = new URL(url).host;
  } catch (e) {}
  if (url === OWN_WISP) return 'through our own relay (wisp)';
  if (url === ANURA_WISP || url === PUBLIC_WISP) return 'through a public relay (' + h + ')';
  return 'through a custom relay (' + h + ')';
}
function relayBanner(host) {
  const d = document.createElement('div');
  d.id = 'uk-relay-banner';
  d.setAttribute('role', 'status');
  d.style.cssText =
    'position:fixed;left:12px;right:12px;top:48px;z-index:50;padding:8px ' +
    '12px;border-radius:10px;background:#2a1d00;color:#ffd27a;font:13px/1.4 system-ui,sans-serif;display:flex;gap:10px;align-items:center';
  const t = document.createElement('span');
  t.style.flex = '1';
  t.textContent = 'Network goes through a custom relay: ' + host;
  const b = document.createElement('button');
  b.textContent = 'OK';
  b.style.cssText = 'background:none;border:1px solid #ffd27a;color:#ffd27a;border-radius:6px;padding:2px 10px';
  b.onclick = () => d.remove();
  d.append(t, b);
  document.body.appendChild(d);
}

function noSupport(why) {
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

// item VK-CLIP (owner's iPhone 21/12, GZDoom's main vertex shader): WebKit's WGSL->Metal compiler mistranslates an
// @builtin(clip_distances) array ("no viable conversion from 'array<float, 5>' to 'float'"), so the pipeline fails and the
// window stays black. On WebKit the page drops the clip distances from such a shader before it is compiled: the output
// struct loses that member (and its constructor that argument), internal structs keep the array without the builtin, and
// the enable line goes. Effect: user clip planes are ignored there (GZDoom uses them for portals/mirrors).
function stripClipDistances(code) {
  if (typeof code !== 'string' || code.indexOf('clip_distances') < 0) return code;
  let out = code.replace(/^[ \t]*enable[ \t]+clip_distances[ \t]*;[ \t]*\n?/m, '');
  const io = new Set([...out.matchAll(/->\s*(\w+)\s*\{/g)].map((m) => m[1]));
  const drop = new Map();
  out = out.replace(/struct\s+(\w+)\s*\{([^{}]*)\}/g, (all, name, body) => {
    if (body.indexOf('clip_distances') < 0) return all;
    if (!io.has(name)) return all.replace(/@builtin\(clip_distances\)\s*/g, '');
    const lines = body.split('\n');
    let k = -1,
      idx = -1;
    const kept = lines.filter((l) => {
      if (!l.trim()) return true;
      k++;
      if (/@builtin\(clip_distances\)/.test(l)) {
        idx = k;
        return false;
      }
      return true;
    });
    if (idx >= 0) drop.set(name, idx);
    return 'struct ' + name + ' {' + kept.join('\n') + '}';
  });
  for (const [name, idx] of drop) {
    const re = new RegExp('(^|[^\\w])' + name + '\\(', 'g');
    let m,
      res = '',
      at = 0;
    while ((m = re.exec(out))) {
      const open = m.index + m[0].length - 1;
      if (/struct\s+$/.test(out.slice(Math.max(0, m.index - 8), m.index + m[1].length))) continue;
      let d = 0,
        i = open,
        args = [],
        st = open + 1;
      for (; i < out.length; i++) {
        const c = out[i];
        if (c === '(' || c === '[') d++;
        else if (c === ')' || c === ']') {
          d--;
          if (d === 0) break;
        } else if (c === ',' && d === 1) {
          args.push(out.slice(st, i));
          st = i + 1;
        }
      }
      args.push(out.slice(st, i));
      if (args.length > idx) {
        args.splice(idx, 1);
        res += out.slice(at, open + 1) + args.map((a) => a.trim()).join(', ') + ')';
        at = i + 1;
        re.lastIndex = i + 1;
      }
    }
    out = res + out.slice(at);
  }
  return out;
}

export function boot({ emit, tails = null }) {
  const q = new URLSearchParams(location.search);
  // item GFX-KEEP (owner 20/12: the page kept opening without ?vk=1&wl=1 - from the Hub, a bookmark - and `wland` then
  // found no Vulkan or no windows): the graphics flags are remembered in this browser; ?vk=0&wl=0 forgets them
  let gfxKept = false;
  try {
    const K = 'inkshell-gfx';
    if (TESTPAGE) {
      /* a test page (bench/gfxtest): the remembered choice stays as it is */
    } else if (q.has('vk') || q.has('wl')) {
      const v = { vk: q.get('vk') === '1', wl: q.get('wl') === '1' };
      if (v.vk || v.wl) localStorage.setItem(K, JSON.stringify(v));
      else localStorage.removeItem(K);
    } else {
      const v = JSON.parse(localStorage.getItem(K) || 'null');
      if (v && (v.vk || v.wl)) {
        if (v.vk) q.set('vk', '1');
        if (v.wl) q.set('wl', '1');
        gfxKept = true;
      }
    }
  } catch (e) {}
  // BOOT-BANNER: the boot steps share one line that is rewritten (status); any other output first clears it
  let stLine = true; // app.js left its "[ .. ] Starting Linux" line open
  const out = (text) => {
    if (stLine) {
      stLine = false;
      text = '\r\x1b[2K' + text;
    }
    emit({ type: 'out', text });
  };
  const dim = (s) => out('\x1b[2m' + s + '\x1b[0m\r\n');
  const stepProf = /[?&]wasiprof=2/.test(location.search) ? makeStepProf((s) => setTimeout(() => dim(s), 300)) : null;
  const status = (s) => {
    s = s.slice(0, Math.max(20, ((size && size.cols) || 80) - 1));
    emit({ type: 'out', text: '\r\x1b[2K\x1b[2m' + s + '\x1b[0m' });
    stLine = true;
  }; // one row: a wrapped line would not be cleared
  let machine = '';
  // boot steps as lines, like unkernel.dev ([ .. ] / [ OK ] with times), so a slow start does not look frozen
  const STEP = { compile: 'Compiling the kernel', worker: 'Started the CPU workers', boot: 'Starting Linux' };
  let dl = false;
  const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
  function bootLine(p, last) {
    const ms = Math.round(performance.now() - t0);
    if (p.stage === 'download') {
      const pct = p.total ? Math.floor((100 * p.loaded) / p.total) + '%' : mb(p.loaded || 0);
      if (p.done) {
        if ((p.what || 'kernel') === 'kernel') info.kernelMs = ms;
        status(
          '[ .. ] Downloaded the ' + (p.what || 'kernel') + (p.total ? ', ' + mb(p.total) : '') + ' (' + ms + ' ms)',
        );
        dl = false;
      } else {
        status('[ .. ] Downloading the ' + (p.what || 'kernel') + ' ' + pct);
        dl = true;
      }
      return;
    }
    if (p.stage === last) return;
    dl = false;
    if (p.stage === 'compiled') status('[ .. ] Compiled the kernel' + (p.ms ? ' (' + Math.round(p.ms) + ' ms)' : ''));
    else if (STEP[p.stage]) status('[ .. ] ' + STEP[p.stage] + ' (' + ms + ' ms)');
  }
  let keepSwap = false,
    snapAnswer = null,
    cmdBusy = false,
    swap = false,
    zram = false,
    dataRoomMB = -1,
    swapDev = 0,
    swapIdx = [],
    swapMB = 8192,
    swapWhy = '',
    vm = null,
    lock = null,
    dead = false,
    started = false,
    size = null,
    wasi = null,
    home = '/root';
  // item BF1: a saved disk that fails (IndexedDB write error, or the catalog cannot start on it) -> Linux again with
  // /data as a copy in memory, once, with a clear message; the saved disk is left as it was
  let startMsg = null,
    memData = false,
    setupDone = false;
  /* item BOOT-POLISH (BOOT-ORDER): the shell prompt prints first and the welcome lines (Hub commands, WebAssembly catalog, zram
     kernel line) after it, so the prompt looked lost in the middle of text. Round 2 [CI-WebKit]: holding the shell output until
     the setup ended kept the boot from reaching the prompt (b2-calibrate), so the output flows as before; when the welcome lines
     are out, one Enter (only if nothing was typed yet) makes the shell print a fresh prompt as the last line. */
  let typed = false;
  let ioAt = 0; // REFRESH-QUIET: last terminal output or key (performance.now())
  const t0 = performance.now();
  const info = (window.__uk = { t0, stages: [], wasi: 'starting' });
  // items H1/H2: count Wisp bytes in the kernel Worker and run a short allocation burst there every 16 MB received, so WebKit
  // collects the network garbage early (H1 [CI-WebKit]: 60 MB wget peak 1295/1162 -> 834/911 MB). Default on in WebKit
  // (iOS/iPadOS/Safari); ?ukgc=off|worker|page|both wins (page = H1 comparison; both = H3 test: worker + page busy timer)
  {
    const wk = WEBKIT_UA;
    const m = q.get('ukgc') || (wk ? 'worker' : 'off');
    if (m === 'worker' || m === 'page' || m === 'both')
      gcProbe(
        m,
        (info.gc = {}),
        Math.max(1, Math.min(64, parseInt(q.get('ukgcmb'), 10) || 2)) << 20,
        q.get('ukrot') === '0' ? 2 ** 52 : undefined,
      ); // ?ukrot=0 (debug) = no byte rotation
  }
  // item IPAD-JIT (owner 13/12, iPad Safari and XeOS, iPadOS 27.2.1: the tab crashed ~2 s into every start, right after the
  // kernel compiled; the iPhone on the same version and settings booted). The SDK turns its JIT's WebAssembly tail calls off on
  // mobile WebKit, which it tells by "Mobile/" in the user agent (web.mjs: /AppleWebKit/ && /Mobile\// -> no tail calls, or
  // KW_JIT_TAIL=0). iPad Safari sends the desktop (Mac) user agent, without "Mobile/", so it got the tail calls. Here every
  // iPhone/iPad (also the Mac-looking iPad: MacIntel + touch) sets KW_JIT_TAIL=0 in the page and in each engine Worker.
  // ?jittail=1 leaves the SDK's own choice (to show the crash), ?jittail=0 forces it off anywhere.
  // item JITTAIL-IOS: on an iPhone/iPad app.js (`tails`) may decide otherwise: { on, why, note }; null = its rules do not apply.
  {
    const iosDev = IOS_DEV;
    const jt = q.get('jittail');
    // ?jittail=2 forces them on anywhere (JIT-COST B2: the tail-call A/B on the owner's iPhone)
    const tv = jt === '2' || (tails && tails.on) ? '1' : jt === '0' || (jt !== '1' && iosDev) ? '0' : null;
    if (tv) {
      globalThis.KW_JIT_TAIL = tv;
      info.jitTail = tails ? (tails.on ? 'on: ' : 'off: ') + tails.why : tv === '1' ? 'on (?jittail=2)' : 'off';
      let proof = '';
      if (jt) {
        // only when asked: the engine's modules are counted, for the terminal (tailLine) and window.__uk.jitTailProof
        const ch = 'ink-tail-' + Math.random().toString(36).slice(2),
          see = (from) => (s) => {
            if (s.mods || !info.jitTailProof) info.jitTailProof = { from, can: s.can, mods: s.mods, tail: s.tail };
          };
        try {
          tailProof(see('page'));
          new BroadcastChannel(ch).onmessage = (e) => see('worker')(e.data);
          proof = `try{const c=new BroadcastChannel('${ch}');(${tailProof})((s)=>c.postMessage(s))}catch(e){}`;
        } catch (e) {
          info.jitTailProof = { err: String((e && e.message) || e) };
        }
      }
      const B1 = window.Blob;
      window.Blob = class extends B1 {
        constructor(parts, opts) {
          if (
            Array.isArray(parts) &&
            parts.length === 1 &&
            typeof parts[0] === 'string' &&
            parts[0].startsWith('/*unkernel-worker:')
          ) {
            const i = parts[0].indexOf('*/') + 2;
            parts = [parts[0].slice(0, i) + `self.KW_JIT_TAIL='${tv}';` + proof + parts[0].slice(i)];
            info.jitTailWorkers = (info.jitTailWorkers || 0) + 1;
          }
          super(parts, opts);
        }
      };
    } else info.jitTail = jt === '1' ? 'SDK choice (?jittail=1)' : 'SDK choice';
  }
  // the terminal's line about the engine's tail calls: cat /run/inksoc/jittail (written with ?jittail= only)
  const tailLine = () => {
    const p = info.jitTailProof || {},
      n = p.mods || 0;
    return (
      'wasm tail calls: ' +
      (n < 20 ? 'not known yet' + (p.err ? ' (' + p.err + ')' : '') : p.tail ? 'ON' : 'OFF') +
      ' (asked ?jittail=' +
      q.get('jittail') +
      '; this browser ' +
      (p.can ? 'has' : 'does NOT have') +
      ' them; ' +
      (p.tail || 0) +
      ' of the first ' +
      n +
      ' compiled modules use them; engine in the ' +
      (p.from || '?') +
      ')' +
      (tails ? '; the page chose ' + info.jitTail : '')
    );
  };
  // bench/gfxtest: the owner's test of ?vkwin and ?jittail, into /run (RAM, nothing on the disk): `sh /run/gfxtest`
  const putGfxtest = async (me) => {
    const get = (f) =>
      mirrorFetch(new URL('bench/gfxtest/' + f + '?v=1', location.href))
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(f + ' ' + r.status))))
        .then((b) => new Uint8Array(b));
    const put = async (cmd, input) => {
      const r = await me.exec('/bin/busybox', ['sh', '-c', 'B=/bin/busybox; $B mkdir -p /run/inksoc; ' + cmd], {
        user: 'root',
        timeout: 60000,
        input,
      });
      if (r.exitCode) throw new Error((r.stderr || 'exit ' + r.exitCode).trim().slice(0, 200));
    };
    const enc = (s) => new TextEncoder().encode(s),
      tail = async () => {
        if (q.get('jittail')) await put('$B cat > /run/inksoc/jittail', enc(tailLine() + '\n'));
      };
    const [sh, bin] = await Promise.all([get('gfxtest.sh'), get('gfxload.gz')]);
    await put('$B gunzip -c > /run/inksoc/gfxload && $B chmod 755 /run/inksoc/gfxload', bin);
    // why a Vulkan program cannot run here, in words (empty = it can): the driver itself only answers "-9"
    const gpu = !navigator.gpu
      ? 'no WebGPU in this browser: Vulkan programs need it (Safari 26 or newer)'
      : await Promise.race([
          navigator.gpu.requestAdapter().then(
            (a) => (a ? '' : 'WebGPU is there but gives no graphics adapter'),
            (e) => 'WebGPU failed: ' + ((e && e.message) || e),
          ),
          new Promise((r) => setTimeout(() => r('WebGPU did not answer in 5 s'), 5000)),
        ]);
    await put('$B cat > /run/inksoc/gfxgpu', enc(gpu ? gpu.replace(/\s+/g, ' ').slice(0, 160) + '\n' : ''));
    await put(
      '$B cat > /run/inksoc/gfxpage',
      enc(
        'build ' +
          ((/v=(\d+)/.exec(import.meta.url) || [])[1] || '?') +
          ', ?vkwin=' +
          (VKWIN || 'no') +
          ', ?jittail=' +
          (q.get('jittail') || 'no') +
          ', engine in the ' +
          (info.bootUk && info.bootUk.worker ? 'worker' : 'page') +
          '\n' +
          navigator.userAgent.slice(0, 160) +
          '\n',
      ),
    );
    await tail();
    await put('$B cat > /run/gfxtest && $B chmod 755 /run/gfxtest', sh);
    for (const s of [5, 15, 45, 75])
      setTimeout(() => {
        if (vm === me) tail().catch(() => {});
      }, s * 1000);
  };
  const later = []; // messages that need the kernel (store, files, mounts) before it is up
  const PATH = 'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin; ';
  const root = (cmd, args = [], o = {}) =>
    vm.exec('/bin/busybox', ['sh', '-c', PATH + cmd, ...args], { user: 'root', timeout: 120000, ...o });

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
  async function setupWasi() {
    const tw = performance.now();
    const r = await mirrorFetch(OVERLAY);
    if (!r.ok) throw new Error('overlay.tar: HTTP ' + r.status);
    const tar = new Uint8Array(await r.arrayBuffer());
    const sid = (
      crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)
    ).replace(/-/g, '');
    const ws = (info.wasiSteps = { overlay: Math.round(performance.now() - tw) }); // SNAP-WASI-60S: where the time before the host goes (ms)
    const sw = await swReady();
    ws.sw = Math.round(performance.now() - tw);
    // DOOR-CACHE (owner 18/12): a page no service worker controls (XeOS) asks the Hub's server, by this cookie, to let the browser
    // keep the terminal's files without a version (this page, the engine's web.mjs) for a day, so it opens with no internet.
    // A page the service worker controls clears it (its worker keeps the files; updates come at once).
    try {
      document.cookie =
        'inknosw=' +
        (sw ? '; max-age=0' : '1; max-age=31536000') +
        '; path=/; SameSite=Lax' +
        (location.protocol === 'https:' ? '; Secure' : '');
    } catch (e) {}
    if (!vm) return;
    // item BF1: busybox and the system PATH only. A WebAssembly program saved on the disk in /usr/local/bin (a catalog
    // tar, ...) must not run here: until inksoc-uk-setup switches binfmt_misc to inkwasi, unkernel's kwwasi takes it
    // (vsock port 1021, nobody serves it: "Connection reset by peer", iPad 2/12)
    // SNAP-WASI-60S: no network (?net=0, or the device offline): the set-up skips its mawk install (it waited 20-60 s for nothing)
    const NN = q.get('net') === '0' || (typeof navigator !== 'undefined' && navigator.onLine === false) ? 1 : 0;
    const SETUP =
      'NN=' +
      NN +
      '; ZR=' +
      (zram ? 1 : 0) +
      '; SD=' +
      (swapDev || '') +
      '; SM=' +
      swapMB +
      "; SY='" +
      swapWhy.replace(/[^\w .,:()%/-]/g, '') +
      "'; DR=" +
      (info.dataOpfs ? dataRoomMB : -1) +
      '; SW=' +
      (!swap || swapDev || swapWhy || !lock || lock.mode !== 'persistent' ? 0 : 1) +
      '; B=/bin/busybox; D=/run/inksoc-overlay; $B rm -rf $D && $B mkdir -p $D && $B tar -xf - -C $D && ' +
      'PATH=/usr/sbin:/usr/bin:/sbin:/bin INKSOC_ZRAM=$ZR INKSOC_SWAPDEV=$SD INKSOC_SWAPMB=$SM ' +
      'INKSOC_SWAPWHY="$SY" INKSOC_DATAROOM=$DR INKSOC_SWAP=$SW INKSOC_NONET=$NN INKSOC_PAGE_HOST=1 $B sh ' +
      '$D/usr/local/sbin/inksoc-uk-setup $D && $B rm -rf $D';
    let res = await root(SETUP, [], { input: tar });
    if (res.exitCode !== 0 && vm) {
      // once more (a slow disk, a busy guest)
      console.log('inksoc-uk-setup failed, trying again: ' + (res.stderr || res.stdout).trim());
      await new Promise((r) => setTimeout(r, 2000));
      if (!vm) return;
      res = await root(SETUP, [], { input: tar });
    }
    ws.setup = Math.round(performance.now() - tw);
    if (res.exitCode !== 0) throw new Error('inksoc-uk-setup: ' + (res.stderr || res.stdout).trim().split('\n').pop());
    if (!vm) return;
    // item M11d: the mirror list (a few hundred bytes) into the guest, so apk installs stubs for these files
    const ml = await mirrorList().catch((e) => {
      info.mirror = { err: String((e && e.message) || e) };
      return null;
    });
    const mst = (info.mirror = info.mirror || {
      files: ml ? ml.map.size : 0,
      fetched: 0,
      bytes: 0,
      ms: 0,
      bad: 0,
      list: false,
    });
    if (ml && q.get('ukmirror') !== '0') {
      const w = await root('mkdir -p /run/inksoc-mirror && cat > /run/inksoc-mirror/list', [], {
        input: new TextEncoder().encode(ml.text),
      }).catch(() => null);
      mst.list = !!(w && w.exitCode === 0);
    }
    ws.mirror = Math.round(performance.now() - tw);
    if (!vm) return;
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
      const r = await root(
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
        catLoad = root(
          'busybox cat /etc/inksoc/wasm-catalog.local /etc/inksoc/wasm-catalog 2>/dev/null | busybox awk -F ' +
            "'\\t' '!/^#/ && NF > 2 && !($1 in s) { s[$1] = 1; print $1 \" \" $3 }'",
          [],
          { timeout: 20000 },
        ).then(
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
      const r = await root(
        'f=/tmp/.catup.$$; ' +
          env +
          'apk add ' +
          (mirrorOnly ? '' : '--no-mirror ') +
          name +
          ' > $f 2>&1 < /dev/null; rc=$?; tail -n 2 $f; rm -f $f; exit $rc',
        [],
        { timeout: mirrorOnly ? 60000 : 240000 },
      ).catch((e) => ({ exitCode: 1, stdout: String((e && e.message) || e) }));
      const out = (r.stdout || '').trim().split('\n').pop();
      return r.exitCode === 0
        ? { ok: true }
        : { ok: false, msg: out.replace(/^ERROR: /, '').slice(0, 120) || 'offline?' };
    };
    wasi = serveInkWasi(vm.vsock, {
      sid,
      fetchModule,
      catalogSha,
      catalogNow,
      refreshStub,
      profLog: stepProf ? stepProf.log : null,
      ...(+q.get('wasimods') >= 1 && +q.get('wasimods') <= 64 ? { modules: +q.get('wasimods') } : {}),
      prof: /[?&]wasiprof=1/.test(location.search),
      profOut: /[?&]wasiprof=1/.test(location.search) ? (x) => dim(x) : null,
      wasiWorkerUrl: new URL('wasi-worker.js?v=133', location.href).href,
      log: (x) => console.log('[inkwasi] ' + x),
    });
    info.wasi = sw ? 'ready' : 'no service worker';
    // item HOST-WAIT: the guest's grep/sort/gzip/sha*sum dispatcher (inkfast, inksoc-fast) uses the WebAssembly builds only once
    // this host answers (until then BusyBox: dev-check, sha256sum right after a reload failed with 'no WebAssembly host')
    root('touch /run/inksoc-wasi-up').catch(() => {});
    setTimeout(() => {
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
          if (!vm || dead) return;
          if (performance.now() - ioAt < ms) {
            setTimeout(f, 1000);
            return;
          }
          then();
        };
        f();
      };
      const refresh = () =>
        root('INKSOC_MIRROR_ONLY=1 /usr/local/bin/apk wasm-refresh > /dev/null 2>&1 < /dev/null', [], {
          timeout: 600000,
        }).catch(() => {});
      if (mst.list)
        after(4000, () =>
          root('/usr/local/sbin/inksoc-preinstall > /dev/null 2>&1 < /dev/null', [], { timeout: 120000 })
            .catch(() => {})
            .then(() => after(15000, refresh)),
        );
      else after(15000, refresh);
    }, 5000);
    info.wasiMs = Math.round(performance.now() - tw);
    info.inkwasi = wasi.stats;
    // SW-NOTE (owner 18/12): say plainly why, once per start. swReady already reloaded once when a worker was waiting, so here
    // the browser keeps the service worker out (XeOS: WebKit inside an app allows it only for the app's declared sites).
    if (!sw)
      out(
        '\x1b[33m' +
          '[this browser does not let the page run its service worker (apps like XeOS allow it only for sites ' +
          'they list): the terminal keeps its files on this device and needs the internet only to open the page]' +
          '\x1b[0m\r\n',
      ); // a yellow warning line, as the others (owner 18/12)
    // item SH-DEFAULT: /bin/sh = dash (a WebAssembly program, so only now that the host above answers; inksh tests it first and
    // keeps BusyBox on any failure). XEOS-DASH (owner 18/12): also without the service worker (XeOS), so every browser runs
    // the same /bin/sh (owner's iPad, XeOS: realbench 10/10 under dash). Not with ?sh=busybox. The login shell stays BusyBox ash.
    // Without the service worker the page must be cross-origin isolated by the server itself (the Hub sends COOP/COEP; XeOS
    // keeps them): a plain local server without them made dash hang in its self-test (30 s per try), so BusyBox there.
    if (q.get('sh') !== 'busybox' && (sw || self.crossOriginIsolated === true)) {
      const r = await root('/usr/local/bin/inksh auto', [], { timeout: 90000 }).catch((e) => ({
        stdout: '',
        stderr: String((e && e.message) || e),
      }));
      info.sh = ((r.stdout || '') + (r.stderr || '')).trim().split('\n').pop();
      console.log('[inksh] ' + info.sh);
    } else if (vm)
      root(
        'echo "busybox (' +
          (q.get('sh') === 'busybox' ? '?sh=busybox' : 'page not cross-origin isolated') +
          ')" > /run/inksoc-sh',
      ).catch(() => {});
    try {
      const h =
        CONSOLE_USER === 'root'
          ? { stdout: '/root' } /* item ROOT: the console's home */
          : await root('for d in /home/*/; do [ -d "$d" ] && { echo "${d%/}"; exit; }; done; echo /root');
      home = h.stdout.trim() || '/root';
    } catch (e) {}
  }

  /* ☰ Store: the same catalog as apk add; Install / Remove run "apk add/del NAME" as root, not in your shell */
  const st = { q: [], job: null, log: '', done: null };
  async function storeList() {
    const r = await root(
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
  async function keptModules() {
    const r = await root(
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
  async function storeSend() {
    if (!vm || info.wasi === 'starting') {
      emit({ type: 'store', items: null });
      return;
    }
    const busy = st.q.map((j) => j.name);
    if (st.job) busy.unshift(st.job.name);
    let items = [];
    try {
      items = await storeList();
    } catch (e) {}
    emit({
      type: 'store',
      items,
      job: st.job && { op: st.job.op, name: st.job.name },
      busy,
      log: st.log,
      done: st.done,
      ready: !!wasi,
    });
  }
  async function storePump() {
    if (st.job || !st.q.length || !wasi) return;
    const j = (st.job = st.q.shift());
    st.log = '';
    st.done = null;
    storeSend();
    const tick = setInterval(() => {
      root('cat /run/inksoc/store.log 2>/dev/null').then(
        (r) => {
          if (st.job === j && r.stdout !== st.log) {
            st.log = r.stdout;
            storeSend();
          }
        },
        () => {},
      );
    }, 1000);
    let rc = 1;
    try {
      const r = await root(
        'mkdir -p /run/inksoc; INKSOC_PROGRESS=1 apk "$0" "$1" > /run/inksoc/store.log 2>&1 < /dev/null; e=$?; cat /run/inksoc/store.log; exit $e',
        [j.op, j.name],
        { timeout: 1800000 },
      );
      rc = r.exitCode;
      st.log = r.stdout;
    } catch (e) {
      st.log += '\n' + ((e && e.message) || e);
    }
    clearInterval(tick);
    st.done = { op: j.op, name: j.name, rc };
    st.job = null;
    await storeSend();
    storePump();
  }
  async function storeDo(m) {
    if ((m.op !== 'add' && m.op !== 'del') || !/^[A-Za-z0-9._+][A-Za-z0-9._+-]*$/.test(m.name || '')) return;
    const items = await storeList().catch(() => []); // only catalog names (as inksoc-store)
    const it = items.find((x) => x.name === m.name);
    if (!it || (m.op === 'del' && !it.installed)) return;
    st.q.push({ op: m.op, name: m.name });
    storePump();
  }

  /* ☰ Files and the upload button: your files, read and written by small root commands */
  const userPath = (p) => [home, '/root', '/tmp', '/mnt'].some((r) => p.startsWith(r + '/'));
  async function ls(path) {
    // FILES-UI: "~/Output" (inkmenu results) and "~/Inbox" (picked files) are made on first use
    const mk = /^~\/(Output|Inbox)$/.test(path || '');
    if (path && path.startsWith('~/')) path = home + path.slice(1);
    path = (path || home).replace(/\/+$/, '') || '/';
    if (mk) await root('mkdir -p -- "$0" && chown "$(stat -c %u:%g -- "$1")" -- "$0"', [path, home]).catch(() => {});
    let items = [];
    try {
      // stat's separator "/" cannot be in a name
      const r = await root('cd -- "$0" || exit 1; stat -L -c "%F/%s/%n" -- * .[!.]* ..?* 2>/dev/null; exit 0', [path]);
      for (const ln of r.stdout.split('\n')) {
        const a = ln.indexOf('/'),
          b = ln.indexOf('/', a + 1);
        if (a < 0 || b < 0) continue;
        const name = ln.slice(b + 1);
        if (!name) continue;
        items.push(ln.slice(0, a) === 'directory' ? { name, dir: true } : { name, size: +ln.slice(a + 1, b) || 0 });
      }
    } catch (e) {
      items = [];
    }
    items.sort((x, y) => (y.dir ? 1 : 0) - (x.dir ? 1 : 0) || x.name.localeCompare(y.name));
    return { path, items, home };
  }
  async function files(m) {
    if (m.type === 'ls') emit({ type: 'ls', ...(await ls(m.path)) });
    else if (m.type === 'get') {
      // item M14: stdout is collected as Blob pieces (no maxBuffer, no one big Uint8Array)
      let data = null;
      try {
        const L = (x) => console.log('[m14] get ' + x);
        L('spawn');
        // item M14b: a folder is exported as a .tar (busybox tar in the guest), a file as it is
        const isDir =
          (await vm.exec('test', ['-d', m.path], { user: 'root', timeout: 20000 }).catch(() => ({ exitCode: 1 })))
            .exitCode === 0;
        if (isDir) {
          const i = m.path.replace(/\/+$/, '').lastIndexOf('/');
          m.name = m.path.replace(/\/+$/, '').slice(i + 1) + '.tar';
          m.argv = ['tar', ['-C', m.path.slice(0, i) || '/', '-c', '--', m.path.replace(/\/+$/, '').slice(i + 1)]];
        }
        const p = await (m.argv
          ? vm.spawn(m.argv[0], m.argv[1], { user: 'root', pty: false })
          : vm.spawn('cat', ['--', m.path], { user: 'root', pty: false }));
        L('spawned');
        const parts = [],
          rd = p.stdout.getReader(),
          er = p.stderr.getReader();
        p.stdin
          .getWriter()
          .close()
          .catch(() => {}); // like exec(): the program sees EOF on stdin
        er.read().then(
          function f(x) {
            if (!x.done) return er.read().then(f);
          },
          () => {},
        );
        for (;;) {
          const { done, value } = await rd.read();
          if (done) break;
          parts.push(value);
          if (parts.length >= 16) parts.splice(0, parts.length, new Blob(parts));
        }
        L('stdout done, ' + parts.length);
        const end = await p.ended;
        L('ended ' + JSON.stringify(end));
        if (end.type === 'exit' && end.code === 0) data = new Blob(parts);
      } catch (e) {
        console.log('[m14] get failed: ' + ((e && e.message) || e));
      }
      emit({ type: 'file', path: m.path, name: m.name, data, to: m.to });
    } else if (m.type === 'put') {
      if (!m.name.startsWith('/') && home === '/root') {
        // FILE-PICK: a file right after boot, before the set-up found the user's home
        if (CONSOLE_USER !== 'root')
          try {
            const h = await root('for d in /home/*/; do [ -d "$d" ] && { echo "${d%/}"; exit; }; done; echo /root');
            home = h.stdout.trim() || '/root';
          } catch (e) {}
      }
      const p = m.name.startsWith('/') ? m.name : home + '/' + m.name;
      // item M14: a File goes into the guest in 1 MiB slices through a pipe (never whole in memory)
      if (m.file) {
        let ok = false;
        try {
          const pr = await vm.spawn(
            '/bin/busybox',
            [
              'sh',
              '-c',
              PATH +
                'd=$(dirname -- "$0"); n=; [ -d "$d" ] || n=1; mkdir -p -- "$d" && cat > "$0" && chown "$(stat ' +
                '-c %u:%g -- "$1")" -- "$0" && { [ -z "$n" ] || case $d in "$1"/*) chown "$(stat -c %u:%g -- "$1")" -- "$d" ;; esac; }',
              p,
              home,
            ],
            { user: 'root', pty: false },
          );
          pr.stdout.pipeTo(new WritableStream()).catch(() => {});
          pr.stderr.pipeTo(new WritableStream()).catch(() => {});
          const w = pr.stdin.getWriter();
          for (let off = 0; off < m.file.size; off += 1 << 20)
            await w.write(new Uint8Array(await m.file.slice(off, off + (1 << 20)).arrayBuffer()));
          await w.close();
          const end = await pr.ended;
          ok = end.type === 'exit' && end.code === 0;
        } catch (e) {}
        // DISK-RESTORE: Import of a .tar made by Export (one top folder, no '..' or absolute names) unpacks it in one step. A top
        // folder named like the destination goes back to where it came from (root.tar into /root -> /). A file that
        // already exists is kept, never replaced (an old backup cannot overwrite newer work: they go to tar -X;
        // BusyBox tar -k stops at the first one). The .tar copy in Linux is removed
        // when done (the original stays on the device); any other .tar stays as it is.
        let unpack = null;
        if (ok && m.unpack) {
          const r = await root(
            String.raw`l=$(busybox tar -tf "$0") || exit 3; t=$(echo "$l" | busybox sed 's#^\./##' | busybox cut -d/ -f1 | busybox sort -u)
[ -n "$t" ] && [ "$(echo "$t" | busybox wc -l)" = 1 ] && [ "$t" != .. ] && [ "$t" != . ] || exit 4
echo "$l" | busybox grep -qE '(^|/)\.\.(/|$)|^/' && exit 4
d=$(dirname -- "$0"); x=$d; [ "$t" = "$(basename -- "$d")" ] && x=$(dirname -- "$d")
X=$(mktemp) || exit 5; cd -- "$x" || exit 5
echo "$l" | while IFS= read -r f; do case $f in */) ;; *) { [ -e "$f" ] || [ -L "$f" ]; } && echo "$f" ;; esac; done > "$X"
k=$(busybox wc -l < "$X"); e=$(busybox tar -xf "$0" -X "$X" 2>&1); r=$?; rm -f -- "$X"
[ $r = 0 ] || { echo "$e" | busybox tail -1; exit 5; }
rm -f -- "$0"; [ "$x" = / ] && x=; echo "$x/$t"; echo "$k"`,
            [p],
            { timeout: 600000 },
          ).catch(() => null);
          if (r && r.exitCode === 0) {
            const [to, kept] = r.stdout.trim().split('\n');
            unpack = { to, kept: +kept || 0 };
          } else if (r && r.exitCode === 5) unpack = { err: (r.stdout + r.stderr).trim().split('\n').pop() };
        }
        emit({ type: 'put-done', name: m.name, path: p, ok, unpack });
        return;
      }
      await root(
        'mkdir -p -- "$(dirname -- "$0")" && cat > "$0" && chown "$(stat -c %u:%g -- "$1")" -- "$0"',
        [p, home],
        { input: new Uint8Array(m.data), timeout: 600000 },
      ).catch(() => {});
    } else if (m.type === 'rm') {
      const parent = m.path.replace(/\/[^/]*$/, '') || '/';
      let ok = false;
      if (userPath(m.path) && !/(^|\/)\.\.?(\/|$)/.test(m.path))
        ok = await root('rm -rf -- "$0"', [m.path]).then(
          (r) => r.exitCode === 0,
          () => false,
        );
      emit({ type: 'ls', ...(await ls(parent)), removed: ok ? m.path : null });
    }
  }

  /* a folder of this device at /mnt/NAME (item M4: File.slice reads, writes of the changed pieces only) */
  const mounted = new Set();
  async function mount(m) {
    if (!m.src || mounted.has(m.root)) return;
    mounted.add(m.root);
    try {
      const spec = hostMount(m.src, { overlay: !!m.overlay });
      if (spec.fs.overlay) (info.overlays = info.overlays || {})[m.root] = spec.fs; // Save changes (app.js) lists and exports what the guest changed
      await root('mkdir -p -- "$0"', [m.root]);
      await vm.mount(m.root, spec.fs, { readOnly: spec.readOnly });
      info.mounts = [...mounted];
    } catch (e) {
      mounted.delete(m.root);
      dim('[' + m.root + ': could not mount (' + ((e && e.message) || e) + ')]');
    }
  }
  // item XEOS-MEM2: XeOS 2.8.27 shares navigator.deviceMemory and a PressureObserver('memory') (opt-in per site); the page sends
  // {type:'mem', dev, level, relief}. The guest gets /run/inksoc-hostmem (inkcheck prints it); on 'serious'/'critical' (relief, at
  // most once per 30 s) inkwasi lets go of its spare Workers. Not the Linux page cache: WebAssembly memory never
  // shrinks (nothing goes back to the device), and a drop_caches here left the next WebAssembly programs stuck (test xeos-mem2).
  let memAt = -1e9,
    memLater = null,
    memQ = Promise.resolve(); // memLater: the last message that came before the guest setup ended
  // one memory message at a time: two root commands at once (critical, then serious 1 s later) left the guest shell stuck
  function hostMem(m) {
    memQ = memQ.then(() => hostMem1(m)).catch(() => {});
  }
  async function hostMem1(m) {
    if (!vm || !setupDone) {
      memLater = m;
      return;
    }
    (info.memLog = info.memLog || []).push([m.level, m.relief ? 1 : 0, Math.round(performance.now() - memAt)]);
    const lvl = ['nominal', 'fair', 'serious', 'critical'].includes(m.level) ? m.level : 'unknown',
      dev = +m.dev > 0 ? m.dev + ' GB' : '?';
    let extra = '';
    if (m.relief && (lvl === 'serious' || lvl === 'critical') && performance.now() - memAt > 30000) {
      memAt = performance.now();
      const t = wasi && wasi.trim ? wasi.trim() : { workers: 0 };
      info.memRelief = (info.memRelief || 0) + 1;
      info.memTrim = t;
      extra = ` relief=${info.memRelief} (spare workers ${t.workers})`;
    }
    await root('printf "device=%s pressure=%s%s\n" "$0" "$1" "$2" > /run/inksoc-hostmem', [dev, lvl, extra]).catch(
      () => {},
    );
  }
  function handle(m) {
    if (m.type === 'store') storeSend();
    else if (m.type === 'store-do') storeDo(m);
    else if (m.type === 'mount') mount(m);
    else files(m);
  }

  // item BF1: the saved disk failed: Linux again with /data as a copy in memory (once); false when that is not possible
  function restartInMemory(why) {
    if (memData || dead || !vm || !lock || lock.mode !== 'persistent' || !startMsg) return false;
    memData = true;
    info.diskMode = 'memory';
    let tag = null;
    try {
      tag = localStorage.getItem('uk-disk-engine');
    } catch (e) {}
    dim(
      '[' +
        why +
        (tag === UK_VERSION
          ? ''
          : ' (this disk was saved by ' + (tag ? 'unkernel ' + tag : 'unkernel 0.2.0 or older') + ')') +
        ']',
    );
    dim(
      '[Restarting Linux with /data as a copy in memory: the WebAssembly catalog works, but changes in this tab ' +
        'are NOT saved. Your saved disk is left as it was. If this repeats: Files window to copy your files out, then Settings, Erase, to reset the disk.]',
    );
    const old = vm;
    vm = null;
    setupDone = false;
    if (wasi) {
      wasi.close();
      wasi = null;
    }
    if (lock) {
      lock.release();
      lock = null;
    }
    try {
      Promise.resolve(old.stop()).catch(() => {});
    } catch (e) {}
    info.wasi = 'starting';
    begin(startMsg);
    return true;
  }
  function diskError(i, e) {
    const why = (e && (e.name ? e.name + ': ' : '') + (e.message || e)) || 'unknown error';
    if (swapIdx.includes(i)) {
      (info.swapErrors = info.swapErrors || []).push(why);
      console.log('[host] swap disk error: ' + why);
      return;
    } // item S3: not /data
    (info.diskErrors = info.diskErrors || []).push(why);
    console.log('[host] data disk error: ' + why);
    if (info.diskErrors.length > 1) return; // one message
    // item DATA-OPFS: the browser's storage quota, not a broken disk: say so plainly
    if (/quota/i.test(why)) {
      dim(
        "[This browser's storage for this site is full (" +
          why +
          '). /data cannot save more: delete big files (rm) or free space on the device.]',
      );
      return;
    }
    if (!setupDone && restartInMemory('The saved disk (/data) could not be written: ' + why)) return;
    dim(
      '[The saved disk (/data) could not be written: ' +
        why +
        '. Changes from now on may stay in memory only; the Files window copies files out.]',
    );
  }

  async function begin(m) {
    started = true;
    startMsg = m;
    size = { cols: m.cols || 80, rows: m.rows || 24 };
    const sup = await checkSupport().catch((e) => ({ ok: false, problems: [String((e && e.message) || e)] }));
    if (!sup.ok) {
      const why = sup.problems.join('; ');
      noSupport(why);
      out('\x1b[33mThis browser cannot run the unkernel engine: ' + why + '\x1b[0m\r\n');
      emit({ type: 'done', boot: true, error: 'no JSPI in this browser' });
      return;
    }
    if (tails && tails.note) out('\x1b[33m[' + tails.note + ']\x1b[0m\r\n');
    if (TESTPAGE)
      out(
        '\x1b[33m[Test page: a temporary, empty Linux in memory. Your saved Linux and its files are safe and ' +
          'not used here: open the normal address to get back to them.]\x1b[0m\r\n',
      );
    status('[ .. ] Checked browser features (' + Math.round(performance.now() - t0) + ' ms)');
    // item R4: the Turnstile check for our relay runs while the swap and disks are prepared (awaited at the relay pick)
    if (m.network !== 'off' && q.get('net') !== '0')
      for (const u of relayFromQuery(q.get('wisp')).list) if (ownRelay(u)) relayWithToken(u).catch(() => {});
    // Settings (app.js, start message `uk`): cores, memory, disk size, relays; the address (?mem=, ?net=0, ?wisp=) wins
    const uk = m.uk || {};
    // swap (items S2/S3): Settings > Memory > Swap (app.js swapOn(), on by default); ?swap=0 / ?swap=1 wins
    swap = q.get('swap') ? q.get('swap') !== '0' : !!uk.swap;
    // zram (item S3a): compressed swap in the guest RAM, the default in WebKit (app.js zramOn()); ?zram=0/1 wins
    zram = q.get('zram') ? q.get('zram') !== '0' : !!uk.zram;
    // iOS/iPadOS WebKit: never above 1024 MB of real RAM (the tab is killed far above it); the rest of a big program goes to the
    // guest swap file on /data (item S2: kernel with CONFIG_SWAP, inksoc-uk-setup)
    // item S3a/S3 retake: in WebKit (iPad crashes the page near 1 GB) guest RAM at most 384 MB (idle base + guest < 1000 MB); zram gives programs more room
    const IOS = IOS_DEV,
      WEBKIT = WEBKIT_UA;
    // items TAB-LIMIT, DANGER-RAM (owner 15/12): measured tab limits on Safari 27.3 are ~2 GB (iPhone 17 Pro Max) and ~3 GB (iPad A16);
    // WebKit is no longer capped at 384 MB: the user picks the RAM in Settings > Danger zone (default 320 MB, app.js), or ?mem= for tests
    let mem = Math.max(128, Math.min(4096, parseInt(q.get('mem'), 10) || uk.mem || 384));
    let cpus = Math.max(1, Math.min(8, uk.cpus || 1));
    // TERM-SNAP: a saved session is offered first (the page asks; ?ukrestore=1 says yes, ?ukrestore=0 skips it). Continuing
    // needs the same memory and cores as when it was saved.
    let restoring = null;
    // CLEANUP-STORAGE: storage access can throw (cookies blocked: SecurityError); unguarded here it stopped the boot for good
    const noRestore = () => {
      try {
        return !!sessionStorage.getItem('uk-norestore');
      } catch (e) {
        return false;
      }
    };
    if (
      !JIT2 &&
      q.get('ukrestore') !== '0' &&
      q.get('data') !== '0' &&
      navigator.storage &&
      navigator.storage.getDirectory &&
      !noRestore()
    ) {
      const meta = await snapMeta();
      if (meta) {
        const yes =
          q.get('ukrestore') === '1'
            ? true
            : await new Promise((res) => {
                snapAnswer = res;
                emit({ type: 'snap-ask', at: meta.at });
              });
        if (yes) {
          restoring = meta;
          mem = meta.mem;
          cpus = meta.cpus;
          info.restoring = { at: meta.at, mb: Math.round(meta.bytes / MiB) };
        } else await snapDrop();
      } else info.snapPartial = await snapPartialDrop();
    }
    try {
      sessionStorage.removeItem('uk-norestore');
    } catch (e) {}
    // test (owner 29/11): ?smp=1 runs the kernel in Web Workers, as unkernel.dev does for more than 1 CPU (needs a
    // cross-origin isolated page, as the Hub). Without it the kernel runs in the page and gets 1 CPU (iPad: nproc 1).
    // Cores > 1 = the kernel in Web Workers (iPad 29/11: 2 awk at once 23.5 s vs ~35 s in the page; one task alone ~20%
    // slower, 19.6 vs ~16 s). Cores = 1 = in the page, the fastest for one task. ?smp=0 forces the page.
    const SMP = q.get('smp') !== '0' && cpus > 1 && self.crossOriginIsolated === true;
    // item S3: the swap DISK (WebKit, where the swap file on /data left ~1 byte of page memory per byte swapped, S2/T1):
    // an SDK disk kept in this browser's private file system (OPFS). Its synchronous file handles exist only in a worker,
    // so with it the kernel runs in a Web Worker (1 CPU is enough, no isolation needed): each swap write then goes from the
    // guest memory straight to the file, synchronously (no buffer per write, and no write waits for the page's event loop:
    // in the page a 3 GB program was OOM-killed, T1). Size: Settings > Memory (default 8 GB); ?swapdisk=0/1 and ?swapgb=N win.
    const sdq = q.get('swapdisk');
    const wantDisk =
      swap &&
      (sdq ? sdq !== '0' : WEBKIT) &&
      q.get('data') !== '0' &&
      !!(navigator.storage && navigator.storage.getDirectory);
    const swapGiB = Math.max(1, Math.min(32, parseInt(q.get('swapgb'), 10) || uk.swapGiB || 8));
    swapMB = swapGiB * 1024;
    let swapFreed = 0;
    // TERM-SNAP: continuing needs the swap disk of the saved session as it was, so it is not cleaned at this boot
    if (wantDisk && !restoring) {
      const left = await swapClean(0).catch(() => []);
      info.swapCleanLeft = left.length;
      swapFreed = left.freed || 0;
      try {
        const h = JSON.parse(localStorage.getItem('inksoc-swap-last') || 'null');
        localStorage.removeItem('inksoc-swap-last');
        if (h && Date.now() - h.at < 3600000) swapFreed = Math.max(swapFreed, (h.mb || 0) * MiB);
      } catch (e) {}
    } // item S4: before the plan counts the usage (old swap files are garbage)
    // item SWAP-SHRINK: with the swap disk off (Settings swap off, ?swapdisk=0, a non-WebKit browser) the old swap files of an
    // earlier session were never removed (iPad XeOS: 14.49 GB kept after memtest 11G with swap then turned off). Remove them
    // here too; a file still open by another tab stays (removeEntry fails) and is tried again next boot.
    if (!wantDisk && q.get('data') !== '0' && navigator.storage && navigator.storage.getDirectory) {
      const gone = await swapClean(0).catch(() => null);
      if (gone && gone.freed >= 64 * MiB)
        dim('[old swap files removed: ' + Math.round(gone.freed / MiB) + ' MB given back to this device]');
      info.swapCleanOff = gone ? Math.round((gone.freed || 0) / MiB) : -1;
    }
    const plan = wantDisk ? await swapPlan(swapMB, swapFreed) : null;
    if (plan) {
      swapMB = plan.mb;
      swapWhy = plan.why;
      try {
        localStorage.setItem('inksoc-swap-last', JSON.stringify({ mb: plan.mb, at: Date.now() }));
      } catch (e) {} // item S4: the previous session's swap files are gone but WebKit's estimate() lags; next boot subtracts this
      try {
        localStorage.setItem('inksoc-swap-eff', JSON.stringify(Object.assign({ at: Date.now() }, plan)));
      } catch (e) {} // Settings > Memory shows it
    }
    // no OPFS (private window, ...): the S2 swap file on /data, capped by the same quota plan (INKSOC_SWAPMB)
    let swapSpecs =
      restoring && restoring.swap && restoring.swap.length
        ? restoring.swap.map((x) => ({
            kind: 'data',
            backend: 'opfs',
            mode: 'persistent',
            name: x.name,
            version: 'v1',
            template: swapTemplate(x.size),
            size: x.size,
          }))
        : plan && plan.mb >= 64
          ? await swapDisks(plan.mb).catch((e) => {
              const n = swapFailNotice(e, plan, mem);
              info.privateTab = n.priv;
              dim(n.text);
              swapWhy = '';
              return null;
            })
          : null;
    if (plan && plan.mb < 64) {
      swapWhy = 'only ' + plan.mb + ' MB left: ' + plan.why;
      dim('[no swap disk: ' + swapWhy + '; zram only]');
    }
    swapDev = swapSpecs ? swapSpecs[0].size / 512 : 0;
    info.swapSpecs = swapSpecs ? swapSpecs.map((x) => ({ name: x.name, size: x.size })) : [];
    // item DATA-OPFS2: /data in OPFS (kwdisk/kwdata-v1) instead of IndexedDB, by default in WebKit (Safari, iPad, iPhone).
    // STAB-BIG [CI-WebKit]: 1 GB written to ~ on the IndexedDB disk = page 4.1-5.6 GB, 2-3.5 MB/s, then a read-only remount;
    // in OPFS 0.7-1.0 GB, 18-31 MB/s. An existing IndexedDB disk is moved first (the SDK's migrateDataDisk, in a worker, after
    // the lock below). ?dataopfs=1 forces OPFS (Chromium too), ?dataopfs=0 keeps IndexedDB. The OPFS disk needs the kernel in a Worker.
    const dq = q.get('dataopfs');
    const opfsData =
      q.get('data') !== '0' &&
      !!(navigator.storage && navigator.storage.getDirectory) &&
      (dq === '1' || (dq !== '0' && WEBKIT));
    // item DATA-OPFS: the browser may let this site store less than /data shows free (CI WebKit: ~1-2 GB; past it a write
    // fails with QuotaExceededError and ext4 remounts /data read-only). The guest gets the room in MB (INKSOC_DATAROOM) and
    // holds the rest in a reserve file, so a big write ends with "No space left on device" and /data stays writable.
    dataRoomMB = opfsData ? await dataRoom(plan, swapSpecs ? plan.mb : 0) : -1; // the OPFS disk only (IndexedDB has its own limits)
    info.dataRoom = dataRoomMB;
    // ?ukworker=1: in a Worker also with ?data=0, so a test page without the saved disk runs as Safari's normal page does
    const WORKER = SMP || !!swapSpecs || opfsData || q.get('ukworker') === '1';
    // one summary line when Linux is up (onUserspace): CPUs, memory, swap
    machine =
      'Machine: ' +
      cpus +
      (cpus > 1 ? ' CPUs, ' : ' CPU, ') +
      mem +
      ' MiB of memory' +
      (swapMB > 0 && swapDev !== 0
        ? ', swap ' + (swapMB >= 1024 ? Math.round(swapMB / 1024) + ' GB' : swapMB + ' MB')
        : '') +
      (cpus > 1 && !SMP ? ' (1 CPU used: more need an isolated page)' : '') +
      (swapWhy && swapWhy !== 'the setting' ? ' (swap capped: ' + swapWhy + ')' : '');
    status('[ .. ] Starting Linux');
    info.bootStep = 'relay'; // BOOT-TRACE2: the step the page was in (app.js saves info every 500 ms)
    // item R1: own relay first, then anura.pro, then the public mercurywork relay (the old Hub relay stays out)
    let net;
    if (m.network !== 'off' && q.get('net') !== '0') {
      const relay = relayFromQuery(q.get('wisp'));
      if (relay.rejected) dim('[network: ?wisp= ignored, only wss:// relays are accepted; using the default relay]');
      if (relay.custom) {
        dim('[network: custom relay ' + relay.host + ' (from the address)]');
        relayBanner(relay.host);
      }
      // item BOOT-4G: the kernel does not wait for the relay check. Token (R4) and probe (R1) run in parallel with the other boot
      // steps; if they are not done within NET_WAIT_MS (slow 4G: Turnstile script + POST /token + WebSocket probes), boot with the
      // public relays (the SDK connects on first use; in this order since APK-SLOW, tools/patch-unkernel-relay.mjs)
      // and leave our relay for the next start. Offline: fails fast as before.
      let live = true;
      const decide = tokenizeRelays(relay.list, (why) => {
        // item R4
        info.relayToken = why ? 'fail: ' + why : 'ok';
        if (why && live) dim('[network: own relay check failed (' + why + '), trying the next]');
      }).then((list) => pickRelay(list));
      decide.catch(() => {});
      let pick = await Promise.race([decide, new Promise((r) => setTimeout(() => r(null), NET_WAIT_MS))]);
      info.relayWaitMs = Math.round(performance.now() - t0);
      if (!pick) {
        live = false;
        info.relayLate = true;
        pick = { url: ANURA_WISP, servers: [ANURA_WISP, PUBLIC_WISP], skipped: [] };
        console.log('[network: relay check still running, starting with the public relays]');
      }
      for (const u of pick.skipped) dim('[network: relay ' + new URL(u).host + ' did not answer, trying the next]');
      if (pick.skipped.length) info.relaySkipped = pick.skipped.map(bare);
      info.relay = bare(pick.url);
      try {
        const nl = document.getElementById('net-label');
        if (nl) nl.textContent = relayLabel(bare(pick.url));
      } catch (e) {}
      // item NET-DROP: the public relays stay behind ours for the whole session, not only at the start: a relay that dies or refuses
      // later is passed over (the list is an order, APK-SLOW). A relay from the address stays alone: it was chosen on purpose.
      const servers =
        pick.servers ||
        (relay.list.length > 1
          ? [
              pick.url,
              ...[ANURA_WISP, PUBLIC_WISP].filter((u) => relay.list.indexOf(u) > relay.list.indexOf(bare(pick.url))),
            ]
          : [pick.url]);
      let relayOn = bare(pick.url);
      const relayEvent = (v) => {
        // relaymux.js: the last 30 changes, for the Network card and window.__uk
        (info.relayLog ||= []).push(v);
        if (info.relayLog.length > 30) info.relayLog.shift();
        if (info.gc) info.gc.relay = info.relayLog;
        if (v.ev === 'connected') info.relay = v.relay;
        try {
          const h = (u) => new URL(u).host,
            bad = info.relayLog.filter((x) => !(x.ev === 'connected' || x.why === 'changed')).slice(-3);
          const nl = document.getElementById('net-label');
          if (nl) nl.textContent = relayLabel(info.relay);
          const el = document.getElementById('net-log');
          if (el) {
            el.hidden = !bad.length;
            el.textContent =
              'Relay now: ' +
              h(info.relay) +
              '. Last problems: ' +
              bad
                .map(
                  (x) =>
                    new Date(x.at).toTimeString().slice(0, 8) +
                    ' ' +
                    h(x.relay) +
                    ' ' +
                    x.ev +
                    (x.code ? ' ' + x.code : '') +
                    (x.why ? ' (' + x.why + ')' : ''),
                )
                .join('; ');
          }
          if (v.ev === 'connected' && v.relay !== relayOn) {
            relayOn = v.relay;
            dim('\r\n[network: now through ' + h(v.relay) + ']');
          }
        } catch (e) {}
      };
      net = { kind: 'net', backend: { kind: 'wisp', servers } };
      relayMux({ urls: servers, own: OWN_RELAY_HOST.source, max: 20, tick: +q.get('uktick') || 0 }); // ?uktick= (tests): the watch's step in ms
      try {
        new BroadcastChannel('inksoc-gc').addEventListener('message', (e) => {
          if (e.data && e.data.relayEv) relayEvent(e.data.relayEv);
        });
      } catch (e) {}
      // item NET-FIX: the kernel Worker closes a relay session after ~96 MB when idle (gcprobe.js) and the SDK reopens it with the
      // URL it was given, whose token (R4) expires in 10 min: keep a fresh tokened URL there (relayWithToken renews 60 s before expiry)
      if (ownRelay(bare(pick.url))) {
        let bc = null;
        try {
          bc = new BroadcastChannel('inksoc-gc');
        } catch (e) {}
        // NET-DROP: asked every 120 s, so a token with less than 200 s left is renewed now (60 s left a hole of up to a minute)
        const fresh = () =>
          relayWithToken(bare(pick.url), 200).then(
            (u) => {
              info.relayToken = 'ok';
              if (bc) bc.postMessage({ relayUrl: u });
            },
            (e) => {
              info.relayToken = 'fail: ' + String((e && e.message) || e);
            },
          );
        // item APK-RESUME: a socket the relay closed before it said anything (expired/refused token) asks for a new token now (cache kept when still valid)
        if (bc) {
          fresh();
          setInterval(fresh, 120000);
          let nf = 0;
          bc.addEventListener('message', (e) => {
            if (e.data && e.data.needFresh && Date.now() - nf > 20000) {
              nf = Date.now();
              relayTokens.delete(bare(pick.url));
              relayFails.delete(bare(pick.url));
              fresh();
            }
          });
        }
      }
    }
    const disks = [];
    if (q.get('data') !== '0') {
      info.bootStep = 'dataLock';
      const tl = performance.now();
      lock = memData ? { mode: 'snapshot', release() {} } : await dataLock(restoring ? 15000 : LOCK_WAIT_MS);
      if (restoring) {
        info.restoring.lockMs = Math.round(performance.now() - tl);
        info.restoring.lock = lock.mode;
        if (lock.mode !== 'persistent') {
          // another tab owns the disks: the saved session cannot be continued safely here
          out(
            '\r\n\x1b[33m[The saved session is open in another tab. Starting fresh here; your files are kept.]\x1b[0m\r\n',
          );
          try {
            sessionStorage.setItem('uk-norestore', '1');
          } catch (e) {}
          setTimeout(() => location.reload(), 2500);
          return;
        }
      }
      info.bootStep = 'dataToOpfs ' + lock.mode;
      // in memory (another tab, or BF1): a copy of the saved disk when it is at most 256 MiB, else a fresh /data
      const disk = {
        kind: 'data',
        template: 'bundled',
        mode: lock.mode,
        ...(lock.mode !== 'persistent' ? { snapshotLimit: 268435456 } : {}),
      };
      if (uk.diskGiB > 0) disk.size = uk.diskGiB * 1073741824; // the saved disk only grows (unkernel relabels it, the guest resizes its file system)
      // item DATA-OPFS/DATA-OPFS2: /data in OPFS (written from the kernel Worker, no page copy of the written blocks); needs the
      // persistent lock (OPFS has no in-memory copy mode). dataToOpfs moves a saved IndexedDB disk first.
      if (opfsData && lock.mode === 'persistent' && (await dataToOpfs(dim))) {
        disk.backend = 'opfs';
        disk.waitMs = DATA_OPEN_WAIT_MS;
        info.dataOpfs = true;
      }
      disks.push(disk);
      // TAB-WARN (owner 10/12: one Safari tab per terminal): yellow, not dim, and what it means for the person's work
      if (lock.mode !== 'persistent' && !memData)
        out(
          '\x1b[33m[This terminal is already open in another tab: that tab keeps your saved disk. Changes made ' +
            'in THIS tab are NOT saved. Close the other tab and reload this one to work on your saved files.]\x1b[0m\r\n',
        );
    }
    swapIdx = swapSpecs ? swapSpecs.map((x, k) => disks.length + k) : [];
    if (swapSpecs) disks.push(...swapSpecs); // after /data: the guest finds them by their size (inksoc-uk-setup)
    info.swap = Object.assign({ disk: swapSpecs ? swapSpecs.length : 0, worker: WORKER, zram }, plan || {});
    info.bootStep = 'createKernel';
    info.bootDisks = disks.map((d) => ({
      kind: d.kind,
      backend: d.backend || '',
      size: d.size ? Math.round(d.size / MiB) : 0,
      mode: d.mode || '',
    }));
    info.bootUk = { mem, cpus, worker: WORKER, smp: SMP, diskGiB: uk.diskGiB || 0, swapGiB, swapMB, zram, dataRoomMB };
    let last = '';
    // kernel log lines go to the browser console (important ones also to the terminal, dim); programs' output to xterm
    const router = new ConsoleRouter({
      onKernelLine: (line, { important }) => {
        console.log('[kernel] ' + line);
        const kl = info.klog || (info.klog = []);
        kl.push(Math.round(performance.now() - t0) + ' ' + line.slice(0, 110));
        if (kl.length > 40) kl.shift(); /* BOOT-TRACE2: the last kernel lines */
        if (important && !/: detected capacity change from|Adding \d+k swap on/.test(line)) dim(line);
      }, // zram/disk size and swap-on notes: console only
      onUserOutput: (text) => out(text),
      onUserspace: (why) => {
        info.userspace = [why, Math.round(performance.now() - t0)];
        dim('[ OK ] Started Linux (' + info.userspace[1] + ' ms) · ' + machine);
      },
    });
    // ?ukfail=1 (tests): a boot that fails; ?uktimeout=MS (default 300000): a boot slower than that counts as failed
    const limit = Math.max(1000, parseInt(q.get('uktimeout'), 10) || 300000);
    let timer = null;
    let restore,
      restoredBoot = false; // restoredBoot: the machine came from a saved session (the snapshot itself is let go once it runs)
    if (restoring) {
      const tr = performance.now();
      try {
        restore = await snapLoad();
        info.restoring.loadMs = Math.round(performance.now() - tr);
      } catch (e) {
        restoring = null;
        restore = undefined;
        dim('[the saved session could not be read (' + ((e && e.message) || e) + '): starting fresh]');
        await snapDrop();
      }
    }
    // GAME-SOUND: the engine refuses a saved session when the devices differ, so a continued one keeps the sound card it was saved with
    // (snap.json `snd`; saved by an older version, without it: no sound card), as mem and cpus; ?snd= counts at the next fresh start
    const sndAsk = q.get('snd') === '1',
      snd = restoring ? restoring.snd === true : sndAsk;
    // DOOR-CACHE: with no service worker (XeOS) the SDK read the Alpine image in pieces from the internet at every start
    // (its range reads revalidate). Here the whole image (4 MB) comes from the page's mirror (mirrorFetch) and the SDK reads
    // its pieces from memory. Known by its SHA-256 (SNAP-SHA), so a saved session fits either way. ?ukblob=0: the network.
    // ETAG-BOOT (22/12): ignoreValidator, because GitHub Pages' servers give the same bytes different ETags (each server's own file time).
    // The SDK took that for a changed image, and a first visit started in the base shell ("/bin/sh does not run"). ?v= names the bytes.
    let distroUrl = DISTRO;
    if (!(navigator.serviceWorker && navigator.serviceWorker.controller) && q.get('ukblob') !== '0') {
      try {
        const r = await mirrorFetch(DISTRO);
        if (r.ok && r.status === 200) {
          distroUrl = URL.createObjectURL(await r.blob());
          info.distroMirror = true;
        }
      } catch (e) {
        info.distroMirror = 'no: ' + ((e && e.message) || e);
      }
    }
    // item VK-ERR (owner's iPhone 20/12: GZDoom's pipeline 82 "Failed to compile the shader source, generated metal" - the
    // reason is at the end of a long message, past the terminal line's 300 characters): the compiler's error lines go to
    // the terminal, and the whole message (the generated Metal source too) to /tmp/kwvk-error.txt in the guest (RAM)
    let vkErrN = 0;
    const vkShaderError = (s) => {
      const errs = s
        .split('\n')
        .filter((l) => /error/i.test(l) && !/^\s*\/\//.test(l))
        .slice(0, 6);
      for (const l of errs) dim('  ' + l.trim().slice(0, 240));
      if (++vkErrN > 10 || !vm) return;
      const body = new TextEncoder().encode('===== ' + new Date().toISOString() + ' =====\n' + s + '\n');
      vm.exec('/bin/busybox', ['sh', '-c', 'cat >> /tmp/kwvk-error.txt'], {
        user: 'root',
        timeout: 20000,
        input: body,
      }).catch(() => {});
      if (vkErrN === 1) dim('[vk] the whole message (with the generated shader source): /tmp/kwvk-error.txt');
    };
    // VK-ERR2 (owner's iPhone 20/12: the guest's log line stops at "generated metal:", the reason never reaches the guest):
    // catch WebGPU's own pipeline errors on this page (the engine's renderer runs here) with the WGSL of the shaders involved
    if (q.get('vk') === '1' && self.GPUDevice && !self.__inkVkWrap) {
      self.__inkVkWrap = true;
      const P = GPUDevice.prototype,
        codes = new WeakMap();
      let last = null;
      const wgsl = (d) =>
        [
          ['vertex', d && d.vertex],
          ['fragment', d && d.fragment],
          ['compute', d && d.compute],
        ]
          .filter((x) => x[1] && x[1].module)
          .map(
            ([k, x]) =>
              '----- WGSL ' + k + ' (entry ' + (x.entryPoint || '-') + ') -----\n' + (codes.get(x.module) || '?'),
          )
          .join('\n');
      const note = (msg, d) => {
        msg = String(msg || '');
        if (/compile|shader|metal|pipeline/i.test(msg)) vkShaderError('[page] ' + msg + '\n' + wgsl(d || last));
      };
      const clip = q.get('vkclip') === 'strip' || (q.get('vkclip') !== 'keep' && WEBKIT_UA);
      let clipSaid = false;
      const cs = P.createShaderModule;
      P.createShaderModule = function (d) {
        if (clip && d && typeof d.code === 'string' && d.code.indexOf('clip_distances') >= 0) {
          try {
            const c = stripClipDistances(d.code);
            if (c !== d.code) {
              d = { ...d, code: c };
              if (!clipSaid) {
                clipSaid = true;
                dim(
                  '[vk] this browser compiles shader clip planes wrong: they are left out (portals and mirrors in some games may show extra parts)',
                );
              }
            }
          } catch (e) {}
        }
        const m = cs.call(this, d);
        try {
          codes.set(m, d.code);
        } catch (e) {}
        return m;
      };
      const cr = P.createRenderPipeline;
      P.createRenderPipeline = function (d) {
        last = d;
        return cr.call(this, d);
      };
      const cc = P.createComputePipeline;
      P.createComputePipeline = function (d) {
        last = d;
        return cc.call(this, d);
      };
      const ca = P.createRenderPipelineAsync;
      if (ca)
        P.createRenderPipelineAsync = function (d) {
          return ca.call(this, d).catch((e) => {
            note(e && e.message, d);
            throw e;
          });
        };
      const pe = P.popErrorScope;
      P.popErrorScope = function () {
        return pe.call(this).then((e) => {
          if (e) note(e.message);
          return e;
        });
      };
    }
    const yieldsNow = WORKER ? null : pageYields();
    try {
      if (q.get('ukfail') === '1') throw new Error('boot failure forced by ?ukfail=1');
      vm = await Promise.race([
        createKernel({
          kernel: KERNEL,
          distro: { kind: 'http', url: distroUrl, readOnly: true, sha256: DISTRO_SHA, ignoreValidator: true },
          memoryMiB: mem,
          net,
          disks,
          worker: WORKER,
          ...(cpus > 1 ? { cpus } : {}),
          // item VK-ON (owner 20/12): ?vk=1 gives the guest the engine's Vulkan (its ICD libvulkan_kw.so sends the calls over vsock to a
          // WebGPU renderer on this page; shaders become WGSL through vendor/unkernel/kwvk-naga.wasm, loaded on the first Vulkan program)
          ...(q.get('vk') === '1' ? { vk: true } : {}),
          ...(VKWIN ? { vsock: { bufferSize: VKWIN << 20 } } : {}), // ICD-VKWIN
          // item DISP-WL: ?wl=1 shares the guest's memory exports with the page (kwshm: Wayland apps' buffers, read in place by wl.js)
          ...(q.get('wl') === '1' ? { shm: true } : {}),
          // PERF-CPU (owner 21/12, GZDoom at 6 fps with the guest CPU busy): ?ukprof=1 turns on the engine's sampler (kw_prof);
          // window.__uk.profile() gives { text, report }: CPU by command, file and code page (game / kernel / Vulkan bridge)
          ...(q.get('ukprof') === '1' ? { profile: true } : {}),
          // ?ukjit=0: no JIT (every guest instruction interpreted), to measure what the JIT gives (PERF-CPU); ARCHITECTURE lists it
          ...(q.get('ukjit') === '0' ? { jit: false } : {}),
          // GAME-SOUND: ?snd=1 gives the guest the engine's sound card (ALSA) and plays it with the engine's Web Audio sink (createAudioOut:
          // starts at the first tap/key); window.__uk.sound counts what reaches the page (chunks, frames, non-silent frames) for the CI test
          ...(snd
            ? {
                sound: ((o) => {
                  const c = (info.sound = { out: o, chunks: 0, frames: 0, loud: 0, rate: 0 });
                  return {
                    rate: o.rate,
                    onState: (st, ev) => o.onState(st, ev),
                    onChunk: (ch) => {
                      c.chunks++;
                      c.frames += ch.frames;
                      c.rate = ch.format.rate;
                      if (ch.data.some((x) => x !== 0)) c.loud += ch.frames;
                      return o.onChunk(ch);
                    },
                  };
                })(createAudioOut({ log: (m) => console.log(m) })),
              }
            : {}),
          cmdline:
            BOOT_CMDLINE +
            ' kw.user=' +
            CONSOLE_USER +
            tzArgs() +
            (q.get('wl') === '1' ? ' kw.wayland=1' : '') +
            jit2Args() +
            // DISP-WL: kw-wayland.sh gives shells the Wayland session // item ROOT (owner 6/12): the console opens as
            // root; TZ: the browser's time zone
            (VKWIN ? ' kw.vkwin=' + VKWIN : ''),
          consoleSize: size,
          ...(restore ? { restore } : {}),
          onOutput: (b) => {
            ioAt = performance.now();
            router.write(b);
            if (stepProf) stepProf.out(b);
          },
          onDiskError: diskError,
          onProgress: (p) => {
            bootLine(p, last);
            if (p.stage !== last) {
              last = p.stage;
              info.stages.push([p.stage, Math.round(performance.now() - t0)]);
            }
          },
          // item WL-WEBKIT: with ?vk=1 / ?wl=1 the engine's Vulkan lines also go to the terminal (dim), so a device run shows why a
          // window failed (owner iPhone 20/12: "kwvk: device lost: the host closed the link" at wland vkcube)
          log: (s) => {
            console.log(s);
            if (/kwdisk:kwdata\S*: (\w+ on open|opened after)/.test(s)) {
              (info.dataOpen = info.dataOpen || []).push(String(s).slice(0, 160));
              if (!(q.get('vk') === '1' || q.get('wl') === '1')) dim(String(s).slice(0, 160));
            }
            if (/data disk: not attached persistently/.test(s)) {
              const n = dataLostNotice(String(s));
              info.dataNotAttached = n.why.slice(0, 300);
              out('\x1b[33m[' + n.text + ']\x1b[0m\r\n');
            }
            if (
              (q.get('vk') === '1' || q.get('wl') === '1') &&
              /\[(host|vk)\] (vk|kwvk)?/.test(s) &&
              /vk|lost|fail|error|renderer|present/i.test(s)
            ) {
              dim(String(s).slice(0, 300));
              if (/compile|shader/i.test(s) && !/\bvk: renderer ready on /.test(s)) vkShaderError(String(s));
            }
          },
        }).then((k) => {
          if (dead || timer === 'late') k.stop();
          return k;
        }),
        new Promise((res, rej) => {
          timer = setTimeout(() => {
            timer = 'late';
            rej(new Error('no boot within ' + limit + ' ms'));
          }, limit);
        }),
      ]);
      clearTimeout(timer);
      if (q.get('ukprof') === '1')
        info.profile = async () => {
          const r = await vm.profile();
          return r ? { text: formatProfile(r, 25), report: r } : null;
        };
      restoredBoot = !!restore;
      restore = null; // TERM-SNAP: the saved session (hundreds of MB) is in the machine now: free it
    } catch (e) {
      clearTimeout(timer);
      const why = (e && e.message) || String(e);
      if (e && e.stage === 'support' && q.get('engine') === 'unkernel') noSupport(why);
      vm = null;
      if (restore) {
        // the saved session does not fit any more (a disk changed after it was saved...): start fresh, nothing else lost
        out(
          '\r\n\x1b[33m[The saved session could not be continued (' +
            why.slice(0, 160) +
            '). Starting fresh; your files are kept.]\x1b[0m\r\n',
        );
        // the kernel did start: the reload is not "a start that did not reach the prompt" (app.js BOOT_KEY), so it keeps the settings
        await snapDrop();
        try {
          sessionStorage.setItem('uk-norestore', '1');
          localStorage.removeItem('inkshell-boot');
        } catch (e) {}
        if (lock) lock.release();
        setTimeout(() => location.reload(), 2500);
        return;
      }
      emit({ type: 'done', boot: true, error: 'unkernel: ' + why });
      if (lock) lock.release();
      return;
    }
    if (JIT2)
      fetch('vendor/unkernel-jit2/VERSION?v=3')
        .then((r) => r.text())
        .then((v) => {
          info.jit2 = v.trim();
          dim('[uk] jit2 ' + v.trim());
        })
        .catch(() => dim('[uk] jit2'));
    info.bootStep = 'kernel up';
    info.vm = vm;
    info.vk = q.get('vk') === '1';
    info.bootMs = performance.now() - t0;
    try {
      info.dataBackend = q.get('data') !== '0' ? ((vm.disks || [])[0] || {}).backend || 'memory' : 'none';
    } catch (e) {}
    // item S3: the swap disk must be the OPFS file; when the SDK could not open it, it gives a disk in memory instead: no swapon then
    if (swapSpecs) {
      const di = (vm.disks || [])[swapIdx[0]];
      info.swap.backend = di ? di.backend || 'memory' : '?';
      if (di && di.backend !== 'opfs') {
        swapDev = 0;
        swapWhy = '';
        const n = swapFailNotice(di.notice ? { message: di.notice } : null, plan, mem);
        info.privateTab = n.priv;
        dim(n.text);
      }
    }
    // item M7: the Hub terminal commands need python3, ffmpeg, ImageMagick, qpdf, 7-Zip: `inkdos-setup` installs them on demand
    const hubLine = mirrorFetch(new URL('inkdos-setup.sh?v=1', location.href))
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(r.status))))
      .then(
        (t) =>
          vm &&
          vm.exec(
            '/bin/busybox',
            ['sh', '-c', 'cat > /usr/local/bin/inkdos-setup && chmod +x /usr/local/bin/inkdos-setup'],
            { user: 'root', input: t },
          ),
      )
      .then(() => {})
      .catch((e) => console.log('inkdos-setup not installed: ' + ((e && e.message) || e)));
    // item DISP-WL (?wl=1): the engine's Alpine image has the kw layer's `wland` script but not wland's relay: write it
    // (vendor/wland, aarch64, static) to /usr/lib/kw/wlandr (not started here: `wland --boot` raced the user's first `wland APP`
    // on the owner's iPhone, 20/12: two relays, the loser overwrote the pid file and every later `wland` failed; `wland APP`
    // starts the relay itself, on demand). WL-KEEP (owner's iPhone 20/12): the relay persists on the disk, so the kw rc's
    // own `wland --boot` already starts it at boot; rewriting the file then turned the running relay's exe into
    // "(deleted)", `wland` took it for dead and started a second one (socket in use). Now the file is written only when it
    // differs (unpacked in /run, RAM, and compared there: no disk write when it is the same; a new wland version stops the
    // old relay and `wland APP` starts the new one),
    // and listen for it (wl.js: the compositor over the terminal). `wland vkcube` (or any Wayland app) opens a window.
    // item WL-OFFLINE: the engine fetches its Vulkan renderer (two chunks + the shader translator) only on the guest's first
    // Vulkan program; fetch them once now, while the network is there, so the service worker keeps them and Vulkan also
    // starts in airplane mode (owner 20/12). ~1.6 MB, once per version, only with ?vk=1
    if (q.get('vk') === '1')
      setTimeout(() => {
        for (const f of ['_chunks/vk-host.mjs', '_chunks/vk-shader.mjs', 'kwvk-naga.wasm'])
          fetch(new URL('vendor/unkernel/' + f + '?v=261211-8c60aa6.b4', location.href))
            .then((r) => r.arrayBuffer())
            .catch(() => {});
      }, 6000);
    if (gfxKept)
      dim(
        '[graphics on: ' +
          [q.get('vk') === '1' && 'Vulkan', q.get('wl') === '1' && 'windows'].filter(Boolean).join(' + ') +
          ' (remembered from ?vk=1&wl=1; open with ?vk=0&wl=0 to turn it off)]',
      );
    // VK-SCAN (owner 21/12: GZDoom 60-100 fps): the guest's Vulkan ICD rebuilt with write tracking (vendor/kwvk-icd, GPL-2.0
    // like the rest of the engine; unkernel vk/icd + vk-scan.patch): a flush compares only the mapped pages the app wrote, not
    // the whole mapping (GZDoom: 72 MB per frame). Written over /usr/lib/kw/libvulkan_kw.so (the root's upper layer, kept on
    // the disk) only when it differs; KWVK_WRITE_TRACK=0 gives the old behaviour.
    if (q.get('vk') === '1') {
      mirrorFetch(new URL('vendor/kwvk-icd/libvulkan_kw.so.gz?v=10', location.href))
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('icd ' + r.status))))
        .then(
          (b) =>
            vm &&
            vm.exec(
              '/bin/busybox',
              [
                'sh',
                '-c',
                'B=/bin/busybox; R=/usr/lib/kw/libvulkan_kw.so; T=/run/kwvk-icd.new; $B gunzip -c > $T && if $B ' +
                  'cmp -s $T $R; then echo same; else $B cp $T $R.new && $B chmod 755 $R.new && $B mv -f $R.new ' +
                  '$R && echo new; fi; r=$?; $B rm -f $T; echo rc=$r',
              ],
              { user: 'root', timeout: 60000, input: new Uint8Array(b) },
            ),
        )
        .then((r) => {
          if (r) {
            info.vkIcd = (r.stdout + r.stderr).trim().slice(-200);
            console.log('[vk] icd: ' + info.vkIcd);
          }
        })
        .catch((e) => {
          info.vkIcd = 'failed: ' + ((e && e.message) || e);
          console.log(
            '[vk] the write-tracking ICD was not installed (' + info.vkIcd + "): Vulkan apps use the engine's ICD",
          );
        });
    }
    if (VKWIN || q.get('jittail'))
      putGfxtest(vm).catch((e) => dim('[gfxtest was not installed: ' + ((e && e.message) || e) + ']'));
    if (q.get('wl') === '1') {
      import('./wl.js?v=8')
        .then((m) => {
          info.wl = self.__inkWl = m.attachWayland(vm, {
            ext: q.get('wlext') !== '0',
            log: (x) => {
              console.log(x);
              dim(String(x).slice(0, 300));
            },
          });
          if (!info.wl) console.log('[wayland] no vsock or shm: off');
        })
        .catch((e) => {
          const t =
            '[wayland] windows are off: wl.js did not load (' +
            ((e && e.message) || e) +
            '); open the page once with the network';
          console.log(t);
          dim(t);
        });
      mirrorFetch(new URL('vendor/wland/wlandr-linux-arm64.gz?v=0.1.0-261208-e72f4c9', location.href))
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('relay ' + r.status))))
        .then(
          (b) =>
            vm &&
            vm.exec(
              '/bin/busybox',
              [
                'sh',
                '-c',
                'B=/bin/busybox; R=/usr/lib/kw/wlandr; T=/run/wlandr.new; $B gunzip -c > $T && if $B cmp -s $T ' +
                  '$R; then echo same; else $B cp $T $R.new && $B chmod 755 $R.new && $B mv -f $R.new $R && { ' +
                  '$B pkill -x wlandr; echo new; }; fi; r=$?; $B rm -f $T; echo rc=$r',
              ],
              { user: 'root', timeout: 60000, input: new Uint8Array(b) },
            ),
        )
        .then((r) => {
          if (r) {
            info.wlRelay = (r.stdout + r.stderr).trim().slice(-200);
            console.log('[wayland] relay: ' + info.wlRelay);
          }
        })
        .catch((e) => {
          info.wlRelay = 'failed: ' + ((e && e.message) || e);
          const t =
            '[wayland] the relay was not installed (' +
            info.wlRelay +
            '): `wland` apps cannot show; open the page once with the network';
          console.log(t);
          dim(t);
        });
    }
    if (dead) {
      vm.stop();
      return;
    }
    for (const x of later.splice(0)) handle(x);
    const me = vm,
      myLock = lock;
    // BOOT-BANNER: the last welcome line: kernel version, shell and its version, what /bin/sh is (SH-LINE: read from the dash bind mount
    // that inksh makes, not from the BusyBox marker: without a service worker (XeOS) /bin/sh stays BusyBox with no marker)
    const sysLine = () =>
      root(
        'uname -r; busybox 2>&1 | head -n 1; grep -q " /usr/lib/inksoc/shx " /proc/mounts && echo dash || echo ' +
          'busybox; cat /var/lib/inksoc-wasm/.stale 2>/dev/null | tr "\\n" " "',
      ).then(
        (r) => {
          const [kr, bb, sh, stl] = String((r && r.stdout) || '').split('\n');
          // REFRESH-QUIET: programs whose newer build is too big for the background refresh (named by the last refresh), once per boot
          const old = String(stl || '')
            .split(/\s+/)
            .filter((x) => /^[\w.+-]+$/.test(x));
          const note = old.length
            ? `newer build in the catalog for ${old.slice(0, 4).join(', ')}${old.length > 4 ? '...' : ''}: sudo apk upgrade`
            : '';
          const bv = (/v(\d[\w.]*)/.exec(bb || '') || [])[1] || '?';
          const line =
            'Linux ' +
            (kr || '?') +
            ' (unkernel ' +
            UK_VERSION.split('-')[0] +
            ', WebAssembly) · shell: BusyBox ash ' +
            bv +
            ' · /bin/sh: ' +
            (sh === 'dash' ? 'dash 0.5.12' : 'BusyBox sh') +
            ' · type help';
          // nothing typed yet: this line takes the place of the first prompt, the Enter of freshPrompt prints the prompt below it
          if (!typed) out('\r\x1b[2K\x1b[2m' + line + (note ? '\r\n' + note : '') + '\x1b[0m');
          else {
            dim(line);
            if (note) dim(note);
          }
        },
        () => {},
      );
    const setupP = setupWasi().then(
      () => {
        if (vm === me) {
          setupDone = true;
          if (memLater) {
            const x = memLater;
            memLater = null;
            hostMem(x);
          }
          if (myLock && myLock.mode === 'persistent')
            try {
              localStorage.setItem('uk-disk-engine', UK_VERSION);
            } catch (e) {}
          if (info.dataOpfs && !info.dataNotAttached) clearMovedIdb();
          keptModules().then(keepFiles, () => keepFiles());
        }
        if (wasi && vm === me) {
          storePump();
          return sysLine();
        }
      },
      (e) => {
        if (vm !== me) return;
        const why = 'error: ' + ((e && e.message) || e);
        if (restartInMemory('WebAssembly catalog not ready on the saved disk (' + why + ')')) return;
        info.wasi = why;
        dim('[WebAssembly catalog not ready: ' + why + ']');
      },
    );
    if (restoredBoot) {
      keepSwap = true;
      emit({ type: 'restored', at: restoring.at });
      if (snd !== sndAsk)
        dim(
          '[this session was saved with' +
            (snd ? '' : 'out') +
            ' sound: the sound change (?snd) applies at the next fresh start]',
        );
    }
    if (restoredBoot && VKWIN) dim('[continued session: ?vkwin applies at the next fresh start]');
    // OS-TZ: the console's login shell starts before inksoc-uk-setup puts the profile in place (first boot, or a profile changed by an
    // update): its time zone, colors, aliases and macOS forms were missing until the next boot. With nothing typed yet, that idle
    // shell (no child) is ended and init starts a new login shell, which reads the profile; its prompt is the clean last line.
    const RESH =
      "test -e /run/inksoc-profile-new || exit 1; rm -f /run/inksoc-profile-new; ps -o pid,ppid,args | awk '$3 " +
      '== "-sh" && NF == 3 { s[$1] = 1 } { k[$2] = 1 } END { for (i in s) if (!(i in k)) { print i; exit } }\'';
    const freshPrompt = () => {
      if (restoredBoot || typed || vm !== me || dead) return;
      root(RESH, [], { timeout: 10000 })
        .then(
          (r) => (r && r.exitCode === 0 && /^\d+$/.test(r.stdout.trim()) ? r.stdout.trim() : ''),
          () => '',
        )
        .then((pid) => {
          if (typed || vm !== me || dead) return;
          if (!pid) {
            Promise.resolve(vm.write('\r')).catch(() => {});
            return;
          } // BOOT-ORDER: welcome lines are out, now a clean prompt last
          out('\r\n');
          root('kill -HUP ' + pid, [], { timeout: 10000 }).catch(() => {});
        });
    };
    Promise.all([setupP, hubLine]).then(freshPrompt, freshPrompt);
    me.exited.then((r) => {
      if (myLock) myLock.release();
      if (!dead && vm === me)
        emit({ type: 'done', error: r && r.kind !== 'halt' && r.kind !== 'stopped' ? r.reason || r.kind : '' });
    });
    // item S4: page really closed/reloaded (not kept in the back-forward cache): stop the kernel (frees its open files), then delete the swap files
    // TERM-SNAP: save the machine when the page leaves the screen (lock, app switch, Control Center, tab switch): the last
    // moment iOS lets a page run. Skipped when nothing reached or left the console since the last save and no command runs.
    // The snapshot is only good while the disks stay as they were, so on iPhone/iPad (which freeze a hidden page anyway)
    // the kernel is held at the snapshot until the page is shown again: killed while away = continued exactly. On computers
    // it runs on (a hidden tab keeps working there; the close question protects it). ?ukhold=1 holds everywhere (tests).
    // SNAP-STALE (iPad: "disk wdb was written after the snapshot"): a program or the kernel itself can write a disk with nothing on
    // the console (a background job, the ext4 journal). The snapshot only fits the disks as they were, so a save is skipped
    // only when no block write happened since it: the kernel's block write count (in a Worker, posted every 500 ms).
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
    const snapSave = async () => {
      if (info.dataNotAttached) return 'skip'; // DISK-SAFE: a session with /data in memory never replaces a saved one
      if (snapBusy || vm !== me || dead || !myLock || myLock.mode !== 'persistent' || q.get('ukrestore') === '0')
        return 'skip';
      if (snapAt && ioAt < snapAt && !cmdBusy && snapW >= 0) {
        await new Promise((r) => setTimeout(r, 600)); // the Worker's counts are up to 500 ms old
        if (diskW() === snapW && ioAt < snapAt && !cmdBusy) return 'same';
      }
      if (snapBusy || vm !== me || dead) return 'skip';
      snapBusy = true;
      const t = performance.now();
      let mb = 0;
      const hold = (IOS || q.get('ukhold') === '1') && document.hidden;
      // the kernel stands still while commit runs: the count read at its end is the one of the snapshot (a fast commit waits for
      // the Worker's next count)
      const commit = async (s) => {
        const t1 = performance.now();
        const b = encodeSnapshot(s);
        mb = Math.round(b.byteLength / MiB);
        await snapWrite(b, { at: Date.now(), mem, cpus, snd, swap: info.swapSpecs, engine: UK_VERSION });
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
          info.snapHeld = true;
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
        keepSwap = true;
        info.snap = { ms: Math.round(performance.now() - t), mb, held: hold, n: ((info.snap && info.snap.n) || 0) + 1 };
        return 'saved';
      } catch (e) {
        info.snap = 'error: ' + ((e && e.message) || e);
        return 'error';
      } finally {
        snapBusy = false;
        info.snapHeld = false;
      }
    };
    info.snapSave = snapSave;
    // SNAP-SAFARI (owner 18/12): the session is saved on leaving the screen only where the browser closes the page to free memory
    // and gives no other way out: Safari (WebKit with no folder picker; iPhone, iPad, Mac) and Android. A host that gives real
    // folders (XeOS on iPad) and computer browsers run Linux as usual: no save, no hold, no disk writes. Checked when the page
    // leaves the screen (XeOS may add its picker after the page loads). ?uksnap=1 or ?ukhold=1: everywhere (tests).
    const snapHere = () =>
      !JIT2 &&
      (q.get('uksnap') === '1' ||
        q.get('ukhold') === '1' ||
        (WEBKIT && !window.showDirectoryPicker) ||
        /Android/.test(navigator.userAgent));
    info.snapHere = snapHere;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && snapHere()) snapSave();
    });
    // MEM-RELOAD: a kernel on the page's own thread (Chromium's default) parks every guest task on a suspended WebAssembly stack
    // (JSPI), and Chromium never collects such a stack: each reload kept the whole old page and the guest's RAM (+670 MB).
    // Stopping the kernel ends the parked stacks; a task that was only yielding is woken here, because its message would come
    // after the page is gone. A kernel in a Worker goes away with its Worker.
    if (!WORKER)
      addEventListener('pagehide', (ev) => {
        if (ev.persisted || !vm) return;
        try {
          vm.stop();
          yieldsNow();
        } catch (e) {}
      });
    if (swapSpecs)
      addEventListener('pagehide', (ev) => {
        if (ev.persisted || keepSwap) return;
        if (!vm) return;
        try {
          vm.stop();
        } catch (e) {}
        swapClean(20).catch(() => {});
      });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && vm) Promise.resolve(vm.sync()).catch(() => {});
    });
  }

  return {
    post(m) {
      if (m.type === 'start') {
        if (!started) begin(m);
      } else if (m.type === 'key') {
        if (!/^(\x1b\[(\?|>)?[\d;]*[Rcn]|\x1b\[[IO]|\x1b\][^\x07]*(\x07|\x1b\\))+$/.test(m.data))
          typed = true; /* not the terminal's own replies (cursor/device reports, focus) */
        ioAt = performance.now();
        if (vm) Promise.resolve(vm.write(m.data)).catch(() => {});
      } else if (m.type === 'snap-answer') {
        if (snapAnswer) {
          const r = snapAnswer;
          snapAnswer = null;
          r(!!m.yes);
        }
      } else if (m.type === 'busy') cmdBusy = !!m.on;
      else if (m.type === 'resize') {
        if (vm && m.cols && m.rows) vm.resize(m.cols, m.rows);
      } else if (m.type === 'mem') hostMem(m);
      // ROOM-TRIM (roomtest --trim): let go of the spare program Workers and the compiled programs kept for fast starts
      else if (m.type === 'trim') {
        info.trimLast = wasi && wasi.trim ? wasi.trim(true) : { workers: 0, mods: 0 };
      } else if (m.type === 'save') {
        if (vm)
          Promise.resolve(vm.sync()).then(
            () => emit({ type: 'saved' }),
            () => emit({ type: 'saved' }),
          );
        else emit({ type: 'saved' });
      } else if (['store', 'store-do', 'mount', 'ls', 'get', 'put', 'rm'].includes(m.type)) {
        if (vm) handle(m);
        else if (m.type === 'store')
          emit({ type: 'store', items: null }); // the page asks again each second
        else {
          if (m.type === 'ls') emit({ type: 'ls', path: m.path, items: null });
          later.push(m);
        }
      }
    },
    stop() {
      dead = true;
      if (wasi) {
        wasi.close();
        wasi = null;
      }
      if (vm) {
        vm.stop();
        vm = null;
      }
      if (lock) lock.release();
    },
  };
}
