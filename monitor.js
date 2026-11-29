/* Resource monitor (item M5): the ☰ Monitor page, only on the unkernel engine (?engine=unkernel).
   A vanilla JS port of the idea of the unkernel web app's Overview panel (github.com/pithings/unkernel, MIT: a stats
   page with CPU, memory, disk, network and processes), written for the InkShell page: it reads the SDK (vm.stats(): uptime,
   disk and network counters) and the guest's /proc through vm.exec (CPU, memory, load, network, processes, df).
   No hook in app.js/unkernel.js: unkernel.js already publishes the VM at window.__uk.vm. The x86 engine has no monitor here. */
(() => {
  if (!/[?&]engine=unkernel(&|$)/.test(location.search)) return;
  const $ = (id) => document.getElementById(id);
  const HIST = 60; // samples kept for the CPU graph (1 per second)

  const css = document.createElement('style');
  css.textContent = `
  #mon .row{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin:8px 0 3px;font-size:14px}
  #mon .row b{font-weight:600}
  #mon .row span{color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums;text-align:right}
  #mon .bar{height:8px;border-radius:5px;background:rgba(127,127,127,.22);overflow:hidden}
  #mon .bar i{display:block;height:100%;width:0;background:#0a64d8;border-radius:5px;transition:width .3s}
  #mon .bar i.hi{background:#e5484d}
  #mon svg.spark{display:block;width:100%;height:46px;margin-top:6px;border-radius:6px;background:rgba(127,127,127,.12)}
  #mon svg.spark polyline{fill:none;stroke:#0a64d8;stroke-width:1.5;vector-effect:non-scaling-stroke}
  #mon table{width:100%;border-collapse:collapse;font:12px ui-monospace,Menlo,monospace}
  #mon th,#mon td{text-align:right;padding:3px 6px;border-bottom:1px solid var(--border)}
  #mon th:last-child,#mon td:last-child,#mon th:nth-child(2),#mon td:nth-child(2){text-align:left}
  #mon th{color:var(--muted);font-weight:500}`;
  document.head.appendChild(css);

  // the ☰ menu entry (before Settings) and the page, same look as Settings and Store
  const btn = document.createElement('button');
  btn.className = 'ink-btn'; btn.id = 'mon-btn'; btn.type = 'button'; btn.textContent = 'Monitor';
  const set = $('settings');
  if (set && set.parentNode) set.parentNode.insertBefore(btn, set); else document.body.appendChild(btn);
  const page = document.createElement('div');
  page.id = 'mon'; page.className = 'pg'; page.hidden = true;
  page.innerHTML = `<div class="barra"><b>Monitor</b><button class="fechar" id="mon-x" type="button" title="Back to the terminal" aria-label="Back to the terminal"><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M2 2l8 8M10 2l-8 8"/></svg></button></div>
<div class="rolar"><div class="card">
  <fieldset><legend>CPU</legend>
    <div class="row"><b>Load</b><span data-mon="cpu">…</span></div><div class="bar"><i data-bar="cpu"></i></div>
    <svg class="spark" viewBox="0 0 ${HIST - 1} 100" preserveAspectRatio="none"><polyline id="mon-spark" points=""/></svg>
    <div class="row"><b>Kernel</b><span data-mon="kernel">…</span></div>
  </fieldset>
  <fieldset><legend>Memory</legend>
    <div class="row"><b>Guest</b><span data-mon="mem">…</span></div><div class="bar"><i data-bar="mem"></i></div>
    <div class="row"><b>Swap</b><span data-mon="swap">none</span></div>
    <div class="row"><b>This page (JS heap)</b><span data-mon="heap">not available in this browser</span></div>
  </fieldset>
  <fieldset><legend>Disk</legend>
    <div class="row"><b>/ (system)</b><span data-mon="disk-root">…</span></div><div class="bar"><i data-bar="disk-root"></i></div>
    <div class="row"><b>/data (saved files)</b><span data-mon="disk-data">…</span></div><div class="bar"><i data-bar="disk-data"></i></div>
    <div class="row"><b>I/O since boot</b><span data-mon="io">…</span></div>
  </fieldset>
  <fieldset><legend>Network</legend>
    <div class="row"><b>Received</b><span data-mon="rx">…</span></div>
    <div class="row"><b>Sent</b><span data-mon="tx">…</span></div>
  </fieldset>
  <fieldset><legend>Processes</legend>
    <div class="row"><b>Running</b><span data-mon="procs">…</span></div>
    <table><thead><tr><th>PID</th><th>Name</th><th>RSS</th><th>CPU time</th></tr></thead><tbody id="mon-ps"></tbody></table>
  </fieldset>
  <div class="nota" id="mon-note">Updates every second while this page is open. Guest numbers come from /proc; unkernel (MIT) shows the same kind of overview.</div>
</div></div>`;
  document.body.appendChild(page);

  const sel = (n) => page.querySelector(`[data-mon="${n}"]`);
  const put = (n, t) => { const e = sel(n); if (e) e.textContent = t; };
  const bar = (n, pct) => { const e = page.querySelector(`[data-bar="${n}"]`); if (e) { e.style.width = Math.max(0, Math.min(100, pct)).toFixed(1) + '%'; e.classList.toggle('hi', pct > 90); } };
  const bytes = (n) => {
    if (!isFinite(n)) return '?';
    const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB']; let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return n.toFixed(i && n < 100 ? 1 : 0) + ' ' + u[i];
  };
  const dur = (ms) => { const s = Math.floor(ms / 1000); return (s >= 3600 ? Math.floor(s / 3600) + ' h ' : '') + (s >= 60 ? Math.floor(s / 60) % 60 + ' min ' : '') + (s % 60) + ' s'; };

  // one guest command prints every /proc file we need, separated by marker lines
  const SCRIPT = 'for f in /proc/stat /proc/meminfo /proc/loadavg /proc/net/dev; do echo "@@$f"; cat $f; done; echo @@df; df -k / /data 2>&1; echo @@ps; ps -o pid,rss,time,comm 2>&1';
  function parse(text) {
    const parts = {}; let cur = null;
    for (const l of text.split('\n')) { if (l.startsWith('@@')) { cur = l.slice(2); parts[cur] = []; } else if (cur) parts[cur].push(l); }
    return parts;
  }
  const kv = (lines) => { const o = {}; for (const l of lines) { const m = /^(\w+(?:\(\w+\))?):\s+(\d+)/.exec(l); if (m) o[m[1]] = +m[2]; } return o; };

  let prev = null, hist = [], timer = null, busy = false, last = {};
  async function sample() {
    const vm = window.__uk && window.__uk.vm;
    if (!vm) { put('cpu', 'Linux is starting…'); return; }
    if (busy) return;
    busy = true;
    try {
      const st = (vm.stats && vm.stats()) || {};
      const r = await vm.exec('sh', ['-c', SCRIPT], { user: 'root', timeout: 8000 });
      const p = parse(r.stdout || '');
      // CPU: delta of the first line of /proc/stat (user nice system idle iowait irq softirq steal)
      const c = ((p['/proc/stat'] || [])[0] || '').trim().split(/\s+/).slice(1).map(Number);
      if (c.length >= 4) {
        const idle = c[3] + (c[4] || 0), total = c.reduce((a, b) => a + b, 0);
        if (prev && total > prev.total) {
          const pct = 100 * (1 - (idle - prev.idle) / (total - prev.total));
          hist.push(pct); if (hist.length > HIST) hist.shift();
          last.cpu = pct;
        }
        prev = { idle, total };
      }
      const la = ((p['/proc/loadavg'] || [])[0] || '').split(' ');
      put('cpu', (last.cpu != null ? last.cpu.toFixed(0) + ' %' : '…') + (la[0] ? ' · load ' + la.slice(0, 3).join(' ') : '') + (st.cpus ? ' · ' + st.cpus + ' CPU' : ''));
      bar('cpu', last.cpu || 0);
      if (hist.length > 1) $('mon-spark').setAttribute('points', hist.map((v, i) => (HIST - hist.length + i) + ',' + (100 - Math.max(0, Math.min(100, v)))).join(' '));
      put('kernel', st.uptimeMs ? 'up ' + dur(st.uptimeMs) + (st.compileMs ? ' · compiled in ' + Math.round(st.compileMs) + ' ms' : '') : 'running');
      // memory
      const m = kv(p['/proc/meminfo'] || []);
      if (m.MemTotal) {
        const used = (m.MemTotal - (m.MemAvailable != null ? m.MemAvailable : m.MemFree)) * 1024, tot = m.MemTotal * 1024;
        put('mem', bytes(used) + ' of ' + bytes(tot) + ' · ' + (100 * used / tot).toFixed(0) + ' %');
        bar('mem', 100 * used / tot);
        put('swap', m.SwapTotal ? bytes((m.SwapTotal - m.SwapFree) * 1024) + ' of ' + bytes(m.SwapTotal * 1024) : 'none');
        last.mem = used;
      }
      const pm = performance && performance.memory;
      if (pm) put('heap', bytes(pm.usedJSHeapSize) + ' of ' + bytes(pm.jsHeapSizeLimit) + ' limit');
      // disk: busybox df -k: Filesystem 1K-blocks Used Available Use% Mounted
      for (const l of p.df || []) {
        const f = l.trim().split(/\s+/);
        if (f.length < 6 || !/^\d+$/.test(f[1])) continue;
        const key = f[5] === '/' ? 'disk-root' : f[5] === '/data' ? 'disk-data' : null;
        if (!key) continue;
        put(key, bytes(f[2] * 1024) + ' of ' + bytes(f[1] * 1024) + ' · ' + f[4]);
        bar(key, parseFloat(f[4]) || 0);
      }
      if (!(p.df || []).some((l) => /\/data$/.test(l.trim()))) put('disk-data', 'no saved disk (?data=0)');
      const b = st.block || {};
      put('io', 'read ' + bytes(b.bytesRead || 0) + ' · written ' + bytes(b.bytesWritten || 0));
      // network: /proc/net/dev, every interface but lo; the SDK counters are the fallback
      let rx = 0, tx = 0, seen = false;
      for (const l of p['/proc/net/dev'] || []) {
        const mm = /^\s*([^:\s]+):\s*(.*)$/.exec(l);
        if (!mm || mm[1] === 'lo') continue;
        const f = mm[2].trim().split(/\s+/).map(Number);
        rx += f[0] || 0; tx += f[8] || 0; seen = true;
      }
      if (!seen && st.net) { rx = st.net.toGuestBytes || 0; tx = st.net.fromGuestBytes || 0; seen = true; }
      put('rx', seen ? bytes(rx) : 'no network'); put('tx', seen ? bytes(tx) : 'no network');
      // processes: busybox ps, biggest RSS first
      const rows = [];
      for (const l of p.ps || []) { const f = l.trim().split(/\s+/); if (/^\d+$/.test(f[0])) rows.push({ pid: f[0], rss: parseInt(f[1], 10) || 0, time: f[2], name: f.slice(3).join(' ') }); }
      rows.sort((a, z) => z.rss - a.rss);
      put('procs', String(rows.length));
      const tb = $('mon-ps'); tb.textContent = '';
      for (const o of rows.slice(0, 10)) {
        const tr = document.createElement('tr');
        for (const t of [o.pid, o.name, bytes(o.rss * 1024), o.time]) { const td = document.createElement('td'); td.textContent = t; tr.appendChild(td); }
        tb.appendChild(tr);
      }
      last.procs = rows.length; last.at = Date.now();
      window.__mon = last;
    } catch (e) {
      $('mon-note').textContent = 'Could not read the guest: ' + ((e && e.message) || e);
    } finally { busy = false; }
  }

  const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
  btn.onclick = () => {
    const info = $('info'); if (info) info.classList.remove('show');
    page.hidden = false; prev = null; hist = [];
    sample(); stop(); timer = setInterval(sample, 1000);
  };
  $('mon-x').onclick = () => { page.hidden = true; stop(); window.dispatchEvent(new Event('resize')); try { if (typeof term !== 'undefined') term.focus(); } catch (e) {} };
})();
