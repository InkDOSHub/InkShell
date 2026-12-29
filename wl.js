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

// TOUCH-PAD (owner's iPhone 22/12: a drag to turn also fired, a tap on W was one step): on-screen controls for any window
// app, on touch devices, behind the "Controls" button. They speak to wland's engine as a keyboard and a mouse would:
// keys and buttons are held while touched, and a drag moves the pointer WITHOUT a button. A game that locks the pointer
// gets the lock from here (iPhone Safari has no pointer lock of its own) and reads the relative motion, so no window edge
// stops it; an app without a lock gets a cursor kept inside its window. With the controls hidden, touch goes to wland as before.
const PAD_KEY = 'ink-wl-pad',
  LOOK = 1.5; // LOOK: pointer pixels per finger pixel
const KEYS = { W: 17, A: 30, S: 31, D: 32 },
  BTN_LEFT = 272; // evdev codes
const PAD_BUTTONS = [
  // label, evdev code, place (px from the right and the bottom)
  ['Fire', BTN_LEFT, 20, 96, 76],
  ['Use E', 18, 108, 112, 54],
  ['Jump ␣', 57, 92, 36, 54],
  ['Enter', 28, 16, 188, 48],
  ['Esc', 1, 76, 188, 48],
  // LIMITS "a game's menu cannot be steered" (27/12): arrow keys for menus, above Enter and Esc (KEY_UP 103, KEY_DOWN 108)
  ['▲', 103, 16, 244, 48],
  ['▼', 108, 76, 244, 48],
];
export const isTouch = () => navigator.maxTouchPoints > 0 || matchMedia('(pointer: coarse)').matches;
// One long function on purpose: only small helpers around the state of the touches they share.
export function makePad(parent, { onChange = () => {} } = {}) {
  const el = document.createElement('div');
  el.id = 'wl-pad';
  const look = document.createElement('div');
  look.className = 'wl-look';
  const stick = document.createElement('div');
  stick.className = 'wl-stick';
  for (const k of 'WASD') {
    const b = document.createElement('b');
    b.textContent = k;
    b.dataset.k = k;
    stick.append(b);
  }
  el.append(look, stick);
  parent.append(el);
  let wl = null,
    on = false,
    shown = false,
    want = null,
    granted = null,
    inside = null,
    cx = 0,
    cy = 0;
  try {
    on = localStorage.getItem(PAD_KEY) === '1';
  } catch (e) {}
  const now = () => performance.now();
  const held = new Map(); // evdev code -> { conn, by: the touches holding it }
  const touches = new Map(); // pointerId -> { move, end }
  // the window the controls act on: the focused one, else the last one on the list
  const target = () => {
    if (!wl) return null;
    const list = wl.view.windows().filter((w) => !w.minimized);
    return list.find((w) => wl.input.focused(w.conn, w.surface)) || list[list.length - 1] || null;
  };
  const unlock = () => {
    if (granted) {
      wl.engine.pointerLockLost(granted.conn);
      granted = null;
    }
  };
  const leave = () => {
    unlock();
    if (inside) {
      wl.engine.pointerLeave(inside.conn);
      inside = null;
    }
  };
  const lock = () => {
    if (!on || !shown || granted || !want || !inside || want.conn !== inside.conn || document.pointerLockElement)
      return;
    granted = want;
    wl.engine.pointerLockGranted(want.conn, want.surface);
  };
  // an app asked for the lock: give it to that window, taking it from another one first
  const relock = () => {
    if (!wl) return;
    if (granted && want && (granted.conn !== want.conn || granted.surface !== want.surface)) unlock();
    lock();
  };
  // a window gets the release of its mouse buttons before the pointer leaves it; keys follow their own touch
  const buttonsUp = (conn) => {
    for (const [code, h] of held) {
      if (code < BTN_LEFT || h.conn !== conn) continue;
      held.delete(code);
      send(conn, code, false);
    }
  };
  // keyboard focus and the pointer inside the target window
  const enter = () => {
    const w = target();
    if (!w) return null;
    if (!wl.input.focused(w.conn, w.surface)) wl.input.focus(w.conn, w.surface);
    const surface = want && want.conn === w.conn ? want.surface : w.surface;
    if (!inside || inside.conn !== w.conn || inside.surface !== surface) {
      if (inside && inside.conn !== w.conn) buttonsUp(inside.conn);
      leave();
      const c = wl.view.hitTarget(w.conn, surface) || wl.view.canvas(w.conn, w.surface),
        r = c ? c.getBoundingClientRect() : { width: 2, height: 2 };
      inside = { conn: w.conn, surface, c };
      cx = r.width / 2;
      cy = r.height / 2;
      wl.engine.pointerEnter(w.conn, surface, cx, cy);
    }
    lock();
    return w;
  };
  const send = (conn, code, down) => {
    if (code >= BTN_LEFT) wl.engine.pointerButton(conn, now(), code, down);
    else wl.engine.key(conn, now(), code, down);
  };
  const press = (code, id) => {
    let h = held.get(code);
    if (!h) {
      const w = enter();
      if (!w) return;
      h = { conn: w.conn, by: new Set() };
      held.set(code, h);
      send(h.conn, code, true);
    }
    h.by.add(id);
  };
  const release = (code, id) => {
    const h = held.get(code);
    if (!h || !h.by.delete(id) || h.by.size) return;
    held.delete(code);
    if (wl) send(h.conn, code, false);
  };
  // never a stuck key: the finger lifted or cancelled, the layer or the page hidden, the window closed
  const releaseAll = () => {
    for (const t of [...touches.values()]) t.end();
    touches.clear();
    for (const [code, h] of held) if (wl) send(h.conn, code, false);
    held.clear();
  };
  const track = (node, start) => {
    node.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (!wl || touches.has(ev.pointerId)) return;
      try {
        node.setPointerCapture(ev.pointerId);
      } catch (e) {}
      touches.set(ev.pointerId, start(ev));
    });
    node.addEventListener('pointermove', (ev) => {
      ev.stopPropagation();
      const t = touches.get(ev.pointerId);
      if (t && t.move) t.move(ev);
    });
    const end = (ev) => {
      ev.stopPropagation();
      const t = touches.get(ev.pointerId);
      if (t) {
        touches.delete(ev.pointerId);
        t.end();
      }
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) node.addEventListener(type, end);
    // no scroll, zoom, magnifier or late click
    const stay = (ev) => {
      if (ev.cancelable) ev.preventDefault();
    };
    for (const type of ['touchstart', 'touchmove', 'touchend']) node.addEventListener(type, stay, { passive: false });
    node.addEventListener('contextmenu', (ev) => ev.preventDefault());
  };
  // the left thumb: the side of the stick it is on, two keys on a diagonal; it may slide off the stick
  track(stick, (ev) => {
    const id = ev.pointerId,
      r = stick.getBoundingClientRect(),
      mx = r.left + r.width / 2,
      my = r.top + r.height / 2;
    const set = (dirs) => {
      for (const k of 'WASD') {
        const h = dirs.includes(k);
        if (!h) release(KEYS[k], id);
      }
      for (const k of dirs) press(KEYS[k], id);
      for (const b of stick.children) b.classList.toggle('on', dirs.includes(b.dataset.k));
    };
    const move = (e) => {
      const x = e.clientX - mx,
        y = e.clientY - my,
        d = Math.hypot(x, y);
      if (d < 12) return set('');
      const s = d * 0.38; // sin 22.5 degrees: eight equal sectors
      set((y < -s ? 'W' : y > s ? 'S' : '') + (x < -s ? 'A' : x > s ? 'D' : ''));
    };
    move(ev);
    return { move, end: () => set('') };
  });
  // the rest of the screen: a drag is pointer motion, no button
  track(look, (ev) => {
    let x = ev.clientX,
      y = ev.clientY;
    enter();
    return {
      end: () => {},
      move: (e) => {
        const dx = (e.clientX - x) * LOOK,
          dy = (e.clientY - y) * LOOK;
        x = e.clientX;
        y = e.clientY;
        if ((!dx && !dy) || !enter()) return;
        if (!granted) {
          // no lock: the cursor stays inside the window
          const r = inside.c ? inside.c.getBoundingClientRect() : { width: 2, height: 2 };
          cx = Math.max(0, Math.min(r.width - 1, cx + dx));
          cy = Math.max(0, Math.min(r.height - 1, cy + dy));
        }
        wl.engine.pointerMotion(inside.conn, now(), cx, cy, { dx, dy, time: e.timeStamp * 1e3 });
      },
    };
  });
  for (const [label, code, right, bottom, size] of PAD_BUTTONS) {
    const b = document.createElement('div');
    b.className = 'wl-key';
    b.textContent = label;
    b.dataset.code = code;
    b.style.cssText =
      `width:${size}px;height:${size}px;right:calc(${right}px + env(safe-area-inset-right));` +
      `bottom:calc(${bottom}px + env(safe-area-inset-bottom))`;
    track(b, (ev) => {
      const id = ev.pointerId;
      press(code, id);
      b.classList.add('on');
      return {
        end: () => {
          release(code, id);
          b.classList.remove('on');
        },
      };
    });
    el.append(b);
  }
  // Chromium: wland also asks the browser for its pointer lock, and under it a touch reports frozen coordinates. With the
  // controls shown the browser's lock is given back, and the app gets the one from here again (wland reports the loss first)
  const onBrowserLock = () => {
    if (!on || !shown || !wl) return;
    if (document.pointerLockElement) {
      document.exitPointerLock();
      return;
    }
    setTimeout(() => {
      if (wl) {
        granted = null;
        lock();
      }
    }, 0);
  };
  document.addEventListener('pointerlockchange', onBrowserLock);
  const draw = () => {
    const vis = on && shown;
    if (vis && document.pointerLockElement) document.exitPointerLock();
    if (!vis) {
      releaseAll();
      if (wl) leave();
    }
    el.classList.toggle('on', vis);
    onChange(on);
  };
  const onHide = () => {
    if (document.visibilityState === 'hidden') releaseAll();
  };
  document.addEventListener('visibilitychange', onHide);
  self.addEventListener('pagehide', releaseAll);
  self.addEventListener('blur', releaseAll);
  return {
    get on() {
      return on;
    },
    held: () => [...held.keys()],
    locked: () => !!granted,
    attach(w) {
      wl = w;
    },
    show(v) {
      if (v !== shown) {
        shown = v;
        draw();
      }
    },
    toggle() {
      on = !on;
      try {
        localStorage.setItem(PAD_KEY, on ? '1' : '0');
      } catch (e) {}
      draw();
    },
    // the list of windows changed: what is held in a window that is gone is let go
    windows() {
      if (!wl) return;
      const live = new Set(wl.view.windows().map((w) => w.conn));
      if ([...held.values()].some((h) => !live.has(h.conn))) releaseAll();
      if (inside && !live.has(inside.conn)) {
        inside = null;
        granted = null;
      }
    },
    event(ev) {
      // wland's events: an app asks for the pointer lock, or drops it
      if (ev.type === 'pointer-lock') {
        if (ev.surface) {
          want = { conn: ev.conn, surface: ev.surface };
          queueMicrotask(relock); // not from inside wland's own call
        } else if (want && want.conn === ev.conn) {
          want = null;
          granted = null;
        }
      } else if (ev.type === 'disconnect') {
        if (want && want.conn === ev.conn) want = null;
        if (granted && granted.conn === ev.conn) granted = null;
      } else if (ev.type === 'close') {
        held.clear();
        want = granted = inside = null;
      }
    },
    dispose() {
      shown = false;
      draw();
      wl = null;
      document.removeEventListener('pointerlockchange', onBrowserLock);
      document.removeEventListener('visibilitychange', onHide);
      self.removeEventListener('pagehide', releaseAll);
      self.removeEventListener('blur', releaseAll);
      el.remove();
    },
  };
}

// the layer over the terminal: shown while a window is open, hidden with its button (the windows keep running);
// Close asks the windows to close (xdg close: vkcube and most apps quit on it)
function makeLayer(onClose) {
  const st = document.createElement('style');
  st.textContent =
    '#wl-layer{position:fixed;inset:0;z-index:50;background:#000;display:none}#wl-layer.on{display:block}' +
    '#wl-desk{position:absolute;inset:0;overflow:hidden}' +
    '.wl-btn{position:fixed;z-index:51;top:calc(8px + env(safe-area-inset-top));right:8px;font:13px -apple-system,system-ui,sans-serif;' +
    'background:rgba(30,32,38,.85);color:#e7e9ee;border:1px solid #444;border-radius:14px;padding:5px 11px;display:none}.wl-btn.on{display:block}' +
    '.wl-btn.wl-x{right:auto;left:8px}.wl-btn.wl-ctl{right:auto;left:50%;transform:translateX(-50%)}.wl-btn.wl-ctl.sel{background:#2f6fd0}' +
    '#wl-desk{isolation:isolate}' +
    '#wl-pad{position:absolute;inset:0;display:none;touch-action:none;-webkit-user-select:none;user-select:none;' +
    '-webkit-touch-callout:none}#wl-pad.on{display:block}' +
    '#wl-pad *{touch-action:none}.wl-look{position:absolute;inset:0}' +
    '.wl-stick,.wl-key{position:absolute;border-radius:50%;background:rgba(120,130,150,.28);' +
    'border:1px solid rgba(255,255,255,.35);color:rgba(255,255,255,.85);font:12px -apple-system,system-ui,sans-serif}' +
    '.wl-stick{width:156px;height:156px;left:calc(16px + env(safe-area-inset-left));' +
    'bottom:calc(28px + env(safe-area-inset-bottom))}' +
    '.wl-stick b{position:absolute;width:44px;height:44px;line-height:44px;text-align:center;border-radius:50%;' +
    'pointer-events:none}' +
    '.wl-stick b[data-k=W]{left:56px;top:4px}.wl-stick b[data-k=S]{left:56px;bottom:4px}' +
    '.wl-stick b[data-k=A]{left:4px;top:56px}.wl-stick b[data-k=D]{right:4px;top:56px}' +
    '.wl-key{display:flex;align-items:center;justify-content:center}' +
    '.wl-key.on,.wl-stick b.on{background:rgba(90,150,255,.6)}' +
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
  const ctl = document.createElement('button');
  ctl.className = 'wl-btn wl-ctl';
  ctl.textContent = 'Controls';
  const pad = isTouch() ? makePad(layer, { onChange: (on) => ctl.classList.toggle('sel', on) }) : null;
  if (pad) {
    ctl.classList.toggle('sel', pad.on);
    ctl.onclick = () => pad.toggle();
  }
  document.body.append(layer, hide, show, close, ctl, meter);
  let count = 0,
    hidden = false;
  const draw = () => {
    const vis = count > 0 && !hidden;
    layer.classList.toggle('on', vis);
    hide.classList.toggle('on', vis);
    close.classList.toggle('on', vis);
    show.classList.toggle('on', count > 0 && hidden);
    show.textContent = 'Windows (' + count + ')';
    if (pad) {
      ctl.classList.toggle('on', vis);
      pad.show(vis);
    }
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
    pad,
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
      if (pad) pad.dispose();
      ctl.remove();
      layer.remove();
      hide.remove();
      show.remove();
      close.remove();
      meter.remove();
      st.remove();
    },
  };
}

// One second of the renderer's counters, per frame. A window's frame is one present: the engine counts it in `presents`, and in
// `externalPresents` too when it goes to a window, so adding the two would show twice the real frames per second (DEMO-FIX).
export function meterRow(now, prev, seconds) {
  const d = (k) => (now[k] || 0) - (prev[k] || 0),
    frames = d('presents'),
    perFrame = (k, unit = 1) => d(k) / Math.max(1, frames) / unit;
  return {
    fps: +(frames / seconds).toFixed(1),
    msgsPerFrame: Math.round(perFrame('messages')),
    submitsPerFrame: +perFrame('submits').toFixed(1),
    drawsPerFrame: Math.round(perFrame('draws')),
    kbPerFrame: Math.round(perFrame('bytesWritten', 1024)),
    kbReadPerFrame: Math.round(perFrame('bytesRead', 1024)),
    encodeMsPerS: Math.round(d('encodeMs') / seconds),
    parseMsPerS: Math.round(d('parseMs') / seconds),
    translations: d('translations'),
    pipelines: d('pipelines'),
  };
}

// the meter's two lines under the windows; empty while nothing is drawn
export function meterText(m) {
  if (!m.fps && !m.msgsPerFrame) return '';
  const calls = `vk ${m.fps} fps · ${m.msgsPerFrame} msgs/frame · ${m.submitsPerFrame} submits · ${m.drawsPerFrame} draws`;
  const bytes = `${m.kbPerFrame} KB in, ${m.kbReadPerFrame} KB out /frame · page work ${m.encodeMsPerS + m.parseMsPerS} ms/s`;
  return calls + '\n' + bytes + (m.translations ? ` · +${m.translations} shaders` : '');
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
          stats.meter = meterRow(r, prev, (now - pt) / 1000);
          layer.meter(meterText(stats.meter));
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
        if (layer.pad) layer.pad.windows();
      },
      onEvent: (ev) => {
        if (layer && layer.pad) layer.pad.event(ev);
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
    } else if (layer.pad) layer.pad.attach(wl);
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
    if (layer && layer.pad) layer.pad.dispose(); // its last key-ups need wland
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
  return {
    stop,
    stats,
    pad: () => layer && layer.pad,
    windows: () => (wl ? wl.windows().map((w) => ({ title: w.title, appId: w.appId })) : []),
  };
}
