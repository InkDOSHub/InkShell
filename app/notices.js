// What: the small notices: memory, a saved session, time to export.
// Never: be a dialog that stops the person's work: a slim strip is enough.
/* What the page tells the person: the tab was in the background, memory is critical, a saved session can continue, and it is
   time to export files. Small and out of the way on purpose (QUIET-NOTICES).
   Uses `term` and `w` (terminal.js), `ukBooted` (start-safety.js), `hostPressure` (memory-plan.js). */
'use strict';

// BG-PAUSE (Reddit feedback 16/12): Safari pauses a tab it is not showing (owner iPhone: swap reads ~150 MB/s in front, 0-12 MB/s
// behind, 0 with another app in front). Someone who comes back after minutes would think a long job hung: say it once, on return.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = Date.now();
    return;
  }
  const away = hiddenAt ? Date.now() - hiddenAt : 0;
  hiddenAt = 0;
  if (away < 60000 || !ukBooted || term.buffer.active.type === 'alternate') return; // short trips, before the prompt, full-screen programs: nothing
  const m = Math.round(away / 60000),
    t = m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
  term.write(
    '\r\n\x1b[33m[This tab was in the background for ' +
      t +
      '. The browser pauses a tab it is not showing, so a program that was running did not advance meanwhile; ' +
      'it continues now. Keep the terminal in front during long jobs.]\x1b[0m\r\n',
  );
});
// item XEOS-MEM2: on 'serious'/'critical' the engine frees memory (spare WebAssembly Workers); on 'critical' one
// dim line asks to save (at most once a minute). Only where the browser offers the 'memory' source (XeOS); Chrome has 'cpu' only.
let memWarnAt = -1e9;
const memSend = (relief) => {
  if (w && ukBooted && (HOST_DEV || hostPressure))
    w.postMessage({ type: 'mem', dev: HOST_DEV, level: hostPressure || 'unknown', relief });
};
// PRESSURE-OFF2 (13/12): off by default again. On the owner's iPad in XeOS, a window whose page runs this observer runs the
// Linux kernel about 5x slower (BusyBox loop 20000: 4.73 s with the observer, 0.79 s with ?pressure=0, same XeOS option on;
// realbench about 20000 vs 8000 ms) until the window is closed. ?pressure=1 turns it on (for tests).
try {
  if (
    new URLSearchParams(location.search).get('pressure') === '1' &&
    self.PressureObserver &&
    (PressureObserver.knownSources || []).includes('memory')
  ) {
    new PressureObserver((recs) => {
      const r = recs[recs.length - 1];
      if (!r || r.state === hostPressure) return;
      hostPressure = r.state;
      window.__inkPressure = r.state;
      memSend(r.state === 'serious' || r.state === 'critical');
      if (r.state === 'critical' && w && Date.now() - memWarnAt > 60000) {
        memWarnAt = Date.now();
        term.write(
          '\r\n\x1b[2m[memory is critical on this device: save your work; the app may close this tab]\x1b[0m\r\n',
        );
      }
      showMem();
    })
      .observe('memory', { sampleInterval: 2000 })
      .catch(() => {});
  }
} catch (e) {}
/* ---- C2: export reminder. Safari erases script-writable site data after ~7 days without use (not for a
   Home Screen app). Not standalone + user files in the home folder + last Export > 3 days ago (or never) =
   a reminder. Not shown inside InkOS (?inkos=1). All text via textContent.
   QUIET-NOTICES (owner 20/12): no banner over the terminal any more: a small amber dot on the Machine menu (and on Export), and
   one line in that menu ("Export your files" / "Later"). #nudge stays as the hidden state holder the tests read. */
const NUDGE_EXP = 'ink.lastExport',
  NUDGE_SNZ = 'ink.exportSnooze',
  NUDGE_MS = 3 * 86400000;
let nudgeProbe = false,
  nudgeFiles = false;
const lsMem = {},
  lsOnly = {}; // item B1: in-memory copy, used when localStorage throws, so Later still hides for the session
const lsGet = (k) => {
  if (lsOnly[k]) return lsMem[k] || 0;
  try {
    return +localStorage.getItem(k) || 0;
  } catch (e) {
    return lsMem[k] || 0;
  }
};
const lsSet = (k, v) => {
  lsMem[k] = +v;
  try {
    localStorage.setItem(k, String(v));
    delete lsOnly[k];
  } catch (e) {
    lsOnly[k] = true;
  }
};
function nudgeStandalone() {
  try {
    return navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  } catch (e) {
    return false;
  }
}
function nudgeCheck() {
  const el = $('nudge');
  if (!el) return;
  const now = Date.now();
  const show =
    !nudgeStandalone() &&
    !new URLSearchParams(location.search).has('inkos') &&
    nudgeFiles &&
    now - lsGet(NUDGE_EXP) > NUDGE_MS &&
    now > lsGet(NUDGE_SNZ);
  // item B1: the inline display:flex beat the hidden attribute (Later did nothing), so set display too
  el.hidden = !show;
  el.style.display = 'none';
  window.__inkExp = show ? (lsGet(NUDGE_EXP) ? Math.floor((now - lsGet(NUDGE_EXP)) / 86400000) : -1) : null;
  for (const b of [$('exp'), document.querySelector('#ukbar [data-k=menu]')])
    if (b) b.classList.toggle('has-exp', show);
}
function nudgeProbed(m) {
  nudgeProbe = false;
  nudgeFiles = (m.items || []).some((it) => !it.name.startsWith('.')); // your own files, not the shell's dotfiles
  nudgeCheck();
}
function nudgeMarkExport() {
  lsSet(NUDGE_EXP, Date.now());
  nudgeCheck();
}
(() => {
  const el = document.createElement('div');
  el.id = 'nudge';
  el.hidden = true;
  el.setAttribute('role', 'status');
  el.style.cssText =
    'display:none;position:fixed;left:8px;right:8px;bottom:8px;z-index:50;flex-wrap:wrap;gap:8px;' +
    'align-items:center;padding:8px 12px;border-radius:10px;background:#2b2b31;color:#f2f2f4;font-size:13px;box-shadow:0 2px 12px #0006';
  const t = document.createElement('span');
  t.style.flex = '1 1 240px';
  t.textContent =
    "Safari may erase this site's data after about 7 days without use. Export your files (menu > Export) or add InkShell to the Home Screen.";
  const mk = (id, label, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.id = id;
    b.textContent = label;
    b.style.cssText =
      'font:inherit;padding:4px 12px;border-radius:8px;border:1px solid #888;background:transparent;color:inherit';
    b.onclick = fn;
    return b;
  };
  el.append(
    t,
    mk('nudge-now', 'Export now', () => {
      $('exp').click();
    }),
    mk('nudge-later', 'Later', () => {
      lsSet(NUDGE_SNZ, Date.now() + NUDGE_MS);
      nudgeCheck();
    }),
  );
  document.body.append(el);
  window.__nudge = {
    check: nudgeCheck,
    setFiles: (v) => {
      nudgeFiles = !!v;
      nudgeCheck();
    },
  };
  try {
    if (navigator.storage && navigator.storage.persisted)
      navigator.storage
        .persisted()
        .then((p) => {
          const n = $('persist-n');
          if (n)
            n.textContent =
              'Storage kept: ' +
              (p ? 'yes' : 'no') +
              (p ? '.' : ' (Safari may erase it after about 7 days without use; Export often).');
        })
        .catch(() => {});
  } catch (e) {}
})();
/* SEC-PERSIST2: while /data runs in memory (window.__uk.diskMode, uk-disk.js dataInMemory) changes are NOT saved: a small
   mark on the Disk indicator and on Save files now, for as long as it lasts (the terminal says why once). Called by the bar's
   timer (monitor.js); writes the page only when the state changes. */
let diskMemShown = false;
function diskMark() {
  const u = window.__uk || {},
    mem = u.diskMode === 'memory';
  if (mem === diskMemShown) return;
  diskMemShown = mem;
  const tip = mem ? 'NOT saved: /data is in memory (' + (u.diskWhy || 'unknown') + ')' : '';
  const ind = document.querySelector('#ukbar [data-k=disk]'),
    save = $('save');
  if (ind) {
    ind.classList.toggle('disk-mem', mem);
    ind.title = mem ? 'Disk: ' + tip : 'Disk';
  }
  if (save) {
    save.classList.toggle('disk-mem', mem);
    save.title = tip;
    save.textContent = (mem ? '⚠ ' : '') + 'Save files now';
  }
}
