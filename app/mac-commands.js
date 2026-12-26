// What: the page's half of open, get, pbcopy, pbpaste, say and others.
// Never: share, pick files or touch the clipboard without the person's tap: any program can print these sequences.
/* The page's half of open, get, pbcopy, pbpaste, say, screencapture, afplay and caffeinate. The commands are in
   overlay/usr/local/bin: they print an escape sequence, and the two handlers in this file (OSC 52 and OSC 1337) do the rest.
   Uses `term` and `w` (terminal.js), the Files panel (files.js, file-transfer.js) and roomtest.js. */
'use strict';

/* ---- TERM-OPEN: macOS-like open / get / pbcopy / pbpaste (scripts in overlay/usr/local/bin) ----
   They print an escape sequence the terminal hides: OSC 52 (pbcopy, the standard one) or OSC 1337;InkX=BASE64.
   Safari only shares, picks files or touches the clipboard inside a tap, so each one shows a button (#ask) at
   the bottom of the screen; open FILE opens the Files panel with the file ready (its Save to Files / Share).
   Any program's output can print these sequences: nothing happens without the person's tap, and get / pbpaste
   only write where the person's own files are (home, /root, /tmp, /mnt). */
const b64txt = (s) => {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
  } catch (e) {
    return null;
  }
};
const userDir = (p) =>
  !!p &&
  /^\//.test(p) &&
  !/(^|\/)\.\.(\/|$)/.test(p) &&
  (/^\/(root|tmp|mnt|home)(\/|$)/.test(p) || (dlHome && (p === dlHome || p.startsWith(dlHome + '/'))));
let askTimer = null;
function ask(label, btn, act) {
  let a = $('ask');
  if (!a) {
    a = document.createElement('div');
    a.id = 'ask';
    document.body.append(a);
  }
  a.textContent = '';
  const t = document.createElement('span');
  t.textContent = label;
  a.append(t);
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = btn;
  b.onclick = async () => {
    close();
    try {
      await act();
    } catch (e) {
      term.write('\r\n\x1b[33m[' + btn + ': ' + ((e && e.message) || e) + ']\x1b[0m\r\n');
    }
    term.focus();
  };
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'x';
  x.textContent = '×';
  x.setAttribute('aria-label', 'Close');
  x.onclick = () => {
    close();
    term.focus();
  };
  a.append(b, x);
  a.hidden = false;
  clearTimeout(askTimer);
  askTimer = setTimeout(close, 120000);
  function close() {
    clearTimeout(askTimer);
    a.hidden = true;
  }
}
let pasteWait = null,
  pasteGuard = 0;
document.addEventListener(
  'paste',
  (ev) => {
    if (Date.now() < pasteGuard) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
    }
  },
  true,
);
function pasteDone(m) {
  // pbpaste: the text is in, then an empty FILE.ok tells the script to print it
  if (!pasteWait || (m.path !== pasteWait && m.path !== pasteWait + '.ok')) return false;
  if (m.path === pasteWait) {
    if (w) w.postMessage({ type: 'put', name: pasteWait + '.ok', file: new File([], 'ok') });
  } else pasteWait = null;
  return true;
}
/* MAC-CMDS3: screencapture FILE: the terminal's screen as PNG (a page cannot capture the device's screen). The page draws
   the visible rows of the buffer (characters, colors, bold, inverse) on a canvas and writes the PNG to /tmp/.inkshot.PID,
   then an empty .ok file; no tap, since it is the terminal's own text. */
let shotWait = null;
const shotPal = (() => {
  const p = [
    '#000000',
    '#cd3131',
    '#0dbc79',
    '#e5e510',
    '#2472c8',
    '#bc3fbc',
    '#11a8cd',
    '#e5e5e5',
    '#666666',
    '#f14c4c',
    '#23d18b',
    '#f5f543',
    '#3b8eea',
    '#d670d6',
    '#29b8db',
    '#ffffff',
  ];
  const h = (n) => n.toString(16).padStart(2, '0'),
    lv = [0, 95, 135, 175, 215, 255];
  for (let i = 0; i < 216; i++) p.push('#' + h(lv[Math.floor(i / 36)]) + h(lv[Math.floor(i / 6) % 6]) + h(lv[i % 6]));
  for (let i = 0; i < 24; i++) {
    const g = h(8 + i * 10);
    p.push('#' + g + g + g);
  }
  return p;
})();
function inkShot(path) {
  const b = term.buffer.active,
    cols = term.cols,
    rows = term.rows,
    fs = term.options.fontSize || 14,
    sc = 2;
  const cv = document.createElement('canvas'),
    x = cv.getContext('2d');
  const font = (bold) => (bold ? 'bold ' : '') + fs * sc + 'px ' + term.options.fontFamily;
  x.font = font(false);
  const cw = Math.ceil(x.measureText('M').width),
    chh = Math.ceil(fs * sc * 1.2),
    pad = 8 * sc;
  cv.width = cols * cw + pad * 2;
  cv.height = rows * chh + pad * 2;
  const bg0 = (term.options.theme && term.options.theme.background) || '#000000',
    fg0 = '#e5e5e5';
  x.fillStyle = bg0;
  x.fillRect(0, 0, cv.width, cv.height);
  x.textBaseline = 'top';
  const col = (c, fg) => {
    if (fg ? c.isFgDefault() : c.isBgDefault()) return null;
    const v = fg ? c.getFgColor() : c.getBgColor();
    if (fg ? c.isFgRGB() : c.isBgRGB()) return '#' + v.toString(16).padStart(6, '0');
    return shotPal[v] || null;
  };
  const cell = b.getNullCell();
  for (let y = 0; y < rows; y++) {
    const line = b.getLine(b.viewportY + y);
    if (!line) continue;
    for (let i = 0; i < cols; i++) {
      const c = line.getCell(i, cell);
      if (!c || c.getWidth() === 0) continue;
      let f = col(c, true) || fg0,
        g = col(c, false);
      if (c.isInverse()) {
        const t = f;
        f = g || bg0;
        g = t;
      }
      if (c.isBold() && !c.isFgRGB() && c.isFgPalette() && c.getFgColor() < 8) f = shotPal[c.getFgColor() + 8];
      const px = pad + i * cw,
        py = pad + y * chh,
        w2 = cw * Math.max(1, c.getWidth());
      if (g) {
        x.fillStyle = g;
        x.fillRect(px, py, w2, chh);
      }
      const ch = c.getChars();
      if (ch && ch !== ' ') {
        x.font = font(c.isBold());
        x.fillStyle = c.isDim() ? f + '99' : f;
        x.fillText(ch, px, py + Math.round(fs * sc * 0.1));
      }
      if (c.isUnderline()) {
        x.fillStyle = f;
        x.fillRect(px, py + chh - sc * 2, w2, sc);
      }
    }
  }
  cv.toBlob((blob) => {
    shotWait = path;
    if (w) w.postMessage({ type: 'put', name: path, file: new File([blob || new Blob([])], 'screen.png') });
  }, 'image/png');
}
function shotDone(m) {
  if (!shotWait || (m.path !== shotWait && m.path !== shotWait + '.ok')) return false;
  if (m.path === shotWait) {
    if (w) w.postMessage({ type: 'put', name: shotWait + '.ok', file: new File([], 'ok') });
  } else shotWait = null;
  return true;
}
term.parser.registerOscHandler(52, (data) => {
  // pbcopy: "c;BASE64" ("?" = a query: not answered)
  const b = data.slice(data.indexOf(';') + 1);
  if (b === '?' || b.length > 5600000) return true;
  const txt = b64txt(b);
  if (txt === null) return true;
  const n = new TextEncoder().encode(txt).length;
  const copy = () =>
    (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(
      () => term.write('\r\n\x1b[2m[copied ' + human(n) + ']\x1b[0m\r\n'),
      () => term.write('\r\n\x1b[2m[this browser did not allow the copy]\x1b[0m\r\n'),
    );
  // SEC-FIX1 (security review 13/12, docs/SECURITY.md finding 1): always one tap first, in every browser. Any text shown in the
  // terminal (cat of a downloaded file) can carry this sequence, and Chrome/Edge would otherwise set the clipboard silently
  ask(
    'Copy ' +
      human(n) +
      ' to the clipboard? (pbcopy): ' +
      JSON.stringify(txt.slice(0, 40)) +
      (txt.length > 40 ? '…' : ''),
    'Copy',
    copy,
  );
  return true;
});
term.parser.registerOscHandler(1337, (data) => {
  const i = data.indexOf('='),
    k = data.slice(0, i),
    v = i > 0 ? b64txt(data.slice(i + 1)) : null;
  if (!v || !/^Ink/.test(k)) return false;
  if (k === 'InkOpenUrl' && /^https?:\/\//.test(v))
    ask(v.length > 60 ? v.slice(0, 57) + '…' : v, 'Open', () => {
      window.open(v, '_blank', 'noopener');
    });
  else if (k === 'InkOpenDir' && v[0] === '/') openFiles(v);
  else if (k === 'InkOpen' && v[0] === '/') {
    dlOpenPick = v;
    openFiles(v.replace(/\/[^/]*$/, '') || '/');
  } // dlShow picks it once listed
  else if (k === 'InkGet' && userDir(v))
    ask('Files of this device → ' + v, 'Choose files', () => {
      pickType = v;
      impDir = null;
      $('file').click();
    });
  else if (k === 'InkPaste' && /^\/tmp\/\.pbpaste\.\d+$/.test(v))
    ask('pbpaste: the clipboard of this device', 'Paste', async () => {
      pasteGuard = Date.now() + 4000; // owner iPad 10/12: the system Paste bubble also pasted into the command line
      const txt = await navigator.clipboard.readText();
      pasteWait = v;
      if (w) w.postMessage({ type: 'put', name: v, file: new File([txt], 'paste.txt') });
    });
  else if (k === 'InkSay') {
    try {
      inkSay(v);
    } catch (e) {}
  } // an exception here would stop the terminal output
  else if (k === 'InkShot' && /^\/tmp\/\.inkshot\.\d+$/.test(v)) {
    try {
      inkShot(v);
    } catch (e) {}
  } else if (k === 'InkPlay') {
    try {
      inkPlay(v);
    } catch (e) {}
  } else if (k === 'InkUpdate') {
    try {
      inkUpdate(v); // item INK-UPDATE-OSC (app/update.js)
    } catch (e) {}
  } else if (k === 'InkWake') cafSet(v === 'on');
  else if (k === 'InkRoom') {
    if (v.startsWith('auto:')) roomAuto(v.slice(5));
    else if (v === 'auto-reset') roomAutoSet([]);
    else if (v === 'reload') {
      roomSay('automatic run: reloading the page');
      setTimeout(() => location.reload(), 1500);
    } else if (v === 'report') roomReport();
    else if (/^prog(end)?:\d+$/.test(v) && ROOMLAB) RoomLab.prog(v);
    else if (/^lab[23]?$/.test(v) && self.RoomLab) {
      roomSay(
        'room lab: starting; the page changes and the tab closes by itself (tap ↻ if Safari shows "a problem occurred")',
      );
      setTimeout(() => RoomLab.begin(v), 2000);
    } else roomAsk(v === 'trim');
  }
  return true;
});
/* MAC-CMDS (owner 19/12): say and caffeinate (overlay/usr/local/bin), as on macOS.
   say: "RATE<tab>VOICE<tab>TEXT" spoken with the device's voices; Safari may want a tap before the first speech, so when
   nothing starts within 1.5 s a Speak button appears. caffeinate: the screen stays on (Wake Lock) from "on" to "off". */
function inkSay(v) {
  const [r, voice, ...rest] = v.split('\t'),
    txt = rest.join('\t').slice(0, 32768),
    S = window.speechSynthesis;
  if (!txt || !S || !window.SpeechSynthesisUtterance) {
    term.write('\r\n\x1b[33m[say: this browser has no voices]\x1b[0m\r\n');
    return;
  }
  const speak = () => {
    const u = new SpeechSynthesisUtterance(txt);
    if (+r > 0) u.rate = Math.min(10, Math.max(0.1, +r / 175));
    if (voice) {
      const vs = S.getVoices(),
        q = voice.toLowerCase();
      const m =
        vs.find((x) => x.name.toLowerCase() === q) ||
        vs.find((x) => x.name.toLowerCase().startsWith(q)) ||
        vs.find((x) => x.lang.toLowerCase().replace('_', '-').startsWith(q));
      if (m) {
        try {
          u.voice = m;
        } catch (e) {}
        u.lang = m.lang;
      } else if (/^[a-z]{2}([-_][a-z]{2})?$/i.test(voice)) u.lang = voice;
    }
    let began = false;
    u.onstart = () => {
      began = true;
    };
    S.speak(u);
    return () => began || S.speaking;
  };
  const going = speak();
  setTimeout(() => {
    if (!going()) {
      S.cancel();
      ask('say: ' + JSON.stringify(txt.slice(0, 40)) + (txt.length > 40 ? '…' : ''), 'Speak', () => {
        speak();
      });
    }
  }, 1500);
}
/* MAC-CMDS2: afplay (overlay/usr/local/bin/afplay) plays a sound file of the terminal with the page's audio, like macOS.
   "VOLUME<tab>RATE<tab>SECONDS<tab>PATH": the page reads the file (a mounted folder's directly, a Linux file through the
   worker) and plays it; Safari may want a tap before the first sound, so a Play button appears when it is refused. */
const AUDIO_MIME = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  caf: 'audio/x-caf',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  webm: 'audio/webm',
};
const playOpts = new Map();
async function inkPlay(v) {
  const [vol, rate, secs, ...rest] = v.split('\t'),
    path = rest.join('\t');
  if (path[0] !== '/') return;
  playOpts.set(path, { vol: +vol, rate: +rate, secs: +secs });
  const h = pickedFile(path);
  if (h) {
    try {
      const f = h.getFile ? await h.getFile() : h;
      playGot({ path, data: f, name: path.split('/').pop() });
      return;
    } catch (er) {}
  }
  if (w) w.postMessage({ type: 'get', path, to: 'play' });
}
function playGot(m) {
  const o = playOpts.get(m.path) || {},
    name = m.name || m.path.split('/').pop();
  playOpts.delete(m.path);
  if (!m.data) {
    term.write('\r\n\x1b[33m[afplay: could not read ' + m.path + ']\x1b[0m\r\n');
    return;
  }
  const url = URL.createObjectURL(
    new Blob([m.data], { type: AUDIO_MIME[(name.split('.').pop() || '').toLowerCase()] || 'audio/mpeg' }),
  );
  const a = new Audio(url),
    done = () => URL.revokeObjectURL(url);
  if (o.vol >= 0 && o.vol <= 1) a.volume = o.vol;
  if (o.rate > 0) a.playbackRate = Math.min(4, Math.max(0.25, o.rate));
  if (o.secs > 0)
    a.addEventListener(
      'playing',
      () =>
        setTimeout(() => {
          a.pause();
          done();
        }, o.secs * 1000),
      { once: true },
    );
  a.onended = done;
  a.onerror = () => {
    done();
    term.write('\r\n\x1b[33m[afplay: this browser cannot play ' + name + ']\x1b[0m\r\n');
  };
  a.play().catch(() =>
    ask('afplay: ' + name, 'Play', () => {
      a.play().catch(() => {});
    }),
  );
}
let cafOn = false,
  cafLock = null;
const cafWake = () => {
  if (!cafOn || cafLock || !navigator.wakeLock || document.visibilityState !== 'visible') return;
  navigator.wakeLock
    .request('screen')
    .then((l) => {
      if (!cafOn) {
        l.release().catch(() => {});
        return;
      }
      cafLock = l;
      l.onrelease = () => {
        if (cafLock === l) cafLock = null;
      };
    })
    .catch(() => {});
};
function cafSet(on) {
  cafOn = on;
  if (on) cafWake();
  else if (cafLock) {
    cafLock.release().catch(() => {});
    cafLock = null;
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') cafWake();
});
