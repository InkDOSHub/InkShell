// item TOUCH-PAD (owner's iPhone 22/12: in GZDoom a drag to turn also fired, a tap on W was one step): wl.js's on-screen
// controls for the guest's windows, driven by touches.
//   PARTS=unit  wl.js's controls on a recording stand-in for wland: which keys, buttons and motion each touch gives, three
//               touches at once, and that nothing stays held (cancel, layer hidden, window closed, page hidden, controls off)
//   PARTS=wev   the real compositor and a real Wayland program in the guest (wev prints the events it gets); no GPU needed
//   PARTS=game  raw GZDoom, Freedoom `-warp 1` (Chromium, ?vk=1, SwiftShader): the player walks and turns past the window's
//               edge, the ammunition does not change on a drag and does on Fire. A small add-on prints the player's state.
// usage: BROWSER=webkit PARTS=unit,wev node tests/touch-pad.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER === 'webkit',
  TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const PARTS = (process.env.PARTS || 'unit').split(',');
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
};
const root = process.cwd(),
  PORT = 8157,
  RELAY = 8158,
  MIR = 8159;
const srv = http
  .createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/pad-unit.html') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(
        '<!doctype html><meta name=viewport content="width=device-width"><body style="margin:0"><div id=box style="position:fixed;inset:0"></div>',
      );
      return;
    }
    const p = path.join(root, decodeURIComponent(u.pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (u.pathname === '/uk-relay.js') {
      // test only: let the page use the local ws:// relay (as tests/pkg-sweep.mjs)
      const a = "u.protocol !== 'wss:' || !u.hostname",
        s = fs.readFileSync(p, 'utf8');
      if (s.split(a).length !== 2) throw new Error('uk-relay.js relay check not found');
      const o = s.replace(
        a,
        () => "(u.protocol !== 'wss:' && !(u.protocol === 'ws:' && u.hostname === 'localhost')) || !u.hostname",
      );
      res.writeHead(200, {
        'content-type': 'text/javascript',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(o),
      });
      res.end(o);
      return;
    }
    const size = fs.statSync(p).size,
      h = {
        'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
        'accept-ranges': 'bytes',
        'cache-control': 'no-store',
      };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m) {
      const a = m[1] ? +m[1] : size - +m[2],
        b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
      res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
      fs.createReadStream(p, { start: a, end: b }).pipe(res);
    } else {
      res.writeHead(200, { ...h, 'content-length': size });
      fs.createReadStream(p).pipe(res);
    }
  })
  .listen(PORT);
// packages: a local relay (Wisp v1) whose only host is mirror.test, a pass-through to Alpine's mirror (from tests/pkg-sweep.mjs):
// the public relay is not loaded; apk checks the signatures
if (PARTS.some((x) => x !== 'unit')) {
  http
    .createServer(async (q, s) => {
      try {
        const r = await fetch('https://dl-cdn.alpinelinux.org' + new URL(q.url, 'http://x').pathname, {
            signal: AbortSignal.timeout(300000),
          }),
          b = Buffer.from(await r.arrayBuffer());
        s.writeHead(r.status, { 'content-length': b.length });
        s.end(b);
      } catch (e) {
        console.log(`MIRROR ${q.url}: ${String(e).slice(0, 100)}`);
        s.writeHead(502);
        s.end();
      }
    })
    .listen(MIR, '127.0.0.1');
  const { WebSocketServer } = await import('ws');
  new WebSocketServer({ port: RELAY }).on('connection', (ws) => {
    const pk = (t, id, body) => {
        const b = Buffer.alloc(5 + body.length);
        b[0] = t;
        b.writeUInt32LE(id, 1);
        Buffer.from(body).copy(b, 5);
        if (ws.readyState === 1) ws.send(b);
      },
      st = new Map();
    const cont = (id) => {
      const c = Buffer.alloc(4);
      c.writeUInt32LE(1024);
      pk(3, id, c);
    };
    cont(0);
    ws.on('message', (d) => {
      const b = Buffer.from(d);
      if (b.length < 5) return;
      const id = b.readUInt32LE(1);
      if (b[0] === 1) {
        if (b[5] !== 1 || b.subarray(8).toString() !== 'mirror.test') {
          pk(4, id, [0x42]);
          return;
        }
        const s = net.connect(MIR, '127.0.0.1');
        st.set(id, s);
        s.n = 0;
        s.on('data', (x) => {
          for (let i = 0; i < x.length; i += 16384) pk(2, id, x.subarray(i, i + 16384));
          if (ws.bufferedAmount > 4 << 20) {
            s.pause();
            const t = setInterval(() => {
              if (ws.bufferedAmount < 1 << 20) {
                clearInterval(t);
                s.resume();
              }
            }, 5);
          }
        });
        s.on('error', () => {});
        s.on('close', () => {
          if (st.delete(id)) pk(4, id, [2]);
        });
      } else if (b[0] === 2 && st.has(id)) {
        const s = st.get(id);
        s.write(b.subarray(5));
        if (++s.n % 256 === 0) cont(id);
      } else if (b[0] === 4) {
        const s = st.get(id);
        st.delete(id);
        s?.destroy();
      }
    });
    ws.on('close', () => {
      for (const s of st.values()) s.destroy();
    });
  });
}
const checks = [];
let err = '';
const ok = (name, pass, info = '') => {
  checks.push({ name, pass: !!pass });
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${info}`);
};
const args = WK ? [] : ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'];
const open = (w, h) =>
  (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'pad-')), {
    headless: process.env.HEADED !== '1',
    viewport: { width: w, height: h },
    hasTouch: true,
    args,
  });

// touches: Chromium gets real ones (CDP); Playwright's WebKit can only tap, so it gets PointerEvents sent to the element under the finger
async function fingers(ctx, p) {
  const at = new Map();
  if (!WK) {
    const cdp = await ctx.newCDPSession(p);
    const send = (type) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchCancel' ? [] : [...at].map(([id, [x, y]]) => ({ x, y, id })),
      });
    return {
      down: (id, x, y) => {
        at.set(id, [x, y]);
        return send('touchStart');
      },
      move: (id, x, y) => {
        at.set(id, [x, y]);
        return send('touchMove');
      },
      up: (id) => {
        const [x, y] = at.get(id);
        at.delete(id);
        return cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [{ x, y, id }] });
      },
      cancel: () => {
        at.clear();
        return send('touchCancel');
      },
    };
  }
  const fire = (type, id, x, y) =>
    p.evaluate(
      ([type, id, x, y]) => {
        const t = (self.__t ||= {});
        if (type === 'pointerdown') t[id] = document.elementFromPoint(x, y);
        t[id].dispatchEvent(
          new PointerEvent(type, {
            pointerId: 100 + id,
            pointerType: 'touch',
            isPrimary: id === 1,
            clientX: x,
            clientY: y,
            bubbles: true,
            cancelable: true,
            button: type === 'pointermove' ? -1 : 0,
            buttons: type === 'pointerup' ? 0 : 1,
          }),
        );
      },
      [type, id, x, y],
    );
  return {
    down: (id, x, y) => {
      at.set(id, [x, y]);
      return fire('pointerdown', id, x, y);
    },
    move: (id, x, y) => {
      at.set(id, [x, y]);
      return fire('pointermove', id, x, y);
    },
    up: (id) => {
      const [x, y] = at.get(id);
      at.delete(id);
      return fire('pointerup', id, x, y);
    },
    cancel: async () => {
      for (const [id, [x, y]] of at) await fire('pointercancel', id, x, y);
      at.clear();
    },
  };
}
const mid = (p, sel) =>
  p.evaluate((s) => {
    const r = document.querySelector(s).getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  }, sel);
const btn = (code) => `.wl-key[data-code="${code}"]`;

// the places of the controls, as in wl.js
const PAD_CSS =
  '#wl-pad{position:absolute;inset:0;display:none;touch-action:none}#wl-pad.on{display:block}' +
  '.wl-look{position:absolute;inset:0}.wl-stick,.wl-key{position:absolute}' +
  '.wl-stick{width:156px;height:156px;left:16px;bottom:28px}';

// runs in the page: wl.js's controls on a stand-in for wland that writes down every call
async function recordingWland() {
  const m = await import('/wl.js'),
    log = (self.log = []);
  self.wins = [{ conn: 1, surface: 7 }];
  let focus = null;
  const rec =
    (n) =>
    (...a) => {
      log.push([n, ...a]);
    };
  self.touchDevice = m.isTouch();
  const engine = {
    key: (c, t, code, d) => log.push(['key', code, d]),
    pointerButton: (c, t, code, d) => log.push(['button', code, d]),
    pointerMotion: (c, t, x, y, r) => log.push(['motion', x, y, r.dx, r.dy]),
    pointerEnter: rec('enter'),
    pointerLeave: rec('leave'),
    pointerLockGranted: rec('granted'),
    pointerLockLost: rec('lost'),
  };
  self.make = () => {
    const pad = m.makePad(document.getElementById('box'));
    pad.attach({
      engine,
      view: { windows: () => self.wins, hitTarget: () => null, canvas: () => document.getElementById('box') },
      input: {
        focused: (c, s) => focus === c + ':' + s,
        focus: (c, s) => {
          focus = c + ':' + s;
          log.push(['focus', c, s]);
        },
      },
    });
    pad.show(true);
    return pad;
  };
  self.pad = self.make();
}

// the keys and buttons in a log, as "+17 -17"
const keys = (l) =>
  l
    .filter((e) => e[0] === 'key' || e[0] === 'button')
    .map((e) => (e[2] ? '+' : '-') + e[1])
    .join(' ');

async function sixDragsRight(f) {
  for (let i = 0; i < 6; i++) {
    await f.down(1, 60, 300);
    await f.move(1, 330, 300);
    await f.up(1);
  }
}

// Fire and W held while another window becomes the target
async function otherWindow(p, f, log, [sx, sy], [fx, fy]) {
  await f.down(1, sx, sy - 55);
  await f.down(2, fx, fy);
  await log();
  await p.evaluate(() => (self.wins = [{ conn: 2, surface: 9 }]));
  await f.down(3, 200, 250);
  const ev = await log();
  let l = ev.map((e) => (e[0] === 'button' || e[0] === 'key' ? `${e[0]} ${e[1]} ${e[2]}` : `${e[0]} ${e[1]}`));
  ok(
    'another window: Fire is released before the pointer leaves the old one',
    l.indexOf('button 272 false') >= 0 && l.indexOf('button 272 false') < l.indexOf('leave 1'),
    l.join(', '),
  );
  await f.up(3);
  await f.up(2);
  await f.up(1);
  l = keys(await log());
  ok('then lifted: W is released, Fire not twice', l === '-17' && !(await p.evaluate(() => self.pad.held().length)), l);
  await p.evaluate(() => (self.wins = [{ conn: 1, surface: 7 }]));
}

// LIMITS 27/12: the menu keys (arrows, Enter) give one press and one release per tap
async function menuKeys(p, f, log) {
  for (const [code, name] of [
    [103, 'up'],
    [108, 'down'],
    [28, 'Enter'],
  ]) {
    const [ax, ay] = await mid(p, btn(code));
    await f.down(1, ax, ay);
    await f.up(1);
    const k = keys(await log());
    ok(`menu key ${name}: a tap presses and releases it`, k === `+${code} -${code}`, k);
  }
}

async function unit() {
  const ctx = await open(390, 844),
    p = ctx.pages()[0] || (await ctx.newPage());
  p.on('pageerror', (e) => {
    err ||= String(e);
  });
  await p.goto(`http://localhost:${PORT}/pad-unit.html`);
  await p.addStyleTag({ content: PAD_CSS });
  await p.evaluate(recordingWland);
  const f = await fingers(ctx, p),
    log = () => p.evaluate(() => self.log.splice(0)),
    held = () =>
      p.evaluate(() =>
        self.pad
          .held()
          .sort((a, b) => a - b)
          .join(),
      );
  ok('the device counts as a touch device', await p.evaluate(() => self.touchDevice));
  ok(
    'the controls start hidden',
    await p.evaluate(() => getComputedStyle(document.getElementById('wl-pad')).display === 'none'),
  );
  await p.evaluate(() => self.pad.toggle());
  ok(
    'shown, and the choice is remembered',
    await p.evaluate(
      () =>
        getComputedStyle(document.getElementById('wl-pad')).display === 'block' &&
        localStorage.getItem('ink-wl-pad') === '1',
    ),
  );
  await log();
  await menuKeys(p, f, log);
  const [sx, sy] = await mid(p, '.wl-stick');
  await log();
  await f.down(1, sx, sy - 55);
  await p.waitForTimeout(400);
  let l = keys(await log());
  ok('W is held while touched, pressed once', l === '+17' && (await held()) === '17', l);
  await f.move(1, sx + 50, sy - 50);
  l = keys(await log());
  ok('a diagonal adds D', l === '+32' && (await held()) === '17,32', l);
  await f.move(1, sx - 120, sy);
  l = keys(await log());
  ok('sliding off to the left: only A', (await held()) === '30' && /-17/.test(l) && /-32/.test(l), l);
  await f.up(1);
  l = keys(await log());
  ok('lifted: released', l === '-30' && !(await held()), l);
  await f.down(1, 200, 300);
  await f.move(1, 260, 320);
  await f.up(1);
  let ev = await log();
  ok(
    'a drag is motion without a button',
    ev.some((e) => e[0] === 'motion' && e[3] > 0 && e[4] > 0) && !keys(ev),
    JSON.stringify(ev).slice(0, 160),
  );
  await sixDragsRight(f);
  ev = (await log()).filter((e) => e[0] === 'motion');
  ok(
    'without a lock the cursor stays inside the window',
    ev.every((e) => e[1] >= 0 && e[1] <= 389),
    `last x ${ev.at(-1)?.[1]}`,
  );
  await p.evaluate(() => self.pad.event({ type: 'pointer-lock', conn: 1, surface: 7 }));
  await p.waitForTimeout(50);
  ok(
    'an app that asks for the pointer lock gets it',
    (await log()).some((e) => e[0] === 'granted'),
  );
  await sixDragsRight(f);
  ev = (await log()).filter((e) => e[0] === 'motion');
  const sum = ev.reduce((t, e) => t + e[3], 0);
  ok('locked: the motion goes on past the edge', sum >= 6 * 270, `${sum} px`);
  const [fx, fy] = await mid(p, btn(272));
  await f.down(1, sx, sy - 55);
  await f.down(2, fx, fy);
  await f.down(3, 200, 250);
  await f.move(3, 240, 250);
  ev = await log();
  ok(
    'three touches: walk, fire and turn at once',
    (await held()) === '17,272' && ev.some((e) => e[0] === 'motion'),
    await held(),
  );
  await f.up(2);
  l = keys(await log());
  ok('fire lifted, W still held', l === '-272' && (await held()) === '17', l);
  await f.cancel();
  ok('a cancelled touch releases', !(await held()), keys(await log()));
  const stuck = async (name, act) => {
    const id = 1;
    await f.down(id, sx, sy - 55);
    await f.down(2, fx, fy);
    await log();
    await p.evaluate(act);
    const k = keys(await log());
    ok(`${name}: nothing stays held`, !(await held()) && /-17/.test(k) && /-272/.test(k), k);
    await f.cancel();
    await log();
  };
  await stuck('layer hidden', () => self.pad.show(false));
  await p.evaluate(() => self.pad.show(true));
  await stuck('page hidden', () => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.visibilityState;
  });
  await stuck('window closed', () => {
    const w = self.wins;
    self.wins = [];
    self.pad.windows();
    self.wins = w;
  });
  await otherWindow(p, f, log, [sx, sy], [fx, fy]);
  await p.evaluate(() => self.pad.event({ type: 'pointer-lock', conn: 1, surface: 7 }));
  await stuck('controls off', () => self.pad.toggle());
  ok(
    'off: under the finger there is the window again',
    await p.evaluate(
      () => document.elementFromPoint(200, 300).id === 'box' && localStorage.getItem('ink-wl-pad') === '0',
    ),
  );
  await ctx.close();
}

async function boot(q, w, h) {
  const ctx = await open(w, h),
    p = ctx.pages()[0] || (await ctx.newPage());
  p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
  p.on('dialog', (d) => d.accept().catch(() => {}));
  p.on('console', (m) => {
    if (/wayland/.test(m.text())) console.log('LOG', m.text().slice(0, 200));
  });
  await p.goto(
    `http://localhost:${PORT}/index.html?engine=unkernel&data=0&wl=1${q}&wisp=${encodeURIComponent(`ws://localhost:${RELAY}/`)}`,
  );
  await p.evaluate(() => {
    if (!w) $('start').click();
  });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 300000, polling: 500 });
  const screen = () =>
    p.evaluate(() => {
      const b = term.buffer.active;
      let s = '';
      for (let i = 0; i < b.length; i++) {
        const l = b.getLine(i);
        if (l) s += (l.isWrapped ? '' : '\n') + l.translateToString(true);
      }
      return s;
    });
  let n = 0;
  const run = async (cmd, ms) => {
    const k = ++n,
      t0 = Date.now();
    await p.evaluate(() => term.clear());
    await p.evaluate((t) => send(t), `clear; ${cmd}; echo TP${k}-$((1+1))E\r`);
    let out = '';
    for (;;) {
      out = await screen();
      if (out.includes(`TP${k}-2E`) || Date.now() - t0 > ms) break;
      await p.waitForTimeout(400);
    }
    return out.slice(0, Math.max(0, out.indexOf(`TP${k}-2E`)) || undefined);
  };
  for (let i = 0; i < 20 && !(await run('echo READY$((40+2))', 20000)).includes('READY42'); i++)
    await p.waitForTimeout(2000);
  await run('for i in $(seq 20); do test -x /usr/lib/kw/wlandr && break; sleep 1; done', 30000);
  console.log(
    'packages from the local mirror:',
    (
      await run(
        "printf 'http://mirror.test/alpine/v3.24/%s\\n' main community > /etc/apk/repositories; apk update 2>&1 | tail -3",
        120000,
      )
    ).trim(),
  );
  const window1 = async (s) => {
    for (let i = 0; i < s; i++) {
      if (await p.evaluate(() => self.__inkWl && self.__inkWl.windows().length > 0 && self.__inkWl.stats.commits > 0))
        return true;
      await p.waitForTimeout(1000);
    }
    return false;
  };
  return { ctx, p, run, screen, window1, f: await fingers(ctx, p) };
}
const shot = async (p, name) => {
  const s = path.join(process.env.SHOT_DIR || os.tmpdir(), `touch-pad-${name}-${WK ? 'webkit' : 'chromium'}.png`);
  await p.screenshot({ path: s });
  console.log('SHOT', s);
};

async function wev() {
  const { ctx, p, run, screen, window1, f } = await boot('', 844, 390);
  const add = await run(
    'for i in 1 2 3; do apk add -q wev 2>&1 | tail -2; command -v wev && break; sleep 3; done; echo RC=$?',
    300000,
  );
  ok('apk add wev', /bin\/wev/.test(add), add.trim().split('\n').slice(-2).join(' | '));
  if (!/bin\/wev/.test(add)) throw new Error('no wev');
  await p.evaluate(() => {
    term.clear();
    send('wland wev\r');
  }); // in the terminal, under the layer: into a file it would print late (full buffers)
  ok('wev opens a window', await window1(90));
  await p.waitForTimeout(1500);
  ok('the Controls button is there', (await p.locator('.wl-ctl.on').count()) === 1);
  await p.locator('.wl-ctl').tap();
  await p.waitForTimeout(500);
  const read = async () => {
    await p.waitForTimeout(700);
    const o = await screen();
    await p.evaluate(() => term.clear());
    return o
      .split('\n')
      .filter((x) => /wl_(pointer|keyboard)\].*(key|button|motion):/.test(x))
      .map((x) => x.replace(/serial: \d+; |time: \d+; /g, '').trim());
  };
  await read();
  const [sx, sy] = await mid(p, '.wl-stick');
  await f.down(1, sx, sy - 55);
  await p.waitForTimeout(1500);
  await f.up(1);
  await p.waitForTimeout(300);
  let l = await read(),
    k = l.filter((x) => /key:/.test(x));
  ok(
    'W reaches the program as one press and one release',
    k.length === 2 && /key: 25/.test(k[0]) && /state: 1/.test(k[0]) && /state: 0/.test(k[1]),
    k.join(' | ').slice(0, 220),
  );
  await f.down(1, 420, 120);
  for (let i = 1; i < 8; i++) {
    await f.move(1, 420 + i * 12, 120 + i * 4);
    await p.waitForTimeout(40);
  }
  await f.up(1);
  await p.waitForTimeout(300);
  l = await read();
  ok(
    'a drag reaches it as motion, no button',
    l.some((x) => /motion:/.test(x)) && !l.some((x) => /button:/.test(x)),
    `${l.length} events, ${(l.at(-1) || '').slice(0, 120)}`,
  );
  const [fx, fy] = await mid(p, btn(272));
  await f.down(1, fx, fy);
  await p.waitForTimeout(400);
  await f.up(1);
  await p.waitForTimeout(300);
  l = (await read()).filter((x) => /button:/.test(x));
  ok('Fire is the left button, down and up', l.length === 2 && /272/.test(l[0]), l.join(' | ').slice(0, 220));
  await shot(p, 'wev');
  await f.down(1, sx, sy - 55);
  await p.waitForTimeout(300);
  await p.evaluate(() => [...document.querySelectorAll('.wl-btn')].find((b) => b.textContent === 'Terminal').click());
  await p.waitForTimeout(500);
  l = (await read()).filter((x) => /key:/.test(x));
  ok(
    '"Terminal" with W held: the program sees the release',
    l.length === 2 && /state: 0/.test(l[1]),
    l.join(' | ').slice(0, 220),
  );
  await ctx.close();
}

const ZS =
  'version "4.0"\nclass Probe : EventHandler { override void WorldTick() { ' +
  'if (level.time % 7) return; let m = players[consoleplayer].mo; ' +
  'if (m) Console.Printf("PROBE t %d x %d y %d a %d clip %d", level.time, int(m.pos.x), int(m.pos.y), int(m.angle * 10), m.CountInv("Clip")); } }\n';
async function game() {
  const { ctx, p, run, window1, f } = await boot('&vk=1', 1000, 620);
  const IWAD = '/usr/share/games/doom/freedoom2.wad',
    b64 = (s) => Buffer.from(s).toString('base64');
  const add = await run(
    'for i in 1 2 3 4 5; do apk add -q vulkan-loader gzdoom freedoom 2>&1 | tail -2; command -v gzdoom && break; ' +
      'sleep 5; done; find / -name freedoom2.wad 2>/dev/null',
    900000,
  );
  const iwad = (/(\/\S+freedoom2\.wad)/.exec(add) || [])[1] || IWAD;
  ok('apk add gzdoom freedoom', /bin\/gzdoom/.test(add), /bin\/gzdoom/.test(add) ? iwad : add.trim().slice(-300));
  if (!/bin\/gzdoom/.test(add)) throw new Error('no gzdoom');
  await run(
    `mkdir -p /tmp/probe; echo ${b64(ZS)} | base64 -d > /tmp/probe/zscript.zs; ` +
      `echo ${b64('gameinfo { AddEventHandlers = "Probe" }\n')} | base64 -d > /tmp/probe/zmapinfo.txt`,
    20000,
  );
  await p.evaluate(
    (t) => send(t),
    `wland env SDL_VIDEODRIVER=wayland gzdoom -iwad ${iwad} -file /tmp/probe -width 640 -height 400 ` +
      `-nosound +vid_preferbackend 1 -warp 1 > /tmp/gz.log 2>&1 &\r`,
  );
  ok('gzdoom opens a window', await window1(300));
  const state = async () => {
    const o = await run('grep PROBE /tmp/gz.log | tail -1', 30000),
      m = /PROBE t (-?\d+) x (-?\d+) y (-?\d+) a (-?\d+) clip (-?\d+)/.exec(o);
    return m ? { t: +m[1], x: +m[2], y: +m[3], a: +m[4] / 10, clip: +m[5] } : null;
  };
  let s0 = null;
  for (let i = 0; i < 60 && !s0; i++) {
    s0 = await state();
    if (!s0) await p.waitForTimeout(2000);
  }
  ok(
    'the level runs',
    !!s0,
    JSON.stringify(s0) + (s0 ? '' : ' ' + (await run('tail -5 /tmp/gz.log', 20000)).slice(-400)),
  );
  if (!s0) {
    await shot(p, 'game');
    await ctx.close();
    return;
  }
  await p.locator('.wl-ctl').tap();
  await p.waitForTimeout(3000);
  s0 = await state();
  // on a software GPU the game runs far below real time: every check waits for the game's own clock (t, 35 per second) to move
  const ticks = async (from, n, max = 90) => {
    let s;
    const t0 = Date.now();
    do {
      await p.waitForTimeout(700);
      s = await state();
    } while (s.t - from.t < n && Date.now() - t0 < max * 1000);
    return s;
  };
  const until = async (test, max = 90) => {
    let s;
    const t0 = Date.now();
    do {
      await p.waitForTimeout(700);
      s = await state();
    } while (!test(s) && Date.now() - t0 < max * 1000);
    return s;
  };
  const turn = (a, b) => {
    const d = b - a;
    return d - 360 * Math.round(d / 360);
  };
  const [sx, sy] = await mid(p, '.wl-stick'),
    [fx, fy] = await mid(p, btn(272));
  await f.down(1, sx, sy - 55);
  const s1 = await until((s) => Math.hypot(s.x - s0.x, s.y - s0.y) > 60);
  await f.up(1);
  ok(
    'W held: the player walks',
    Math.hypot(s1.x - s0.x, s1.y - s0.y) > 60 && s1.clip === s0.clip,
    `${s0.x},${s0.y} -> ${s1.x},${s1.y} in ${s1.t - s0.t} ticks, ammunition ${s0.clip} -> ${s1.clip}`,
  );
  const s2 = await ticks(await ticks(s1, 70), 1),
    s2b = await ticks(s2, 70);
  ok(
    'W lifted: the player stands',
    Math.hypot(s2b.x - s2.x, s2b.y - s2.y) < 2,
    `${s2.x},${s2.y} -> ${s2b.x},${s2b.y} in ${s2b.t - s2.t} ticks`,
  );
  let prev = s2b;
  const steps = [];
  for (let k = 0; k < 6; k++) {
    // the same way each time: 2,880 px in all, the window is 640 wide
    await f.down(1, 260, 200);
    for (let i = 1; i <= 12; i++) {
      await f.move(1, 260 + i * 40, 200);
      await p.waitForTimeout(30);
    }
    await f.up(1);
    const s = await ticks(await until((s) => Math.abs(turn(prev.a, s.a)) > 1, 40), 21);
    steps.push(Math.round(turn(prev.a, s.a)));
    prev = s;
  }
  ok(
    'six drags of 480 px turn the player each time (no window edge)',
    steps.every((x) => Math.abs(x) > 5),
    `degrees ${steps.join(', ')}; lock from the page ${await p.evaluate(() => self.__inkWl.pad().locked())}`,
  );
  ok('the drags did not fire', prev.clip === s2b.clip, `ammunition ${s2b.clip} -> ${prev.clip}`);
  await f.down(1, fx, fy);
  const s4 = await until((s) => s.clip < prev.clip);
  await f.up(1);
  ok('Fire held: it fires', s4.clip < prev.clip, `ammunition ${prev.clip} -> ${s4.clip}`);
  await shot(p, 'game');
  await run('pkill gzdoom', 10000);
  await ctx.close();
}
try {
  for (const x of PARTS) {
    console.log(`--- ${x}`);
    await { unit, wev, game }[x]();
  }
} catch (e) {
  err = String((e && e.stack) || e).slice(0, 500);
  console.log('ERROR', err);
}
const pass = !err && checks.length > 0 && checks.every((c) => c.pass);
console.log('\n=== SUMMARY ===');
console.log(
  `${TAG} TOUCH-PAD ${PARTS.join('+')}: ${pass ? 'OK' : 'FAIL'} (${checks.filter((c) => c.pass).length}/${checks.length} checks` +
    `${err ? ', error: ' + err.split('\n')[0] : ''})`,
);
for (const c of checks) if (!c.pass) console.log(`FAIL ${c.name}`);
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
srv.close();
process.exit(pass ? 0 : 1);
