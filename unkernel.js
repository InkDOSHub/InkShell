/* The unkernel engine (item M2, behind ?engine=unkernel): a real Linux kernel compiled to WebAssembly
   (npm unkernel, vendored in vendor/unkernel/) boots Alpine (aarch64) on this page's thread.
   app.js talks to it like to worker.js: boot() returns { post(msg), stop() } and answers through emit({ type, ... }).
   Messages used: start, key, resize, save; the rest (store, mounts, WASI bridge) is the default engine's (items M3-M6).
   Page parameters: ?mem=MiB (default 384), ?net=0, ?wisp=wss://..., ?data=0 (no persistent disk). */
import { createKernel, checkSupport, ConsoleRouter } from './vendor/unkernel/web.mjs?v=1';

const HUB_WISP = 'wss://hub.inkdos.workers.dev/net/wisp/'; // the InkDOS Hub relay (same as worker.js)
const PUBLIC_WISP = 'wss://wisp.mercurywork.shop/v86/';
const DISTRO = new URL('vendor/unkernel/alpine.erofs', location.href).href;

// one tab owns the persistent disk; another tab gets a copy in memory
function dataLock() {
  if (!navigator.locks) return Promise.resolve({ mode: 'persistent', release() {} });
  return new Promise((res) => {
    navigator.locks.request('inkshell-unkernel-data', { ifAvailable: true }, (lock) => {
      if (!lock) { res({ mode: 'snapshot', release() {} }); return; }
      return new Promise((rel) => res({ mode: 'persistent', release: rel }));
    }).catch(() => res({ mode: 'snapshot', release() {} }));
  });
}

function noSupport(why) {
  const u = new URL(location.href);
  u.searchParams.delete('engine');
  const d = document.createElement('div');
  d.id = 'uk-nosupport';
  d.style.cssText = 'position:fixed;left:12px;right:12px;bottom:72px;z-index:50;padding:12px 14px;border-radius:10px;background:#2a1d00;color:#ffd27a;font:14px/1.4 system-ui,sans-serif';
  d.textContent = 'This browser cannot run the unkernel engine (' + why + '). It needs WebAssembly JSPI: Chrome or Edge 137+, Firefox 153+, Safari 27 or iPadOS 27. ';
  const a = document.createElement('a');
  a.href = u.href; a.textContent = 'Open the default engine'; a.style.color = '#fff';
  d.appendChild(a);
  document.body.appendChild(d);
  return u.href;
}

export function boot({ emit }) {
  const q = new URLSearchParams(location.search);
  const out = (text) => emit({ type: 'out', text });
  const dim = (s) => out('\x1b[2m' + s + '\x1b[0m\r\n');
  let vm = null, lock = null, dead = false, started = false, size = null;
  const t0 = performance.now();
  const info = (window.__uk = { t0, stages: [] });

  async function begin(m) {
    started = true;
    size = { cols: m.cols || 80, rows: m.rows || 24 };
    const sup = await checkSupport().catch((e) => ({ ok: false, problems: [String(e && e.message || e)] }));
    if (!sup.ok) {
      const why = sup.problems.join('; ');
      const href = noSupport(why);
      out('\x1b[33mThis browser cannot run the unkernel engine: ' + why + '\x1b[0m\r\nThe default engine: ' + href + '\r\n');
      emit({ type: 'done', error: 'no JSPI in this browser' });
      return;
    }
    const mem = Math.max(128, Math.min(4096, parseInt(q.get('mem'), 10) || 384));
    let net;
    if (m.network !== 'off' && q.get('net') !== '0') net = { kind: 'net', backend: { kind: 'wisp', servers: q.get('wisp') ? [q.get('wisp')] : [HUB_WISP, PUBLIC_WISP] } };
    const disks = [];
    if (q.get('data') !== '0') {
      lock = await dataLock();
      disks.push({ kind: 'data', template: 'bundled', mode: lock.mode });
      if (lock.mode !== 'persistent') dim('[another tab has the saved disk: this tab\'s /data is a copy in memory]');
    }
    let last = '';
    // kernel log lines go to the browser console (important ones also to the terminal, dim); programs' output to xterm
    const router = new ConsoleRouter({
      onKernelLine: (line, { important }) => { console.log('[kernel] ' + line); if (important) dim(line); },
      onUserOutput: (text) => out(text),
      onUserspace: (why) => { info.userspace = [why, Math.round(performance.now() - t0)]; },
    });
    try {
      vm = await createKernel({
        distro: DISTRO, memoryMiB: mem, net, disks, worker: false,
        consoleSize: size,
        onOutput: (b) => router.write(b),
        onProgress: (p) => { if (p.stage !== last) { last = p.stage; info.stages.push([p.stage, Math.round(performance.now() - t0)]); } },
        log: (s) => console.log(s),
      });
    } catch (e) {
      const why = (e && e.message) || String(e);
      if (e && e.stage === 'support') noSupport(why);
      emit({ type: 'done', error: 'unkernel: ' + why });
      if (lock) lock.release();
      return;
    }
    info.vm = vm; info.bootMs = performance.now() - t0;
    // item M7: the Hub terminal commands need python3, ffmpeg, ImageMagick, qpdf, 7-Zip: `inkdos-setup` installs them on demand
    fetch(new URL('inkdos-setup.sh?v=1', location.href)).then((r) => r.ok ? r.text() : Promise.reject(new Error(r.status)))
      .then((t) => vm && vm.exec('sh', ['-c', 'cat > /usr/local/bin/inkdos-setup && chmod +x /usr/local/bin/inkdos-setup'], { user: 'root', input: t }))
      .then(() => dim('Hub terminal commands (apps/comandos): run  inkdos-setup  once to install their tools (python3, ffmpeg, ImageMagick, qpdf, 7-Zip).'))
      .catch((e) => console.log('inkdos-setup not installed: ' + (e && e.message || e)));
    if (dead) { vm.stop(); return; }
    vm.exited.then((r) => { if (lock) lock.release(); if (!dead) emit({ type: 'done', error: r && r.kind !== 'halt' && r.kind !== 'stopped' ? r.reason || r.kind : '' }); });
    document.addEventListener('visibilitychange', () => { if (document.hidden && vm) Promise.resolve(vm.sync()).catch(() => {}); });
  }

  return {
    post(m) {
      if (m.type === 'start') { if (!started) begin(m); }
      else if (m.type === 'key') { if (vm) Promise.resolve(vm.write(m.data)).catch(() => {}); }
      else if (m.type === 'resize') { if (vm && m.cols && m.rows) vm.resize(m.cols, m.rows); }
      else if (m.type === 'save') { if (vm) Promise.resolve(vm.sync()).then(() => emit({ type: 'saved' }), () => emit({ type: 'saved' })); else emit({ type: 'saved' }); }
    },
    stop() { dead = true; if (vm) { vm.stop(); vm = null; } if (lock) lock.release(); },
  };
}
