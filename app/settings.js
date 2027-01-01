// What: the Settings and About pages, and `stop()`, which ends Linux.
// Never: choose the default memory and cores (memory-plan.js does).
/* The Settings and About pages: cores, memory, disk, swap and network; Start, Apply, Save; and `stop()`, which ends Linux.
   Uses the numbers of memory-plan.js, `start()` (app.js) and `w` (terminal.js). */
'use strict';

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
    ISO ? UKP.cpus || DEF_CPUS : 1,
    (n) => String(n),
    (n) => ISO || n === 1,
    (n) => {
      UKP.cpus = n;
      saveUKP();
    },
  );
  $('cpu-r').disabled = !ISO || CPU_PTS.length < 2;
  $('cpu-n').textContent = ISO
    ? 'More cores = several programs (or one that uses many threads) run at once: about 1.7x faster on 4 cores. One program ' +
      'alone is about 10-15% slower than on 1 core. Default: ' +
      DEF_CPUS +
      '; ' +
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
  $('aslr-on').checked = UKP.aslr === true;
  showWindows();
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
// ASLR-OFF: applied at once in the running Linux (unkernel.js setAslr) and kept for the next start
$('aslr-on').onchange = () => {
  UKP.aslr = $('aslr-on').checked;
  saveUKP();
  if (w) w.postMessage({ type: 'aslr', on: UKP.aslr });
};
$('aslr-on').checked = UKP.aslr === true; // shown right away (the reload keeps it), not only when Settings opens
// SET-WINDOWS (owner 01/01: the Home Screen app has no ?vk=1&wl=1, and its storage is not Safari's): the same choice as that address,
// kept where unkernel.js reads it at every start (rememberGraphics, uk-graphics.js). An address with ?vk or ?wl wins.
const GFX_KEY = 'inkshell-gfx';
const GFX_ADDRESS = ['vk', 'wl'].some((k) => new URLSearchParams(location.search).has(k));
function showWindows() {
  let v = null;
  try {
    v = JSON.parse(localStorage.getItem(GFX_KEY));
  } catch (e) {}
  $('wl-on').checked = !!v && v.wl === true;
  $('wl-on').disabled = GFX_ADDRESS;
  $('wl-n').textContent = GFX_ADDRESS
    ? 'Chosen by the address of this page (?vk or ?wl). Open it without them to choose here.'
    : 'Needed by wine, winefex-test d3d9 and wland. Applies when Linux restarts.';
}
$('wl-on').onchange = () => {
  try {
    if ($('wl-on').checked) localStorage.setItem(GFX_KEY, '{"wl":true,"vk":true}');
    else localStorage.removeItem(GFX_KEY);
  } catch (e) {}
  showWindows(); // what was really kept
  markDirty();
};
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
    cpus: cpusNow(),
    mem: Math.min(memEff(), memMax()),
    diskGiB: UKP.disk || 0,
    hub: UKP.hub !== false,
    pub: UKP.pub !== false,
    swap: swapOn(),
    aslr: UKP.aslr === true, // ASLR-OFF: off unless Settings > ASLR is ticked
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
fetch('vendor/unkernel/VERSION')
  .then((r) => r.text())
  .then((v) => {
    $('engine-text').textContent = $('about-engine').textContent =
      `Running now: unkernel ${v.trim()}, JIT2 (Alpine Linux aarch64).`;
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
