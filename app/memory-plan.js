// What: how much memory, cores and swap this device can give Linux.
// Never: give an iPhone or iPad more than 1024 MB of real memory.
/* How much memory, how many cores and how much swap this device can give Linux, and the settings the person chose (`UKP`).
   Uses `$` and `w` (terminal.js), and `lowHint` (start-safety.js) for the text in Settings. */
'use strict';

// InkSoC's memory limits (same site, same storage): the lowest tab limit seen on this device
const LS = 'inksoc-limits';
const limits = {
  get() {
    try {
      const v = JSON.parse(localStorage.getItem(LS));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch (e) {
      return {};
    }
  },
  set(v) {
    try {
      localStorage.setItem(LS, JSON.stringify(v));
    } catch (e) {}
  },
};
{
  // item NO-CAL: calibration values saved by older versions are dropped
  const s = limits.get();
  if ('calib' in s || 'minLimit' in s) {
    delete s.calib;
    delete s.minLimit;
    limits.set(s);
  }
}
// iOS/iPadOS (item S2): real guest RAM never above 1024 MB; bigger programs use the guest swap file on the data disk
const IOS =
  /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// item S3: swap is on by default everywhere. In WebKit (iOS/iPadOS and Safari) it is a swap DISK in this browser's private
// storage with the kernel in a Web Worker (unkernel.js swapDisk; the S2 swap file there left ~1 byte of page memory per byte
// swapped), plus zram (compressed RAM) as the first tier; elsewhere the S2 swap file on /data. Size: Settings > Memory.
const WEBKIT =
  IOS || (/AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg|Firefox|OPR/.test(navigator.userAgent));
const swapOn = () => UKP.swap !== false;
const zramOn = () => WEBKIT;
// item F4: default guest RAM in WebKit (the cap stays 384 MB; `?wkmem=N` flips the default for tests, `?mem=` still wins).
// item H5: 320 MB (was 256): a 250 MB program runs with 0 MB on the swap disk (256: ~135 MB) and the worst page peak stays
// ~1100 MB vs ~1300 at 256 [CI-WebKit]; 384 waited on NET-GC cutting the network garbage, which it did not.
const WK_MEM = 320;
const DEF_MEM = WEBKIT
  ? Math.max(128, Math.min(384, +new URLSearchParams(location.search).get('wkmem') || WK_MEM))
  : 384;
// item RAM-AUTO (owner 6/12): outside WebKit (Chrome/Edge on Windows, Mac, Linux, Android) the default guest RAM follows the
// device RAM the browser reports (navigator.deviceMemory, Chromium only, 8 = 8 GB or more): less swap on the disk, faster.
// Phones and tablets stay at 512 at most (Android also closes tabs); Firefox/unknown stays 384; WebKit keeps DEF_MEM.
const DEV_MEM = +navigator.deviceMemory || 0;
// item XEOS-MEM2: Safari never gives deviceMemory; XeOS 2.8.27 does (opt-in per site, "Share approximate memory info with this app"),
// with a PressureObserver('memory'). Shown in the Memory card and sent to the guest (/run/inksoc-hostmem); RAM sizing waits for data.
const HOST_DEV = WEBKIT ? DEV_MEM : 0;
let hostPressure = null;
const hostMemLine = () =>
  HOST_DEV || hostPressure
    ? ` This device (shared by the app): ${HOST_DEV ? HOST_DEV + ' GB of RAM' : 'RAM not shared'}, memory pressure ${hostPressure || 'not shared'}.`
    : '';
const AUTO_MEM = WEBKIT
  ? DEF_MEM
  : DEV_MEM >= 8 && !/Android|Mobi/.test(navigator.userAgent)
    ? 1024
    : DEV_MEM >= 4
      ? 512
      : DEF_MEM;
const SWAP_PTS = [2, 4, 8, 16, 32]; // GB; only what is written takes space
const swapGiB = () => UKP.swapGiB || 8;
let freeGiB = Infinity,
  quotaMB = 0,
  usageMB = 0; // this browser's storage (navigator.storage.estimate)
// item S3: measured [CI-WebKit] (tests/s3-swap.mjs): memory touched per second vs a program that fits in the RAM
const SWAP_SLOW = {
  zram: 'no slower than RAM (945 vs 667 MB/s touched)',
  disk: 'about 2.6 times slower (261 MB/s swapped vs 667 MB/s in RAM)',
};
function budget() {
  const s = limits.get();
  const lim = s.minLimit || (s.calib && !s.calib.running && s.calib.mb) || 0;
  if (!lim)
    return {
      pool: WEBKIT ? DEF_MEM : 256,
      text:
        (WEBKIT
          ? 'Programs see 8 GB. Real RAM: ' +
            memEff() +
            ' MB, safe for Safari; the rest goes to swap in this browser (Swap below). If Safari closes this tab, set Memory one step lower.'
          : 'Programs see 8 GB. Real RAM: ' +
            memEff() +
            ' MB' +
            (AUTO_MEM > DEF_MEM && !UKP.mem
              ? " (picked from this device's " + (DEV_MEM >= 8 ? '8 GB or more' : DEV_MEM + ' GB') + ' of RAM)'
              : '') +
            ', the rest goes to swap in this browser (Swap below). Set Memory below to change it.') + lowHint,
    };
  const pool = Math.max(128, Math.min(WEBKIT ? DEF_MEM : 2048, Math.floor((lim * 0.5) / 64) * 64));
  if (WEBKIT)
    return {
      pool: memEff(),
      text:
        `Programs see 8 GB. Real RAM: ${memEff()} MB (checked: this device had at least ${lim} MB to spare); ` +
        `the rest goes to swap in this browser (Swap below).` +
        lowHint,
    };
  return {
    pool,
    text: `Programs see 8 GB. Real RAM: ${pool} MB (half of this device's limit, ${lim} MB); the rest goes to swap in this browser (Swap below).`,
  };
}
const showMem = () => {
  $('mem-text').textContent = budget().text + hostMemLine();
}; // first call after lowHint (item H7), below

/* ---- Settings: distro, machine (cores, memory, disk as sliders with their points), network checkboxes ----
   unkernel reads them at boot (start message `uk`); ?mem= / ?net=0 / ?wisp= in the address still win.
   A change while Linux runs shows "Restart with these settings". */
const UKP = (() => {
  try {
    const v = JSON.parse(localStorage.getItem('uk-machine'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
})();
const saveUKP = () => {
  try {
    localStorage.setItem('uk-machine', JSON.stringify(UKP));
  } catch (e) {}
};
const ISO = typeof crossOriginIsolated === 'boolean' && crossOriginIsolated; // more than 1 core needs SharedArrayBuffer
const HW = Math.max(1, Math.min(8, navigator.hardwareConcurrency || 1));
const CPU_PTS = [1, 2, 4, 6, 8].filter((n) => n <= HW);
// CORES-DEFAULT (owner 31/12: the gain on parallel work is too big to give up for a small single-task cost): with no saved
// choice, Linux gets this device's cores up to 4 (on the owner's iPhone, 7zz -mmt4 is +66% over 1 core). A saved choice is kept.
const DEF_CPUS = ISO ? Math.max(...CPU_PTS.filter((n) => n <= 4)) : 1;
const MEM_PTS = [256, 320, 384, 512, 768, 1024, 1536, 1792, 2048, 3072, 4096];
const DISK_PTS = [2, 4, 8, 16, 32, 64]; // GiB, sparse: only written blocks take space
// item DANGER-RAM (owner 15/12: "the user chooses, without today's artificial lock; the limit from the device itself"): in WebKit
// the Memory steps go up to what this device's tab holds minus the page's own ~800 MB. Safari tells a page nothing about its RAM, so
// the tab limit is the measured one (Hub testes/limite, Safari 27.3, a fixed cap per device class): iPhone ~2 GB -> up to 1 GB,
// iPad ~3 GB -> up to 2 GB; XeOS with "Share approximate memory info" gives deviceMemory: half of it. Mac Safari: up to 4 GB.
// Default: 320 MB, or RAM-BIG (iPhone 1024, iPad 1792) when the page is cross-origin isolated. Measured [CI-WebKit]
// page peaks: 320 -> 1139 MB, 640 -> 1472, 1024 -> 1839. A start that does not
// reach the prompt falls back to the default (B2-cal); a session killed by Safari suggests one step lower (H7).
const TAB_MB = !WEBKIT
  ? 0
  : /iPhone|iPod/.test(navigator.userAgent)
    ? 2048
    : IOS
      ? 3072
      : HOST_DEV
        ? HOST_DEV * 512
        : 0;
const memMax = () => {
  if (WEBKIT) return TAB_MB ? Math.max(384, ...MEM_PTS.filter((p) => p <= TAB_MB - 800)) : 4096;
  const s = limits.get();
  const lim = s.minLimit || (s.calib && !s.calib.running && s.calib.mb) || 0;
  return Math.min(4096, lim ? Math.max(384, Math.floor(lim * 0.75)) : 1024);
};
// WebKit: until the user moves the memory slider the default (DEF_MEM) applies, also over a value saved by an older version or by tune()
// item RAM-BIG (owner 19/12: "1 GB for iPhone, 1.8 GB for iPad"): measured with the live site's cross-origin isolation, the page
// settles at its fresh size + the guest RAM and work garbage does not pile up (MEM-CEILING [CI-WebKit] RAM 1024, 4 laps: settled
// 1512-1550 MB, +23 MB lap 1 -> 4). Owner's iPhone 17 Pro Max, RAM 1024 after 2 laps of work + a session save: ~1216 MB of the
// 1984 MB tab (768 MB room left). Not isolated, the same work took 3.1-4.1 GB in CI, so a page without isolation keeps DEF_MEM.
const WK_BIG = !ISO ? 0 : /iPhone|iPod/.test(navigator.userAgent) ? 1024 : IOS ? 1792 : 0;
const WK_DEF = WK_BIG || DEF_MEM;
const memEff = () =>
  WEBKIT && !UKP.memUser
    ? window.__bootFallback
      ? DEF_MEM
      : WK_DEF
    : UKP.mem || (window.__bootFallback ? DEF_MEM : AUTO_MEM); // a failed last start: the safe default
// item RESTART-RELOAD: in WebKit a second unkernel in the same tab often fails ("kernel worker failed to start": the memory
// of the first one is not given back yet; iPad 6/12 after reboot, a memory change or Erase; closing the tab fixed it). After
// a kernel has reached its prompt in this tab, a new start reloads the page instead: everything is given back, and the
// kernel and the Alpine image now come from this browser's cache (OFFLINE1). ?reload=0 keeps the old in-tab restart.
/* item XEOS-MEM1: an app that shows this page (XeOS on iPad) may push its native memory numbers here, about once a
   second, by evaluating  window.inkHostMemory({...})  (contract: docs/HOST-MEMORY.md). Only shown for now (Memory card);
   XEOS-MEM2 would size the Linux RAM and react to pressure. Safari alone never calls it: nothing changes there. */
window.INKHOST_MEM = null;
window.inkHostMemory = (m) => {
  if (!m || typeof m !== 'object') return false;
  const n = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : null);
  const pr = ['normal', 'warning', 'critical'].includes(m.pressure) ? m.pressure : null;
  window.INKHOST_MEM = {
    host: String(m.host || 'host').slice(0, 40),
    available: n(m.available),
    limit: n(m.limit),
    app: n(m.app),
    web: n(m.web),
    pressure: pr,
    t: Date.now(),
  };
  return true;
};
