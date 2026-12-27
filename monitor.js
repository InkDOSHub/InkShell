// What: the resource meters above the terminal and their cards.
// Never: put text that comes from Linux in the page as HTML, or ask Linux for numbers while the page is hidden.
/* Resource monitors (items M5 + UI2), in the style of unkernel.dev's top bar (github.com/pithings/unkernel, MIT; idea only):
   a strip above the terminal with CPU, memory, disk and network, each an icon + a small level bar; a tap opens a floating
   card with a 2-minute graph and details; the last button opens a menu (status, Settings, About, save, restart).
   One vm.exec of the guest's /proc every 2 s while a card is open, else every 10 s, only while the page is visible. */
(() => {
  const $id = (i) => document.getElementById(i);
  // UI3 (owner 29/11): on unkernel the page's own ☰ menu goes away; its entries live in the machine menu of the bar.
  // The header buttons stay in the page (hidden), so their handlers keep working; the Hub bar (deferred) then has no ☰.
  const keep = document.createElement('div');
  keep.hidden = true;
  keep.id = 'ink-hidden';
  document.body.appendChild(keep);
  for (const b of document.querySelectorAll('.ink-bar .ink-btn')) keep.appendChild(b);
  const fmtB = (n) =>
    n >= 1073741824
      ? (n / 1073741824).toFixed(1) + ' GB'
      : n >= 1048576
        ? (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB'
        : Math.round(n / 1024) + ' KB';
  const rate = (n) => fmtB(n) + '/s';
  const up = (s) =>
    s < 60 ? Math.round(s) + ' s' : s < 3600 ? Math.round(s / 60) + ' min' : (s / 3600).toFixed(1) + ' h';

  // ---- the bar ----
  const IC = {
    cpu:
      '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="5" y="5" width="10" ' +
      'height="10" rx="1.5"/><rect x="8" y="8" width="4" height="4"/><path d="M8 2v3M12 2v3M8 15v3M12 15v3M2 8h3M2 12h3M15 8h3M15 12h3"/></svg>',
    mem:
      '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2" y="6" width="16" ' +
      'height="8" rx="1.5"/><path d="M6 9v2M9 9v2M12 9v2M15 9v2M5 14v2M15 14v2"/></svg>',
    disk:
      '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><ellipse cx="10" cy="5" ' +
      'rx="6" ry="2.5"/><path d="M4 5v10c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5V5M4 10c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5"/></svg>',
    net:
      '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="10" cy="10" ' +
      'r="7.5"/><path d="M2.5 10h15M10 2.5c2.2 2.2 3.2 4.7 3.2 7.5S12.2 15.3 10 17.5M10 2.5C7.8 4.7 6.8 7.2 6.8 10s1 5.3 3.2 7.5"/></svg>',
    menu:
      '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="4" width="14" ' +
      'height="5" rx="2.5"/><rect x="3" y="11" width="14" height="5" rx="2.5"/><circle cx="7" cy="6.5" r="1" ' +
      'fill="currentColor"/><circle cx="13" cy="13.5" r="1" fill="currentColor"/></svg>',
  };
  const bar = $id('ukbar');
  const NAMES = { cpu: 'CPU', mem: 'Memory', disk: 'Disk', net: 'Network' };
  if (bar) {
    bar.hidden = false;
    bar.innerHTML =
      '<span class="st"><i class="dot"></i><span id="ukb-st">Starting…</span></span>' +
      ['cpu', 'mem', 'disk', 'net']
        .map(
          (k) =>
            `<button type="button" class="ind" data-k="${k}" title="${NAMES[k]}" ` +
            `aria-label="${NAMES[k]}">${IC[k]}<span class="mb"><i id="ukb-${k}"></i></span></button>`,
        )
        .join('') +
      `<button type="button" class="ind" data-k="menu" title="Machine" aria-label="Machine">${IC.menu}</button>`;
    if (typeof fit === 'function') setTimeout(fit, 0); // the terminal is a bit shorter now
  }
  const pop = document.createElement('div');
  pop.id = 'ukpop';
  pop.hidden = true;
  document.body.appendChild(pop);
  let open = null;
  const close = () => {
    pop.hidden = true;
    open = null;
    for (const b of bar ? bar.querySelectorAll('.ind') : []) b.classList.remove('on');
  };
  if (bar)
    bar.addEventListener('click', (ev) => {
      const b = ev.target.closest('.ind');
      if (!b) return;
      const k = b.dataset.k;
      if (open === k) {
        close();
        return;
      }
      close();
      open = k;
      b.classList.add('on');
      const r = b.getBoundingClientRect();
      pop.style.top = r.bottom + 6 + 'px';
      pop.style.right = Math.max(8, innerWidth - r.right - 8) + 'px';
      pop.hidden = false;
      draw();
    });
  document.addEventListener('pointerdown', (ev) => {
    if (open && !pop.contains(ev.target) && !(bar && bar.contains(ev.target))) close();
  });

  // ---- samples ----
  const SPAN = 120000; // the graph: the last 2 minutes, drawn by time (samples are 2 s apart with a card open, 10 s without)
  const hist = { cpu: [], mem: [], disk: [], net: [] };
  const push = (k, t, v) => {
    const h = hist[k];
    h.push({ t, v });
    while (t - h[0].t > SPAN) h.shift();
  };
  const peak = (h) => Math.max(1, ...h.map((x) => x.v));
  let prev = null,
    busy = false,
    S = null,
    t0 = 0,
    lastSample = -1e9;
  async function sample() {
    const vm = window.__uk && window.__uk.vm;
    if (!vm || busy || document.hidden) return;
    busy = true;
    lastSample = S && S.cpuP !== null ? performance.now() : -1e9; // no CPU level yet (it needs two samples): again in 2 s
    try {
      // MON-COST (W 22/12: ~10 guest processes every 2 s cost a guest loop 2-13%): one head for the six /proc files, BusyBox df and
      // du by path (the df wrapper in /usr/local/bin is a script of its own); 4 processes, the same text
      const r = await vm.exec(
        '/bin/busybox',
        [
          'sh',
          '-c',
          'cd /proc && /bin/busybox head -n 9999 stat loadavg meminfo uptime net/dev diskstats; echo @D; ' +
            '/bin/busybox df -k / /data 2>/dev/null; echo @R; /bin/busybox du -k /data/.inksoc-reserve 2>/dev/null',
        ],
        { user: 'root', timeout: 5000 },
      );
      const sec = {},
        HEAD = { stat: 'S', loadavg: 'L', meminfo: 'M', uptime: 'U', 'net/dev': 'N', diskstats: 'K' };
      let cur = 'S';
      for (const l of (r.stdout || '').split('\n')) {
        const m = /^@([A-Z])$/.exec(l) || /^==> (.+) <==$/.exec(l);
        if (m) {
          cur = HEAD[m[1]] || m[1];
          continue;
        }
        if (l === '' && cur !== 'D' && cur !== 'R') continue;
        (sec[cur] = sec[cur] || []).push(l);
      }
      const now = performance.now();
      const st = sec.S || [];
      const c = (st[0] || '').trim().split(/\s+/).slice(1).map(Number);
      const ncpu = st.filter((l) => /^cpu\d/.test(l)).length || 1;
      const ctxt = +((st.find((l) => /^ctxt /.test(l)) || '').split(' ')[1] || 0);
      const mi = {};
      for (const l of sec.M || []) {
        const x = /^(\w+):\s+(\d+)/.exec(l);
        if (x) mi[x[1]] = +x[2] * 1024;
      }
      const la = ((sec.L || [''])[0] || '').split(' ');
      const upS = parseFloat(((sec.U || [''])[0] || '0').split(' ')[0]) || 0;
      const df = (sec.D || [])
        .slice(1)
        .map((l) => l.trim().split(/\s+/))
        .filter((f) => f.length >= 6);
      let dRoot = df[df.length - 1] || null; // /data when it exists, else /
      // DISK-REAL (owner 20/12): the /data reserve file (inksoc-uk-setup, DATA-OPFS: the space this browser does not let the site
      // store, blocks marked but never written) is not the user's data: leave it out of Used and Size (it read "97% full")
      const resK = parseInt(((sec.R || [''])[0] || '').split(/\s+/)[0], 10) || 0;
      if (dRoot && dRoot[5] === '/data' && resK > 0) {
        dRoot = dRoot.slice();
        dRoot[1] = String(Math.max(0, +dRoot[1] - resK));
        dRoot[2] = String(Math.max(0, +dRoot[2] - resK));
        dRoot.capped = true;
      }
      let rx = 0,
        tx = 0;
      for (const l of (sec.N || []).slice(2)) {
        const m = /^\s*([^:]+):\s*(.*)$/.exec(l);
        if (!m || m[1] === 'lo') continue;
        const f = m[2].trim().split(/\s+/).map(Number);
        rx += f[0] || 0;
        tx += f[8] || 0;
      }
      let rd = 0,
        wr = 0;
      for (const l of sec.K || []) {
        const f = l.trim().split(/\s+/);
        if (f.length > 9 && /^(vd|sd|pmem)[a-z]+$/.test(f[2])) {
          rd += +f[5] * 512;
          wr += +f[9] * 512;
        }
      }
      const s = { idle: c[3] + (c[4] || 0), total: c.reduce((a, b) => a + b, 0), ctxt, rx, tx, rd, wr, t: now };
      let cpuP = null,
        ctxS = 0,
        rxS = 0,
        txS = 0,
        rdS = 0,
        wrS = 0;
      if (prev && s.total > prev.total) {
        const dt = (now - prev.t) / 1000;
        cpuP = Math.max(0, Math.min(100, Math.round(100 * (1 - (s.idle - prev.idle) / (s.total - prev.total)))));
        ctxS = Math.round((ctxt - prev.ctxt) / dt);
        rxS = (rx - prev.rx) / dt;
        txS = (tx - prev.tx) / dt;
        rdS = (rd - prev.rd) / dt;
        wrS = (wr - prev.wr) / dt;
      }
      prev = s;
      const used = mi.MemTotal ? mi.MemTotal - (mi.MemAvailable || 0) : 0;
      S = { cpuP, ncpu, ctxS, la, upS, mi, used, dRoot, rxS, txS, rdS, wrS, rx, tx };
      if (cpuP !== null) {
        push('cpu', now, cpuP);
        push('mem', now, mi.MemTotal ? (100 * used) / mi.MemTotal : 0);
        push('disk', now, rdS + wrS);
        push('net', now, rxS + txS);
      }
      paint();
    } catch (e) {
      /* guest busy: keep the last values */
    } finally {
      busy = false;
    }
  }
  const lvl = (id, f) => {
    const e = $id(id);
    if (e) e.style.height = Math.max(0, Math.min(100, f * 100)) + '%';
  };
  function paint() {
    if (!S) return;
    const memF = S.mi.MemTotal ? S.used / S.mi.MemTotal : 0;
    const dF = S.dRoot ? +S.dRoot[2] / (+S.dRoot[1] || 1) : 0;
    const netMax = peak(hist.net),
      dMax = peak(hist.disk);
    lvl('ukb-cpu', (S.cpuP || 0) / 100);
    lvl('ukb-mem', memF);
    lvl('ukb-disk', dF);
    lvl('ukb-net', (S.rxS + S.txS) / netMax);
    const st = $id('ukb-st');
    if (st) st.textContent = 'Running · up ' + up(S.upS);
    if (open) draw(dMax, netMax);
  }
  function graph(h, max) {
    const W = 300,
      H = 70,
      end = h.length ? h[h.length - 1].t : 0; // right edge = the newest sample
    const pts = h
      .map(({ t, v }) => (W * (1 - (end - t) / SPAN)).toFixed(1) + ',' + (H - (H * Math.min(v, max)) / max).toFixed(1))
      .join(' ');
    return (
      `<svg class="gr" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><line x1="0" y1="0.5" x2="${W}" y2="0.5" class="ln"/>` +
      (h.length > 1 ? `<polyline points="${pts}" class="pl"/>` : '') +
      `</svg>`
    );
  }
  // values come from the guest (df mount point, /proc text): never HTML (SEC1)
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const kv = (rows) =>
    '<div class="kv">' + rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('') + '</div>';
  // item XEOS-MEM1: numbers the app around the page pushed (window.inkHostMemory, docs/HOST-MEMORY.md); none in plain Safari
  function hostRows() {
    const h = window.INKHOST_MEM;
    if (!h || Date.now() - h.t > 10000) return [];
    const r = [];
    if (h.available !== null)
      r.push([h.host + ': room left', fmtB(h.available) + (h.limit ? ' of ' + fmtB(h.limit) : '')]);
    if (h.app !== null || h.web !== null) r.push([h.host + ': in use', fmtB((h.app || 0) + (h.web || 0))]);
    if (h.pressure) r.push([h.host + ': pressure', h.pressure]);
    return r;
  }
  function draw(dMax, netMax) {
    if (!open) return;
    dMax = dMax || peak(hist.disk);
    netMax = netMax || peak(hist.net);
    const head = (k, badge) =>
      `<div class="hd">${IC[k]}<b>${NAMES[k] || 'Machine'}</b>${badge ? `<span class="bd">${badge}</span>` : ''}</div>`;
    if (!S && open !== 'menu') {
      pop.innerHTML = head(open) + '<div class="nota">Waiting for Linux…</div>';
      return;
    }
    if (open === 'cpu') {
      const [l1, l5, l15, tasks] = S.la;
      pop.innerHTML =
        head('cpu', (S.cpuP ?? 0) + '% busy') +
        `<div class="sc">100%</div>` +
        graph(hist.cpu, 100) +
        kv([
          ['Load 1 · 5 · 15 min', [l1, l5, l15].join(' · ')],
          ['CPUs', S.ncpu + (S.ncpu > 1 ? ' CPUs' : ' CPU')],
          ['Tasks', (tasks || '—').replace('/', ' running of ')],
          ['Context switches', S.ctxS + '/s'],
        ]);
    } else if (open === 'mem') {
      const m = S.mi;
      pop.innerHTML =
        head('mem', m.MemTotal ? Math.round((100 * S.used) / m.MemTotal) + '% used' : '') +
        `<div class="sc">100%</div>` +
        graph(hist.mem, 100) +
        kv(
          [
            ['Used', fmtB(S.used)],
            ['Total', fmtB(m.MemTotal || 0)],
            ['Available', fmtB(m.MemAvailable || 0)],
            ['Cache', fmtB(m.Cached || 0)],
            ['Swap used', fmtB((m.SwapTotal || 0) - (m.SwapFree || 0))],
            ['Page heap', performance.memory ? fmtB(performance.memory.usedJSHeapSize) : '—'],
          ].concat(hostRows()),
        );
    } else if (open === 'disk') {
      const d = S.dRoot,
        u = window.__uk || {},
        mem = u.diskMode === 'memory'; // SEC-PERSIST2
      pop.innerHTML =
        head('disk', mem ? 'NOT saved (in memory)' : d ? Math.round((100 * +d[2]) / (+d[1] || 1)) + '% full' : '') +
        `<div class="sc">${rate(dMax)}</div>` +
        graph(hist.disk, dMax) +
        kv(
          [
            ['Used', d ? fmtB(+d[2] * 1024) : '—'],
            [d && d.capped ? 'Size (browser limit)' : 'Size', d ? fmtB(+d[1] * 1024) : '—'],
            ['Free', d ? fmtB(+d[3] * 1024) : '—'],
            ['Read', rate(S.rdS)],
            ['Write', rate(S.wrS)],
            ['Mounted on', d ? d[5] : '—'],
          ].concat(mem ? [['Why', u.diskWhy || '—']] : []),
        );
    } else if (open === 'net') {
      const on = typeof network === 'undefined' || network !== 'off';
      pop.innerHTML =
        head('net', on ? 'wisp relay' : 'off') +
        `<div class="sc">${rate(netMax)}</div>` +
        graph(hist.net, netMax) +
        kv([
          ['Download', rate(S.rxS)],
          ['Upload', rate(S.txS)],
          ['Received', fmtB(S.rx)],
          ['Sent', fmtB(S.tx)],
        ]);
    } else if (open === 'menu') {
      pop.innerHTML =
        `<div class="hd"><i class="dot"></i><b>${S ? 'Running' : 'Starting'}</b>${S ? `<span class="nota">up ${up(S.upS)}</span>` : ''}</div>` +
        '<div class="mn"><button type="button" data-a="store">WASM programs</button>' +
        '<button type="button" data-a="mount">Mount a folder of this device</button>' +
        ($id('msave') && !$id('msave').hidden
          ? '<button type="button" data-a="msave">Save changes of mounted folders…</button>'
          : '') +
        '</div>' +
        '<div class="mn"><button type="button" data-a="settings"' +
        (window.__inkUpd ? ' class="has-upd" title="New version ' + window.__inkUpd + '"' : '') +
        '>Settings…' +
        (window.__inkUpd ? ' (update)' : '') +
        '</button><button type="button" data-a="i">About…</button></div>' +
        (window.__inkExp != null
          ? '<div class="mn"><button type="button" data-a="exp" class="has-exp" title="Safari may erase site data ' +
            'after about 7 days without use; a Home Screen app keeps it">Export your files (' +
            (window.__inkExp < 0 ? 'never exported' : 'last ' + window.__inkExp + ' days ago') +
            ')</button><button type="button" data-a="nudge-later">Remind me later</button></div>'
          : '') +
        '<div class="mn"><button type="button" data-a="restart">Restart Linux</button></div>';
      pop.onclick = (ev) => {
        const a = ev.target.closest('button') && ev.target.closest('button').dataset.a;
        if (!a) return;
        close();
        if (a !== 'restart') {
          const t = $id(a);
          if (t) t.click();
        } else if (a === 'restart' && typeof stop === 'function')
          stop(true).then(() => {
            prev = null;
            S = null;
            lastSample = -1e9;
            for (const k in hist) hist[k].length = 0;
            term.reset();
            start();
          });
      };
    }
  }
  t0 = performance.now();
  void t0;
  // MON-COST: every 2 s while a card is open (its graph), else every 10 s (the bar's levels). lastSample is set by a sample that really
  // ran, so the first levels after a boot, and the levels of a tab that is shown again, do not wait 10 s
  setInterval(() => {
    if (window.diskMark) window.diskMark(); // SEC-PERSIST2 (app/notices.js, a global of that script)
    if (open || performance.now() - lastSample >= 9500) sample();
  }, 2000);
})();
