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
import { checkSupport, formatProfile } from './vendor/unkernel/web.mjs?v=14';
// also used by the uk-*.js files: named here too, so the browser asks for all of them at once (not one more round trip later)
import './gcprobe.js?v=17';
import './relaymux.js?v=4';
import './uk-worker-text.js?v=1';
import {
  planSwap,
  planData,
  openDisks,
  listDisks,
  checkSwapDisk,
  removeSwapOnLeaving,
  clearMovedIdb,
} from './uk-disk.js?v=12';
import { PATH, noSupport, TESTPAGE, pageYields, GFXTEST, mirrorFetch, UK_VERSION } from './uk-env.js?v=8';
import { mountFolder, fileJob } from './uk-files.js?v=10';
import { rememberGraphics, shaderErrors, watchPipelines, setUpVulkan, startWindows } from './uk-graphics.js?v=14';
import { findDistro, bootKernel } from './uk-kernel.js?v=13';
import { makeStepProf, startGcProbe, chooseTailCalls, hostMemory, putGfxtest } from './uk-measure.js?v=9';
import { storeSend, storeDo, setUpPrograms, keptModules, keepFiles, storePump } from './uk-programs.js?v=40';
import { askTokenEarly, chooseRelay } from './uk-relay.js?v=3';
import { offerSavedSession, loadSavedSession, snapDrop, tellRestored, saveOnLeaving } from './uk-session.js?v=10';

const BUILD = (/v=(\d+)/.exec(import.meta.url) || [])[1] || '?';

/* The state of one page's Linux, shared by the uk-*.js files (always the first argument, `host`). A second start in the
   same page (restartInMemory) keeps it; what belongs to one start only is in begin()'s `start`. */
function newHost(emit, tails) {
  const t0 = performance.now();
  return {
    emit, // to app.js: ({ type, ... })
    tails, // app.js' choice of the engine's tail calls (chooseTailCalls)
    query: new URLSearchParams(location.search),
    build: BUILD,
    t0,
    info: (window.__uk = { t0, stages: [], wasi: 'starting' }), // what the page, Settings and the tests read
    machine: '', // one line: CPUs, memory, swap
    gfxKept: false,
    stepProf: null,
    later: [], // messages that need the kernel (store, files, mounts) before it is up
    // the machine
    vm: null,
    lock: null, // who owns /data (dataLock)
    wasi: null, // inkwasi.js' server
    started: false,
    dead: false,
    size: null,
    home: '/root',
    // item BF1: a saved disk that fails (IndexedDB write error, or the catalog cannot start on it) -> Linux again with
    // /data as a copy in memory, once, with a clear message; the saved disk is left as it was
    startMsg: null,
    memData: false,
    setupDone: false,
    // swap and disk
    swap: false,
    zram: false,
    dataRoomMB: -1,
    swapDev: 0,
    swapIdx: [],
    swapMB: 8192,
    swapWhy: '',
    // the saved session
    keepSwap: false,
    snapAnswer: null,
    cmdBusy: false,
    ioAt: 0, // REFRESH-QUIET: last terminal output or key (performance.now())
    /* item BOOT-POLISH (BOOT-ORDER): the shell prompt prints first and the welcome lines (Hub commands, WebAssembly catalog, zram
       kernel line) after it, so the prompt looked lost in the middle of text. Round 2 [CI-WebKit]: holding the shell output until
       the setup ended kept the boot from reaching the prompt (b2-calibrate), so the output flows as before; when the welcome lines
       are out, one Enter (only if nothing was typed yet) makes the shell print a fresh prompt as the last line. */
    typed: false,
    // the Store, the mounted folders, the device's memory messages
    store: { q: [], job: null, log: '', done: null },
    mounted: new Set(),
    memAt: -1e9,
    memLater: null, // the last message that came before the guest setup ended
    memQ: Promise.resolve(),
  };
}

// host.out / dim / status write to the terminal, host.root runs a command in the guest as root
function addOutput(host) {
  // BOOT-BANNER: the boot steps share one line that is rewritten (status); any other output first clears it
  let stLine = true; // app.js left its "[ .. ] Starting Linux" line open
  host.out = (text) => {
    if (stLine) {
      stLine = false;
      text = '\r\x1b[2K' + text;
    }
    host.emit({ type: 'out', text });
  };
  host.dim = (s) => host.out('\x1b[2m' + s + '\x1b[0m\r\n');
  host.status = (s) => {
    s = s.slice(0, Math.max(20, ((host.size && host.size.cols) || 80) - 1));
    host.emit({ type: 'out', text: '\r\x1b[2K\x1b[2m' + s + '\x1b[0m' });
    stLine = true;
  }; // one row: a wrapped line would not be cleared
  host.root = (cmd, args = [], o = {}) =>
    host.vm.exec('/bin/busybox', ['sh', '-c', PATH + cmd, ...args], { user: 'root', timeout: 120000, ...o });
}

/* Starts Linux for app.js: { post(message), stop() }; the answers go out through emit({ type, ... }). */
export function boot({ emit, tails = null }) {
  const host = newHost(emit, tails);
  rememberGraphics(host);
  addOutput(host);
  host.stepProf = /[?&]wasiprof=2/.test(location.search)
    ? makeStepProf((s) => setTimeout(() => host.dim(s), 300))
    : null;
  startGcProbe(host);
  chooseTailCalls(host);
  return {
    post: (m) => onMessage(host, m),
    stop: () => stopLinux(host),
  };
}

function onMessage(host, m) {
  if (m.type === 'start') {
    if (!host.started) begin(host, m);
  } else if (m.type === 'key') {
    if (!/^(\x1b\[(\?|>)?[\d;]*[Rcn]|\x1b\[[IO]|\x1b\][^\x07]*(\x07|\x1b\\))+$/.test(m.data))
      host.typed = true; /* not the terminal's own replies (cursor/device reports, focus) */
    host.ioAt = performance.now();
    if (host.vm) Promise.resolve(host.vm.write(m.data)).catch(() => {});
  } else if (m.type === 'snap-answer') {
    if (host.snapAnswer) {
      const r = host.snapAnswer;
      host.snapAnswer = null;
      r(!!m.yes);
    }
  } else if (m.type === 'busy') host.cmdBusy = !!m.on;
  else if (m.type === 'resize') {
    if (host.vm && m.cols && m.rows) host.vm.resize(m.cols, m.rows);
  } else if (m.type === 'mem') hostMemory(host, m);
  // ROOM-TRIM (roomtest --trim): let go of the spare program Workers and the compiled programs kept for fast starts
  else if (m.type === 'trim') {
    host.info.trimLast = host.wasi && host.wasi.trim ? host.wasi.trim(true) : { workers: 0, mods: 0 };
  } else if (m.type === 'save') {
    if (host.vm)
      Promise.resolve(host.vm.sync()).then(
        () => host.emit({ type: 'saved' }),
        () => host.emit({ type: 'saved' }),
      );
    else host.emit({ type: 'saved' });
  } else if (['store', 'store-do', 'mount', 'ls', 'get', 'put', 'rm', 'updkey', 'updres'].includes(m.type)) {
    if (host.vm) handle(host, m);
    else if (m.type === 'store')
      host.emit({ type: 'store', items: null }); // the page asks again each second
    else {
      if (m.type === 'ls') host.emit({ type: 'ls', path: m.path, items: null });
      host.later.push(m);
    }
  }
}

function stopLinux(host) {
  host.dead = true;
  if (host.wasi) {
    host.wasi.close();
    host.wasi = null;
  }
  if (host.vm) {
    host.vm.stop();
    host.vm = null;
  }
  if (host.lock) host.lock.release();
}

function handle(host, m) {
  if (m.type === 'store') storeSend(host);
  else if (m.type === 'store-do') storeDo(host, m);
  else if (m.type === 'mount') mountFolder(host, m);
  else if (m.type === 'updkey') {
    // item INK-UPDATE-OSC: the page's code for `inkupdate`, in a file only root reads (tmpfs: nothing on the device's disk)
    if (/^[0-9a-f]{32}$/.test(m.key))
      host
        .root(
          'umask 077; printf %s "$0" > /run/inksoc-updkey.n && mv -f /run/inksoc-updkey.n /run/inksoc-updkey',
          [m.key],
          {
            timeout: 10000,
          },
        )
        .catch(() => {});
  } else if (m.type === 'updres') {
    // D547 INKUPDATE-SSH: the page's answer to `inkupdate`, for a shell that is not the console (tmpfs, anyone may read it)
    if (/^[0-9a-f]{8}$/.test(m.tag) && typeof m.text === 'string' && /^[\x20-\x7e]{1,300}$/.test(m.text))
      host
        .root(
          'umask 022; printf "%s %s\\n" "$0" "$1" > /run/inksoc-updres.n && mv -f /run/inksoc-updres.n /run/inksoc-updres',
          [m.tag, m.text],
          {
            timeout: 10000,
          },
        )
        .catch(() => {});
  } else fileJob(host, m);
}

// the steps of a start, used by begin() below, in its order
async function checkBrowser(host) {
  const sup = await checkSupport().catch((e) => ({ ok: false, problems: [String((e && e.message) || e)] }));
  if (!sup.ok) {
    const why = sup.problems.join('; ');
    noSupport(why);
    host.out('\x1b[33mThis browser cannot run the unkernel engine: ' + why + '\x1b[0m\r\n');
    host.emit({ type: 'done', boot: true, error: 'no JSPI in this browser' });
    return false;
  }
  if (host.tails && host.tails.note) host.out('\x1b[33m[' + host.tails.note + ']\x1b[0m\r\n');
  if (TESTPAGE)
    host.out(
      '\x1b[33m[Test page: a temporary, empty Linux in memory. Your saved Linux and its files are safe and ' +
        'not used here: open the normal address to get back to them.]\x1b[0m\r\n',
    );
  host.status('[ .. ] Checked browser features (' + Math.round(performance.now() - host.t0) + ' ms)');
  return true;
}

function readSettings(host, start) {
  // Settings (app.js, start message `uk`): cores, memory, disk size, relays; the address (?mem=, ?net=0, ?wisp=) wins
  start.settings = start.message.uk || {};
  // swap (items S2/S3): Settings > Memory > Swap (app.js swapOn(), on by default); ?swap=0 / ?swap=1 wins
  host.swap = host.query.get('swap') ? host.query.get('swap') !== '0' : !!start.settings.swap;
  // zram (item S3a): compressed swap in the guest RAM, the default in WebKit (app.js zramOn()); ?zram=0/1 wins
  host.zram = host.query.get('zram') ? host.query.get('zram') !== '0' : !!start.settings.zram;
  // iOS/iPadOS WebKit: never above 1024 MB of real RAM (the tab is killed far above it); the rest of a big program goes to the
  // guest swap file on /data (item S2: kernel with CONFIG_SWAP, inksoc-uk-setup)
  // item S3a/S3 retake: in WebKit (iPad crashes the page near 1 GB) guest RAM at most 384 MB (idle base + guest < 1000 MB); zram gives programs more room
  // items TAB-LIMIT, DANGER-RAM (owner 15/12): measured tab limits on Safari 27.3 are ~2 GB (iPhone 17 Pro Max) and ~3 GB (iPad A16);
  // WebKit is no longer capped at 384 MB: the user picks the RAM in Settings > Danger zone (default 320 MB, app.js), or ?mem= for tests
  start.mem = Math.max(128, Math.min(4096, parseInt(host.query.get('mem'), 10) || start.settings.mem || 384));
  start.cpus = Math.max(1, Math.min(8, start.settings.cpus || 1));
}

function describeMachine(host, start) {
  // one summary line when Linux is up (onUserspace): CPUs, memory, swap
  host.machine =
    'Machine: ' +
    start.cpus +
    (start.cpus > 1 ? ' CPUs, ' : ' CPU, ') +
    start.mem +
    ' MiB of memory' +
    (host.swapMB > 0 && host.swapDev !== 0
      ? ', swap ' + (host.swapMB >= 1024 ? Math.round(host.swapMB / 1024) + ' GB' : host.swapMB + ' MB')
      : '') +
    (start.cpus > 1 && !start.smp ? ' (1 CPU used: more need an isolated page)' : '') +
    (host.swapWhy && host.swapWhy !== 'the setting' ? ' (swap capped: ' + host.swapWhy + ')' : '');
}

/* One start of Linux, step by step. `start` holds what belongs to this start only: the message and settings, the plan
   (mem, cpus, smp, worker, swapPlan, swapSpecs, opfsData, disks, net, snd) and the saved session (restoring, restore). */
async function begin(host, m) {
  const start = { message: m };
  host.started = true;
  host.startMsg = m;
  host.size = { cols: m.cols || 80, rows: m.rows || 24 };
  if (!(await checkBrowser(host))) return;
  askTokenEarly(host, start);
  readSettings(host, start);
  await offerSavedSession(host, start);
  // test (owner 29/11): ?smp=1 runs the kernel in Web Workers, as unkernel.dev does for more than 1 CPU (needs a
  // cross-origin isolated page, as the Hub). Without it the kernel runs in the page and gets 1 CPU (iPad: nproc 1).
  // Cores > 1 = the kernel in Web Workers (iPad 29/11: 2 awk at once 23.5 s vs ~35 s in the page; one task alone ~20%
  // slower, 19.6 vs ~16 s). Cores = 1 = in the page, the fastest for one task. ?smp=0 forces the page.
  start.smp = host.query.get('smp') !== '0' && start.cpus > 1 && self.crossOriginIsolated === true;
  await planSwap(host, start);
  await planData(host, start);
  // ?ukworker=1: in a Worker also with ?data=0, so a test page without the saved disk runs as Safari's normal page does
  start.worker = start.smp || !!start.swapSpecs || start.opfsData || host.query.get('ukworker') === '1';
  describeMachine(host, start);
  host.status('[ .. ] Starting Linux');
  host.info.bootStep = 'relay'; // BOOT-TRACE2: the step the page was in (app.js saves info every 500 ms)
  await chooseRelay(host, start);
  if (!(await openDisks(host, start))) return;
  listDisks(host, start);
  await loadSavedSession(host, start);
  // GAME-SOUND: the engine refuses a saved session when the devices differ, so a continued one keeps the sound card it was saved with
  // (snap.json `snd`; saved by an older version, without it: no sound card), as mem and cpus; ?snd= counts at the next fresh start
  start.sndAsk = host.query.get('snd') === '1';
  start.snd = start.restoring ? start.restoring.snd === true : start.sndAsk;
  await findDistro(host, start);
  start.vkShaderError = shaderErrors(host);
  watchPipelines(host, start.vkShaderError);
  start.yieldsNow = start.worker ? null : pageYields();
  try {
    await bootKernel(host, start, (i, e) => diskError(host, i, e));
  } catch (e) {
    await startFailed(host, start, e);
    return;
  }
  kernelUp(host, start);
}

async function startFailed(host, start, e) {
  const why = (e && e.message) || String(e);
  if (e && e.stage === 'support' && host.query.get('engine') === 'unkernel') noSupport(why);
  host.vm = null;
  if (start.restore) {
    // the saved session does not fit any more (a disk changed after it was saved...): start fresh, nothing else lost
    host.out(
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
    if (host.lock) host.lock.release();
    setTimeout(() => location.reload(), 2500);
    return;
  }
  host.emit({ type: 'done', boot: true, error: 'unkernel: ' + why });
  if (host.lock) host.lock.release();
}

/* The kernel runs: the guest gets its programs, the page its listeners. All in one go, with no wait in between. */
function kernelUp(host, start) {
  if (host.query.get('ukprof') === '1')
    host.info.profile = async () => {
      const r = await host.vm.profile();
      return r ? { text: formatProfile(r, 25), report: r } : null;
    };
  start.restoredBoot = !!start.restore;
  start.restore = null; // TERM-SNAP: the saved session (hundreds of MB) is in the machine now: free it
  tellKernelUp(host, start);
  checkSwapDisk(host, start);
  installHubSetup(host, start);
  setUpVulkan(host);
  if (GFXTEST)
    putGfxtest(host, host.vm).catch((e) => host.dim('[gfxtest was not installed: ' + ((e && e.message) || e) + ']'));
  startWindows(host);
  if (host.dead) {
    host.vm.stop();
    return;
  }
  for (const x of host.later.splice(0)) handle(host, x);
  const me = host.vm,
    myLock = host.lock;
  const setupP = setUpPrograms(host).then(
    () => programsReady(host, start, me, myLock),
    (e) => programsFailed(host, me, e),
  );
  setupP.then(() => readEngineVersion(host));
  tellRestored(host, start);
  Promise.all([setupP, start.hubLine]).then(
    () => freshPrompt(host, start, me),
    () => freshPrompt(host, start, me),
  );
  me.exited.then((r) => {
    if (myLock) myLock.release();
    if (!host.dead && host.vm === me)
      host.emit({ type: 'done', error: r && r.kind !== 'halt' && r.kind !== 'stopped' ? r.reason || r.kind : '' });
  });
  saveOnLeaving(host, start, me, myLock);
  stopOnLeaving(host, start);
  removeSwapOnLeaving(host, start);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && host.vm) Promise.resolve(host.vm.sync()).catch(() => {});
  });
}

// for the tests; after the programs are set up, so that it does not take a connection from the start
function readEngineVersion(host) {
  fetch('vendor/unkernel-jit2/VERSION?v=5')
    .then((r) => r.text())
    .then((v) => {
      host.info.jit2 = v.trim();
    })
    .catch(() => {});
}

function tellKernelUp(host, start) {
  host.info.bootStep = 'kernel up';
  host.info.vm = host.vm;
  host.info.vk = host.query.get('vk') === '1';
  host.info.bootMs = performance.now() - host.t0;
  try {
    host.info.dataBackend =
      host.query.get('data') !== '0' ? ((host.vm.disks || [])[0] || {}).backend || 'memory' : 'none';
  } catch (e) {}
}

// item M7: the Hub terminal commands need python3, ffmpeg, ImageMagick, qpdf, 7-Zip: `inkdos-setup` installs them on demand
function installHubSetup(host, start) {
  start.hubLine = mirrorFetch(new URL('inkdos-setup.sh?v=1', location.href))
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error(r.status))))
    .then(
      (t) =>
        host.vm &&
        host.vm.exec(
          '/bin/busybox',
          ['sh', '-c', 'cat > /usr/local/bin/inkdos-setup && chmod +x /usr/local/bin/inkdos-setup'],
          { user: 'root', input: t },
        ),
    )
    .then(() => {})
    .catch((e) => console.log('inkdos-setup not installed: ' + ((e && e.message) || e)));
}

// BOOT-BANNER: the last welcome line: kernel version, shell and its version, what /bin/sh is (SH-LINE: read from the dash bind mount
// that inksh makes, not from the BusyBox marker: without a service worker (XeOS) /bin/sh stays BusyBox with no marker)
function sysLine(host) {
  return host
    .root(
      'uname -r; busybox 2>&1 | head -n 1; grep -q " /usr/lib/inksoc/shx " /proc/mounts && echo dash || echo ' +
        'busybox; cat /var/lib/inksoc-wasm/.stale 2>/dev/null | tr "\\n" " "',
    )
    .then(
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
        if (!host.typed) host.out('\r\x1b[2K\x1b[2m' + line + (note ? '\r\n' + note : '') + '\x1b[0m');
        else {
          host.dim(line);
          if (note) host.dim(note);
        }
      },
      () => {},
    );
}

function programsReady(host, start, me, myLock) {
  if (host.vm === me) {
    host.setupDone = true;
    if (host.memLater) {
      const x = host.memLater;
      host.memLater = null;
      hostMemory(host, x);
    }
    if (myLock && myLock.mode === 'persistent')
      try {
        localStorage.setItem('uk-disk-engine', UK_VERSION);
      } catch (e) {}
    if (host.info.dataOpfs && !host.info.dataNotAttached) clearMovedIdb();
    keptModules(host).then(
      (shas) => keepFiles(shas),
      () => keepFiles(),
    );
  }
  if (host.wasi && host.vm === me) {
    storePump(host);
    return sysLine(host);
  }
}

function programsFailed(host, me, e) {
  if (host.vm !== me) return;
  const why = 'error: ' + ((e && e.message) || e);
  if (restartInMemory(host, 'WebAssembly catalog not ready on the saved disk (' + why + ')')) return;
  host.info.wasi = why;
  host.dim('[WebAssembly catalog not ready: ' + why + ']');
}

// OS-TZ: the console's login shell starts before inksoc-uk-setup puts the profile in place (first boot, or a profile changed by an
// update): its time zone, colors, aliases and macOS forms were missing until the next boot. With nothing typed yet, that idle
// shell (no child) is ended and init starts a new login shell, which reads the profile; its prompt is the clean last line.
const RESH =
  "test -e /run/inksoc-profile-new || exit 1; rm -f /run/inksoc-profile-new; ps -o pid,ppid,args | awk '$3 " +
  '== "-sh" && NF == 3 { s[$1] = 1 } { k[$2] = 1 } END { for (i in s) if (!(i in k)) { print i; exit } }\'';

function freshPrompt(host, start, me) {
  if (start.restoredBoot || host.typed || host.vm !== me || host.dead) return;
  host
    .root(RESH, [], { timeout: 10000 })
    .then(
      (r) => (r && r.exitCode === 0 && /^\d+$/.test(r.stdout.trim()) ? r.stdout.trim() : ''),
      () => '',
    )
    .then((pid) => {
      if (host.typed || host.vm !== me || host.dead) return;
      if (!pid) {
        Promise.resolve(host.vm.write('\r')).catch(() => {});
        return;
      } // BOOT-ORDER: welcome lines are out, now a clean prompt last
      host.out('\r\n');
      host.root('kill -HUP ' + pid, [], { timeout: 10000 }).catch(() => {});
    });
}

// MEM-RELOAD: a kernel on the page's own thread (Chromium's default) parks every guest task on a suspended WebAssembly stack
// (JSPI), and Chromium never collects such a stack: each reload kept the whole old page and the guest's RAM (+670 MB).
// Stopping the kernel ends the parked stacks; a task that was only yielding is woken here, because its message would come
// after the page is gone. A kernel in a Worker goes away with its Worker.
function stopOnLeaving(host, start) {
  if (!start.worker)
    addEventListener('pagehide', (ev) => {
      if (ev.persisted || !host.vm) return;
      try {
        host.vm.stop();
        start.yieldsNow();
      } catch (e) {}
    });
}

// item BF1: the saved disk failed: Linux again with /data as a copy in memory (once); false when that is not possible
function restartInMemory(host, why) {
  if (host.memData || host.dead || !host.vm || !host.lock || host.lock.mode !== 'persistent' || !host.startMsg)
    return false;
  host.memData = true;
  host.info.diskMode = 'memory';
  let tag = null;
  try {
    tag = localStorage.getItem('uk-disk-engine');
  } catch (e) {}
  host.dim(
    '[' +
      why +
      (tag === UK_VERSION
        ? ''
        : ' (this disk was saved by ' + (tag ? 'unkernel ' + tag : 'unkernel 0.2.0 or older') + ')') +
      ']',
  );
  host.dim(
    '[Restarting Linux with /data as a copy in memory: the WebAssembly catalog works, but changes in this tab ' +
      'are NOT saved. Your saved disk is left as it was. If this repeats: Files window to copy your files out, then Settings, Erase, to reset the disk.]',
  );
  const old = host.vm;
  host.vm = null;
  host.setupDone = false;
  if (host.wasi) {
    host.wasi.close();
    host.wasi = null;
  }
  if (host.lock) {
    host.lock.release();
    host.lock = null;
  }
  try {
    Promise.resolve(old.stop()).catch(() => {});
  } catch (e) {}
  host.info.wasi = 'starting';
  begin(host, host.startMsg);
  return true;
}

function diskError(host, i, e) {
  const why = (e && (e.name ? e.name + ': ' : '') + (e.message || e)) || 'unknown error';
  if (host.swapIdx.includes(i)) {
    (host.info.swapErrors = host.info.swapErrors || []).push(why);
    console.log('[host] swap disk error: ' + why);
    return;
  } // item S3: not /data
  (host.info.diskErrors = host.info.diskErrors || []).push(why);
  console.log('[host] data disk error: ' + why);
  if (host.info.diskErrors.length > 1) return; // one message
  // item DATA-OPFS: the browser's storage quota, not a broken disk: say so plainly
  if (/quota/i.test(why)) {
    host.dim(
      "[This browser's storage for this site is full (" +
        why +
        '). /data cannot save more: delete big files (rm) or free space on the device.]',
    );
    return;
  }
  if (!host.setupDone && restartInMemory(host, 'The saved disk (/data) could not be written: ' + why)) return;
  host.dim(
    '[The saved disk (/data) could not be written: ' +
      why +
      '. Changes from now on may stay in memory only; the Files window copies files out.]',
  );
}

// what app.js and the tests take from here
export { relayFromQuery, pickRelay, relayWithToken, tokenizeRelays, relayLabel } from './uk-relay.js?v=3';
export { swapFailNotice, dataLostNotice } from './uk-disk.js?v=12';
