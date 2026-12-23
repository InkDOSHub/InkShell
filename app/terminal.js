// What: the terminal on the screen, `w` (the running Linux) and `send(text)`.
// Never: use another file of app/: it loads before them.
/* The terminal on the screen: xterm.js, its keys (Cmd+F, Cmd+K, paste), the find bar, its size, and the way output gets in.
   It also holds the two things every other file uses: `w`, the running Linux (null = not running), and `send(text)`, which
   types into it.
   Uses from other files: nothing. This file loads first. */
'use strict';

const $ = (id) => document.getElementById(id);
// Engine: unkernel only (item X86-OUT, owner 6/12: the InkSoC x86-64 terminal was removed; InkSoC stays the Windows app).
const term = new Terminal({
  convertEol: true,
  cursorBlink: true,
  fontSize: 14,
  scrollback: 5000,
  fontFamily: 'ui-monospace, Menlo, "SF Mono", Consolas, monospace',
  theme: { background: '#0b0b0d' },
});
term.open($('term'));
// KEEP-SCROLLBACK (owner 14/12: on the iPhone the Claude Code screen could not be scrolled back): Claude Code clears the
// terminal and its scrollback (ESC[2J ESC[3J) every time the terminal gets shorter ("resize" in its renderer), and on the
// iPhone that is every time the keyboard comes up. ESC[3J (erase the scrollback) is ignored, so earlier text stays reachable;
// a redraw may then show twice in the history. The screen clear itself (ESC[2J, `clear`) still works.
try {
  term.parser.registerCsiHandler({ final: 'J' }, (p) => p.length === 1 && p[0] === 3);
} catch (e) {
  console.warn('keep scrollback', e);
}
// TYPE-LOST: at each prompt BusyBox's shell asks where the cursor is (ESC[6n). When the answer is row 1, column 5 or 3 (after `clear`
// the prompt "~ ⇒ " ends there) its bytes, ESC[1;5R, begin like a Ctrl/Alt-arrow key (ESC[1;5C), and BusyBox 1.37 (read_key.c)
// then drops up to 10 characters that follow, so a command pasted or typed ahead lost its start. The same numbers as "01" do not
// match that key. Every other cursor answer is xterm's own.
try {
  term.parser.registerCsiHandler({ final: 'n' }, (p) => {
    const b = term.buffer.active,
      col = b.cursorX + 1;
    if (p.length !== 1 || p[0] !== 6 || b.cursorY !== 0 || (col !== 5 && col !== 3)) return false;
    send(`\x1b[01;${col}R`);
    return true;
  });
} catch (e) {
  console.warn('cursor answer', e);
}
// Ctrl+V / Cmd+V paste (owner 30/11): xterm turns Ctrl+V into ^V and cancels the key, so the browser never pastes.
// Return false = xterm leaves the key alone, the browser's own paste event reaches its textarea (bracketed paste works).
try {
  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== 'keydown') return true;
    const k = String(ev.key).toLowerCase();
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && k === 'v') return false; // the browser pastes (P1)
    // MAC-KEYS (launch principles 2 and 4): macOS Terminal habits with a hardware keyboard: Cmd+K clears the scrollback,
    // Cmd+A selects everything (then Cmd+C copies). Other Cmd keys (W, T, N, R, L...) stay with the browser.
    if (ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && (k === 'k' || k === 'a' || k === 'f' || k === 'g')) {
      ev.preventDefault();
      if (k === 'k') term.clear();
      else if (k === 'a') term.selectAll();
      else if (k === 'f') findOpen();
      else findGo(true);
      return false;
    }
    if (ev.metaKey && ev.shiftKey && !ev.ctrlKey && !ev.altKey && k === 'g') {
      ev.preventDefault();
      findGo(false);
      return false;
    }
    return true;
  });
} catch (e) {
  console.warn('paste key', e);
}
// URLs printed in the terminal open in a new tab (tap works on iPad Safari)
// MAC-KEYS2 (launch principles 2 and 4): Cmd+F finds text in the screen and scrollback, as in the macOS Terminal; Enter / Cmd+G
// next, Shift+Enter / Cmd+Shift+G previous, Esc closes. xterm-addon-search 0.13.0 (MIT) selects the match (no decorations API).
let finder = null;
try {
  finder = new SearchAddon.SearchAddon();
  term.loadAddon(finder);
} catch (e) {
  console.warn('search addon', e);
}
function findGo(next) {
  const q = $('find-q').value;
  if (!finder || !q) return;
  const ok = next ? finder.findNext(q, { caseSensitive: false }) : finder.findPrevious(q, { caseSensitive: false });
  $('find-n').textContent = ok ? '' : 'not found';
}
function findOpen() {
  if (!finder) return;
  $('find').hidden = false;
  const i = $('find-q');
  const sel = term.getSelection();
  if (sel && !/\n/.test(sel) && sel.length < 200) i.value = sel;
  i.focus();
  i.select();
}
function findClose() {
  $('find').hidden = true;
  $('find-n').textContent = '';
  try {
    finder && finder.clearDecorations();
  } catch (e) {}
  term.focus();
}
$('find-q').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    findGo(!e.shiftKey);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    findClose();
  } else if (e.metaKey && String(e.key).toLowerCase() === 'g') {
    e.preventDefault();
    findGo(!e.shiftKey);
  }
});
$('find-q').addEventListener('input', () => {
  $('find-n').textContent = '';
});
$('find-next').addEventListener('click', () => findGo(true));
$('find-prev').addEventListener('click', () => findGo(false));
$('find-x').addEventListener('click', findClose);
try {
  term.loadAddon(
    new WebLinksAddon.WebLinksAddon((ev, uri) => {
      window.open(uri, '_blank', 'noopener,noreferrer');
    }),
  );
} catch (e) {
  console.warn('web-links addon', e);
}

// size the terminal to its box (no fit add-on: measure one character)
function fit() {
  const box = $('term').getBoundingClientRect();
  const probe = document.createElement('span');
  probe.style.cssText =
    'position:absolute;visibility:hidden;font-family:' +
    term.options.fontFamily +
    ';font-size:' +
    term.options.fontSize +
    'px;line-height:normal';
  probe.textContent = 'W'.repeat(50);
  document.body.appendChild(probe);
  let cw = probe.getBoundingClientRect().width / 50,
    ch = term.options.fontSize * 1.2;
  probe.remove();
  // xterm's own cell size when it has one (Safari's line height differs from the estimate, and too many rows covered the key bar)
  try {
    const c = term._core._renderService.dimensions.css.cell;
    if (c.width > 0 && c.height > 0) {
      cw = c.width;
      ch = c.height;
    }
  } catch (e) {}
  const cols = Math.max(20, Math.floor(box.width / cw)),
    rows = Math.max(5, Math.floor(box.height / ch));
  if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
  if (w) w.postMessage({ type: 'resize', rows: term.rows, cols: term.cols });
}

let w = null,
  starting = false;
const send = (t) => {
  if (w) w.postMessage({ type: 'key', data: t });
};

/* ---- ECHO-NL: a long command line wraps as the terminal's own wrap, so copying it gives one line ----
   BusyBox ash's line editor ends a row at the screen edge itself with "\r\r\n" (its "\r\n" after the tty's ONLCR), so every
   row of a long typed or pasted command was a separate line for xterm: copying it (copy key, selection, Cmd+C) gave the
   command in pieces (owner's iPhone 20/12). When that "\r\r\n" comes while the cursor waits at the edge (cursorX == cols)
   and printable text follows, it is dropped: xterm wraps the next character itself (same screen, row marked wrapped).
   Anything else after it (a cursor move, a control, no output within 1.5 s) gets it back first, so the shell's own
   idea of the cursor never changes. A program printing exactly a full row and then "\r\r\n" (a CRLF file) is joined too. */
const ECHO_HOLD_MS = 1500,
  CR_HOLD_MS = 300,
  PRINTABLE = /^[^\x00-\x1f\x7f]/;
let outPend = '',
  outT = 0,
  outBusy = false,
  outQ = '';
function termOut(t) {
  // the shell writes byte by byte: "\r" and "\r\n" come apart, so a trailing "\r" waits for the next output
  if (outBusy) {
    outQ += t;
    return;
  }
  clearTimeout(outT);
  outProc(outPend + t);
}
function outFlush() {
  const p = outPend;
  outPend = '';
  if (p) term.write(p);
}
function outProc(s) {
  outPend = '';
  const i = s.indexOf('\r\r\n');
  if (i < 0) {
    const k = s.endsWith('\r\r') ? 2 : s.endsWith('\r') ? 1 : 0;
    if (k) {
      outPend = s.slice(-k);
      s = s.slice(0, -k);
      outT = setTimeout(outFlush, CR_HOLD_MS);
    }
    if (s) term.write(s);
    return;
  }
  outBusy = true;
  term.write(s.slice(0, i), () => {
    // is the cursor waiting at the edge once the text before it is on screen?
    const edge = term.buffer.active.cursorX >= term.cols,
      rest = s.slice(i + 3) + outQ;
    outQ = '';
    outBusy = false;
    if (edge && !rest) {
      outPend = '\r\r\n';
      outT = setTimeout(outFlush, ECHO_HOLD_MS);
      return;
    }
    if (!(edge && PRINTABLE.test(rest))) term.write('\r\r\n');
    outProc(rest);
  });
}
