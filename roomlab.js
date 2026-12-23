// What: the room lab: compares free memory on an empty page and with Linux running.
// Never: run without the person asking: it closes the tab on purpose.
/* ROOM-LAB (owner 16/12: find out why roomtest gives 1664-1792 MB some times and 768 MB others). Hands-free A/B of the room
   (memory this tab may still take, probe-worker.js: 128 MB steps of random data until the browser refuses or closes the tab)
   on a BLANK page (roomlab.html: no Linux, nothing else) and on the InkShell page with Linux started and idle 10 s, right
   after a closed tab and after 2 minutes of rest. Blank low too = the device's limit moved; blank high and InkShell low = the
   InkShell page holds the difference. Plan and results in localStorage (same site); each step goes to the next page by itself.
   Started by `roomtest --lab`; shared by roomlab.html and app.js. MIT, part of InkShell. */
'use strict';
(function () {
  const KEY = 'inkshell-roomlab',
    SHELL = './?roomlab=1',
    BLANK = 'roomlab.html?v=6'; // ?v: the service worker serves an unversioned page from its cache (iPad 16/12 lab3 ran an old roomlab.html)
  const PLANS = {
    lab: ['blank', 'shell', 'blank', 'blank', 'shell', 'shell', 'wait120', 'blank', 'wait120', 'shell'],
    // ROOM-LAB2: one growing Memory (grow) vs separate blocks (chunks), same blank page, alternating; then InkShell with blocks
    lab2: [
      'blank',
      'blank-chunks',
      'blank',
      'blank-chunks',
      'blank',
      'blank-chunks',
      'blank',
      'blank-chunks',
      'shell-chunks',
      'shell-chunks',
      'shell',
      'shell',
    ],
    // ROOM-LAB3: python3 (WebAssembly) takes 128 MB at a time until the tab closes or it gets MemoryError, vs the blocks room
    lab3: ['blank-chunks', 'shell-python', 'shell-python', 'shell-python', 'blank-chunks', 'shell-chunks'],
  };
  const isShell = (s) => /^shell/.test(s || '');
  const get = () => {
    try {
      return JSON.parse(localStorage.getItem(KEY) || 'null');
    } catch (e) {
      return null;
    }
  };
  const set = (v) => {
    try {
      localStorage.setItem(KEY, JSON.stringify(v));
    } catch (e) {}
  };
  const now = () => get() || {};
  function record(mb, why, endAt) {
    const p = get();
    if (!p || p.i >= p.steps.length) return;
    p.res.push({
      n: p.i + 1,
      kind: p.steps[p.i],
      mb,
      why,
      at: endAt || Date.now(),
      restS: p.lastEnd ? Math.round((p.startAt - p.lastEnd) / 1000) : null,
      after: p.lastWhy || 'start',
    });
    if (why !== 'waited') {
      p.lastEnd = endAt || Date.now();
      p.lastWhy = why === 'tab closed' ? 'tab closed' : 'page left';
    }
    p.i++;
    p.running = false;
    set(p);
  }
  // a probe was running when the tab died: the last saved step is the room
  function closed() {
    const p = get();
    if (p && p.running) record(p.mb || 0, 'tab closed', p.lastAt || Date.now());
  }
  const step = () => {
    const p = get();
    return p && p.i < p.steps.length ? p.steps[p.i] : null;
  };
  function go() {
    const s = step();
    location.href = isShell(s) ? SHELL : BLANK;
  }
  function probe(say, done) {
    const mode = /chunks$/.test(step() || '') ? 'chunks' : 'grow';
    const p = get();
    p.running = true;
    p.mb = 0;
    p.startAt = Date.now();
    p.lastAt = Date.now();
    set(p);
    const c = new Worker('probe-worker.js?v=4');
    c.onmessage = (ev) => {
      const d = ev.data;
      if (d.type !== 'calib') return;
      const mb = Math.max(0, (d.mb || 1) - 1);
      if (d.done) {
        c.terminate();
        record(mb, d.capped ? 'test cap 4 GB' : 'browser refused');
        done();
      } else {
        const q = get();
        q.mb = mb;
        q.lastAt = Date.now();
        set(q);
        say(mb);
      }
    };
    c.onerror = () => {
      c.terminate();
      record(now().mb || 0, 'probe failed');
      done();
    };
    c.postMessage({ type: 'calibrate', maxMb: 4096, mode });
  }
  // ROOM-LAB3: the program's own progress (OSC prog:MB from the terminal); progend = MemoryError or its cap, the tab still open
  function progStart() {
    const p = get();
    p.running = true;
    p.mb = 0;
    p.startAt = Date.now();
    p.lastAt = Date.now();
    set(p);
  }
  function prog(v) {
    const mb = +v.split(':')[1];
    if (/^progend/.test(v)) {
      record(mb, 'program got MemoryError');
      setTimeout(go, 1500);
    } else {
      const q = get();
      if (q && q.running) {
        q.mb = mb;
        q.lastAt = Date.now();
        set(q);
      }
    }
  }
  function begin(name) {
    set({ steps: (PLANS[name] || PLANS.lab).slice(), i: 0, res: [], at: Date.now(), plan: name || 'lab' });
    go();
  }
  function report() {
    const p = get();
    if (!p) return 'no lab results (roomtest --lab)';
    const L = [
      'InkShell room lab (room = memory the tab could still take; bigger = more room)',
      new Date(p.at).toLocaleString() + ' · ' + navigator.userAgent.replace(/^Mozilla\/5\.0 /, ''),
      '',
    ];
    for (const r of p.res)
      L.push(
        String(r.n).padStart(2) +
          ' ' +
          r.kind.replace('shell', 'InkShell').padEnd(16) +
          (r.kind === 'wait120'
            ? '   rested 120 s'
            : String(r.mb).padStart(5) +
              ' MB  ' +
              r.why +
              '; after ' +
              r.after +
              (r.restS != null ? ' ' + r.restS + ' s before' : '')),
      );
    if (p.i < p.steps.length)
      L.push('... running: step ' + (p.i + 1) + '/' + p.steps.length + ' (' + p.steps[p.i] + ')');
    const v = (k) => p.res.filter((r) => r.kind === k).map((r) => r.mb);
    L.push(
      '',
      '=== SUMMARY ===',
      (p.i >= p.steps.length ? 'DONE ' : 'PARTIAL ') +
        (p.plan || 'lab') +
        ': ' +
        ['blank', 'blank-chunks', 'shell', 'shell-chunks', 'shell-python']
          .filter((k) => v(k).length)
          .map((k) => k.replace('shell', 'InkShell') + ' ' + v(k).join('/'))
          .join(' · ') +
        ' MB',
    );
    return L.join('\n');
  }
  self.RoomLab = { get, set, closed, step, go, probe, record, begin, report, isShell, prog, progStart };
})();
