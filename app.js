/* Starts Linux. This file loads last: it loads the engine (unkernel.js, a real Linux kernel in WebAssembly), starts it with the
   chosen settings, and hands every message of the engine to the file that knows what to do with it.
   Uses all files of app/. They are plain scripts that share their top-level names; index.html says the order. */
'use strict';

const swOn = () => !!(navigator.serviceWorker && navigator.serviceWorker.controller);
if (navigator.serviceWorker) {
  navigator.serviceWorker.register('sw.js?v=18').catch(() => {});
}

function ukEngine() {
  let eng = null,
    dead = false;
  const q = [];
  const fake = {
    onmessage: null,
    postMessage(m) {
      if (eng) eng.post(m);
      else q.push(m);
    },
    terminate() {
      dead = true;
      if (eng) eng.stop();
    },
  };
  const emit = (data) => {
    if (fake.onmessage) fake.onmessage({ data });
  };
  const ss = (f) => {
    try {
      return f(sessionStorage);
    } catch (e) {
      return null;
    }
  };
  let leaving = false;
  addEventListener(
    'pagehide',
    () => {
      leaving = true;
    },
    { once: true },
  );
  import('./unkernel.js?v=331').then(
    async (mod) => {
      ss((s) => s.removeItem('uk-import-retry'));
      const t = dead ? null : await tails.start();
      if (dead) {
        tails.end();
        return;
      }
      eng = mod.boot({ emit, tails: t });
      for (const m of q.splice(0)) eng.post(m);
    },
    (e) => {
      // item BOOT-LOAD: right after an update the new service worker takes over while the page is still importing its
      // modules; WebKit then fails the import ("Importing a module script failed") and keeps that failure for the life of
      // the page (iPhone 6/12). A reload loads them fine: do it once, show the error only if it fails again.
      setTimeout(() => {
        // a moment later: an import cut because the page is being left (a navigation) is no reason to reload
        if (leaving) return;
        if (ss((s) => s.getItem('uk-import-retry')) === null && ss((s) => (s.setItem('uk-import-retry', '1'), true))) {
          bootMark(false); // the kernel never started: not a failed boot (that would drop to the safe 384 MB, 1 core)
          term.write('\x1b[2m[loading the terminal again after an update]\x1b[0m\r\n');
          location.reload();
          return;
        }
        ss((s) => s.removeItem('uk-import-retry'));
        emit({ type: 'done', boot: true, error: 'unkernel did not load: ' + e.message });
      }, 500);
    },
  );
  return fake;
}
function start() {
  if (starting || w) return;
  if (ukBooted && new URLSearchParams(location.search).get('reload') !== '0') {
    term.write('\x1b[2m[restarting: reloading the page so the browser gives the memory back]\x1b[0m\r\n');
    location.reload();
    return;
  }
  starting = true;
  if (dropNote) {
    term.write('\x1b[33m[' + dropNote + ']\x1b[0m\r\n');
    dropNote = '';
  }
  if (bootFallback) {
    term.write(
      '\x1b[33m[' +
        bootFallback +
        ': starting with the safe defaults, ' +
        DEF_MEM +
        ' MB of memory, 1 core]\x1b[0m\r\n',
    );
    bootFallback = '';
  }
  term.write('\x1b[2m[ .. ] Starting Linux\x1b[0m'); // BOOT-BANNER: the engine rewrites this line (short: one row on a phone)
  bootMark(true);
  bootTail = '';
  w = ukEngine();
  traceStart();
  starting = false;
  nudgeProbe = true;
  w.postMessage({ type: 'ls', path: '' }); // C2: are there user files? (answered once the shell is up)
  w.onmessage = (ev) => {
    const m = ev.data;
    if (m.type === 'done') tails.end(m.boot);
    if (m.type === 'out') {
      termOut(m.text);
      if (cmdRan || cmdBusy) cmdSoon();
      if (traceTimer) traceTail = (traceTail + traceTxt(m.text)).slice(-1500);
      if (stCap !== null) stCap = (stCap + m.text).slice(-8000); // item ST1: the self-test reads its command's output
      if (bootTail !== null) {
        bootTail = (bootTail + m.text).slice(-200);
        if (/[$#⇒] ?$/.test(bootTail.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\s+$/, ' '))) {
          bootTail = null;
          bootMark(false);
          aliveMark(true);
          ukBooted = true;
          mntRestore().catch(() => {});
          roomLabBoot();
          traceDone();
          bootTries = 0;
          memSend(false);
        }
      }
    } else if (m.type === 'snap-ask') snapAsk(m);
    else if (m.type === 'restored') {
      // TERM-SNAP: the saved machine runs again (no boot, so no prompt to wait for)
      bootTail = null;
      bootMark(false);
      aliveMark(true);
      ukBooted = true;
      roomLabBoot();
      traceDone();
      bootTries = 0;
      memSend(false);
      term.write(
        '\r\n\x1b[33m[Continued the session saved ' +
          new Date(m.at).toLocaleString() +
          '. Programs that were running go on; press Enter for a prompt.]\x1b[0m\r\n',
      );
    } else if (m.type === 'file') {
      if (m.to === 'play') playGot(m);
      else dlGot(m);
    } else if (m.type === 'ls') {
      if (nudgeProbe && m.items && $('dl').hidden) nudgeProbed(m);
      else dlShow(m);
    } else if (m.type === 'put-done') {
      if (pasteDone(m)) return;
      if (shotDone(m)) return;
      const u = m.unpack;
      if (!typeWait)
        term.write(
          '\r\n\x1b[2m[' +
            m.name +
            (!m.ok
              ? ': could not be saved in Linux'
              : u && u.to
                ? ' unpacked as ' +
                  u.to +
                  (u.kept
                    ? ' (' +
                      u.kept +
                      ' file' +
                      (u.kept > 1 ? 's' : '') +
                      ' already there kept as ' +
                      (u.kept > 1 ? 'they were' : 'it was') +
                      ')'
                    : '')
                : ' saved as ' + m.path + (u && u.err ? ' (not unpacked: ' + u.err + ')' : '')) +
            ']\x1b[0m\r\n',
        );
      window.__putDone = (window.__putDone || 0) + 1;
      if (typeWait) {
        // FILE-PICK: all files in, then their paths typed at the cursor (no Enter): a prompt asking for a path gets it
        if (m.ok) typeWait.paths.push("'" + m.path.replace(/'/g, "'\\''") + "'");
        else typeWait.bad.push(m.name);
        if (--typeWait.left <= 0) {
          const t = typeWait;
          typeWait = null;
          if (t.bad.length) term.write('\x1b[33m[could not be saved in Linux: ' + t.bad.join(', ') + ']\x1b[0m');
          if (t.paths.length) {
            if (t.print) term.write('\r\n\x1b[2m[saved: ' + t.paths.join(' ') + ']\x1b[0m\r\n');
            else send(t.paths.join(' '));
          }
        }
      }
    } else if (m.type === 'store') stShow(m);
    else if (m.type === 'dbg') window.__dbg = m.d;
    else if (m.type === 'mfetch') mountFetch(m.paths);
    else if (m.type === 'msync') {
      syncQ = syncQ.then(() => mountSync(m.root, m.ops));
    } // one after another: a big file is written in many steps
    else if (m.type === 'range') {
      const r = ranges.get(m.id);
      if (r) {
        ranges.delete(m.id);
        r(m);
      }
    } else if (m.type === 'saved') term.write('\r\n\x1b[2m[files saved]\x1b[0m\r\n');
    else if (m.type === 'info') {
      pref.set('alpine-user', m.user || '');
    } else if (m.type === 'done' && m.boot && (UKP.cpus || 1) > 1) {
      // more than 1 core did not boot here: 1 core, still unkernel
      term.write(
        '\r\n\x1b[33m[unkernel did not start with ' +
          UKP.cpus +
          ' cores (' +
          (m.error || '?') +
          '): trying 1 core]\x1b[0m\r\n',
      );
      if (w) w.terminate();
      w = null;
      UKP.cpus = 1;
      saveUKP();
      start();
    } else if (m.type === 'done' && m.boot && bootTries < 2 && !new URLSearchParams(location.search).has('ukfail')) {
      // item CAL-RESTART: try again before giving up (iPhone after Calibrate:
      // the probe's 512 MB was not given back yet when Linux started again, "kernel worker failed to start"; closing the tab fixed it)
      bootTries++;
      const wait = bootTries * 5;
      term.write(
        '\r\n\x1b[33m[unkernel did not start (' +
          (m.error || '?') +
          '): the browser may still be giving memory back; trying again in ' +
          wait +
          ' s]\x1b[0m\r\n',
      );
      if (w) w.terminate();
      w = null;
      setTimeout(() => {
        if (!w) start();
      }, wait * 1000);
    } else if (m.type === 'done' && m.boot) {
      // unkernel could not start here: say so
      term.write(
        '\r\n\x1b[33m[unkernel did not start: ' +
          (m.error || '?') +
          ']\x1b[0m\r\nClose other tabs, then Settings > Start (or lower Memory).\r\n',
      );
      if (w) w.terminate();
      w = null;
      window.__ukFallback = m.error || 'boot';
      setTimeout(() => {
        if (!w) openSettings();
      }, 1500);
    } else if (m.type === 'done') {
      term.write('\r\n\x1b[2m[' + (m.error ? 'stopped: ' + m.error : 'Linux ended') + ']\x1b[0m\r\n');
      if (w) w.terminate();
      w = null;
      setTimeout(() => {
        if (!w) openSettings();
      }, 1500);
    }
  };
  fit();
  w.postMessage({
    type: 'start',
    rows: term.rows,
    cols: term.cols,
    network,
    poolMb: budget().pool,
    targetMb: 8192,
    sw: swOn(),
    uk: ukStart(),
  });
  for (const [root, m] of mounted) {
    w.postMessage({ type: 'mount', root, list: m.list, src: m.src, overlay: !!m.overlay });
  } // mounted before a restart
}

addEventListener('resize', () => fit());
// iPhone/iPad: the on-screen keyboard covers the page; shrink it to the visible area so the key bar stays above the keyboard
const vv = window.visualViewport;
if (vv) {
  const fitView = () => {
    document.body.style.height = vv.height + 'px';
    window.scrollTo(0, 0);
    fit();
  };
  vv.addEventListener('resize', fitView);
  vv.addEventListener('scroll', () => window.scrollTo(0, 0));
  fitView();
}
// no auto-capitals or auto-correct in the terminal
const ta = document.querySelector('.xterm-helper-textarea');
if (ta) {
  ta.setAttribute('autocapitalize', 'off');
  ta.setAttribute('autocorrect', 'off');
  ta.setAttribute('spellcheck', 'false');
  ta.setAttribute('autocomplete', 'off');
}
// Linux starts at once with the saved choices (the panel with the settings comes back when it stops).
// Inside InkOS (?inkos=1) the window is the terminal, so the page's own header (back link,
// title) steps aside.
if (new URLSearchParams(location.search).has('inkos')) document.body.classList.add('embed');
$('start').click();
