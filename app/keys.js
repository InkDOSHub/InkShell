// What: the keys, the key bar and the pad with arrows.
// Never: write to the terminal's screen: keys go to Linux, which answers.
/* What the person types: the terminal's keys, the key bar (esc, tab, copy, paste ...) and the pad with the arrows. While a
   command runs, the screen stays on and a computer asks before it closes the tab (TERM-AWAKE).
   Uses `send`, `w` and `term` (terminal.js), `snapPick` (notices.js), `openFiles` (files.js). */
'use strict';

let ctrl = false;

/* TERM-AWAKE (owner 17/12, same as the Hub's long jobs): while a command runs, the screen is kept on (Wake Lock: the iPhone
   locks after 2 min and Safari then pauses the tab) and, on computers, the browser asks before the tab is closed. "Runs" =
   Enter was sent and the line under the cursor is not a shell prompt yet (checked 1 s after the output stops); full-screen
   programs (vim, top) do not count: the person is there. iPhone and iPad show no close question. */
let cmdRan = false,
  cmdBusy = false,
  cmdTimer = 0,
  cmdLock = null;
const cmdAsk = (e) => {
  e.preventDefault();
  e.returnValue = '';
  return '';
};
const cmdWake = () => {
  if (!cmdBusy || cmdLock || !navigator.wakeLock || document.visibilityState !== 'visible') return;
  navigator.wakeLock
    .request('screen')
    .then((l) => {
      if (!cmdBusy) {
        l.release().catch(() => {});
        return;
      }
      cmdLock = l;
      l.onrelease = () => {
        if (cmdLock === l) cmdLock = null;
      };
    })
    .catch(() => {});
};
const cmdSet = (on) => {
  if (on === cmdBusy) return;
  cmdBusy = on;
  if (w) w.postMessage({ type: 'busy', on }); // TERM-SNAP: a running command is saved on leaving the screen even with no output
  if (on) {
    cmdWake();
    addEventListener('beforeunload', cmdAsk);
  } else {
    if (cmdLock) cmdLock.release().catch(() => {});
    cmdLock = null;
    removeEventListener('beforeunload', cmdAsk);
  }
};
const cmdCheck = () => {
  cmdTimer = 0;
  const b = term.buffer.active;
  if (!ukBooted || !w || b.type === 'alternate') {
    cmdSet(false);
    return;
  }
  const l = b.getLine(b.baseY + b.cursorY),
    at = /[$#⇒] ?$/.test(l ? l.translateToString(false, 0, b.cursorX) : '');
  if (at) cmdRan = false;
  cmdSet(cmdRan && !at);
};
const cmdSoon = () => {
  if (!cmdTimer) cmdTimer = setTimeout(cmdCheck, 1000);
};
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') cmdWake();
});
let lastEnter = 0;
term.onData((d) => {
  if (!w) return;
  if (snapPick) {
    if (/^[\rcC]$/.test(d)) snapPick(true);
    else if (/^[nN]$/.test(d)) snapPick(false);
    return;
  }
  if (/^[\r\n]+$/.test(d)) {
    // one Enter (\r, \n or \r\n); iOS can send it twice for one tap
    const t = performance.now();
    if (t - lastEnter < 150) return;
    lastEnter = t;
    d = '\r';
  }
  if (d === '\r' || d === '\x03') {
    cmdRan = d === '\r';
    cmdSoon();
  }
  if (ctrl && d.length === 1) {
    const c = d.toUpperCase().charCodeAt(0);
    if (c >= 64 && c < 96) d = String.fromCharCode(c - 64);
    ctrl = false;
    $('ctrl').classList.remove('on');
  }
  send(d);
});

const K = {
  esc: '\x1b',
  tab: '\t',
  '^C': '\x03',
  '^D': '\x04',
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
};
$('keys').addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  const k = b.dataset.k;
  if (k === 'file') {
    openFiles('~/Output');
    return;
  } // FILES-UI: the file manager at ~/Output; "Select file" there picks files of this device
  if (k === 'copy') {
    // item TERM-COPY (owner 10/12: on the phone nothing in the terminal can be selected or copied): the whole buffer
    const buf = term.buffer.active,
      lines = [];
    for (let i = 0; i < buf.length; i++) {
      const l = buf.getLine(i);
      if (l) {
        const t = l.translateToString(true);
        if (l.isWrapped && lines.length) lines[lines.length - 1] += t;
        else lines.push(t);
      }
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    const text = lines.slice(-3000).join('\n') + '\n',
      n = Math.min(lines.length, 3000);
    const done = (msg) => {
      const old = b.textContent;
      b.textContent = msg;
      setTimeout(() => {
        b.textContent = old;
      }, 1600);
    };
    const save = () => {
      // no clipboard: a .txt file (Safari offers Save / Share)
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      a.download = 'inkshell-terminal-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.txt';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(a.href);
        a.remove();
      }, 4000);
      done('saved');
    };
    if (navigator.clipboard && navigator.clipboard.writeText)
      navigator.clipboard.writeText(text).then(() => done('copied ' + n), save);
    else save();
    term.focus();
    return;
  }
  if (k === 'paste') {
    // iPhone: a long press does not offer Paste in the terminal; Safari shows its own Paste bubble here
    // DISK-WK: a refused or empty read used to do nothing at all (it looked like a frozen paste); now the key says so
    const say = (msg) => {
      const old = b.textContent;
      b.textContent = msg;
      setTimeout(() => {
        b.textContent = old;
      }, 1600);
    };
    if (navigator.clipboard && navigator.clipboard.readText)
      navigator.clipboard.readText().then(
        (t) => {
          if (t) send(t.replace(/\r?\n/g, '\r'));
          else say('empty');
        },
        () => say('no access'),
      );
    else say('no access');
    term.focus();
    return;
  }
  if (k === 'pad') {
    padShow($('pad').hidden);
    return;
  }
  if (k === 'ctrl') {
    ctrl = !ctrl;
    b.classList.toggle('on', ctrl);
  } else send(K[k] || k);
  if ($('pad').hidden) term.focus(); // with the arrows open, the keyboard stays down
});

// ARROW-PAD (owner 12/12): ✥ in the key bar opens a cross of arrows with Enter in the middle; it stays open for several presses
// (a menu like Claude Code's), ✕ / ✥ again close it. PAD-OR-KEYBOARD (owner 14/12: the pad did not follow the iPhone keyboard,
// which came up over it): one at a time. Opening the pad hides the keyboard; tapping the terminal to type closes the pad.
function padPlace() {
  // just above the key bar, wherever the iPhone keyboard put it
  const p = $('pad');
  if (p.hidden) return;
  p.style.top = Math.max(8, $('keys').getBoundingClientRect().top - p.offsetHeight - 8) + 'px';
  p.style.bottom = 'auto';
}
if (window.visualViewport) visualViewport.addEventListener('resize', padPlace);
window.addEventListener('resize', padPlace);
function padShow(on, keep) {
  const p = $('pad');
  p.hidden = !on;
  $('padbtn').classList.toggle('on', on);
  $('padbtn').setAttribute('aria-expanded', String(on));
  if (on) {
    padAt = Date.now();
    term.blur();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    padPlace();
  } // the keyboard goes down, so the pad sits above the key bar and nothing covers it
  else if (!keep) term.focus(); // closed with ✕ or ✥: the keyboard comes back
}
$('pad').addEventListener('pointerdown', (ev) => ev.preventDefault()); // a pad button does not take the focus (the keyboard stays down)
$('pad').addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  const k = b.dataset.k;
  if (k === 'close') {
    padShow(false);
    return;
  }
  send(k === 'enter' ? '\r' : K[k] || k);
});
// typing again: the pad steps aside. Two signals, because on the owner's iPhone (14/12) the keyboard once came up over the
// open pad: any text field taking the focus, and the visible area shrinking by a keyboard's height (Safari shows the keyboard
// without a new focus event when the field never lost it). The first 700 ms after opening are skipped: the keyboard is going down.
let padAt = 0;
document.addEventListener('focusin', (ev) => {
  const t = ev.target;
  if (!$('pad').hidden && t && /^(TEXTAREA|INPUT)$/.test(t.tagName)) padShow(false, true);
});
if (window.visualViewport)
  visualViewport.addEventListener('resize', () => {
    if (!$('pad').hidden && Date.now() - padAt > 700 && innerHeight - visualViewport.height > 150) padShow(false, true);
  });
