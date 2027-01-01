/* What happens when a start or a session goes wrong. A page cannot tell that its tab was closed for memory, so it leaves
   marks in localStorage, and the next page reads them:
     BOOT_KEY    a start that did not reach the prompt: the next one uses the safe defaults
     TAILS_KEY   the faster engine mode closed the tab: it stays off on this device
     ALIVE_KEY   a session that ended without a goodbye: Settings suggests less memory
     TRACE_KEY   how far a dead start got (BOOT-TRACE)
   Uses the settings of memory-plan.js, and `w` and `term` (terminal.js). */
'use strict';

// item B2-cal: saved values are checked at load (a bad one is dropped: the default applies), and a start that did not reach the
// prompt (the tab was killed or the engine hung) makes this start use the safe defaults: memory DEF_MEM (WebKit 320 MB, item H5), 1 core.
const BOOT_KEY = 'inkshell-boot';
let bootFallback = '';
let oneCoreOnce = false; // CORES-DEFAULT: this start uses 1 core (the last one died with the default many cores)
/** The cores Linux gets at this start: the saved choice, else the default (memory-plan.js DEF_CPUS); 1 without isolation. */
const cpusNow = () => (ISO && !oneCoreOnce ? UKP.cpus || DEF_CPUS : 1);
{
  const okMb = (v) => typeof v === 'number' && v >= 64 && v <= 65536;
  const s = limits.get();
  let fixL = false;
  if ('minLimit' in s && !okMb(s.minLimit)) {
    delete s.minLimit;
    fixL = true;
  }
  if ('calib' in s && !(s.calib && typeof s.calib === 'object' && (s.calib.mb === 0 || okMb(s.calib.mb)))) {
    delete s.calib;
    fixL = true;
  } else if (s.calib && s.calib.running) {
    s.calib.running = false;
    fixL = true;
  } // mb 0: the probe never saved a step
  if (fixL) limits.set(s);
  let fixU = false;
  const drop = (k) => {
    if (k in UKP) {
      delete UKP[k];
      fixU = true;
    }
  };
  if ('mem' in UKP && !MEM_PTS.includes(UKP.mem)) {
    drop('mem');
    drop('memUser');
  }
  if ('cpus' in UKP && !(Number.isInteger(UKP.cpus) && UKP.cpus >= 1 && UKP.cpus <= 8)) drop('cpus');
  if ('disk' in UKP && !DISK_PTS.includes(UKP.disk)) drop('disk');
  if ('diskGrown' in UKP && !DISK_PTS.includes(UKP.diskGrown)) drop('diskGrown');
  if ('swapGiB' in UKP && ![2, 4, 8, 16, 32].includes(UKP.swapGiB)) drop('swapGiB');
  let prev = null;
  try {
    prev = JSON.parse(localStorage.getItem(BOOT_KEY));
  } catch (e) {
    prev = 'bad';
  }
  if (prev) {
    bootFallback = 'the last start did not reach the prompt';
    drop('mem');
    drop('memUser');
    if ('cpus' in UKP) {
      if (UKP.cpus !== 1) {
        UKP.cpus = 1;
        fixU = true;
      }
    } else if (DEF_CPUS > 1) {
      // CORES-DEFAULT: no saved choice (the default many cores): 1 core for this start only, so a reload during a start does
      // not keep 1 core for ever; the second dead start with the default many cores saves 1 core, as for a chosen value
      oneCoreOnce = true;
      if (prev && prev.cpus > 1) {
        UKP.cpusDied = (UKP.cpusDied || 0) + 1;
        if (UKP.cpusDied >= 2) UKP.cpus = 1;
        fixU = true;
      }
    }
  }
  if (fixU) saveUKP();
  window.__bootFallback = bootFallback;
}
// a test page that may kill the tab (?jittail=2&data=0) leaves no mark: its crash must not lower the saved memory setting
const RISKY = /[?&]jittail=(2|auto)\b/.test(location.search) && /[?&]data=0\b/.test(location.search);
const bootMark = (on) => {
  try {
    if (on && RISKY) return;
    if (on) localStorage.setItem(BOOT_KEY, JSON.stringify({ at: Date.now(), cpus: cpusNow() }));
    else localStorage.removeItem(BOOT_KEY);
  } catch (e) {}
};
// item JITTAIL-IOS: WebAssembly tail calls make the engine's JIT faster (owner's iPhone, Safari 27.3: 12-27% less CPU time), but on
// 13/12 they closed the iPad's tab 2.2 s into every start (iPadOS 27.2.1, IPAD-JIT). So an iPhone/iPad may use them only when:
//   - TAILS_IOS is true (the default for everybody) or the address has ?jittail=auto (the same rules, to test them);
//   - the browser says Version/27.3 or newer. iPad Safari's Mac user agent has it too; an app without "Version/" stays off;
//   - no page with them on ever died here: a start that died, or a tab that vanished while on the screen, turns them off on this
//     device until the browser version changes (TAILS_KEY). A page that is left fires pagehide, a killed one does not.
// While they are on, a page keeps its own mark (TAILS_KEY + '-live:' + id) in place of BOOT_KEY / ALIVE_KEY, so a crash of theirs never
// lowers the memory. A mark counts as dead only when its Web Lock is free: another open InkShell tab holds its lock. Off the
// screen iOS closes tabs for memory every day: there is no mark of theirs (ALIVE_KEY takes over after the prompt).
const TAILS_IOS = false;
const TAILS_KEY = 'inkshell-tails',
  TAILS_LIVE = TAILS_KEY + '-live:', // and an id: the mark of one page
  TAILS_MIN = [27, 3];
const TAILS_HOW = {
  start: 'the page died while Linux was starting with them on',
  run: 'the page died while Linux was running with them on',
  stuck: 'Linux did not reach the prompt with them on',
};
function storedJson(key) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v && typeof v === 'object' ? v : null;
  } catch (e) {
    return null;
  }
}
function dropStored(key) {
  try {
    localStorage.removeItem(key);
  } catch (e) {}
}
/** The version of this browser, and whether the mode is safe in it. */
function tailsVersion() {
  const ver = (/\bVersion\/(\d+(?:\.\d+)*)/.exec(navigator.userAgent) || [])[1] || '';
  const [a, b = 0] = ver.split('.').map(Number),
    newEnough = !!ver && (a > TAILS_MIN[0] || (a === TAILS_MIN[0] && b >= TAILS_MIN[1]));
  return { ver, newEnough };
}
/** Takes a lock and keeps it for as long as the page lives. */
function holdLock(name) {
  return new Promise((res, rej) => {
    navigator.locks
      .request(name, () => {
        res(true);
        return new Promise(() => {});
      })
      .catch(rej);
  });
}
/** Off on this device until the browser has another version. */
function tailsOff(how, ver) {
  try {
    localStorage.setItem(TAILS_KEY, JSON.stringify({ ver, how, at: Date.now() }));
  } catch (e) {}
}
/** Marks of pages that are gone: a mark whose page holds no lock any more is a page that died. Returns what to tell the person. */
async function tailsLeftOver(ver) {
  const marks = Object.keys(localStorage).filter((k) => k.startsWith(TAILS_LIVE)); // before the locks: a tab takes its lock first, then writes its mark
  const alive = new Set((await navigator.locks.query()).held.map((l) => l.name));
  let note = '';
  for (const k of marks) {
    if (alive.has(k)) continue;
    const m = storedJson(k);
    dropStored(k);
    if (m && m.ver === ver && TAILS_HOW[m.st]) {
      tailsOff(m.st, ver);
      note =
        'The browser closed this page last time while the faster engine mode (WebAssembly tail calls) was on. ' +
        'That mode is now off on this device until the browser is updated. Your files and settings are the same.';
    }
  }
  return note;
}
/** Holds the functions below and what they share: is the mode on, and this page's mark. */
const tails = (() => {
  const jt = new URLSearchParams(location.search).get('jittail');
  const asked = IOS && (jt === 'auto' || (TAILS_IOS && jt === null));
  const { ver, newEnough } = tailsVersion();
  const id = Math.random().toString(36).slice(2),
    mine = TAILS_LIVE + id;
  let on = false,
    held = false,
    failed = false,
    st = '',
    kept = false,
    shownAt = -1e9;
  const mark = () => localStorage.setItem(mine, JSON.stringify({ ver, st })); // throws when the browser refuses
  // the mark is there only while the page is on the screen; true = it is
  const sync = () => {
    if (!on) return false;
    if (document.hidden) {
      dropStored(mine);
      return false;
    }
    try {
      mark();
    } catch (e) {}
    return true;
  };
  async function decide() {
    if (!newEnough)
      return {
        on: false,
        why: ver
          ? 'this browser is version ' + ver + ', they need 27.3 or newer'
          : 'this browser does not say its version',
      };
    if (failed) return { on: false, why: 'the start before this one failed' };
    if (!navigator.locks) return { on: false, why: 'this browser has no Web Locks' };
    if (!held) held = await holdLock(mine);
    const note = await tailsLeftOver(ver);
    const was = storedJson(TAILS_KEY);
    if (was && was.ver === ver)
      return {
        on: false,
        why: (TAILS_HOW[was.how] || 'a page died with them on') + ' (browser version ' + ver + ')',
        note,
      };
    if (was) dropStored(TAILS_KEY); // another browser version: they get a new try
    return { on: true, why: 'browser version ' + ver };
  }
  return {
    // before the engine boots: { on, why, note }, or null when the rules do not apply (the engine then does as it always did)
    async start() {
      if (!asked) return null;
      const t = await Promise.race([
        decide(),
        new Promise((r) => setTimeout(r, 3000, { on: false, why: 'the browser did not answer in 3 s' })),
      ]).catch((e) => ({ on: false, why: String((e && e.message) || e) }));
      if (t.on)
        try {
          st = 'start';
          mark();
          on = true;
          sync();
          bootMark(false);
        } catch (e) {
          return { on: false, why: 'this browser keeps no settings' };
        }
      return t;
    },
    // at the prompt: true = this page's mark is the tail calls' own
    running() {
      if (on) st = 'run';
      return sync();
    },
    shown() {
      if (!document.hidden) shownAt = performance.now();
      return sync();
    },
    end(bad) {
      if (bad && on) failed = true;
      on = false;
      st = '';
      dropStored(mine);
    },
    // the page is left before the prompt: a start that hangs dies by the user's own reload, 60 s on the screen after the kernel began
    left() {
      kept = on && st !== 'start';
      const U = window.__uk,
        s = on && st === 'start' && U && U.stages && U.stages.find((x) => x[0] === 'start');
      if (s && performance.now() - Math.max(U.t0 + s[1], shownAt) > 60000) tailsOff('stuck', ver);
    },
    back() {
      if (kept && !on) {
        on = true;
        this.running();
      }
    }, // the browser kept the whole page (back/forward cache) and shows it again
    get on() {
      return on;
    },
  };
})();
// item H7: a session that reached the prompt and then ended without pagehide (Safari closed the tab for memory, or iOS killed it)
// leaves ALIVE_KEY behind. The next load only SUGGESTS one memory step lower in Settings > Memory; it never changes the setting
// (owner 4/12: nothing automatic). Only the user applies a lower step (Memory in Settings).
const ALIVE_KEY = 'inkshell-alive';
const aliveMark = (on) => {
  if (!on) tails.end();
  else if (tails.running()) return;
  try {
    if (on && RISKY) return;
    if (on) localStorage.setItem(ALIVE_KEY, String(memEff()));
    else localStorage.removeItem(ALIVE_KEY);
  } catch (e) {}
};
let lowHint = '',
  dropNote = '';
{
  let was = null;
  try {
    was = localStorage.getItem(ALIVE_KEY);
    localStorage.removeItem(ALIVE_KEY);
  } catch (e) {}
  const lower = MEM_PTS.filter((p) => p < memEff()).pop();
  // TAB-DROP: say it in the terminal too, where the user is looking (the first thing a new user meets on an iPhone).
  // Since SESSION-OFF (#972) no running session is kept: the note must not promise one (owner 27/12, iPhone).
  if (was)
    dropNote =
      'The browser closed this tab last time (on iPhone/iPad Safari does it to free memory, more often when the tab ' +
      'is in the background). Linux started fresh: your files in ~ and /data, the command history and the folder ' +
      'you were in are kept; programs that were running stopped.';
  if (was && WEBKIT && lower)
    lowHint =
      ` The last session ended without closing (Safari may have closed the tab for memory). If it happens again, ` +
      `set Memory one step lower, ${lower} MB.`;
}
addEventListener('pagehide', () => {
  tails.left();
  aliveMark(false);
});
addEventListener('pageshow', (e) => {
  if (e.persisted && w) tails.back();
});
document.addEventListener('visibilitychange', () => {
  if (!tails.on) return;
  if (!ukBooted) tails.shown();
  else if (document.hidden) aliveMark(true);
  else {
    tails.shown();
    try {
      localStorage.removeItem(ALIVE_KEY);
    } catch (e) {}
  }
});
// BOOT-LEAVE (owner's iPhone 19/12: a start cut 3.7 s in by a reload dropped the next one to 320 MB and 1 core, and removed the
// memory setting): a page that is left (reload, the service worker's one-time reload, closing the tab) fires pagehide; a tab the
// system kills or that crashes does not. Only those count as "a start that did not reach the prompt".
addEventListener('pagehide', () => {
  try {
    if (!ukBooted) bootMark(false);
  } catch (e) {}
});
showMem();
let bootTries = 0; // item CAL-RESTART: unkernel start attempts that failed in a row (reset at the prompt)
let bootTail = null; // the end of the output while a start has not reached the prompt yet
let ukBooted = false;
// BOOT-TRACE (owner 13/12: the iPad tab crashes ~2 s into every start, "find the cause and show the evidence"): during a start
// and its first minute the page saves, every 250 ms, the engine's own state (window.__uk: boot stage, relay, swap, the relay
// sockets from gcprobe) and the last terminal text in localStorage. A crashed tab cannot report, so the next start shows what
// the last one saved when it did not reach the prompt (and window.__lastTrace keeps it).
const TRACE_KEY = 'inkshell-trace';
let traceTail = '',
  traceT0 = 0,
  traceTimer = null;
const traceTxt = (t) =>
  String(t)
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\r/g, '');
const traceSave = (end) => {
  try {
    let uk = '';
    try {
      const seen = new WeakSet();
      uk = JSON.stringify(window.__uk || null, (k, v) => {
        if (typeof v === 'string') return v.length > 200 ? v.slice(0, 200) : v;
        if (typeof v === 'function') return undefined;
        if (v && typeof v === 'object') {
          if (seen.has(v)) return '[cycle]';
          seen.add(v);
          const c = v.constructor;
          if (c && c !== Object && c !== Array) return '[' + (c.name || 'object') + ']';
        }
        return v;
      });
    } catch (e) {
      uk = 'unreadable: ' + e.message;
    }
    localStorage.setItem(
      TRACE_KEY,
      JSON.stringify({
        at: new Date().toISOString(),
        t: Math.round(performance.now() - traceT0),
        booted: ukBooted,
        end: end || '',
        ua: navigator.userAgent.slice(0, 160),
        mem: UKP.mem || 0,
        tail: traceTail.slice(-700),
        uk: uk.slice(0, 6000),
      }),
    );
  } catch (e) {}
};
// SEC-FIX2 (security review 13/12, docs/SECURITY.md finding 2): the trace (with the last screen text) is kept only while a start
// has not reached the prompt; a good start deletes it, so nothing printed after the prompt stays in this browser's storage
const traceDone = () => {
  if (traceTimer) {
    clearInterval(traceTimer);
    traceTimer = null;
  }
  traceTail = '';
  try {
    localStorage.removeItem(TRACE_KEY);
  } catch (e) {}
};
const traceStart = () => {
  traceT0 = performance.now();
  traceTail = '';
  if (traceTimer) clearInterval(traceTimer);
  traceTimer = setInterval(() => {
    traceSave();
    if (performance.now() - traceT0 > 90000) {
      clearInterval(traceTimer);
      traceTimer = null;
      traceSave('stopped after 90 s');
    }
  }, 250);
};
{
  let last = null;
  try {
    last = JSON.parse(localStorage.getItem(TRACE_KEY) || 'null');
  } catch (e) {}
  window.__lastTrace = last;
  if (last && !bootFallback) {
    try {
      localStorage.removeItem(TRACE_KEY);
    } catch (e) {}
  } // SEC-FIX2: an old trace of a good start (builds 335-337)
  if (last && bootFallback) {
    let g = null,
      U = {};
    try {
      U = JSON.parse(last.uk) || {};
      g = U.gc;
    } catch (e) {}
    const st = g && g.stats ? g.stats : null;
    term.write(
      '\x1b[33m[BOOT-TRACE: the last start was last seen ' +
        (last.t / 1000).toFixed(1) +
        ' s in, ' +
        (last.booted ? 'after' : 'before') +
        ' the prompt; relay sockets ' +
        (st
          ? st.sockets +
            ', received ' +
            st.rxMB +
            ' MB, rotations ' +
            st.rotations +
            ', closes ' +
            JSON.stringify(st.closes || []).slice(0, 300)
          : 'none yet') +
        ']\x1b[0m\r\n',
    );
    term.write(
      '\x1b[33m[BOOT-TRACE step: ' +
        JSON.stringify({
          step: U.bootStep,
          jit: U.jitTail,
          ua: last.ua,
          stages: U.stages,
          disks: U.bootDisks,
          machine: U.bootUk,
          relay: U.relay,
          relayWaitMs: U.relayWaitMs,
          swap: U.swap,
        }).slice(0, 900) +
        ']\x1b[0m\r\n',
    );
    if (U.klog && U.klog.length)
      term.write(
        '\x1b[33m[BOOT-TRACE kernel (ms since start, last ' +
          U.klog.length +
          ' lines):\r\n  ' +
          U.klog.slice(-25).join('\r\n  ') +
          ']\x1b[0m\r\n',
      );
    term.write('\x1b[2m[last screen: ' + JSON.stringify(last.tail.slice(-240)) + ']\x1b[0m\r\n');
    term.write('\x1b[2m[engine state: ' + last.uk.slice(0, 1500) + ']\x1b[0m\r\n');
  }
}
