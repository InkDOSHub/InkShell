// What: shows the windows of Linux programs over the terminal (?wl=1).
// Never: be loaded when the person did not ask for windows.
// item DISP-WL (owner 20/12, EXE-WEB proof 2): Wayland apps of the guest as windows over the terminal, with ?wl=1.
// The guest's relay (wland's wlandr, vendor/wland/wlandr-linux-arm64.gz, written to /usr/lib/kw/wlandr at boot by
// unkernel.js: the engine's Alpine image has the kw layer's `wland` script and kw-wayland.sh but not the relay) dials
// the page over vsock port 1023 when the first app connects; this module loads wland's compositor (vendor/wland,
// MPL-2.0 AND MIT, fetched only then) and shows its windows in a layer over the terminal. The apps' buffers stay in
// guest memory and are read through vm.shm (createKernel({ shm: true })); Vulkan apps (?vk=1) present by naming their
// swapchain image, which the engine's Vulkan renderer turns into an ImageBitmap (vm.vk.externalImage: no readback).
// Modelled on the unkernel web app's wayland.ts and wayland/buffers.ts (pithings/unkernel, MIT); InkShell code: MIT.
export const WAYLAND_PORT = 1023;
// = vendor/wland/VERSION: client.mjs and wland.wasm carry it (a new version is fetched anew; their own imports of
// each other do not)
const WL_V = '0.1.0-261208-e72f4c9';

// the compositor's access to the guest's buffers (wayland/buffers.ts handleSource): in place where this thread sees
// the kernel's memory, else one read per damaged span
function handleSource(vm) {
  const shm = vm.shm;
  const open = async (h) => {
    if (h.kind !== 'kwshm') throw new Error('a ' + h.kind + ' buffer handle: the relay must run with --buffers kwshm');
    const f = await shm.openId(h.id);
    if (f.size !== h.size) {
      void f.close();
      throw new Error('kwshm export ' + h.id + ': ' + f.size + ' bytes, the relay says ' + h.size);
    }
    return f;
  };
  const close = (f) => {
    void f.close();
  };
  const again = (e) => e && e.code === 'EAGAIN';
  const view = (f, offset, length) => {
    if (!f.inPlace) return null;
    try {
      return f.views(offset, length);
    } catch (e) {
      if (again(e)) return null;
      throw e;
    }
  };
  const readv = (f, reads) => {
    if (f.inPlace) {
      try {
        for (const r of reads) f.readSync(r.offset, r.dst.length, r.dst);
        return;
      } catch (e) {
        if (!again(e)) throw e;
      }
    }
    return Promise.all(
      reads.map(async (r) => {
        r.dst.set(await f.read(r.offset, r.dst.length));
      }),
    ).then(() => {});
  };
  const read = (f, offset, dst) => readv(f, [{ offset, dst }]);
  return { open, close, view, readv, read };
}

// back to the terminal: Safari keeps the focus on wland's hidden key sink when its layer is hidden, so the keys (and a
// hardware keyboard's ^C) went on to the window, not the shell (owner's iPad, 20/12: the terminal's cursor stayed hollow)
const toTerminal = () => {
  try {
    const a = document.activeElement;
    if (a && a !== document.body && a.blur) a.blur();
  } catch (e) {}
  try {
    if (typeof term !== 'undefined' && term.focus) term.focus();
  } catch (e) {} // app.js's xterm (a global of the page)
};

// the layer over the terminal: shown while a window is open, hidden with its button (the windows keep running);
// Close asks the windows to close (xdg close: vkcube and most apps quit on it)
function makeLayer(onClose) {
  const st = document.createElement('style');
  st.textContent =
    '#wl-layer{position:fixed;inset:0;z-index:50;background:#000;display:none}#wl-layer.on{display:block}' +
    '#wl-desk{position:absolute;inset:0;overflow:hidden}' +
    '.wl-btn{position:fixed;z-index:51;top:calc(8px + env(safe-area-inset-top));right:8px;font:13px -apple-system,system-ui,sans-serif;' +
    'background:rgba(30,32,38,.85);color:#e7e9ee;border:1px solid #444;border-radius:14px;padding:5px 11px;display:none}.wl-btn.on{display:block}' +
    '.wl-btn.wl-x{right:auto;left:8px}' +
    '#wl-meter{position:fixed;z-index:51;left:8px;top:calc(44px + env(safe-area-inset-top));font:11px ui-monospace,Menlo,monospace;' +
    'color:#cfd3da;background:rgba(0,0,0,.6);padding:3px ' +
    '6px;border-radius:6px;white-space:pre;pointer-events:none;display:none}#wl-layer.on~#wl-meter.has{display:block}';
  document.head.append(st);
  const layer = document.createElement('div');
  layer.id = 'wl-layer';
  const desk = document.createElement('div');
  desk.id = 'wl-desk';
  layer.append(desk);
  const hide = document.createElement('button');
  hide.className = 'wl-btn';
  hide.textContent = 'Terminal';
  const show = document.createElement('button');
  show.className = 'wl-btn';
  show.textContent = 'Windows';
  const close = document.createElement('button');
  close.className = 'wl-btn wl-x';
  close.textContent = '✕ Close';
  const meter = document.createElement('div');
  meter.id = 'wl-meter';
  document.body.append(layer, hide, show, close, meter);
  let count = 0,
    hidden = false;
  const draw = () => {
    const vis = count > 0 && !hidden;
    layer.classList.toggle('on', vis);
    hide.classList.toggle('on', vis);
    close.classList.toggle('on', vis);
    show.classList.toggle('on', count > 0 && hidden);
    show.textContent = 'Windows (' + count + ')';
  };
  hide.onclick = () => {
    hidden = true;
    draw();
    toTerminal();
  };
  close.onclick = () => {
    onClose();
  };
  show.onclick = () => {
    hidden = false;
    draw();
  };
  return {
    desk,
    setCount(n) {
      const was = count > 0 && !hidden;
      if (n > count) hidden = false;
      count = n;
      draw();
      if (was && n === 0) toTerminal();
    },
    meter(text) {
      meter.textContent = text;
      meter.classList.toggle('has', !!text);
    },
    dispose() {
      layer.remove();
      hide.remove();
      show.remove();
      close.remove();
      meter.remove();
      st.remove();
    },
  };
}

// listen for the relay; returns stop(), or null without vsock or shm
export function attachWayland(vm, { log = () => {}, base = location.href, ext = true } = {}) {
  if (!vm.vsock || !vm.shm) return null;
  let stopped = false,
    wl = null,
    loading = false,
    pending = null,
    idle = null,
    layer = null,
    meterTimer = null;
  const stats = { windows: 0, commits: 0, ext: 0, extImages: 0, state: 'listening' };
  const take = () => {
    const c = pending;
    pending = null;
    if (c) return Promise.resolve(c);
    if (stopped) return Promise.resolve(null);
    return new Promise((r) => {
      idle = r;
    });
  };
  const link = {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        const c = await take();
        return c ? { value: c, done: false } : { value: undefined, done: true };
      },
    }),
    close: () => {
      const r = idle;
      idle = null;
      if (r) r(null);
    },
  }; // wland disposed: end its wait, keep the port (a failed start is retried)
  // ext false (?wlext=0): no external buffers offered, so the kw ICD reads each frame back into a wl_shm buffer (slower, no GPU image hand-off)
  const vk = ext ? vm.vk : null;
  const load = async (first) => {
    loading = true;
    pending = first;
    stats.state = 'loading';
    log(
      '[wayland] the relay connected (vsock port ' +
        WAYLAND_PORT +
        '); loading wland' +
        (vk ? ' (Vulkan windows by external buffers)' : ''),
    );
    if (self.__inkWlFailOnce) {
      self.__inkWlFailOnce = false;
      throw new Error('test: a failed start');
    } // tests/disp-wl.mjs: the retry path
    const W = await import(new URL('vendor/wland/client.mjs?v=' + WL_V, base).href);
    if (stopped) return;
    layer = makeLayer(() => {
      if (wl)
        for (const x of wl.windows()) {
          try {
            x.close();
          } catch (e) {}
        }
    });
    // VK-METER (owner's iPhone 21/12: GZDoom at 6 fps with the guest CPU 88% idle): the engine's Vulkan renderer counters per
    // second under the windows, to see where a frame's time goes (calls to the page, bytes, the page's own work)
    if (vm.vk) {
      let prev = null,
        pt = 0;
      meterTimer = setInterval(() => {
        let r = null;
        try {
          r = vm.vk.stats && vm.vk.stats.renderer;
        } catch (e) {}
        if (!r || !layer) return;
        const now = performance.now();
        if (prev) {
          const s = (now - pt) / 1000,
            d = (k) => (r[k] || 0) - (prev[k] || 0),
            f = Math.max(1, d('presents') + d('externalPresents'));
          const fps = (d('presents') + d('externalPresents')) / s;
          stats.meter = {
            fps: +fps.toFixed(1),
            msgsPerFrame: Math.round(d('messages') / f),
            submitsPerFrame: +(d('submits') / f).toFixed(1),
            drawsPerFrame: Math.round(d('draws') / f),
            kbPerFrame: Math.round(d('bytesWritten') / f / 1024),
            kbReadPerFrame: Math.round(d('bytesRead') / f / 1024),
            encodeMsPerS: Math.round(d('encodeMs') / s),
            parseMsPerS: Math.round(d('parseMs') / s),
            translations: d('translations'),
            pipelines: d('pipelines'),
          };
          const m = stats.meter;
          layer.meter(
            fps || m.msgsPerFrame
              ? 'vk ' +
                  m.fps +
                  ' fps · ' +
                  m.msgsPerFrame +
                  ' msgs/frame · ' +
                  m.submitsPerFrame +
                  ' submits · ' +
                  m.drawsPerFrame +
                  ' draws\n' +
                  m.kbPerFrame +
                  ' KB in, ' +
                  m.kbReadPerFrame +
                  ' KB out /frame · page work ' +
                  (m.encodeMsPerS + m.parseMsPerS) +
                  ' ms/s' +
                  (m.translations ? ' · +' + m.translations + ' shaders' : '')
              : '',
          );
        }
        prev = { ...r };
        pt = now;
      }, 1000);
    }
    const started = new WeakSet();
    wl = await W.createWland({
      container: layer.desk,
      wasm: new URL('vendor/wland/wland.wasm?v=' + WL_V, base).href,
      link: W.createStreamLink(link),
      buffers: handleSource(vm),
      ...(vk
        ? {
            gpu: {
              resolveExternal: (ref) => {
                stats.ext++;
                const img = vk.externalImage(ref);
                if (img) {
                  stats.extImages++;
                  started.add(img);
                }
                return img;
              },
              release: (img) => {
                try {
                  img.close();
                } catch (e) {}
              },
            },
          }
        : {}),
      onWindowsChange: () => {
        const n = wl ? wl.windows().length : 0;
        stats.windows = n;
        layer.setCount(n);
      },
      onEvent: (ev) => {
        if (ev.type === 'commit') stats.commits++;
        else if (ev.type === 'open') {
          stats.state = 'open';
          log('[wayland] compositor started');
        } else if (ev.type === 'close') {
          stats.state = 'closed';
          log("[wayland] the relay's link closed; its apps are gone (it dials again for the next app)");
        } else if (ev.type === 'error') log('[wayland] ' + ev.detail);
      },
    });
    if (stopped) {
      wl.dispose();
      wl = null;
    }
    loading = false;
  };
  const listener = vm.vsock.listen(WAYLAND_PORT);
  // WL-OFFLINE (owner 20/12, iPhone in airplane mode: `wland vkcube` found no page): fetch the compositor's files once
  // while the network is there, so the service worker has them (versioned: kept, never fetched again) and a first window
  // opened later without the network still loads; ~0.6 MB, only with ?wl=1
  setTimeout(() => {
    if (stopped || wl || loading) return;
    import(new URL('vendor/wland/client.mjs?v=' + WL_V, base).href).catch((e) =>
      log(
        '[wayland] could not fetch wland now (' +
          ((e && e.message) || e) +
          '): open the page once with the network before using windows offline',
      ),
    );
    fetch(new URL('vendor/wland/wland.wasm?v=' + WL_V, base).href)
      .then((r) => r.arrayBuffer())
      .catch(() => {});
  }, 8000);
  (async () => {
    for (;;) {
      const c = await listener.accept();
      if (!c || stopped) return;
      if (idle) {
        const r = idle;
        idle = null;
        r(c);
      }
      // a failed load (owner's iPhone 20/12: the relay saw the page attach, then detach) used to close the port for good,
      // so every later app was refused; now the next app tries again, and the reason is in the terminal
      else if (!wl && !loading)
        load(c).catch((e) => {
          if (meterTimer) {
            clearInterval(meterTimer);
            meterTimer = null;
          }
          loading = false;
          pending = null;
          stats.state = 'failed: ' + ((e && e.message) || e);
          stats.fails = (stats.fails || 0) + 1;
          try {
            if (wl) wl.dispose();
          } catch (x) {}
          wl = null;
          if (layer) {
            layer.dispose();
            layer = null;
          }
          try {
            c.reset();
          } catch (x) {}
          log(
            '[wayland] wland did not start: ' +
              String((e && (e.stack || e.message)) || e).slice(0, 400) +
              ' (the next app tries again)',
          );
        });
      else {
        try {
          c.reset();
        } catch (x) {}
        log('[wayland] a second relay connection: refused (one at a time)');
      }
    }
  })();
  const stop = () => {
    if (stopped) return;
    stopped = true;
    listener.close();
    const r = idle;
    idle = null;
    if (r) r(null);
    if (wl) {
      wl.dispose();
      wl = null;
    }
    if (meterTimer) {
      clearInterval(meterTimer);
      meterTimer = null;
    }
    if (layer) {
      layer.dispose();
      layer = null;
    }
  };
  return { stop, stats, windows: () => (wl ? wl.windows().map((w) => ({ title: w.title, appId: w.appId })) : []) };
}
