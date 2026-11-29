/* Minimal resource counter (item M5): a ☰ menu entry "Monitor" whose label shows guest RAM, CPU % and the page JS heap
   (— where the browser has no performance.memory, e.g. WebKit). Only when the page runs the unkernel engine (UK in app.js: default or ?engine=unkernel).
   Idea from the stats overview of unkernel (github.com/pithings/unkernel, MIT); reads the guest's /proc through vm.exec
   (window.__uk.vm, published by unkernel.js), so no hook in app.js. Refreshes every 2 s, only while the menu or Settings ("In use now" bars) is visible. */
(() => {
  if (typeof UK === 'undefined' || !UK) return; // app.js picked InkSoC
  const set = document.getElementById('settings');
  if (!set || !set.parentNode) return;
  const btn = document.createElement('button');
  btn.className = 'ink-btn'; btn.id = 'mon-btn'; btn.type = 'button'; btn.textContent = 'Monitor: …';
  btn.title = 'Guest RAM · CPU · page JS heap';
  set.parentNode.insertBefore(btn, set);
  const mib = (n) => Math.round(n / 1048576);
  let prev = null, busy = false;
  async function sample() {
    const vm = window.__uk && window.__uk.vm;
    const pan = document.getElementById('use');
    const onPanel = pan && pan.offsetParent;
    if (!vm || busy || (!btn.offsetParent && !onPanel)) return; // not booted, running, or nothing shown
    busy = true;
    try {
      const r = await vm.exec('sh', ['-c', 'head -n1 /proc/stat; grep -E "^Mem(Total|Available):" /proc/meminfo'], { user: 'root', timeout: 5000 });
      const L = (r.stdout || '').split('\n');
      const c = L[0].trim().split(/\s+/).slice(1).map(Number);
      let cpu = '—', cpuP = 0;
      if (c.length >= 4) {
        const idle = c[3] + (c[4] || 0), total = c.reduce((a, b) => a + b, 0);
        if (prev && total > prev.total) { cpuP = Math.round(100 * (1 - (idle - prev.idle) / (total - prev.total))); cpu = cpuP + ' %'; }
        prev = { idle, total };
      }
      const m = {};
      for (const l of L) { const x = /^(\w+):\s+(\d+)/.exec(l); if (x) m[x[1]] = +x[2] * 1024; }
      const ram = m.MemTotal ? mib(m.MemTotal - (m.MemAvailable || 0)) + '/' + mib(m.MemTotal) + ' MiB' : '—';
      const pm = performance.memory;
      const bar = (id, frac, text) => { const b = document.getElementById(id); if (b) { b.style.width = Math.max(0, Math.min(100, frac * 100)) + '%'; document.getElementById(id + '-v').textContent = text; } };
      if (onPanel) {
        bar('use-ram', m.MemTotal ? (m.MemTotal - (m.MemAvailable || 0)) / m.MemTotal : 0, ram);
        bar('use-cpu', cpuP / 100, cpu);
        bar('use-heap', pm ? pm.usedJSHeapSize / pm.jsHeapSizeLimit : 0, pm ? mib(pm.usedJSHeapSize) + ' MiB' : '—');
      }
      btn.textContent = 'RAM ' + ram + ' · CPU ' + cpu + ' · heap ' + (pm ? mib(pm.usedJSHeapSize) + ' MiB' : '—');
    } catch (e) { /* guest busy: keep the last text */ } finally { busy = false; }
  }
  setInterval(sample, 2000);
})();
