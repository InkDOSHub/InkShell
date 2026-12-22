/* Alpine Linux terminal page: xterm.js in front, the engine behind (unkernel.js: a real Linux kernel in WebAssembly). */
'use strict';
const $ = (id) => document.getElementById(id);
// item WEBKIT-LAB: ?lab=... opens the test lab (lab.js, loaded at the end of this file). The page then sees an empty localStorage and its
// writes stay in memory (only the lab's own key is real): a test that kills the tab never changes the settings of the normal page.
const LAB = /[?&]lab=/.test(location.search);
if (LAB)
  try {
    const P = Storage.prototype,
      { getItem, setItem, removeItem } = P,
      ls = localStorage,
      mem = new Map();
    const real = (t, k) => t !== ls || String(k) === 'inkshell-lab';
    P.getItem = function (k) {
      return real(this, k) ? getItem.call(this, k) : mem.has(String(k)) ? mem.get(String(k)) : null;
    };
    P.setItem = function (k, v) {
      if (real(this, k)) setItem.call(this, k, v);
      else mem.set(String(k), String(v));
    };
    P.removeItem = function (k) {
      if (real(this, k)) removeItem.call(this, k);
      else mem.delete(String(k));
    };
  } catch (e) {}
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

/* ---- start panel: system, network, memory (same budget as InkSoC), saved data ---- */
const NETS = ['wisp', 'off'];
const pref = {
  get(k, d) {
    try {
      return localStorage.getItem(k) || d;
    } catch (e) {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch (e) {}
  },
};
let network = pref.get('alpine-net', 'wisp');
if (!NETS.includes(network)) network = 'wisp';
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
// item NO-CAL (owner 5/12: "tirar o calibrar"): the Calibrate button is gone. It stopped Linux to measure, and in WebKit it only
// checked up to 512 MB ("at least 513 MB" on every iPhone); Settings > Memory > Test memory on this device (ST1) measures the real
// limit with Linux running. Saved calibration values of older versions are dropped at load (below), so nothing tunes from them.

// item ST1 (owner 4/12: "a button in Settings that measures it all on my iPhone"): Settings > Memory > Test memory on this device.
// Safari gives a page no way to read its own memory, so on the device this measures what matters there: does the tab survive each
// step (every step is saved before it starts: if Safari closes the tab, the next load says where), internet speed through the relay,
// how much goes to zram and to the swap disk. Then, owner 4/12 ("push the page until it falls"): programs of 1, 2, 3, 4 GB through
// swap, and a room probe with no cap (128 MB steps, each saved) until Safari refuses or closes the tab: the device's real limit.
// The commands are typed into the running shell, as a user would. ?selftest=small = short sizes (CI).
const ST_KEY = 'inkshell-selftest',
  ST_LAST = 'inkshell-selftest-last';
const ST_SMALL = new URLSearchParams(location.search).get('selftest') === 'small';
// item ST-RANGE round 2: busybox wget refuses an HTTP 206 (Range) answer, and `wget | head -c` kept pulling the whole 240 MB ISO
// (it used up the relay's free CPU budget). Now a whole file of about the size wanted: alpine-virt ISO (~60 MB; CI: minirootfs ~3 MB).
const ST_NET = ST_SMALL
  ? 'http://dl-cdn.alpinelinux.org/alpine/v3.21/releases/x86_64/alpine-minirootfs-3.21.0-x86_64.tar.gz'
  : 'http://dl-cdn.alpinelinux.org/alpine/v3.21/releases/x86_64/alpine-virt-3.21.0-x86_64.iso';
const ST_NET_MB = ST_SMALL ? '(minirootfs, ~3 MB)' : '(alpine-virt ISO, ~60 MB)';
let stCap = null,
  stSeq = 0;
const stGet = (k) => {
  try {
    return JSON.parse(localStorage.getItem(k) || 'null');
  } catch (e) {
    return null;
  }
};
const stSet = (k, v) => {
  try {
    if (v == null) localStorage.removeItem(k);
    else localStorage.setItem(k, JSON.stringify(v));
  } catch (e) {}
};
const stVal = (t, k) => {
  const m = new RegExp(k + '=(-?\\d+)').exec(t || '');
  return m ? +m[1] : null;
};
function stRun(cmd, ms) {
  // type a command, wait for its end marker in the output, return the output before it
  const mk = 'STX' + ++stSeq + 'E';
  stCap = '';
  send(cmd + '; echo ' + mk + '$((1+1))\r');
  const t0 = Date.now();
  return new Promise((res) => {
    const tick = () => {
      const t = (stCap || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''),
        i = t.indexOf(mk + '2');
      if (i >= 0) {
        stCap = null;
        res(t.slice(0, i));
      } else if (!w || Date.now() - t0 > ms) {
        stCap = null;
        res(null);
      } else setTimeout(tick, 250);
    };
    tick();
  });
}
const ST_DW =
  "d=$(grep -v zram /proc/swaps | grep '^/dev' | head -n 1 | cut -d' ' -f1 | sed 's#/dev/##'); dw() { if [ -n " +
  '"$d" ]; then set -- $(cat /sys/block/$d/stat); echo $7; else echo 0; fi; }; zw() { set -- $(cat ' +
  '/sys/block/zram0/stat 2>/dev/null || echo 0 0 0 0 0 0 0); echo $7; }; a=$(dw); b=$(zw); e=0; ';
const ST_DE = '; echo RC=$e DISKMB=$(( ($(dw) - a) / 2048 )) ZRAMMB=$(( ($(zw) - b) / 2048 ))';
// item NET-AFTER: why a download stopped: wget's last message, the relay, and how the relay connection closed (gcprobe.js closes)
function stNetWhy(t) {
  const e = [
      ...(t || '').matchAll(/WERR=([^\n$]*)\n/g),
    ].pop() /* the last one: the typed command line holds 'WERR=$(' too */,
    u = window.__uk || {},
    cl = ((u.gc && u.gc.stats) || {}).closes || [];
  return (
    '; wget: ' +
    ((e && e[1].trim()) || '-') +
    '; relay ' +
    (u.relay || '?') +
    '; closes ' +
    (cl.length
      ? cl
          .slice(-4)
          .map(
            (c) =>
              (c.ws != null
                ? 'ws ' + c.ws + (c.why ? ' ' + c.why : '')
                : c.rotate != null
                  ? 'rotated after ' + c.rotate + ' MB'
                  : 'wisp ' + c.wisp + ' s' + c.sid) +
              ' @' +
              c.t +
              's/' +
              c.rxKB +
              'KB',
          )
          .join(', ')
      : 'none')
  );
}
function stLines(r) {
  const L = [
    'InkShell memory test, ' +
      new Date(r.at).toISOString().slice(0, 16).replace('T', ' ') +
      ' UTC, ' +
      (IOS ? 'iOS/iPadOS ' : '') +
      (WEBKIT ? 'WebKit' : 'other browser') +
      (r.small ? ', small sizes' : '') +
      (r.full === false && !r.small ? ', up to 1 GB' : r.full ? ', up to the limit' : ''),
  ];
  if (r.info)
    L.push(
      'Linux RAM ' +
        r.info.ram +
        ' MB, swap ' +
        r.info.swap +
        ' MB (zram + disk), app.js ' +
        (document.querySelector('script[src^="app.js"]') || {}).getAttribute?.('src'),
    );
  for (const x of r.steps || [])
    L.push(
      x.name +
        ': ' +
        (x.s != null ? x.s + ' s' : '') +
        (x.mbs != null ? ', ' + x.mbs + ' MB/s' : '') +
        (x.disk != null ? ', swap disk ' + x.disk + ' MB, zram ' + x.zram + ' MB' : '') +
        (x.room != null
          ? ' the page took ' +
            x.room +
            ' MB more' +
            (x.capped ? ' (probe cap)' : ', then Safari refused more (the tab stayed open)')
          : '') +
        (x.ok ? ', ok' : ', FAILED' + (x.why ? ' (' + x.why + ')' : '')),
    );
  L.push(
    r.killed
      ? 'TAB CLOSED by the browser during: ' + r.killed + ' (the steps above finished): this is the device limit'
      : r.running
        ? 'running…'
        : 'Tab survived every step.',
  );
  return L;
}
function memtShow(r) {
  const o = $('st-out');
  if (!o) return;
  o.textContent = r ? stLines(r).join('\n') : '';
  $('st-copy').hidden = !r || r.running;
}
{
  // a test that was running when the page went away: the browser closed the tab during that step
  const r = stGet(ST_KEY);
  if (r && r.running) {
    r.running = false;
    r.killed = r.step || '?';
    stSet(ST_LAST, r);
    stSet(ST_KEY, null);
  }
}
// item ST-1G (owner 5/12: "faz o limite de 1G por padrao"): the button goes up to 1 GB (about 2 GB written to the swap disk) and
// skips the room probe; "up to the limit" (2-4 GB, ~9 GB written and erased, then the room probe until Safari says no) is a separate button
async function selfTest(full) {
  if (!w || bootTail !== null) {
    alert('Start Linux first and wait for the prompt.');
    return;
  }
  const fullTxt =
    'runs programs of ' +
    (ST_SMALL ? '64 MB to 384 MB' : "150 MB to 4 GB (about 9 GB written to this device's storage and erased)") +
    ' in Linux (zram and the swap disk), then asks for more and more memory until Safari says no. Safari will ' +
    'probably CLOSE THIS TAB near the end: that is the measurement. Linux saves your files first only at the ' +
    'normal steps, so Export what you need before. Open the page again and Settings shows the result.';
  const quickTxt =
    "runs programs of 150 MB to 1 GB in Linux (zram and the swap disk; about 2 GB written to this device's storage and erased). The tab should stay open.";
  if (
    !confirm(
      'Test memory on this device' +
        (full ? ' until it gives up' : '') +
        ': about ' +
        (ST_SMALL ? 2 : full ? 10 : 3) +
        ' minutes. It types commands into the terminal (let any running program finish first), downloads ' +
        (ST_SMALL ? 16 : 128) +
        ' MB from the Alpine mirror through the relay, ' +
        (full || ST_SMALL ? fullTxt : quickTxt) +
        ' Continue?',
    )
  )
    return;
  $('selftest').disabled = true;
  $('selftest-full').disabled = true;
  const r = { at: Date.now(), small: ST_SMALL, full: !!full, running: true, steps: [] };
  const save = (step) => {
    r.step = step;
    stSet(ST_KEY, r);
    memtShow(r);
  };
  try {
    save('info');
    const inf = await stRun(
      "echo RAM=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo) SWAP=$(awk '/SwapTotal/{print int($2/1024)}' /proc/meminfo)",
      30000,
    );
    r.info = { ram: stVal(inf, 'RAM'), swap: stVal(inf, 'SWAP') };
    const net = async (name) => {
      save(name);
      const t0 = Date.now();
      const t = await stRun(
        ST_DW +
          'n=$( { timeout 600 wget -O - ' +
          ST_NET +
          ' 2>/tmp/st-wg; echo $? > /tmp/st-rc; } | wc -c); echo BYTES=$n WRC=$(cat /tmp/st-rc); echo ' +
          'WERR=$(grep -v "^Connecting\\|^saving\\|^ *$" /tmp/st-wg | tail -n 1 | tr -c "A-Za-z0-9.:%/_-" " " | cut -c1-90)' +
          ST_DE,
        660000,
      );
      const s = (Date.now() - t0) / 1000,
        b = stVal(t, 'BYTES'),
        ok = stVal(t, 'WRC') === 0 && b > 1 << 20;
      r.steps.push({
        name,
        s: +s.toFixed(1),
        mbs: b ? +(b / 1048576 / s).toFixed(2) : null,
        disk: stVal(t, 'DISKMB'),
        zram: stVal(t, 'ZRAMMB'),
        ok,
        why: t == null ? 'no answer' : !ok ? 'got ' + b + ' bytes, wget rc ' + stVal(t, 'WRC') + stNetWhy(t) : '',
      });
    };
    const mt = async (sz) => {
      const name = 'memtest ' + sz;
      save(name);
      const t0 = Date.now();
      const t = await stRun(
        ST_DW + 'memtest ' + sz + ' > /tmp/st-mt 2>&1 || e=$?; tail -n 1 /tmp/st-mt' + ST_DE,
        900000,
      );
      r.steps.push({
        name,
        s: +((Date.now() - t0) / 1000).toFixed(1),
        disk: stVal(t, 'DISKMB'),
        zram: stVal(t, 'ZRAMMB'),
        ok: stVal(t, 'RC') === 0,
        why: t == null ? 'no answer' : 'rc ' + stVal(t, 'RC'),
      });
    };
    await net('internet ' + ST_NET_MB);
    for (const sz of ST_SMALL ? ['64M', '128M', '256M'] : ['150M', '250M', '450M', '768M']) await mt(sz);
    await net('internet again ' + ST_NET_MB);
    for (const sz of ST_SMALL ? ['384M'] : full ? ['1G', '2G', '3G', '4G'] : ['1G']) await mt(sz); // past the RAM, through swap (full: until it fails)
    if (full || ST_SMALL) {
      save('rest 20 s');
      await new Promise((x) => setTimeout(x, 20000));
      save('room probe 0 MB');
      const room = await new Promise((res) => {
        const c = new Worker('probe-worker.js?v=3');
        const end = (v) => {
          c.terminate();
          res(v);
        };
        const to = setTimeout(() => end({ mb: 0, err: 'timeout' }), 300000);
        c.onmessage = (ev) => {
          const d = ev.data;
          if (d.type !== 'calib') return;
          if (d.done) {
            clearTimeout(to);
            end(d);
          } else save('room probe ' + (d.mb - 1) + ' MB (the page asked Safari for that much more)');
        };
        c.onerror = () => {
          clearTimeout(to);
          end({ mb: 0, err: 'error' });
        };
        c.postMessage({ type: 'calibrate', maxMb: ST_SMALL ? 256 : 4096 });
      });
      r.steps.push({
        name: 'room probe',
        room: Math.max(0, (room.mb || 1) - 1),
        capped: !!room.capped,
        ok: !room.err,
        why: room.err || '',
      });
    }
  } catch (e) {
    r.steps.push({ name: 'error', ok: false, why: String((e && e.message) || e).slice(0, 80) });
  }
  r.running = false;
  delete r.step;
  stSet(ST_KEY, null);
  stSet(ST_LAST, r);
  memtShow(r);
  $('selftest').disabled = false;
  $('selftest-full').disabled = false;
}
$('selftest').onclick = () => {
  selfTest(false);
};
// MEMLIMIT-BUTTON (owner 14/12): types the bench/memlimit.sh command in the terminal (not run: the owner presses Enter)
$('memlimit').onclick = () => {
  $('panel').hidden = true;
  fit();
  term.focus();
  if (!w) {
    term.write('\r\n\x1b[33m[start Linux first, then press Memory limit test again]\x1b[0m\r\n');
    return;
  }
  send('curl -sLo memlimit https://raw.githubusercontent.com/InkDOSHub/InkShell/main/bench/memlimit.sh; sh memlimit');
};
$('selftest-full').onclick = () => {
  selfTest(true);
};
$('st-copy').onclick = () => {
  const t = $('st-out').textContent;
  (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(
    () => {
      $('st-copy').textContent = 'Copied';
      setTimeout(() => {
        $('st-copy').textContent = 'Copy result';
      }, 1500);
    },
    () => {
      const a = document.createElement('textarea');
      a.value = t;
      document.body.appendChild(a);
      a.select();
      try {
        document.execCommand('copy');
      } catch (e) {}
      a.remove();
    },
  );
};
memtShow(stGet(ST_LAST));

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
// item B2-cal: saved values are checked at load (a bad one is dropped: the default applies), and a start that did not reach the
// prompt (the tab was killed or the engine hung) makes this start use the safe defaults: memory DEF_MEM (WebKit 320 MB, item H5), 1 core.
const BOOT_KEY = 'inkshell-boot';
let bootFallback = '';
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
    if (UKP.cpus !== 1) {
      UKP.cpus = 1;
      fixU = true;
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
    if (on) localStorage.setItem(BOOT_KEY, JSON.stringify({ at: Date.now() }));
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
  TAILS_MIN = [27, 3];
const tails = (() => {
  const jt = new URLSearchParams(location.search).get('jittail'),
    LIVE = TAILS_KEY + '-live:';
  const asked = IOS && (jt === 'auto' || (TAILS_IOS && jt === null));
  const ver = (/\bVersion\/(\d+(?:\.\d+)*)/.exec(navigator.userAgent) || [])[1] || '';
  const [a, b = 0] = ver.split('.').map(Number),
    newEnough = !!ver && (a > TAILS_MIN[0] || (a === TAILS_MIN[0] && b >= TAILS_MIN[1]));
  const read = (k) => {
    try {
      const v = JSON.parse(localStorage.getItem(k));
      return v && typeof v === 'object' ? v : null;
    } catch (e) {
      return null;
    }
  };
  const drop = (k) => {
    try {
      localStorage.removeItem(k);
    } catch (e) {}
  };
  const id = Math.random().toString(36).slice(2),
    mine = LIVE + id;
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
      drop(mine);
      return false;
    }
    try {
      mark();
    } catch (e) {}
    return true;
  };
  const off = (how) => {
    try {
      localStorage.setItem(TAILS_KEY, JSON.stringify({ ver, how, at: Date.now() }));
    } catch (e) {}
  };
  const HOW = {
    start: 'the page died while Linux was starting with them on',
    run: 'the page died while Linux was running with them on',
    stuck: 'Linux did not reach the prompt with them on',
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
    if (!held)
      held = await new Promise((res, rej) => {
        navigator.locks
          .request(mine, () => {
            res(true);
            return new Promise(() => {});
          })
          .catch(rej);
      });
    const marks = Object.keys(localStorage).filter((k) => k.startsWith(LIVE)); // before the locks: a tab takes its lock first, then writes its mark
    const alive = new Set((await navigator.locks.query()).held.map((l) => l.name));
    let note = '';
    for (const k of marks) {
      if (alive.has(k)) continue;
      const m = read(k);
      drop(k);
      if (m && m.ver === ver && HOW[m.st]) {
        off(m.st);
        note =
          'The browser closed this page last time while the faster engine mode (WebAssembly tail calls) was on. ' +
          'That mode is now off on this device until the browser is updated. Your files and settings are the same.';
      }
    }
    const was = read(TAILS_KEY);
    if (was && was.ver === ver)
      return { on: false, why: (HOW[was.how] || 'a page died with them on') + ' (browser version ' + ver + ')', note };
    if (was) drop(TAILS_KEY); // another browser version: they get a new try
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
      drop(mine);
    },
    // the page is left before the prompt: a start that hangs dies by the user's own reload, 60 s on the screen after the kernel began
    left() {
      kept = on && st !== 'start';
      const U = window.__uk,
        s = on && st === 'start' && U && U.stages && U.stages.find((x) => x[0] === 'start');
      if (s && performance.now() - Math.max(U.t0 + s[1], shownAt) > 60000) off('stuck');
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
  // TAB-DROP: say it in the terminal too, where the user is looking (the first thing a new user meets on an iPhone)
  if (was)
    dropNote =
      'The browser closed this tab last time (on iPhone/iPad Safari does it to free memory). Your files in ~, ' +
      'the command history and the folder you were in are kept; programs that were running stopped, unless ' +
      'the session saved when the page left the screen continues below.';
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
const gib = (n) => n + ' GB';
const mib = (n) => (n >= 1024 ? n / 1024 + ' GB' : n + ' MB');
let dirty = false;
const markDirty = () => {
  dirty = true;
  $('apply').hidden = !w;
};
function slider(id, pts, val, fmt, ok, onset) {
  const r = $(id + '-r'),
    m = $(id + '-m'),
    v = $(id + '-v');
  r.max = pts.length - 1;
  let i = pts.indexOf(val);
  if (i < 0) i = pts.reduce((b, p, k) => (Math.abs(p - val) < Math.abs(pts[b] - val) ? k : b), 0);
  if (r.tagName === 'SELECT') {
    // NO-SLIDERS (owner 14/12): a list, like Swap size, instead of a slider bar
    r.innerHTML = '';
    pts.forEach((p, k) => {
      const o = document.createElement('option');
      o.value = k;
      o.textContent = fmt(p);
      o.disabled = !ok(p) && k !== i;
      r.appendChild(o);
    });
    r.value = String(i);
    v.textContent = fmt(pts[i]);
    r.onchange = () => {
      const k = +r.value;
      v.textContent = fmt(pts[k]);
      onset(pts[k]);
      markDirty();
    };
    return;
  }
  r.value = i;
  m.innerHTML = '';
  pts.forEach((p, k) => {
    const t = document.createElement('span');
    t.textContent = fmt(p).replace(' ', '\u202f');
    t.style.left = (pts.length > 1 ? (100 * k) / (pts.length - 1) : 0) + '%';
    if (!ok(p)) t.className = 'off';
    m.appendChild(t);
  });
  const show = () => {
    v.textContent = fmt(pts[r.value]);
  };
  r.oninput = () => {
    let k = +r.value;
    while (k > 0 && !ok(pts[k])) k--;
    r.value = k;
    show();
    onset(pts[k]);
    markDirty();
  };
  show();
}
function showMachine() {
  slider(
    'cpu',
    CPU_PTS,
    ISO ? UKP.cpus || 1 : 1,
    (n) => String(n),
    (n) => ISO || n === 1,
    (n) => {
      UKP.cpus = n;
      saveUKP();
    },
  );
  $('cpu-r').disabled = !ISO || CPU_PTS.length < 2;
  $('cpu-n').textContent = ISO
    ? '1 = fastest for one task. 2 or more = the kernel in Web Workers: faster when several programs run at once, about 20% slower for one. ' +
      HW +
      ' on this device.'
    : 'One core here: more cores need a cross-origin isolated page.';
  const mx = memMax();
  slider(
    'mem',
    MEM_PTS,
    memEff(),
    mib,
    (n) => n <= mx,
    (n) => {
      UKP.mem = n;
      UKP.memUser = true;
      saveUKP();
    },
  );
  const grown = UKP.diskGrown || 0;
  slider(
    'disk',
    DISK_PTS,
    Math.max(UKP.disk || 4, grown),
    gib,
    (n) => n >= grown || n === DISK_PTS.find((p) => p >= grown),
    (n) => {
      UKP.disk = Math.max(n, grown);
      saveUKP();
    },
  );
  $('swap-on').checked = swapOn();
  showSwap();
  $('net-on').checked = network !== 'off';
  $('net-hub').checked = UKP.hub !== false;
  $('net-pub').checked = UKP.pub !== false;
  for (const id of ['net-hub', 'net-pub']) $(id).disabled = network === 'off';
}
for (const r of document.querySelectorAll('input[name=sys]')) r.checked = true; // one distro: Alpine on unkernel
// item S3: Settings > Memory > Swap: on/off and the size (default 8 GB; the sizes above this browser's free storage are off)
if (navigator.storage && navigator.storage.estimate)
  navigator.storage.estimate().then(
    (e) => {
      if (e && e.quota) {
        freeGiB = Math.max(0, (e.quota - (e.usage || 0)) / 1073741824);
        quotaMB = e.quota / 1048576;
        usageMB = (e.usage || 0) / 1048576;
        showSwap();
      }
    },
    () => {},
  );
function showSwap() {
  const sel = $('swap-gb');
  sel.innerHTML = '';
  for (const n of SWAP_PTS) {
    const o = document.createElement('option');
    o.value = n;
    o.textContent = n + ' GB';
    o.disabled = n > freeGiB && n !== swapGiB();
    sel.appendChild(o);
  }
  sel.value = String(swapGiB());
  sel.disabled = !swapOn();
  $('swap-n').textContent =
    'Swap is memory kept on the disk, so programs can use much more memory than the RAM above without the page being closed. It is much slower than RAM' +
    (WEBKIT
      ? ` (measured in CI WebKit: the compressed first part, zram, ${SWAP_SLOW.zram}; the swap disk ${SWAP_SLOW.disk})`
      : '') +
    '. Only what is written takes space' +
    (freeGiB < Infinity ? ` (${Math.floor(freeGiB)} GB free in this browser)` : '') +
    '. Applies at the next start of Linux.' +
    swapEff();
}
// item S3 retake: the swap disk is never bigger than this origin's storage quota minus what is used and a reserve for /data
// (max(512 MB, 20% of the quota)): a full quota made swap writes fail (OOM kill) and stopped /data writes (round 4 [CI-WebKit])
function swapEff() {
  if (!WEBKIT || !swapOn()) return '';
  let last = null;
  try {
    last = JSON.parse(localStorage.getItem('inksoc-swap-eff'));
  } catch (e) {}
  const want = swapGiB() * 1024;
  let t = '';
  if (quotaMB) {
    const reserve = Math.round(Math.max(512, quotaMB * 0.2)),
      room = Math.floor(quotaMB - usageMB) - reserve;
    t =
      room >= want
        ? ` Swap disk at the next start: ${want / 1024} GB (the setting).`
        : ` Swap disk at the next start: about ${Math.max(0, Math.floor(room / 8) * 8)} MB, not ${want / 1024} ` +
          `GB: this browser's storage quota is ${Math.round(quotaMB)} MB, ${Math.round(usageMB)} MB used, ${reserve} MB kept for /data.`;
  }
  if (last && last.wantMB) t += ` Last start: ${last.mb} MB (${last.why}).`;
  return t;
}
$('swap-on').onchange = () => {
  UKP.swap = $('swap-on').checked;
  saveUKP();
  showSwap();
  markDirty();
}; // applies at the next start of Linux
$('swap-gb').onchange = () => {
  UKP.swapGiB = +$('swap-gb').value;
  saveUKP();
  markDirty();
};
$('net-on').onchange = () => {
  network = $('net-on').checked ? 'wisp' : 'off';
  pref.set('alpine-net', network);
  for (const id of ['net-hub', 'net-pub']) $(id).disabled = network === 'off';
  if (w) {
    w.postMessage({ type: 'net', network });
    markDirty();
  }
};
for (const [id, k] of [
  ['net-hub', 'hub'],
  ['net-pub', 'pub'],
])
  $(id).onchange = () => {
    UKP[k] = $(id).checked;
    if (!UKP.hub && !UKP.pub) {
      UKP[k === 'hub' ? 'pub' : 'hub'] = true;
      showMachine();
    } // at least one relay
    saveUKP();
    markDirty();
  };
const ukStart = () => {
  if (UKP.disk) {
    UKP.diskGrown = Math.max(UKP.diskGrown || 0, UKP.disk);
    saveUKP();
  }
  return {
    cpus: ISO ? UKP.cpus || 1 : 1,
    mem: Math.min(memEff(), memMax()),
    diskGiB: UKP.disk || 0,
    hub: UKP.hub !== false,
    pub: UKP.pub !== false,
    swap: swapOn(),
    swapGiB: swapGiB(),
    zram: zramOn(),
  };
};

function showData() {
  $('erase').disabled = false;
  $('data-text').textContent =
    'Your user, your files (home folder, /data) and the programs you installed are kept in this browser between ' +
    'visits. Erase = start again from a clean Alpine.';
  $('erase').disabled = false;
}
showData();
// item BOOT-INSTALLED (owner 10/12): the page runs from its installed copy (sw.js, cache first on every network). Settings > UPDATE is
// the one way to a newer copy: fresh index.html and the versioned files it names (cache 'no-store'), put into the service
// worker's cache only when all of them arrived (offline: the old copy stays), then a reload.
const SWCACHE = 'inkshell-files-1';
const verOf = (t) => {
  const m = /app\.js\?v=(\d+)/.exec(t || '');
  return m ? +m[1] : 0;
};
const updInstalled = verOf(
  Array.from(document.scripts)
    .map((s) => s.getAttribute('src'))
    .join(' '),
);
const updFrom =
  navigator.serviceWorker && navigator.serviceWorker.controller
    ? "this browser's installed copy"
    : 'the network (first visit or no service worker)'; // UPD-DOT: shows whether a reload kept the installed copy
const relOf = (t) => {
  const m = /name="inkshell-release" content="([^"]+)"/.exec(t || '');
  return m ? m[1] : '';
}; // item BETA-1
const relName = (r, v) => (r ? r + ' (build ' + v + ')' : String(v || '?'));
const updRel = relName(relOf(document.documentElement.outerHTML.slice(0, 4000)), updInstalled);
$('upd-ver').textContent = 'Installed version: ' + updRel + ' (this page came from ' + updFrom + ')';
$('about-ver').textContent = 'Version ' + updRel + '. Changes: CHANGELOG.md in the source code.';
const updFetch = (u) =>
  fetch(u + (u.includes('?') ? '&' : '?') + 'upd=' + Date.now(), {
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { 'x-ink-update': '1' },
  }).then((r) => {
    if (!r.ok || r.status !== 200) throw new Error(u + ' ' + r.status);
    return r;
  });
async function updCheck() {
  // only when the user taps "Check" (a reload never downloads anything): the new version number and the approximate size
  const note = $('upd-note');
  note.textContent = 'Checking...';
  try {
    const t = await (await updFetch(location.pathname)).text();
    const v = verOf(t),
      dir = new URL('.', location.href).href,
      c = self.caches ? await caches.open(SWCACHE) : null;
    let bytes = 0,
      n = 0;
    for (const m of t.matchAll(/["'(=]\s*((?:\.\/)?[\w./-]+\.(?:m?js|css|tar|svg))\?v=(\d+)/g)) {
      const u = new URL(m[1].replace(/^\.\//, '') + '?v=' + m[2], dir).href;
      if (c && (await c.match(u).catch(() => null))) continue;
      const h = await fetch(u, { method: 'HEAD', cache: 'no-store', headers: { 'x-ink-update': '1' } }).catch(
        () => null,
      );
      if (h && h.ok) {
        n++;
        bytes += +h.headers.get('content-length') || 0;
      }
    }
    const size = bytes
      ? ' (about ' +
        (bytes < 1048576 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB') +
        ' to download)'
      : '';
    if (v && v !== updInstalled)
      note.textContent = 'New version available: ' + relName(relOf(t), v) + size + '. Tap Update now to install it.';
    else note.textContent = 'You have the latest version' + (n ? ' (some files changed' + size + ')' : '') + '.';
  } catch (e) {
    note.textContent = 'Cannot check now (offline?). Your installed version keeps working.';
  }
}
$('upd-chk').onclick = updCheck;
// item BOOT-INSTALLED (owner 10/12): UPDATE first in Settings, and a red dot on the Settings button when a newer version exists
// (one small index.html request per visit, a few seconds after boot, only online; the files themselves only on "Update now")
let updLast = 0;
const updDot = async () => {
  // item UPD-DOT: after boot, and again when the tab comes back to the screen (phones keep tabs open for days)
  if (navigator.onLine === false || Date.now() - updLast < 600000) return;
  updLast = Date.now();
  try {
    const t = await (await updFetch(location.pathname)).text(),
      v = verOf(t),
      vn = relName(relOf(t), v);
    if (v && v > updInstalled) {
      window.__inkUpd = v;
      for (const el of [$('settings'), document.querySelector('#ukbar [data-k=menu]')])
        if (el) el.classList.add('has-upd');
      $('settings').title = 'New version ' + vn;
      $('upd-note').textContent =
        'New version available: ' + vn + '. Tap Update now to install it (Check shows its size).';
    }
  } catch (e) {}
};
setTimeout(updDot, 8000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') updDot();
});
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
$('upd-btn').onclick = async () => {
  const note = $('upd-note'),
    btn = $('upd-btn');
  btn.disabled = true;
  note.textContent = 'Updating...';
  try {
    if (!self.caches) throw new Error('no cache in this browser');
    const html = await updFetch(location.pathname).then((r) => r.text());
    const dir = new URL('.', location.href).href,
      got = new Map(),
      c = await caches.open(SWCACHE);
    const refs = new Set(),
      grab = (t) => {
        for (const m of t.matchAll(/["'(=]\s*((?:\.\/)?[\w./-]+\.(?:m?js|css|tar|svg))\?v=(\d+)/g))
          refs.add(m[1].replace(/^\.\//, '') + '?v=' + m[2]);
      };
    grab(html);
    for (const r of [...refs]) {
      // versioned files are immutable under their URL: fetch only those not kept yet; scripts also name their own imports
      const u = new URL(r, dir).href;
      let t = null;
      const hit = await c.match(u).catch(() => null);
      if (hit) {
        if (/\.m?js\?/.test(r)) t = await hit.clone().text();
      } else {
        const resp = await updFetch(u).catch(() => null);
        if (resp) {
          if (/\.m?js\?/.test(r)) t = await resp.clone().text();
          got.set(u, resp);
        }
      } // index.html arrived, so we are online: a missing extra file is fetched at its first use instead
      if (t) grab(t);
    }
    for (const r of [...refs]) {
      const u = new URL(r, dir).href;
      if (!got.has(u) && !(await c.match(u).catch(() => null))) {
        const resp = await updFetch(u).catch(() => null);
        if (resp) got.set(u, resp);
      }
    }
    for (const [u, resp] of got) await c.put(u, resp);
    await c.put(
      new URL(location.pathname, location.origin).href,
      new Response(html, { headers: { 'content-type': 'text/html' } }),
    ); // last: the page only changes when everything arrived
    note.textContent = 'Updated. Reloading...';
    try {
      sessionStorage.setItem('upd-last', 'ok ' + got.size + ' files');
    } catch (e) {}
    setTimeout(() => location.reload(), 300);
  } catch (e) {
    try {
      sessionStorage.setItem('upd-last', 'fail ' + ((e && e.message) || e));
    } catch (x) {}
    note.textContent =
      'Could not update (' +
      ((e && e.message) || e) +
      '). Your installed version is kept; try again with a connection.';
    btn.disabled = false;
  }
};
// ERASE-MNT: what Linux changed in opened folders (mnt-fs.js, IndexedDB inkshell-mnt-overlay, one session per tab). A tab that is still
// open holds the lock of its session: its changes stay, and the answer is false. Emptied, not deleted: an open connection blocks a delete.
async function eraseMountChanges() {
  // '' = nothing left, 'tab' = kept for another tab, 'db' = the browser would not do it
  for (const fs of Object.values(overlays())) if (fs.forget) fs.forget(); // a write still running here must not put pieces back
  const req = (r) =>
    new Promise((res, rej) => {
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  for (let i = 0; ; i++) {
    // iOS can lose the connection to a database: try for ~1 s
    try {
      return await eraseMountPieces(req);
    } catch (e) {
      if (i >= 3) return 'db';
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}
async function eraseMountPieces(req) {
  let d,
    r,
    fresh = false;
  try {
    r = indexedDB.open('inkshell-mnt-overlay', 1);
  } catch (e) {
    return '';
  } // storage refused: nothing was ever stored
  r.onupgradeneeded = () => {
    fresh = true;
    r.transaction.abort();
  };
  try {
    d = await req(r);
  } catch (e) {
    if (fresh || (e && e.name === 'SecurityError')) return '';
    throw e;
  } // fresh: it was never made
  try {
    const L = 'inkshell-mnt-',
      busy = !(navigator.locks && navigator.locks.query)
        ? []
        : await navigator.locks.request('inkshell-erase', async () => {
            const held = (await navigator.locks.query()).held,
              me = held.find((l) => l.name === 'inkshell-erase').clientId;
            return held
              .filter((l) => l.name.startsWith(L) && l.clientId !== me)
              .map((l) => l.name.slice(L.length) + ':');
          });
    const t = d.transaction('ext', 'readwrite'),
      st = t.objectStore('ext'),
      end = new Promise((res, rej) => {
        t.oncomplete = res;
        t.onabort = () => rej(t.error);
      });
    end.catch(() => {});
    if (!busy.length) await req(st.clear());
    else for (const k of await req(st.getAllKeys())) if (!busy.some((s) => k.startsWith(s))) st.delete(k);
    const left = await req(st.count());
    await end;
    return left ? 'tab' : '';
  } finally {
    d.close();
  }
}
$('erase').onclick = () => {
  // item BF1/DATA-OPFS2: the saved disk is IndexedDB kwdisk:kwdata-v1 and/or OPFS kwdisk/kwdata-v1; the next start makes it again from the template
  if (
    !confirm(
      'Erase the saved Linux disk of this browser (/data, installed programs, your changes) and start again ' +
        'from a clean Alpine? Changes made inside opened folders and not saved out are erased too. Copy files ' +
        'you need first with the Files window or Save changes.',
    )
  )
    return;
  let held = false,
    mnt = '';
  stop(false)
    .then(
      () =>
        new Promise((res) => {
          try {
            const r = indexedDB.deleteDatabase('kwdisk:kwdata-v1');
            r.onsuccess = r.onerror = r.onblocked = () => res();
          } catch (e) {
            res();
          }
        }),
    )
    .then(async () => {
      // item DATA-OPFS: /data in OPFS too; ERASE: also the saved session (a copy of the old Linux's memory)
      const rm = async (dir, name) => {
        // the stopped kernel or another tab may still hold a file: try for ~3 s
        let top;
        try {
          top = await navigator.storage.getDirectory();
        } catch (e) {
          return true;
        } // no OPFS (a private window): nothing there
        for (let i = 0; ; i++) {
          try {
            let d = top;
            if (dir) d = await d.getDirectoryHandle(dir);
            await d.removeEntry(name, { recursive: true });
            return true;
          } catch (e) {
            if (e && e.name === 'NotFoundError') return true; // nothing there
            if (i >= 10) return false;
            await new Promise((r) => setTimeout(r, 300));
          }
        }
      };
      const snap = await rm('', 'inkshell-snap'),
        disk = await rm('kwdisk', 'kwdata-v1');
      mnt = await eraseMountChanges();
      held = !snap || !disk;
    })
    .then(() => {
      try {
        const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
        if (sw) sw.postMessage({ erased: true });
      } catch (e) {}
      return self.caches ? caches.delete('inkshell-files-1') : null;
    })
    .catch(() => {}) // item OFFLINE1: kept kernel, image and programs: a clean start fetches them again
    .then(() => {
      try {
        localStorage.removeItem('uk-disk-engine');
        localStorage.removeItem('inksoc-data-backend');
      } catch (e) {}
      $('data-text').textContent = held
        ? 'NOT everything was erased: something of the old Linux is still in use in this browser. Close other InkShell tabs, then press Erase again.'
        : mnt === 'tab'
          ? 'NOT everything was erased: another InkShell tab has a folder open, and its changes were kept. Close that tab, then press Erase again.'
          : mnt
            ? 'NOT everything was erased: the browser did not let InkShell delete the changes made inside opened ' +
              'folders. Reload this page, then press Erase again.'
            : 'Saved disk erased: the next start makes a clean one.';
    });
};
fetch('vendor/unkernel/VERSION')
  .then((r) => r.text())
  .then((v) => {
    $('engine-text').textContent = $('about-engine').textContent =
      'Running now: unkernel ' + v.trim() + ' (Alpine Linux aarch64).';
  })
  .catch(() => {});
$('start').onclick = () => {
  $('panel').hidden = true;
  fit();
  term.reset();
  start();
  term.focus();
};
// Settings page: opened from the ☰ menu; the red X goes back to the terminal (and starts Linux if it is not running)
const openSettings = () => {
  $('about').hidden = true;
  showMem();
  showMachine();
  showData();
  $('start').hidden = !!w;
  $('apply').hidden = !(w && dirty);
  $('panel').hidden = false;
};
$('apply').onclick = () => {
  dirty = false;
  $('apply').hidden = true;
  stop(true).then(() => {
    $('panel').hidden = true;
    fit();
    term.reset();
    start();
    term.focus();
  });
};
$('settings').onclick = openSettings;
$('fechar').onclick = () => {
  if (!w) {
    $('start').click();
    return;
  }
  $('panel').hidden = true;
  fit();
  term.focus();
};
// stops a running Linux; save = true lets it write the files first
function stop(save) {
  aliveMark(false);
  if (!w) return Promise.resolve();
  const old = w;
  w = null;
  return new Promise((res) => {
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      old.terminate();
      $('start').hidden = false;
      term.write('\r\n\x1b[2m[Linux stopped]\x1b[0m\r\n');
      res();
    };
    if (!save) {
      end();
      return;
    }
    old.onmessage = (ev) => {
      if (ev.data.type === 'saved') end();
    };
    old.postMessage({ type: 'save' });
    setTimeout(end, 5000);
  });
}

let w = null,
  starting = false;
const swOn = () => !!(navigator.serviceWorker && navigator.serviceWorker.controller);
if (navigator.serviceWorker) {
  navigator.serviceWorker.register('sw.js?v=18').catch(() => {});
}
let ctrl = false;
const send = (t) => {
  if (w) w.postMessage({ type: 'key', data: t });
};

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
  import('./unkernel.js?v=332').then(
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
/* TERM-SNAP: the engine found a session saved when the page left the screen (unkernel.js snapMeta): Continue or Start fresh.
   QUIET-NOTICES (owner 20/12: notices must not get in the way): a slim strip at the top, not a dialog; with no answer in 5 s the
   saved session continues. Keys: Enter / C = continue now, N = start fresh (keeps the files). */
let snapPick = null;
function snapAsk(m) {
  const when = new Date(m.at).toLocaleString();
  term.write('\r\n\x1b[2m[saved session from ' + when + ': continuing in 5 s; N = start fresh]\x1b[0m\r\n');
  const box = document.createElement('div');
  box.id = 'snap-ask';
  box.setAttribute('role', 'status');
  box.style.cssText =
    'position:fixed;top:calc(env(safe-area-inset-top) + ' +
    '6px);left:50%;transform:translateX(-50%);z-index:50;display:flex;align-items:center;gap:8px;' +
    'max-width:calc(100vw - 16px);box-sizing:border-box;padding:4px 6px 4px ' +
    '12px;border-radius:999px;background:#1d1d23;border:1px solid #2f2f37;color:#c9c9d1;font:12px ' +
    'system-ui,sans-serif;box-shadow:0 2px 10px #0005;white-space:nowrap';
  box.innerHTML =
    '<span></span><button type="button" data-a="0">Start fresh</button><button type="button" data-a="1">Continue</button>';
  const msg = box.firstChild;
  let left = 5;
  const tick = () => {
    msg.textContent = 'Saved session · continuing in ' + left + ' s';
  };
  tick();
  for (const b of box.querySelectorAll('button')) {
    b.style.cssText =
      'font:inherit;padding:4px 10px;border-radius:999px;cursor:pointer;border:1px solid #3a3a44;' +
      (b.dataset.a === '1' ? 'background:#2b2b33;color:#e6e6ea' : 'background:transparent;color:inherit');
    b.onclick = () => {
      if (snapPick) snapPick(b.dataset.a === '1');
    };
  }
  document.body.appendChild(box);
  const timer = setInterval(() => {
    if (--left <= 0) {
      if (snapPick) snapPick(true);
    } else tick();
  }, 1000);
  snapPick = (yes) => {
    snapPick = null;
    clearInterval(timer);
    box.remove();
    term.write(yes ? '\x1b[2m[continuing the saved session...]\x1b[0m\r\n' : '\x1b[2m[starting fresh]\x1b[0m\r\n');
    if (w) w.postMessage({ type: 'snap-answer', yes });
  };
}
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
$('i').onclick = () => {
  $('panel').hidden = true;
  $('about').hidden = false;
};
$('about-x').onclick = () => {
  $('about').hidden = true;
  fit();
  term.focus();
};
$('save').onclick = () => {
  if (w) w.postMessage({ type: 'save' });
};
// A file from the InkOS Finder (Hub assets/inkos-bridge.js): same as the upload
// button. Linux starts if it is not running; the worker keeps the file until
// the system is up.
window.addEventListener('inkos:file', async (e) => {
  const f = e.detail;
  if (!(f instanceof File)) return;
  e.preventDefault();
  if (!w) $('start').click();
  upFile(f);
});
// item M14: on unkernel the File itself goes to the engine, which copies it into the guest in 1 MiB slices (no whole-file ArrayBuffer)
async function upFile(f, dir, unpack) {
  // unpack (Import): a .tar made by Export is unpacked in Linux (DISK-RESTORE)
  const to = dir ? dir.replace(/\/+$/, '') + '/' + f.name : f.name;
  if (w) {
    w.postMessage({ type: 'put', name: to, file: f, unpack: !!unpack && /\.tar$/i.test(f.name) });
    term.write('\r\n\x1b[2m[' + f.name + ' → ' + (dir ? to : 'your home folder') + ', in slices…]\x1b[0m\r\n');
    return;
  }
  const data = await f.arrayBuffer();
  if (w) w.postMessage({ type: 'put', name: f.name, data }, [data]);
  term.write('\r\n\x1b[2m[' + f.name + ' → your home folder]\x1b[0m\r\n');
}
let impDir = null; // destination folder of Import (null = home folder)
/* item FILE-PICK (owner iPad 6/12: inkmenu asks to "drag the folder here", no way to reach a PDF of the iPad): the "file" key
   (a picker of this device: Files app, iCloud, photos) and a drop of files on the terminal (dragged from the Files app) copy
   them to ~/Inbox and type their paths at the cursor, quoted, without Enter. inkmenu takes a file path as its folder. */
let pickType = false,
  typeWait = null;
async function typeFiles(fs, dir) {
  // dir: an absolute folder (the get command), else ~/Inbox
  fs = [...fs].filter((f) => f instanceof File);
  if (!fs.length) return;
  if (!w) $('start').click();
  typeWait = { left: fs.length, paths: [], bad: [], print: !!dir }; // get (owner iPad 10/12): print the paths; typed at the prompt, Enter ran the PDF
  term.write(
    '\x1b[2m[' + (fs.length === 1 ? fs[0].name : fs.length + ' files') + ' → ' + (dir || '~/Inbox') + '…]\x1b[0m',
  );
  for (const f of fs)
    w.postMessage({
      type: 'put',
      name: (dir ? dir.replace(/\/+$/, '') + '/' : 'Inbox/') + f.name.replace(/[\/\x00]/g, '_'),
      file: f,
    });
}
$('file').onchange = async () => {
  const dir = impDir,
    typing = pickType;
  impDir = null;
  pickType = false;
  const fs = [...$('file').files];
  $('file').value = '';
  if (typing) {
    await typeFiles(fs, typeof typing === 'string' ? typing : null);
    term.focus();
    return;
  }
  for (const f of fs) await upFile(f, dir, true);
  send('');
};
{
  const box = $('term');
  box.addEventListener('dragover', (e) => {
    if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });
  box.addEventListener('drop', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    typeFiles(e.dataTransfer.files);
    term.focus();
  });
}

/* ---- Files: a page like Settings that lists your Linux files ----
   No prompt() (apps like XeOS may not show it) and no click from a script after the file
   arrives (Safari drops it once the tap is too old): the file is read first, then the person
   taps Save (a real link) or Save to Files / Share (the system sheet). */
let dlPath = null,
  dlRow = null,
  dlUrl = null,
  dlOpenPick = null; // dlOpenPick: the file of 'open FILE'
const dlReq = (path) => {
  if (w) w.postMessage({ type: 'ls', path });
};
const human = (n) =>
  n < 1024
    ? n + ' B'
    : n < 1048576
      ? (n / 1024).toFixed(1) + ' KB'
      : n < 1073741824
        ? (n / 1048576).toFixed(1) + ' MB'
        : (n / 1073741824).toFixed(2) + ' GB';
// SEC1: html is shown as text (a guest file as text/html would run its scripts in this page's origin, shared with the Hub apps)
const MIME = {
  txt: 'text/plain',
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  zip: 'application/zip',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  csv: 'text/csv',
  json: 'application/json',
  html: 'text/plain',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const mimeOf = (n) => MIME[(n.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
const ICON = (id) => '<svg aria-hidden="true"><use href="#' + id + '"></use></svg>';
let dlHome = null;
function dlSide() {
  const nav = $('dl-side');
  nav.textContent = '';
  const h = document.createElement('h4');
  h.textContent = 'Favorites';
  nav.append(h);
  const add = (icon, label, path) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = ICON(icon);
    b.append(label);
    if (dlPath === path) b.className = 'on';
    b.onclick = () => dlReq(path);
    nav.append(b);
  };
  if (dlHome) {
    add('ic-home', dlHome.split('/').pop() || 'Home', dlHome);
    add('ic-side-folder', 'Output', dlHome + '/Output');
    add('ic-side-folder', 'Inbox', dlHome + '/Inbox');
  }
  for (const r of mounted.keys()) add('ic-side-folder', r.split('/').pop(), r);
  add('ic-disk', 'Linux (/)', '/');
}
function dlShow(m) {
  if ($('dl').hidden) return;
  if (m.home) dlHome = m.home;
  dlPath = m.path;
  dlRow = null;
  $('dl-acts').hidden = true;
  $('dl-path').textContent = m.path === '/' ? 'Linux (/)' : m.path.split('/').filter(Boolean).join('  ›  ');
  $('dl-up').disabled = m.path === '/';
  dlSide();
  const g = $('dl-list');
  g.textContent = '';
  const msg = (t) => {
    const d = document.createElement('div');
    d.className = 'vazio';
    d.textContent = t;
    g.append(d);
  };
  if (!m.items) {
    msg('Linux is starting…');
    return;
  }
  if (!m.items.length) {
    msg('Empty folder');
    return;
  }
  const join = (n) => (m.path === '/' ? '' : m.path) + '/' + n;
  for (const it of m.items) {
    const p = join(it.name);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'item';
    b.innerHTML = ICON(it.dir ? 'ic-folder' : 'ic-file');
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = it.name;
    b.append(n);
    if (!it.dir) {
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = human(it.size || 0);
      b.append(t);
    }
    b.onclick = () => {
      if (b.dataset.held) {
        delete b.dataset.held;
        return;
      }
      it.dir ? dlReq(p) : dlPick(p, b);
    };
    if (dlCanDelete(p)) {
      b.oncontextmenu = (ev) => {
        ev.preventDefault();
        dlMenu(p, it, ev.clientX, ev.clientY);
      };
      let t = null; // touch: hold the icon (iPhone/iPad without a mouse)
      b.addEventListener(
        'touchstart',
        (ev) => {
          const q = ev.touches[0];
          t = setTimeout(() => {
            t = null;
            b.dataset.held = '1';
            dlMenu(p, it, q.clientX, q.clientY);
          }, 550);
        },
        { passive: true },
      );
      const stop = () => {
        if (t) {
          clearTimeout(t);
          t = null;
        }
      };
      b.addEventListener('touchmove', stop, { passive: true });
      b.addEventListener('touchend', stop);
      b.addEventListener('touchcancel', stop);
    }
    g.append(b);
    if (dlOpenPick === p) {
      dlOpenPick = null;
      b.scrollIntoView({ block: 'nearest' });
      dlPick(p, b);
    }
  }
  if (dlOpenPick && dlOpenPick.replace(/\/[^/]*$/, '') === (m.path === '/' ? '' : m.path)) {
    const p = dlOpenPick;
    dlOpenPick = null;
    dlPick(p, document.createElement('div'));
  } // a hidden file (ls leaves dot files out)
}
// Only your own files can be deleted (home folder, /root, /tmp, inside mounted folders); the worker checks it again.
function dlCanDelete(p) {
  if (rootOf(p)) return true;
  return [dlHome, '/root', '/tmp'].some((r) => r && p.startsWith(r + '/'));
}
function dlMenu(path, it, x, y) {
  const mnu = $('dl-menu');
  mnu.textContent = '';
  const t = document.createElement('div');
  t.className = 't';
  t.textContent = it.name;
  mnu.append(t);
  if (!it.dir) {
    const o = document.createElement('button');
    o.type = 'button';
    o.textContent = 'Save…';
    o.onclick = () => {
      mnu.hidden = true;
      const el = [...$('dl-list').children].find(
        (c) => c.querySelector('.n') && c.querySelector('.n').textContent === it.name,
      );
      dlPick(path, el || document.createElement('div'));
    };
    mnu.append(o);
  }
  const d = document.createElement('button');
  d.type = 'button';
  d.className = 'perigo';
  d.textContent = it.dir ? 'Delete folder' : 'Delete';
  d.onclick = () => {
    if (!d.classList.contains('sim')) {
      d.classList.add('sim');
      d.textContent = 'Tap again to delete' + (rootOf(path) ? ' (also on the device)' : '');
      return;
    }
    mnu.hidden = true;
    if (w) w.postMessage({ type: 'rm', path });
  };
  mnu.append(d);
  mnu.hidden = false;
  const r = mnu.getBoundingClientRect();
  mnu.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  mnu.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
}
document.addEventListener(
  'pointerdown',
  (ev) => {
    const mnu = $('dl-menu');
    if (!mnu.hidden && !mnu.contains(ev.target)) mnu.hidden = true;
  },
  true,
);
$('dl-up').onclick = () => {
  if (dlPath && dlPath !== '/') dlReq(dlPath.replace(/\/[^/]*$/, '') || '/');
};
// FILES-EDITED: the picked file itself, only while Linux has not changed it (a writable overlay keeps the changes apart from it);
// null = ask Linux for it
function pickedFile(path) {
  const root = rootOf(path),
    mt = mounted.get(root),
    fs = overlays()[root];
  if (fs && fs.changes().some((c) => root + c.path === path)) return null;
  return (mt && mt.files.get(path)) || null;
}
async function dlPick(path, el) {
  for (const o of $('dl-list').querySelectorAll('.item.on')) o.classList.remove('on');
  el.classList.add('on');
  dlRow = { path, el };
  const box = $('dl-acts');
  box.hidden = false;
  box.textContent = 'Reading…';
  const h = pickedFile(path);
  if (h) {
    // a file of a mounted folder: the page already has it
    try {
      dlReady(path, h.getFile ? await h.getFile() : h);
      return;
    } catch (er) {}
  }
  if (w) w.postMessage({ type: 'get', path, to: 'dl' });
}
function dlGot(m) {
  if (!dlRow || dlRow.path !== m.path) return;
  if (!m.data) {
    $('dl-acts').textContent = 'Could not read this file.';
    return;
  }
  const name = m.name || m.path.split('/').pop() || 'file';
  dlReady(m.path, new File([m.data], name, { type: mimeOf(name) }), name);
}
function dlReady(path, f, nm0) {
  const box = $('dl-acts');
  if (!dlRow || dlRow.path !== path) return;
  nudgeMarkExport();
  const name = nm0 || path.split('/').pop() || 'file';
  const file = f instanceof File && f.name === name ? f : new File([f], name, { type: mimeOf(name) });
  if (dlUrl) URL.revokeObjectURL(dlUrl);
  dlUrl = URL.createObjectURL(file);
  box.textContent = '';
  const nm = document.createElement('span');
  nm.className = 'nome';
  nm.textContent = name + ' · ' + human(file.size);
  box.append(nm);
  let canShare = false;
  try {
    canShare = !!(navigator.share && navigator.canShare && navigator.canShare({ files: [file] }));
  } catch (er) {}
  if (canShare) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sec';
    b.textContent = 'Save to Files / Share';
    b.onclick = () => {
      navigator.share({ files: [file] }).catch(() => {});
    };
    box.append(b);
  }
  const a = document.createElement('a');
  a.href = dlUrl;
  a.download = name;
  a.textContent = 'Save';
  box.append(a);
  const v = document.createElement('button');
  v.type = 'button';
  v.className = 'sec';
  v.id = 'dl-view';
  v.textContent = 'View';
  v.onclick = () => dlView(file);
  box.append(v);
  const e = document.createElement('button');
  e.type = 'button';
  e.className = 'sec';
  e.id = 'dl-edit';
  e.textContent = 'Edit';
  e.onclick = () => dlEdit(path);
  box.append(e);
}
// Edit: back to the terminal with  nano '<path>'  typed (no Enter: the person may change the editor or the command)
function dlEdit(path) {
  $('dl').hidden = true;
  fit();
  term.focus();
  send("nano '" + path.replace(/'/g, "'\\''") + "'");
}
// View: the InkDOS Hub viewers (same origin as this page on the Hub). Same hand-off as the Hub's file launcher
// (inicio/lancador.js): the file goes to IndexedDB and the viewer page opens with the id in the address.
const VIEW_EXT = {
  pdf: ['inkdos', 'pdf'],
  epub: ['inkdos', 'epub'],
  docx: ['inkdos', 'documents'],
  doc: ['inkdos', 'documents'],
  rtf: ['inkdos', 'documents'],
  odt: ['inkdos', 'documents'],
  xlsx: ['inkdos', 'spreadsheets'],
  xls: ['inkdos', 'spreadsheets'],
  csv: ['inkdos', 'spreadsheets'],
  tsv: ['inkdos', 'spreadsheets'],
  ods: ['inkdos', 'spreadsheets'],
  pptx: ['inkdos', 'presentations'],
  ppt: ['inkdos', 'presentations'],
  odp: ['inkdos', 'presentations'],
  jpg: ['hub', 'foto'],
  jpeg: ['hub', 'foto'],
  png: ['hub', 'foto'],
  gif: ['hub', 'foto'],
  webp: ['hub', 'foto'],
  heic: ['hub', 'foto'],
  avif: ['hub', 'foto'],
  bmp: ['hub', 'foto'],
  svg: ['hub', 'foto'],
  mp4: ['hub', 'video'],
  mov: ['hub', 'video'],
  m4v: ['hub', 'video'],
  webm: ['hub', 'video'],
  mkv: ['hub', 'video'],
  mp3: ['hub', 'musica'],
  m4a: ['hub', 'musica'],
  aac: ['hub', 'musica'],
  wav: ['hub', 'musica'],
  ogg: ['hub', 'musica'],
  flac: ['hub', 'musica'],
  opus: ['hub', 'musica'],
};
for (const x of [
  'txt',
  'md',
  'markdown',
  'log',
  'ini',
  'cfg',
  'conf',
  'toml',
  'xml',
  'json',
  'yaml',
  'yml',
  'srt',
  'vtt',
  'sha256',
  'md5',
])
  VIEW_EXT[x] = ['inkdos', 'txt'];
function dlIdb(db, store, key, val) {
  return new Promise((ok, no) => {
    const rq = indexedDB.open(db, 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore(store);
    rq.onerror = () => no(rq.error);
    rq.onsuccess = () => {
      const d = rq.result,
        tx = d.transaction(store, 'readwrite');
      tx.objectStore(store).put(val, key);
      tx.oncomplete = () => {
        d.close();
        ok();
      };
      tx.onerror = tx.onabort = () => {
        d.close();
        no(tx.error);
      };
    };
  });
}
async function dlView(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase(),
    r = VIEW_EXT[ext];
  let tab = null;
  try {
    tab = window.open('', '_blank');
  } catch (er) {} // opened on the tap; the address comes after the file is stored
  const fallback = () => {
    if (tab) tab.location.replace(dlUrl);
    else $('dl-acts').append(' (allow pop-ups to view)');
  }; // plain browser viewer
  if (!r) {
    fallback();
    return;
  }
  try {
    const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10),
      data = await file.arrayBuffer();
    const rec = { name: file.name, type: file.type || '', lastModified: Date.now(), data, at: Date.now() };
    let url;
    if (r[0] === 'inkdos') {
      await dlIdb('inkdos-launch-handoff', 'files', id, rec);
      url = '/inkdos/apps/' + r[1] + '/index.html?suite=1#inkdos-launch=' + id;
    } else {
      await dlIdb('inkdoshub-entrada', 'arquivos', id, { arquivos: [rec], at: Date.now() });
      url = '/apps/' + r[1] + '/#ink-arquivos=' + id;
    }
    if (tab) tab.location.replace(url);
    else location.href = url;
  } catch (er) {
    fallback();
  }
}
function openFiles(path) {
  if (!w) $('start').click();
  $('about').hidden = true;
  $('dl').hidden = false;
  $('dl-list').textContent = '';
  $('dl-acts').hidden = true;
  dlReq(path || dlPath);
}
$('down').onclick = () => openFiles();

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
/* ROOMTEST (owner 16/12): how much memory the browser still gives this page, from the terminal and with nothing written to the
   disk (the room probe of Settings > Test memory runs only after ~9 GB of memtest). probe-worker.js grows a WebAssembly memory
   128 MB at a time with random data until the browser refuses; every step is saved, so when the tab is closed instead the next
   roomtest says how far it got. The tab's limit minus this room = what the page itself was using. */
const ROOM_KEY = 'inkshell-roomtest';
const roomGet = () => {
  try {
    return JSON.parse(localStorage.getItem(ROOM_KEY) || 'null');
  } catch (e) {
    return null;
  }
};
const roomSet = (v) => {
  try {
    localStorage.setItem(ROOM_KEY, JSON.stringify(v));
  } catch (e) {}
};
const roomSay = (t) => term.write('\r\n\x1b[33m[roomtest: ' + t + ']\x1b[0m\r\n');
let roomBusy = false;
function roomAsk(trim) {
  const last = roomGet();
  if (last && last.running) {
    roomSay(
      'the last run closed the tab after the page had taken ' +
        last.mb +
        ' MB more (' +
        new Date(last.at).toLocaleString() +
        ')',
    );
    if (last.label) roomAutoPut(last.label, last.mb, 'tab closed');
    roomSet({ ...last, running: false });
  }
  if (roomBusy) return;
  ask(
    'roomtest' +
      (trim ? ' --trim' : '') +
      ': take memory until the browser says no (the tab may close; nothing is lost)',
    'Start',
    () => roomRun(trim),
  );
}
async function roomRun(trim, label) {
  {
    // ROOM-AUTO: the Start action of roomAsk, also run without a tap by roomAuto
    if (trim && w) {
      w.postMessage({ type: 'trim' });
      roomSay('let go of the spare program Workers and the compiled programs; waiting 3 s');
      await new Promise((r) => setTimeout(r, 3000));
    }
    roomBusy = true;
    roomSet({ at: Date.now(), mb: 0, running: true, label });
    roomSay('started');
    const c = new Worker('probe-worker.js?v=3'),
      t0 = Date.now();
    const end = (mb, why) => {
      c.terminate();
      roomBusy = false;
      roomSet({ at: Date.now(), mb, running: false, label });
      if (label) {
        roomAutoPut(label, mb, why);
        setTimeout(() => location.reload(), 3000);
      } // ROOM-AUTO: the tab stayed open: a fresh page for the next step
      roomSay(
        'the page took ' +
          mb +
          ' MB more, then ' +
          why +
          ' (' +
          ((Date.now() - t0) / 1000).toFixed(0) +
          ' s). Tab limit minus ' +
          mb +
          ' MB = what this page was using (iPhone 17 Pro Max limit: 1984 MB).',
      );
    };
    const to = setTimeout(() => end(roomGet().mb || 0, 'it stopped (no answer in 5 min)'), 300000);
    c.onmessage = (ev) => {
      const d = ev.data;
      if (d.type !== 'calib') return;
      const mb = Math.max(0, (d.mb || 1) - 1);
      if (d.done) {
        clearTimeout(to);
        end(mb, d.capped ? 'the test cap (4 GB)' : 'the browser refused more');
      } else roomSet({ at: Date.now(), mb, running: true, label });
    };
    c.onerror = () => {
      clearTimeout(to);
      end(roomGet().mb || 0, 'the probe failed');
    };
    c.postMessage({ type: 'calibrate', maxMb: 4096, mode: 'chunks' }); // ROOM-LAB2 (iPad 16/12): one growing memory gave half the room 1 time in 3
  }
}
/* ROOM-LAB (roomlab.js): with ?roomlab=1 this page is the "InkShell" step of the lab: a probe that killed the tab is recorded,
   any other step goes back to roomlab.html, and on the InkShell step the probe runs 10 s after the Linux prompt, with no tap. */
const ROOMLAB = !!self.RoomLab && new URLSearchParams(location.search).has('roomlab');
let roomLabOn = false;
if (ROOMLAB) {
  RoomLab.closed();
  const s = RoomLab.step();
  if (!RoomLab.isShell(s)) setTimeout(RoomLab.go, 500);
}
function roomLabBoot() {
  if (!ROOMLAB || roomLabOn || !RoomLab.isShell(RoomLab.step())) return;
  roomLabOn = true;
  roomSay('room lab: InkShell step, taking memory in 10 s; do not touch (the tab will close)');
  if (RoomLab.step() === 'shell-python') {
    setTimeout(() => {
      RoomLab.progStart();
      send(
        'command -v python3 > /dev/null || apk add -q python3; echo ' +
          ('aW1wb3J0IHN5cywgb3MsIGJhc2U2NApkZWYgb3NjKHQpOgogICAgc3lzLnN0ZG91dC53cml0ZSgnXDAzM10xMzM3O0lua1Jvb209' +
            'JyArIGJhc2U2NC5iNjRlbmNvZGUodC5lbmNvZGUoKSkuZGVjb2RlKCkgKyAnXGEnKTsgc3lzLnN0ZG91dC5mbHVzaCgpCmJsaywg' +
            'a2VlcCwgbWIgPSBvcy51cmFuZG9tKDEgPDwgMjApLCBbXSwgMAp0cnk6CiAgICB3aGlsZSBtYiA8IDQwOTY6CiAgICAgICAga2Vl' +
            'cC5hcHBlbmQoYmxrICogMTI4KTsgbWIgKz0gMTI4OyBvc2MoJ3Byb2c6JWQnICUgbWIpCiAgICBvc2MoJ3Byb2dlbmQ6JWQnICUg' +
            'bWIpCmV4Y2VwdCBNZW1vcnlFcnJvcjoKICAgIGtlZXAgPSBOb25lOyBvc2MoJ3Byb2dlbmQ6JWQnICUgbWIpCg== ') +
          '| base64 -d > /tmp/roomlab.py && python3 /tmp/roomlab.py\r',
      );
    }, 10000);
    return;
  } // ROOM-LAB3: a real WebAssembly program grows its memory
  setTimeout(
    () =>
      RoomLab.probe(
        () => {},
        () => {
          roomSay('room lab: the browser refused more; next step');
          setTimeout(RoomLab.go, 1500);
        },
      ),
    10000,
  );
}
/* ROOM-AUTO (owner 16/12: measure it all in sequence without touching): roomtest --auto drives the steps from the guest
   (~/.roomauto, run by the login shell after every reload or closed tab); the page only runs each probe after 10 s of idle and
   keeps one result per label. A tab closed by the probe is saved at the next roomtest call or the next probe. */
const ROOMAUTO_KEY = 'inkshell-roomauto';
const roomAutoGet = () => {
  try {
    return JSON.parse(localStorage.getItem(ROOMAUTO_KEY) || '[]');
  } catch (e) {
    return [];
  }
};
const roomAutoSet = (v) => {
  try {
    localStorage.setItem(ROOMAUTO_KEY, JSON.stringify(v));
  } catch (e) {}
};
function roomAutoPut(label, mb, why) {
  const r = roomAutoGet().filter((x) => x.label !== label);
  r.push({ label, mb, why, at: Date.now() });
  roomAutoSet(r);
}
function roomAutoClosed() {
  const last = roomGet();
  if (last && last.running) {
    if (last.label) roomAutoPut(last.label, last.mb, 'tab closed');
    roomSet({ ...last, running: false });
  }
}
function roomAuto(label) {
  roomAutoClosed();
  if (roomBusy) return;
  roomSay('automatic run "' + label + '": taking memory in 10 s; do not touch the screen');
  setTimeout(() => roomRun(false, label), 10000);
}
function roomReport() {
  roomAutoClosed();
  const r = roomAutoGet();
  if (!r.length) {
    roomSay('no automatic results yet (roomtest --auto)');
    return;
  }
  roomSay(
    'automatic run results (room = memory the page could still take; bigger = more room):\r\n' +
      r
        .map(
          (x) =>
            '  ' +
            x.label.padEnd(14) +
            String(x.mb).padStart(5) +
            ' MB  (' +
            x.why +
            ', ' +
            new Date(x.at).toLocaleTimeString() +
            ')',
        )
        .join('\r\n'),
  );
}
// FILES-UI: "Select file" (was the file key, FILE-PICK): files of this device -> ~/Inbox, their paths typed in the terminal
$('dl-pick').onclick = () => {
  pickType = true;
  impDir = null;
  $('dl').hidden = true;
  fit();
  $('file').click();
};
// Export / Import (same Files panel + same upload code; for browsers where /mnt is read-only)
$('exp').onclick = () => {
  $('about').hidden = true;
  const p = (
    prompt(
      'Export: path of a file or folder in Linux (a folder comes out as a .tar)',
      ((!$('dl').hidden && dlPath) || dlHome || '/root') + '/',
    ) || ''
  ).trim();
  if (!p) return;
  if (!w) $('start').click();
  $('dl').hidden = false;
  $('dl-list').textContent = '';
  dlPick(p.replace(/(.)\/+$/, '$1'), document.createElement('div'));
};
$('imp').onclick = () => {
  // into the folder open in Files, else the home folder (polish 6/12: one button, no question)
  $('about').hidden = true;
  impDir = (!$('dl').hidden && dlPath) || null;
  if (!w) $('start').click();
  $('file').click();
};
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
$('dl-x').onclick = () => {
  $('dl').hidden = true;
  fit();
  term.focus();
};

/* ---- Store: the WebAssembly catalog (☰ Store) ----
   Install / Remove run "apk add/del NAME" in Linux through the worker (a root helper there), not in
   your shell; this page shows the progress and the result. */
const stReq = () => {
  if (w) w.postMessage({ type: 'store' });
};
// apk writes "NAME: 12/25 MB 48%" while it downloads, one line updated with \r: the last line wins
const stProg = (log, name) => {
  let p = null;
  const re = /(?:^|[\r\n])([A-Za-z0-9._+-]+): (\d+)\/(\d+) ([KM])B (\d+)%/g;
  for (let r; (r = re.exec(log || '')); )
    if (r[1] === name) {
      const u = r[4] === 'M' ? 1048576 : 1024;
      p = { pct: +r[5], done: +r[2] * u, total: +r[3] * u };
    }
  return p;
};
// speed = moving average over the last ~8 s of samples; ETA from the bytes left. null until it has 2 s of data.
const stSamples = [];
function stRate(name, done, total, now) {
  if (!stSamples.length || stSamples[0].name !== name || done < stSamples[stSamples.length - 1].done)
    stSamples.length = 0;
  if (!stSamples.length || done > stSamples[stSamples.length - 1].done) stSamples.push({ name, t: now, done });
  while (stSamples.length > 2 && now - stSamples[1].t > 8000) stSamples.shift();
  const f = stSamples[0],
    l = stSamples[stSamples.length - 1],
    dt = (l.t - f.t) / 1000;
  if (dt < 2 || l.done <= f.done) return null;
  const bps = (l.done - f.done) / dt,
    eta = Math.max(0, Math.round((total - l.done) / bps));
  return (
    (bps / 1048576).toFixed(1).replace('.', ',') +
    ' MB/s · ' +
    (eta >= 60 ? Math.floor(eta / 60) + ' min ' + (eta % 60) + ' s' : eta + ' s')
  );
}
function stShow(m) {
  if ($('st').hidden) return;
  const list = $('st-list');
  list.textContent = '';
  if (!m.items) {
    list.textContent = 'Linux is starting…';
    setTimeout(stReq, 1000);
    return;
  }
  const j = m.job,
    k = m.done;
  const pName = j && j.op === 'add' ? j.name : k && k.op === 'add' ? k.name : '',
    prog = pName ? stProg(m.log, pName) : null,
    pct = prog ? prog.pct : null;
  const rate = j && prog && pct < 100 ? stRate(pName, prog.done, prog.total, Date.now()) : null;
  for (const it of m.items) {
    const row = document.createElement('div');
    row.className = 'pkg';
    row.dataset.name = it.name;
    const d = document.createElement('div');
    d.className = 'd';
    const b = document.createElement('b');
    b.textContent = it.name;
    const s = document.createElement('div');
    s.className = 'nota';
    s.textContent = [it.desc, human(it.size), it.license, it.installed ? 'installed' : ''].filter(Boolean).join(' · ');
    d.append(b, s);
    if (pct !== null && it.name === pName) {
      row.dataset.pct = pct;
      if (j) {
        const bar = document.createElement('progress');
        bar.max = 100;
        bar.value = pct;
        d.append(bar);
      }
    }
    const busy = m.busy.includes(it.name);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = busy ? 'Working…' : it.installed ? 'Remove' : 'Install';
    if (it.installed) btn.className = 'perigo';
    btn.disabled = busy;
    btn.onclick = () => {
      btn.disabled = true;
      btn.textContent = 'Working…';
      if (w) w.postMessage({ type: 'store-do', op: it.installed ? 'del' : 'add', name: it.name });
    };
    row.append(d, btn);
    list.append(row);
  }
  $('st-msg').textContent = j
    ? j.op === 'add'
      ? 'Installing ' +
        j.name +
        '… ' +
        (pct !== null ? pct + '%' + (rate ? ' · ' + rate : '') : '(downloading it can take a minute)')
      : 'Removing ' + j.name + '…'
    : m.busy.length
      ? m.ready
        ? ''
        : 'Waiting for Linux to be ready… (if it stays, restart Linux)'
      : k
        ? k.rc
          ? (k.op === 'add' ? 'Could not install ' : 'Could not remove ') + k.name + '.'
          : k.op === 'add'
            ? k.name + ' installed: type ' + k.name + ' in the terminal.'
            : k.name + ' removed.'
        : '';
  $('st-log').textContent = (m.log || '')
    .split('\n')
    .map((l) => l.slice(l.lastIndexOf('\r') + 1))
    .join('\n');
}
$('store').onclick = () => {
  if (!w) $('start').click();
  $('about').hidden = true;
  $('st').hidden = false;
  $('st-list').textContent = 'Loading…';
  $('st-msg').textContent = '';
  $('st-log').textContent = '';
  stReq();
};
$('st-x').onclick = () => {
  $('st').hidden = true;
  fit();
  term.focus();
};
// WASM-ALL-BUTTON (owner 14/12): types the existing apk add --all-wasm (item ALLWASM) in the terminal; the owner presses Enter
$('st-all').onclick = () => {
  $('st').hidden = true;
  fit();
  term.focus();
  if (!w) {
    term.write('\r\n\x1b[33m[start Linux first, then press Install all again]\x1b[0m\r\n');
    return;
  }
  send('apk add --all-wasm');
};

/* ---- device folders at /mnt/NAME ----
   showDirectoryPicker (Chrome, Edge, Brave on computers; XeOS on iPad adds its own) gives a folder
   that can be read and, where the browser allows it, written. Elsewhere (Safari on iPhone) the
   folder input gives a read-only copy of the files. The worker asks for a file when a program
   opens it (mfetch) and sends back what programs changed (msync). */
const mounted = new Map(); // root -> { dir, files: Map(path -> handle or File), list, ro }
const note = (t) => term.write('\r\n\x1b[2m[' + t + ']\x1b[0m\r\n');
const safeName = (n) => (n || 'folder').replace(/[\/\\\0\n\t]/g, '_').replace(/^\.+/, '') || 'folder';
async function entries(dir) {
  const out = [];
  if (dir.values) {
    for await (const e of dir.values()) out.push(e);
  } else if (dir.entries) {
    for await (const [, e] of dir.entries()) out.push(e);
  }
  return out;
}
async function mountDir(dir) {
  const root = '/mnt/' + safeName(dir.name);
  const files = new Map(),
    lines = [];
  let count = 0;
  const walk = async (d, path) => {
    for (const e of await entries(d)) {
      if (++count > 50000) return;
      const p = path + '/' + safeName(e.name);
      if (e.kind === 'directory') {
        lines.push('D\t' + p);
        await walk(e, p);
      } else {
        let size = 0;
        try {
          size = (await e.getFile()).size;
        } catch (er) {}
        files.set(p, e);
        lines.push('F\t' + p + '\t' + size);
      }
    }
  };
  return { root, dir, src: dir, files, list: '', ro: false }; // unkernel reads the folder itself, in slices (mnt-fs.js)
  note('reading the folder list of ' + dir.name + '…');
  await walk(dir, root);
  let ro = true;
  try {
    ro = dir.queryPermission ? (await dir.queryPermission({ mode: 'readwrite' })) === 'denied' : false;
  } catch (er) {
    ro = false;
  }
  if (!ro && !(window.FileSystemFileHandle && FileSystemFileHandle.prototype.createWritable) && !dir.getFileHandle)
    ro = true;
  return { root, dir, files, list: lines.join('\n'), ro };
}
function mountFiles(list) {
  // the folder input: a read-only copy
  const first = list[0] && list[0].webkitRelativePath ? list[0].webkitRelativePath.split('/')[0] : 'folder';
  const root = '/mnt/' + safeName(first),
    files = new Map(),
    dirs = new Set(),
    lines = [];
  for (const f of list) {
    const parts = (f.webkitRelativePath || f.name).split('/').map(safeName);
    parts.shift();
    let p = root;
    for (const d of parts.slice(0, -1)) {
      p += '/' + d;
      if (!dirs.has(p)) {
        dirs.add(p);
        lines.push('D\t' + p);
      }
    }
    p += '/' + parts[parts.length - 1];
    files.set(p, f);
    lines.push('F\t' + p + '\t' + f.size);
  }
  // unkernel: writable overlay in this browser (mnt-fs.js overlayFs), changes leave through Save changes
  return { root, dir: null, src: list, files, list: lines.join('\n'), ro: false, overlay: true };
}
function addMount(m) {
  mounted.set(m.root, m);
  if (!w) $('start').click();
  if (w) {
    w.postMessage({ type: 'mount', root: m.root, list: m.list, src: m.src, overlay: !!m.overlay });
  }
  if (m.noWrite) return;
  if (m.overlay) {
    note(
      m.root +
        ': mounted. Files are read from the device when a program opens them; what programs change stays in this browser. Path to copy: ' +
        m.root +
        '  (Hub menu: paste it when it asks for the folder, or  cd ' +
        m.root +
        '  and press Enter).  Save changes (machine menu) sends the changed files out.',
    );
    return;
  }
  note(
    m.root +
      ': mounted' +
      (m.ro
        ? ', read-only (this browser does not let pages write to device folders; ' +
          '/mnt/browser is writable, stored in this browser; ☰ Files brings results out)'
        : ', changes go back to the folder') +
      '.  Path to copy: ' +
      m.root +
      '  (Hub menu: paste it when it asks for the folder, or  cd ' +
      m.root +
      '  and press Enter alone)',
  );
}
// MNT-REMEMBER (owner 18/12: where the host gives real folders, Linux works as usual): a folder picked with showDirectoryPicker
// (XeOS on iPad, Chrome/Edge on computers) is mounted again at the next start, read and written in place (nothing copied).
// The folder handles are kept in IndexedDB; a host whose handles cannot be stored, or a folder the browser asks about again,
// just is not remounted (one dim line says how). At most 4 folders, the last picked first.
const MNT_DB = 'inkshell-mnt';
const mntDb = (mode, fn) =>
  new Promise((res) => {
    try {
      const rq = indexedDB.open(MNT_DB, 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('dirs');
      rq.onerror = () => res(null);
      rq.onsuccess = () => {
        try {
          const t = rq.result.transaction('dirs', mode),
            st = t.objectStore('dirs');
          const r = fn(st);
          t.oncomplete = () => {
            rq.result.close();
            res(r && 'result' in r ? r.result : true);
          };
          t.onerror = t.onabort = () => {
            rq.result.close();
            res(null);
          };
        } catch (e) {
          rq.result.close();
          res(null);
        }
      };
    } catch (e) {
      res(null);
    }
  });
async function mntRemember(dir) {
  const list = ((await mntDb('readonly', (st) => st.get('list'))) || []).filter((d) => d && d.name !== dir.name);
  if ((await mntDb('readwrite', (st) => st.put([dir, ...list].slice(0, 4), 'list'))) === null)
    console.log('[mount] this browser cannot keep the folder for the next start');
}
let mntRestored = false;
async function mntRestore() {
  if (mntRestored || LAB) return;
  mntRestored = true;
  const list = (await mntDb('readonly', (st) => st.get('list'))) || [];
  for (const dir of list) {
    if (!dir || mounted.has('/mnt/' + safeName(dir.name))) continue;
    let p = 'granted';
    try {
      if (dir.queryPermission) p = await dir.queryPermission({ mode: 'readwrite' });
    } catch (e) {
      p = 'granted';
    }
    if (p !== 'granted') {
      note('/mnt/' + safeName(dir.name) + ' was mounted last time: tap Mount and pick it again to reconnect');
      continue;
    }
    try {
      addMount(await mountDir(dir));
    } catch (e) {
      note('/mnt/' + safeName(dir.name) + ' could not be mounted again: ' + ((e && e.message) || e));
    }
  }
}
$('mount').onclick = async () => {
  if (window.showDirectoryPicker) {
    try {
      let dir;
      try {
        dir = await window.showDirectoryPicker({ mode: 'readwrite' });
      } catch (er) {
        if (er && er.name === 'AbortError') throw er;
        dir = await window.showDirectoryPicker();
      } // pickers that take no options
      addMount(await mountDir(dir));
      mntRemember(dir).catch(() => {});
    } catch (er) {
      if (er && er.name !== 'AbortError') note('could not mount: ' + er.message);
    }
  } else {
    $('mountdir').click();
    mountBrowserFolder();
  }
};
// item M14: no showDirectoryPicker (Safari/WebKit): /mnt/browser = a writable folder in this browser (OPFS)
async function mountBrowserFolder() {
  if (mounted.has('/mnt/browser')) return;
  let d = null,
    why = 'OPFS not available';
  try {
    if (navigator.storage && navigator.storage.getDirectory) {
      d = await (await navigator.storage.getDirectory()).getDirectoryHandle('mnt-browser', { create: true });
      // item M14b: prove the write works (WebKit can fail here with UnknownError "out of memory")
      const fh = await d.getFileHandle('.probe', { create: true });
      const wr = await fh.createWritable();
      await wr.write('ok');
      await wr.close();
      await d.removeEntry('.probe');
    }
  } catch (er) {
    d = null;
    why = (er && er.name ? er.name + ': ' : '') + ((er && er.message) || er);
  }
  window.__opfsWhy = d ? '' : why;
  if (d) {
    const m = await mountDir(d);
    m.root = '/mnt/browser';
    addMount(m);
    return;
  }
  // no writable OPFS: /mnt/browser is an empty read-only folder; Exportar/Importar bring files in and out
  addMount({ root: '/mnt/browser', src: [], files: new Map(), list: '', ro: true, noWrite: true });
  console.log('[m14] OPFS write failed: ' + why);
  note('/mnt/browser: read-only here; use Export / Import in the top bar');
}
/* ---- Save changes (B3): a mount without a real bridge keeps the guest's changes in an overlay (mnt-fs.js);
   this lists them and sends them out: Share sheet where the browser has it, else a download (one file or a .tar) ---- */
const overlays = () => (window.__uk && window.__uk.overlays) || {};
const refreshSave = () => {
  const b = $('msave');
  if (b) b.hidden = !Object.keys(overlays()).length;
};
setInterval(refreshSave, 2000);
function tarOf(items) {
  // ustar, files only; items = [{ name, data: Uint8Array }]
  // CLEANUP-TAR: a name over 100 bytes (long, or accented: UTF-8 bytes) goes in a POSIX pax "path" record before its file
  // (GNU tar, bsdtar on macOS/iOS, BusyBox read it); the old prefix split counted characters, not bytes, and cut names
  const enc = new TextEncoder(),
    parts = [];
  const oct = (n, w) => n.toString(8).padStart(w - 1, '0') + '\0';
  const pad = (n) => new Uint8Array((512 - (n % 512)) % 512);
  const head = (name, size, type) => {
    const h = new Uint8Array(512);
    h.set(name.subarray(0, 100), 0);
    h.set(enc.encode(oct(0o644, 8)), 100);
    h.set(enc.encode(oct(0, 8)), 108);
    h.set(enc.encode(oct(0, 8)), 116);
    h.set(enc.encode(oct(size, 12)), 124);
    h.set(enc.encode(oct(Math.floor(Date.now() / 1000), 12)), 136);
    h.set(enc.encode('        '), 148);
    h[156] = type;
    h.set(enc.encode('ustar\0' + '00'), 257);
    let sum = 0;
    for (const b of h) sum += b;
    h.set(enc.encode(sum.toString(8).padStart(6, '0') + '\0 '), 148);
    return h;
  };
  for (const it of items) {
    const nm = enc.encode(it.name.replace(/^\/+/, ''));
    if (nm.length > 100) {
      // record = "LEN path=NAME\n", LEN counts its own digits
      const body = ' path=' + it.name.replace(/^\/+/, '') + '\n',
        bl = enc.encode(body).length;
      let n = bl + 1;
      while (String(n).length + bl !== n) n++;
      const rec = enc.encode(n + body);
      parts.push(
        head(enc.encode('PaxHeader/' + (it.name.split('/').pop() || 'file')).subarray(0, 100), rec.length, 120),
        rec,
        pad(rec.length),
      );
    }
    parts.push(head(nm, it.data.length, 48), it.data, pad(it.data.length));
  }
  parts.push(new Uint8Array(1024));
  return new Blob(parts, { type: 'application/x-tar' });
}
async function saveChanges() {
  const all = Object.entries(overlays());
  const ch = [];
  for (const [root, fs] of all) for (const c of fs.changes()) ch.push({ root, fs, ...c, full: root + c.path });
  let box = $('msave-box');
  if (!box) {
    box = document.createElement('div');
    box.id = 'msave-box';
    box.style.cssText =
      'position:fixed;inset:0;z-index:50;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px';
    document.body.appendChild(box);
  }
  box.style.display = 'flex';
  box.textContent = ''; // inline display:flex beats the hidden attribute, so show/hide by style
  box.onclick = (ev) => {
    if (ev.target === box) {
      box.style.display = 'none';
      term.focus();
    }
  };
  const card = document.createElement('div');
  card.style.cssText =
    'background:#1c1c1e;color:#eee;max-width:560px;width:100%;max-height:80vh;overflow:auto;border-radius:12px;padding:16px;font:14px system-ui,sans-serif';
  const h = document.createElement('div');
  h.style.cssText = 'font-weight:600;margin-bottom:8px';
  h.textContent = 'Changes in mounted folders';
  const pre = document.createElement('pre');
  pre.id = 'msave-list';
  pre.style.cssText = 'white-space:pre-wrap;font:12px ui-monospace,monospace;margin:0 0 12px';
  const files = ch.filter((c) => !c.dir && c.kind !== 'deleted');
  pre.textContent = ch.length
    ? ch
        .map((c) => c.kind.padEnd(9) + c.full + (c.kind === 'deleted' || c.dir ? '' : '  (' + c.size + ' bytes)'))
        .join('\n') +
      (ch.some((c) => c.kind === 'deleted')
        ? '\n(deleted files cannot be sent: delete them in the Files app by hand)'
        : '')
    : 'Nothing changed.';
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
  const mk = (t, f) => {
    const b = document.createElement('button');
    b.className = 'ink-btn';
    b.type = 'button';
    b.textContent = t;
    b.onclick = f;
    row.appendChild(b);
    return b;
  };
  const msg = document.createElement('div');
  msg.id = 'msave-msg';
  msg.style.cssText = 'margin-top:8px;font-size:12px;opacity:.8';
  const out = async (mode) => {
    try {
      const items = [];
      for (const c of files) items.push({ name: c.full.replace(/^\/mnt\//, ''), blob: await c.fs.blobOf(c.path) });
      let file;
      if (items.length === 1 && mode !== 'tar') file = new File([items[0].blob], items[0].name.split('/').pop());
      else {
        const datas = [];
        for (const it of items) datas.push({ name: it.name, data: new Uint8Array(await it.blob.arrayBuffer()) });
        file = new File([tarOf(datas)], 'mounted-changes.tar', { type: 'application/x-tar' });
      }
      if (mode === 'share' && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: file.name });
        msg.textContent = 'Shared ' + file.name + '.';
        return;
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      msg.textContent =
        'Downloaded ' + file.name + (mode === 'share' ? ' (this browser has no share sheet for files)' : '') + '.';
    } catch (er) {
      if (!(er && er.name === 'AbortError')) msg.textContent = 'Could not save: ' + ((er && er.message) || er);
    }
  };
  if (files.length) {
    mk(navigator.canShare ? 'Share / Save to Files' : 'Download', () => out('share'));
    if (files.length > 1 || navigator.canShare) mk('Download as .tar', () => out('tar'));
  }
  mk('Close', () => {
    box.style.display = 'none';
    term.focus();
  });
  card.append(h, pre, row, msg);
  box.appendChild(card);
}
$('msave').onclick = () => {
  $('st') && ($('st').hidden = true);
  saveChanges();
};
$('mountdir').onchange = () => {
  const l = [...$('mountdir').files];
  $('mountdir').value = '';
  if (l.length) addMount(mountFiles(l));
};
const mntStats = { read: 0, written: 0 }; // bytes read from and written to device folders (tests check them)
const rootOf = (p) => {
  for (const r of mounted.keys()) if (p.startsWith(r + '/')) return r;
  return null;
};
async function mountFetch(paths) {
  for (const ln of paths) {
    const [p, off, len] = ln.split('\t');
    if (len !== undefined) {
      // a piece of a big file: only that slice is read from the device
      const m = mounted.get(rootOf(p)),
        a = +off,
        n = +len;
      let data = new ArrayBuffer(0);
      for (let k = 0; k < 3; k++) {
        // a write back in progress may hold the file a moment: try again before giving up
        try {
          const h = m && m.files.get(p);
          const f = h && (h.getFile ? await h.getFile() : h);
          if (f) data = await f.slice(a, a + n).arrayBuffer();
          else note(p + ': not found in the device folder');
          break;
        } catch (er) {
          if (k === 2) note(p + ': could not read (' + er.message + ')');
          else await new Promise((r) => setTimeout(r, 300));
        }
      }
      mntStats.read += data.byteLength;
      if (w) w.postMessage({ type: 'mdata', name: p, off: a, len: n, data }, [data]);
      continue;
    }
    const m = mounted.get(rootOf(p));
    let data = new ArrayBuffer(0);
    try {
      const h = m && m.files.get(p);
      const f = h && (h.getFile ? await h.getFile() : h);
      if (f) data = await f.arrayBuffer();
      else note(p + ': not found in the device folder');
    } catch (er) {
      note(p + ': could not read (' + er.message + ')');
    }
    mntStats.read += data.byteLength;
    if (w) w.postMessage({ type: 'put', name: p, data }, [data]);
  }
}
async function dirFor(m, path, create) {
  // the device folder holding path
  let d = m.dir;
  for (const s of path
    .slice(m.root.length + 1)
    .split('/')
    .slice(0, -1))
    d = await d.getDirectoryHandle(s, { create });
  return d;
}
let roWarned = false,
  syncQ = Promise.resolve();
const ranges = new Map();
let rangeId = 0; // pieces of Linux files asked from the worker
const wRange = (path, off, len) =>
  new Promise((res) => {
    if (!w) return res(null);
    const id = ++rangeId;
    ranges.set(id, res);
    w.postMessage({ type: 'range', id, path, off, len });
  });
const PIECE = 4 * 1048576;
let opfsRoot = null;
async function inOpfs(fh) {
  try {
    opfsRoot = opfsRoot || (await navigator.storage.getDirectory());
    return !!(await opfsRoot.resolve(fh));
  } catch (er) {
    return false;
  }
}
// an OPFS file: the worker writes the changed ranges with a sync access handle (createWritable would copy the file first)
const wPart = (o, fh) =>
  new Promise((res) => {
    if (!w) return res(null);
    const id = ++rangeId;
    ranges.set(id, res);
    try {
      w.postMessage({ type: 'mwrite', id, path: o.path, size: o.size, ranges: o.ranges, fh });
    } catch (er) {
      ranges.delete(id);
      res(null);
    }
  });
async function mountSync(root, ops) {
  const m = mounted.get(root);
  if (!m) return;
  if (m.ro || !m.dir) {
    if (!roWarned) {
      roWarned = true;
      note(root + ' is read-only here: changes stay in Linux only (☰ Files brings them out)');
    }
    return;
  }
  for (const o of ops) {
    const base = o.path.split('/').pop();
    try {
      if (o.op === 'mkdir') {
        await dirFor(m, o.path + '/x', true);
      } else if (o.op === 'write') {
        const fh = await (await dirFor(m, o.path, true)).getFileHandle(base, { create: true });
        const wr = await fh.createWritable();
        await wr.write(o.data);
        await wr.close();
        m.files.set(o.path, fh);
      } else if (o.op === 'wbig') {
        // a big file: written in 4 MB pieces as the worker hands them, never whole in memory
        const fh = await (await dirFor(m, o.path, true)).getFileHandle(base, { create: true });
        const wr = await fh.createWritable({ keepExistingData: false });
        try {
          for (let off = 0, size = o.size; off < size; ) {
            const r = await wRange(o.path, off, PIECE);
            if (!r || !r.data) throw new Error('Linux did not give the file');
            size = r.size;
            if (!r.data.byteLength) break;
            await wr.write({ type: 'write', position: off, data: r.data });
            off += r.data.byteLength;
            mntStats.written += r.data.byteLength;
          }
          await wr.close();
        } catch (er) {
          try {
            await wr.abort();
          } catch (e2) {}
          throw er;
        }
        m.files.set(o.path, fh);
      } else if (o.op === 'wpart') {
        // a big file changed in places: only those ranges are written, then the size if it changed
        const fh = await (await dirFor(m, o.path, true)).getFileHandle(base, { create: true });
        const r = (await inOpfs(fh)) ? await wPart(o, fh) : null;
        if (r && r.err) throw new Error(r.err);
        if (r) mntStats.written += r.n;
        else {
          // a folder from showDirectoryPicker: keepExistingData (the browser may copy the file to its own swap file first)
          const size0 = (await fh.getFile()).size;
          const wr = await fh.createWritable({ keepExistingData: true });
          try {
            for (const [a, len] of o.ranges)
              for (let off = a; off < a + len; ) {
                const q = await wRange(o.path, off, Math.min(PIECE, a + len - off));
                if (!q || !q.data) throw new Error('Linux did not give the file');
                if (!q.data.byteLength) break;
                await wr.write({ type: 'write', position: off, data: q.data });
                off += q.data.byteLength;
                mntStats.written += q.data.byteLength;
              }
            if (size0 !== o.size) await wr.truncate(o.size);
            await wr.close();
          } catch (er) {
            try {
              await wr.abort();
            } catch (e2) {}
            throw er;
          }
        }
        m.files.set(o.path, fh);
      } else if (o.op === 'move') {
        const src = m.files.get(o.from);
        if (src && src.move) await src.move(await dirFor(m, o.path, true), base);
        else {
          // copy, then remove the old one
          const f = src.getFile ? await src.getFile() : src;
          const fh = await (await dirFor(m, o.path, true)).getFileHandle(base, { create: true });
          const wr = await fh.createWritable();
          await wr.write(f);
          await wr.close();
          await (await dirFor(m, o.from, false)).removeEntry(o.from.split('/').pop());
          m.files.set(o.path, fh);
          m.files.delete(o.from);
          continue;
        }
        m.files.set(o.path, src);
        m.files.delete(o.from);
      } else if (o.op === 'remove') {
        await (await dirFor(m, o.path, false)).removeEntry(base, { recursive: !!o.dir });
        m.files.delete(o.path);
      }
    } catch (er) {
      if (er && er.name === 'NotFoundError' && o.op === 'remove') continue;
      note(o.path + ': could not ' + o.op + ' in the device folder (' + (er && er.message) + ')');
      if (er instanceof TypeError) {
        m.ro = true;
        note(root + ': this browser cannot write to the folder; it is read-only from now on');
        return;
      }
    }
  }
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
if (!LAB) $('start').click();
else
  import('./lab.js?v=1')
    .then((m) => {
      const build = (/app\.js\?v=(\d+)/.exec(document.documentElement.innerHTML) || [])[1] || '?';
      return m.lab({ start: () => $('start').click(), booted: () => ukBooted, mem: memEff(), build });
    })
    .catch((e) => {
      term.write('\r\n[the lab did not load: ' + ((e && e.message) || e) + ']\r\n');
    });
