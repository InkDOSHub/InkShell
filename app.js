/* Starts Linux. This file loads last: it loads the engine (unkernel.js, a real Linux kernel in WebAssembly), starts it with the
   chosen settings, and hands every message of the engine to the file that knows what to do with it.
   Uses all files of app/. They are plain scripts that share their top-level names; index.html says the order. */
'use strict';

const swOn = () => !!(navigator.serviceWorker && navigator.serviceWorker.controller);
if (navigator.serviceWorker) {
  navigator.serviceWorker
    .register('sw.js?v=24')
    .then((g) => {
      // SW-SWITCH: a page that is not cross-origin isolated has a service worker from before COI-DEFAULT, on a site that does not send the
      // headers itself. Its programs talk through the service worker, and with the old one some never started: the new one takes over.
      if (self.crossOriginIsolated) return;
      const take = () => (g.installing || g.waiting)?.postMessage({ take: true });
      take();
      g.addEventListener('updatefound', take);
    })
    .catch(() => {});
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
  import('./unkernel.js?v=380').then(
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

/** Starts Linux: says why when this start uses other settings than the last one, loads the engine, sends it the settings. */
function start() {
  if (starting || w) return;
  if (ukBooted && new URLSearchParams(location.search).get('reload') !== '0') {
    term.write('\x1b[2m[restarting: reloading the page so the browser gives the memory back]\x1b[0m\r\n');
    location.reload();
    return;
  }
  starting = true;
  sayStartNotes();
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
    engineMessages[m.type]?.(m);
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
function sayStartNotes() {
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
}

/** What the page does with each message of the engine. */
const engineMessages = {
  out: gotOutput,
  'snap-ask': (m) => snapAsk(m),
  restored(m) {
    // TERM-SNAP: the saved machine runs again (no boot, so no prompt to wait for)
    linuxIsUp(true);
    term.write(
      '\r\n\x1b[33m[Continued the session saved ' +
        new Date(m.at).toLocaleString() +
        '. Programs that were running go on; press Enter for a prompt.]\x1b[0m\r\n',
    );
  },
  file(m) {
    if (m.to === 'play') playGot(m);
    else dlGot(m);
  },
  ls(m) {
    if (nudgeProbe && m.items && $('dl').hidden) nudgeProbed(m);
    else dlShow(m);
  },
  'put-done': gotSavedFile,
  store: (m) => stShow(m),
  dbg(m) {
    window.__dbg = m.d;
  },
  mfetch(m) {
    mountFetch(m.paths);
  },
  msync(m) {
    syncQ = syncQ.then(() => mountSync(m.root, m.ops)); // one after another: a big file is written in many steps
  },
  range(m) {
    const r = ranges.get(m.id);
    if (r) {
      ranges.delete(m.id);
      r(m);
    }
  },
  saved() {
    term.write('\r\n\x1b[2m[files saved]\x1b[0m\r\n');
  },
  info(m) {
    pref.set('alpine-user', m.user || '');
  },
  done: linuxEnded,
};

function gotOutput(m) {
  termOut(m.text);
  if (cmdRan || cmdBusy) cmdSoon();
  if (traceTimer) traceTail = (traceTail + traceTxt(m.text)).slice(-1500);
  if (stCap !== null) stCap = (stCap + m.text).slice(-8000); // item ST1: the self-test reads its command's output
  if (bootTail === null) return;
  bootTail = (bootTail + m.text).slice(-200);
  if (!/[$#⇒] ?$/.test(bootTail.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\s+$/, ' '))) return;
  linuxIsUp(false);
}

/** The first prompt, or a saved session that runs again (`restored`): this start is a good one. */
function linuxIsUp(restored) {
  bootTail = null;
  bootMark(false);
  aliveMark(true);
  ukBooted = true;
  updKeyNew(); // item INK-UPDATE-OSC (app/update.js): a new code for inkupdate at every start
  if (!restored) mntRestore().catch(() => {});
  roomLabBoot();
  traceDone();
  bootTries = 0;
  memSend(false);
}

/** A file from this device is in Linux (or could not be saved there). */
function gotSavedFile(m) {
  if (pasteDone(m) || shotDone(m)) return;
  if (!typeWait) saySavedFile(m);
  window.__putDone = (window.__putDone || 0) + 1;
  if (typeWait) typeSavedFile(m);
}
function saySavedFile(m) {
  const u = m.unpack;
  let what = ': could not be saved in Linux';
  if (m.ok && u && u.to) {
    what = ' unpacked as ' + u.to;
    if (u.kept)
      what +=
        ' (' +
        u.kept +
        (u.kept > 1 ? ' files already there kept as they were)' : ' file already there kept as it was)');
  } else if (m.ok) what = ' saved as ' + m.path + (u && u.err ? ' (not unpacked: ' + u.err + ')' : '');
  term.write('\r\n\x1b[2m[' + m.name + what + ']\x1b[0m\r\n');
}
// FILE-PICK: all files in, then their paths typed at the cursor (no Enter): a prompt asking for a path gets it
function typeSavedFile(m) {
  if (m.ok) typeWait.paths.push("'" + m.path.replace(/'/g, "'\\''") + "'");
  else typeWait.bad.push(m.name);
  if (--typeWait.left > 0) return;
  const t = typeWait;
  typeWait = null;
  if (t.bad.length) term.write('\x1b[33m[could not be saved in Linux: ' + t.bad.join(', ') + ']\x1b[0m');
  if (!t.paths.length) return;
  if (t.print) term.write('\r\n\x1b[2m[saved: ' + t.paths.join(' ') + ']\x1b[0m\r\n');
  else send(t.paths.join(' '));
}

/** Linux ended, or did not start (m.boot): then again with 1 core, then twice after a wait, then Settings. */
function linuxEnded(m) {
  const tryAgain = m.boot && bootTries < 2 && !new URLSearchParams(location.search).has('ukfail');
  if (m.boot && (UKP.cpus || 1) > 1) startWithOneCore(m);
  else if (tryAgain) startLater(m);
  else {
    if (m.boot)
      term.write(
        '\r\n\x1b[33m[unkernel did not start: ' +
          (m.error || '?') +
          ']\x1b[0m\r\nClose other tabs, then Settings > Start (or lower Memory).\r\n',
      );
    else term.write('\r\n\x1b[2m[' + (m.error ? 'stopped: ' + m.error : 'Linux ended') + ']\x1b[0m\r\n');
    dropEngine();
    if (m.boot) window.__ukFallback = m.error || 'boot';
    setTimeout(() => {
      if (!w) openSettings();
    }, 1500);
  }
}
function dropEngine() {
  if (w) w.terminate();
  w = null;
}
function startWithOneCore(m) {
  term.write(
    '\r\n\x1b[33m[unkernel did not start with ' +
      UKP.cpus +
      ' cores (' +
      (m.error || '?') +
      '): trying 1 core]\x1b[0m\r\n',
  );
  dropEngine();
  UKP.cpus = 1;
  saveUKP();
  start();
}
// item CAL-RESTART: try again before giving up (iPhone after Calibrate:
// the probe's 512 MB was not given back yet when Linux started again, "kernel worker failed to start"; closing the tab fixed it)
function startLater(m) {
  bootTries++;
  const wait = bootTries * 5;
  term.write(
    '\r\n\x1b[33m[unkernel did not start (' +
      (m.error || '?') +
      '): the browser may still be giving memory back; trying again in ' +
      wait +
      ' s]\x1b[0m\r\n',
  );
  dropEngine();
  setTimeout(() => {
    if (!w) start();
  }, wait * 1000);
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
// item WEBKIT-LAB: ?lab=... opens the test lab in place of Linux; each of its tests presses Start itself.
if (LAB)
  import('./lab.js?v=4')
    .then((m) => {
      const build = (/app\.js\?v=(\d+)/.exec(document.documentElement.innerHTML) || [])[1] || '?';
      return m.lab({ start: () => $('start').click(), booted: () => ukBooted, mem: memEff(), build });
    })
    .catch((e) => {
      term.write('\r\n[the lab did not load: ' + ((e && e.message) || e) + ']\r\n');
    });
else {
  // Not a click on Start: that clears the screen, and with it what the files before this one wrote (BOOT-TRACE).
  $('panel').hidden = true;
  fit();
  start();
  term.focus();
}
