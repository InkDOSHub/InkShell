// What: Settings > Memory > Test memory: runs Linux commands and keeps each step.
// Never: start by itself: it can close the tab.
/* Settings > Memory > Test memory on this device: types commands into Linux, measures, and keeps every step, so that a tab
   that is closed in the middle still gives a result.
   Uses `send` and `w` (terminal.js), `IOS` and `WEBKIT` (memory-plan.js), `bootTail` (start-safety.js).
   app.js adds what Linux prints to `stCap`. */
'use strict';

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
  if (!confirm(stQuestion(full))) return;
  $('selftest').disabled = true;
  $('selftest-full').disabled = true;
  const r = { at: Date.now(), small: ST_SMALL, full: !!full, running: true, steps: [] };
  try {
    stSave(r, 'info');
    const inf = await stRun(
      "echo RAM=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo) SWAP=$(awk '/SwapTotal/{print int($2/1024)}' /proc/meminfo)",
      30000,
    );
    r.info = { ram: stVal(inf, 'RAM'), swap: stVal(inf, 'SWAP') };
    await stNetStep(r, 'internet ' + ST_NET_MB);
    for (const sz of ST_SMALL ? ['64M', '128M', '256M'] : ['150M', '250M', '450M', '768M']) await stMemStep(r, sz);
    await stNetStep(r, 'internet again ' + ST_NET_MB);
    // past the RAM, through swap (full: until it fails)
    for (const sz of ST_SMALL ? ['384M'] : full ? ['1G', '2G', '3G', '4G'] : ['1G']) await stMemStep(r, sz);
    if (full || ST_SMALL) {
      stSave(r, 'rest 20 s');
      await new Promise((x) => setTimeout(x, 20000));
      await stRoomStep(r);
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
/** The text of the question before the test starts. */
function stQuestion(full) {
  const fullTxt =
    'runs programs of ' +
    (ST_SMALL ? '64 MB to 384 MB' : "150 MB to 4 GB (about 9 GB written to this device's storage and erased)") +
    ' in Linux (zram and the swap disk), then asks for more and more memory until Safari says no. Safari will ' +
    'probably CLOSE THIS TAB near the end: that is the measurement. Linux saves your files first only at the ' +
    'normal steps, so Export what you need before. Open the page again and Settings shows the result.';
  const quickTxt =
    "runs programs of 150 MB to 1 GB in Linux (zram and the swap disk; about 2 GB written to this device's storage and erased). The tab should stay open.";
  return (
    'Test memory on this device' +
    (full ? ' until it gives up' : '') +
    ': about ' +
    (ST_SMALL ? 2 : full ? 10 : 3) +
    ' minutes. It types commands into the terminal (let any running program finish first), downloads ' +
    (ST_SMALL ? 16 : 128) +
    ' MB from the Alpine mirror through the relay, ' +
    (full || ST_SMALL ? fullTxt : quickTxt) +
    ' Continue?'
  );
}
/** Keeps the result so far and the name of the step that starts now: a tab closed here leaves both behind. */
function stSave(r, step) {
  r.step = step;
  stSet(ST_KEY, r);
  memtShow(r);
}
/** One step: a download through the relay. */
async function stNetStep(r, name) {
  stSave(r, name);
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
}
/** One step: a program that uses `sz` of memory. */
async function stMemStep(r, sz) {
  const name = 'memtest ' + sz;
  stSave(r, name);
  const t0 = Date.now();
  const t = await stRun(ST_DW + 'memtest ' + sz + ' > /tmp/st-mt 2>&1 || e=$?; tail -n 1 /tmp/st-mt' + ST_DE, 900000);
  r.steps.push({
    name,
    s: +((Date.now() - t0) / 1000).toFixed(1),
    disk: stVal(t, 'DISKMB'),
    zram: stVal(t, 'ZRAMMB'),
    ok: stVal(t, 'RC') === 0,
    why: t == null ? 'no answer' : 'rc ' + stVal(t, 'RC'),
  });
}
/** The last step: a worker asks the browser for more and more memory until it says no. */
async function stRoomStep(r) {
  stSave(r, 'room probe 0 MB');
  const room = await new Promise((res) => {
    const c = new Worker('probe-worker.js?v=4');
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
      } else stSave(r, 'room probe ' + (d.mb - 1) + ' MB (the page asked Safari for that much more)');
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
  send('curl -sLo memlimit https://raw.githubusercontent.com/Inkterminal/InkShell/main/bench/memlimit.sh; sh memlimit');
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
