// EXE-WEB measurements by the sub-manager (read-only: nothing in the product changes). One mode per run:
//   MODE=x86   X86-MEASURE: qemu-x86_64 (Alpine package) vs native aarch64 in the guest: Lua fib(27)/fib(32), BusyBox sha256 of 32 MB
//   MODE=zink  GL-ZINK: Mesa Zink (OpenGL on Vulkan) over the engine's kwvk: eglinfo, es2gears_wayland fps zink vs llvmpipe, vkcube rate
//   MODE=cts   VK-CTS (proof 4): a subset of the Khronos Vulkan CTS (deqp-vk built by tests/exe-web/build-deqp-vk.sh) on kwvk
//   MODE=game  GAME-PICK (proof 5): GAME=gzdoom|luanti|stk: install size, window, frame rate (Wayland commits/s), guest memory
// The zink and game modes use ?wl=1 (DISP-WL #736).
// CI Chromium headed under Xvfb (WebGPU on SwiftShader: a software GPU, so fps are CI numbers, not device numbers).
// usage: BROWSER=chromium MODE=x86 node tests/exe-web-measure.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const MODE = process.env.MODE || 'x86',
  GAME = process.env.GAME || 'gzdoom',
  TAG = '[CI-Chromium]';
const WL = MODE === 'zink' || MODE === 'game',
  VK = MODE !== 'x86';
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/',
  TSK_PASS = '1x00000000000000000000BB';
const CTS_TGZ = process.env.CTS_TGZ || 'cts-out/deqp-vk.tar.gz';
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
  PORT = 8143;
const srv = http
  .createServer((req, res) => {
    const u = new URL(req.url, 'http://x'),
      p = path.join(root, decodeURIComponent(u.pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      res.writeHead(404);
      res.end();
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
const checks = [],
  info = {};
let err = '';
const ok = (name, pass, i) => {
  checks.push({ name, pass: !!pass, info: i });
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${i}`);
};
const args = ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'];
const ctx = await pw.chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'xw-')), {
  headless: process.env.HEADED !== '1',
  viewport: { width: 1280, height: 900 },
  args,
});
const p = ctx.pages()[0] || (await ctx.newPage());
// GL-ZINK: every distinct renderer error, whole (a pipeline's error names each failing stage), printed as VKERR at the end
const vkErrs = new Set();
p.on('console', (m) => {
  const t = m.text();
  if (/\bvk\b|wayland|wland/i.test(t)) console.log('LOG', t.slice(0, 200));
  if (/kwvk: vkCreate\w*Pipelines/.test(t))
    vkErrs.add(t.replace(/\(pipeline \d+\)|shader module \d+/g, '').slice(0, 4000));
});
p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
p.on('dialog', (d) => d.accept().catch(() => {}));
const screen = () =>
  p.evaluate(() => {
    const b = term.buffer.active;
    let s = '';
    for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n';
    return s;
  });
let n = 0;
async function run(cmd, ms) {
  // the end marker is built by the shell, so the typed line never matches it
  const k = ++n,
    t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo XW${k}-$((1+1))E\r`);
  let out = '';
  for (;;) {
    out = await screen();
    if (out.includes(`XW${k}-2E`) || Date.now() - t0 > ms) break;
    await p.waitForTimeout(500);
  }
  return {
    out: out.slice(0, Math.max(0, out.indexOf(`XW${k}-2E`)) || undefined),
    s: Math.round((Date.now() - t0) / 100) / 10,
    done: out.includes(`XW${k}-2E`),
  };
}
const last = (o, k = 3) => o.trim().split('\n').filter(Boolean).slice(-k).join(' | ').slice(0, 300);
const ms = (o, tag) => {
  const m = new RegExp(`${tag}=(\\d+)`).exec(o);
  return m ? +m[1] : null;
};
// time a guest command in ms (/proc/uptime, 10 ms steps; BusyBox date has no %N), output tail kept
const timed = async (tag, cmd, lim = 900000) => {
  const r = await run(
    `u0=$(cut -d" " -f1 /proc/uptime); ${cmd} > /tmp/o.txt 2>&1; rc=$?; u1=$(cut -d" " -f1 /proc/uptime); tail -2 /tmp/o.txt; ` +
      `echo ${tag}=$(awk "BEGIN{print int(($u1-$u0)*1000)}") RC=$rc`,
    lim,
  );
  return { ms: ms(r.out, tag), out: r.out, rc: /RC=0/.test(r.out) };
};
const COMM = '-X https://dl-cdn.alpinelinux.org/alpine/v3.24/community'; // the guest lists only main; games, mesa-demos, qemu are in community
const apkAdd = async (pkgs, lim = 900000) => {
  // retried: the relay can be slow at first; RC=0 only if every package is installed
  return run(
    `for i in 1 2 3 4 5; do apk add -q ${COMM} ${pkgs} > /tmp/apk.txt 2>&1 && break; tail -3 /tmp/apk.txt; sleep 5; done; ` +
      `apk info -e ${pkgs} | wc -l | grep -qx $(echo ${pkgs} | wc -w); echo RC=$?`,
    lim,
  );
};
const wlStats = () => p.evaluate(() => self.__inkWl && { ...self.__inkWl.stats, list: self.__inkWl.windows() });
// frames: Wayland commits counted by wl.js over a window of `sec` seconds once a window is open
async function rate(sec) {
  const a = await wlStats();
  await p.waitForTimeout(sec * 1000);
  const b = await wlStats();
  return a && b ? Math.round(((b.commits - a.commits) / sec) * 10) / 10 : null;
}
async function openWindow(cmd, waitS) {
  await p.evaluate((t) => send(t), `${cmd} > /tmp/app.log 2>&1 &\r`);
  let st = null;
  for (let i = 0; i < waitS; i++) {
    st = await wlStats();
    if (st && st.windows > 0 && st.commits > 5) break;
    await p.waitForTimeout(1000);
  }
  return st;
}
// GL-ZINK: a window that draws changes pixels between two screenshots 1 s apart (the gears and the cube turn); a window
// that opens but draws nothing (a failed pipeline) changes none. Decoded in the page, so no PNG library is needed.
async function changedPixels() {
  const a = (await p.screenshot()).toString('base64');
  await p.waitForTimeout(1000);
  const b = (await p.screenshot()).toString('base64');
  return p.evaluate(
    async ([x, y]) => {
      const px = async (b64) => {
        const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
        const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
        c.drawImage(img, 0, 0);
        return c.getImageData(0, 0, img.width, img.height).data;
      };
      const [d1, d2] = [await px(x), await px(y)];
      let n = 0;
      for (let i = 0; i < d1.length; i += 4)
        if (d1[i] !== d2[i] || d1[i + 1] !== d2[i + 1] || d1[i + 2] !== d2[i + 2]) n++;
      return n;
    },
    [a, b],
  );
}
const memLine = async (proc) =>
  (await run(`free -m | sed -n 2p; for q in $(pidof ${proc}); do grep VmRSS /proc/$q/status; done`, 30000)).out
    .trim()
    .split('\n')
    .slice(-3)
    .join(' | ');

try {
  const net = `&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}`;
  if (MODE === 'cts') {
    // the deqp-vk package reaches the guest through a picked device folder (OPFS stands in for the picker)
    await p.addInitScript(() => {
      window.showDirectoryPicker = async () => {
        const r = await navigator.storage.getDirectory();
        return r.getDirectoryHandle('cts', { create: true });
      };
    });
  }
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel${VK ? '&vk=1' : ''}${WL ? '&wl=1' : ''}${net}`);
  await p.evaluate(() => {
    if (!w) $('start').click();
  });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  for (let i = 0; i < 20 && !(await run('echo READY$((40+2))', 20000)).out.includes('READY42'); i++)
    await p.waitForTimeout(2000);
  info.guest = last(
    (await run('uname -m; nproc; free -m | sed -n 2p; df -m / /root 2>/dev/null | tail -1', 30000)).out,
    4,
  );

  if (MODE === 'x86') {
    const add = await run(
      'cat /etc/apk/repositories | tr "\\n" " "; echo; apk info -e qemu-x86_64 || apk add -q -X https://dl-cdn.alpinelinux.org/alpine/v3.24/community ' +
        'qemu-x86_64 lua5.4 2>&1 | tail -2; apk add -q lua5.4 2>&1 | tail -1; command -v qemu-x86_64 && qemu-x86_64 --version | head -1; command -v ' +
        'qemu-x86_64 >/dev/null; echo RC=$?',
      300000,
    );
    ok('qemu-x86_64 in the guest', /RC=0/.test(add.out), `${add.s} s ${last(add.out, 5)}`);
    const a64 = await run(
      'mkdir -p /root/a64 && apk --arch aarch64 --root /root/a64 --initdb --allow-untrusted --no-scripts --repositories-file /dev/null -X ' +
        'https://dl-cdn.alpinelinux.org/alpine/v3.24/main add -q musl lua5.4 2>&1 | tail -3; /root/a64/lib/ld-musl-aarch64.so.1 --library-path ' +
        '/root/a64/usr/lib:/root/a64/lib /root/a64/usr/bin/lua5.4 -v && echo RC=0',
      600000,
    );
    ok('aarch64 Alpine Lua sysroot (not the catalog wasm)', /RC=0/.test(a64.out), last(a64.out, 2));
    const root86 = await run(
      'mkdir -p /root/x86 && apk --arch x86_64 --root /root/x86 --initdb --allow-untrusted --no-scripts --repositories-file /dev/null -X ' +
        'https://dl-cdn.alpinelinux.org/alpine/v3.24/main add -q musl busybox lua5.4 2>&1 | tail -3; ls /root/x86/usr/bin/lua5.4 /root/x86/bin/busybox ' +
        '&& echo RC=0',
      600000,
    );
    ok(
      'x86-64 Alpine sysroot (musl, busybox, lua5.4)',
      /RC=0/.test(root86.out),
      `${root86.s} s ${last(root86.out, 2)}`,
    );
    info.binfmt = last(
      (
        await run(
          'cat /root/x86/etc/apk/arch; for f in /root/x86/bin/busybox.static /root/x86/bin/busybox /root/x86/usr/bin/lua5.4 /bin/busybox; do [ -e $f ] ' +
            '&& echo $f e_machine=$(od -An -tx1 -j18 -N2 $(readlink -f $f) | tr -d " "); done; ls /proc/sys/fs/binfmt_misc | tr "\\n" " "; echo; for b ' +
            'in /proc/sys/fs/binfmt_misc/*; do [ -f $b ] && grep -H -E "^interpreter|^enabled" $b; done 2>/dev/null | head -8; /root/x86/bin/busybox ' +
            'echo DIRECT-OK 2>&1 | tail -1',
          30000,
        )
      ).out,
      14,
    );
    ok('the sysroot is x86-64 (ELF e_machine 3e00)', /lua5.4 e_machine=3e00/.test(info.binfmt), info.binfmt);
    info.which = last(
      (
        await run(
          'for c in lua5.4 busybox sha256sum qemu-x86_64; do p=$(command -v $c); echo "$c=$p $(od -An -c -N4 $(readlink -f $p) | tr -d " ") $(od -An ' +
            '-tx1 -j18 -N2 $(readlink -f $p) | tr -d " ")"; done; cat /proc/sys/fs/binfmt_misc/x86_64 | head -3',
          30000,
        )
      ).out,
      8,
    );
    // the engine's own x86-64 path (binfmt, /etc/kw-qemu) next to Alpine's qemu-x86_64 package
    const direct = await timed(
      'D',
      `/root/x86/usr/bin/lua5.4 -e ${'"local function f(n) if n<2 then return n end return f(n-1)+f(n-2) end print(f(27))"'}`,
      900000,
    );
    info.binfmtFib27 = `${direct.ms} ms ${last(direct.out, 2)}`;
    const Q = 'qemu-x86_64 -L /root/x86',
      L64 =
        '/root/a64/lib/ld-musl-aarch64.so.1 --library-path /root/a64/usr/lib:/root/a64/lib /root/a64/usr/bin/lua5.4';
    const fib = (k) => `"local function f(n) if n<2 then return n end return f(n-1)+f(n-2) end print(f(${k}))"`;
    const rows = [];
    for (const [name, a, x] of [
      ['lua fib(27) wasm (catalog)', `/usr/local/bin/lua5.4 -e ${fib(27)}`, null],
      ['lua fib(32) wasm (catalog)', `/usr/local/bin/lua5.4 -e ${fib(32)}`, null],
      ['lua fib(27)', `${L64} -e ${fib(27)}`, `${Q} /root/x86/usr/bin/lua5.4 -e ${fib(27)}`],
      ['lua fib(32)', `${L64} -e ${fib(32)}`, `${Q} /root/x86/usr/bin/lua5.4 -e ${fib(32)}`],
      [
        'busybox sha256 32 MB',
        'dd if=/dev/zero bs=1M count=32 2>/dev/null | busybox sha256sum',
        `dd if=/dev/zero bs=1M count=32 2>/dev/null | ${Q} /root/x86/bin/busybox sha256sum`,
      ],
      [
        'busybox start x50',
        'for i in $(seq 50); do busybox true; done',
        `for i in $(seq 50); do ${Q} /root/x86/bin/busybox true; done`,
      ],
    ]) {
      const ra = await timed('A', a),
        rx = x ? await timed('X', x, 1500000) : { ms: null, out: '', rc: true };
      if (!x) {
        rows.push({ name, ms: ra.ms });
        console.log(name, ra.ms, last(ra.out, 1));
        continue;
      }
      const want =
        { 'lua fib(27)': '196418', 'lua fib(32)': '2178309' }[name.replace(/ wasm.*/, '')] ||
        { 'lua fib(27)': '196418', 'lua fib(32)': '2178309' }[name];
      if (want)
        ok(
          `${name} prints ${want} on both`,
          ra.out.includes(want) && rx.out.includes(want),
          `aarch64: ${last(ra.out, 2)} / x86-64: ${last(rx.out, 2)}`,
        );
      rows.push({
        name,
        aarch64ms: ra.ms,
        x86ms: rx.ms,
        slower: ra.ms && rx.ms ? Math.round((rx.ms / ra.ms) * 10) / 10 : null,
      });
      console.log(name, ra.ms, rx.ms, last(rx.out, 1));
      ok(`${name} runs as x86-64 under qemu`, rx.rc && rx.ms !== null, `aarch64 ${ra.ms} ms, x86-64 ${rx.ms} ms`);
    }
    info.table = JSON.stringify(rows);
    await run('rm -rf /root/x86 /root/a64; apk del -q qemu-x86_64; echo RC=$?', 120000);
  }

  if (MODE === 'zink') {
    const add = await apkAdd('vulkan-loader vulkan-tools mesa-dri-gallium mesa-egl mesa-gles mesa-utils mesa-demos');
    ok('apk add mesa (zink) + demos', /RC=0/.test(add.out), `${add.s} s ${last(add.out, 1)}`);
    info.size = last(
      (
        await run(
          'apk info -s mesa mesa-dri-gallium mesa-utils mesa-demos 2>/dev/null | paste - - - | tr -s " "',
          30000,
        )
      ).out,
      6,
    );
    const egl = await run(
      'EGL_PLATFORM=surfaceless GALLIUM_DRIVER=zink timeout 120 eglinfo -B -p surfaceless 2>&1 | grep -iE "renderer|version string|zink|error|fail" | head -8',
      200000,
    );
    info.eglZink = last(egl.out, 8);
    ok(
      'Zink on kwvk gives a GL renderer (eglinfo surfaceless)',
      /zink/i.test(egl.out) && /kwvk|WebGPU/i.test(egl.out),
      info.eglZink,
    );
    info.eglOverride = last(
      (
        await run(
          'EGL_PLATFORM=surfaceless MESA_LOADER_DRIVER_OVERRIDE=zink GALLIUM_DRIVER=zink timeout 120 eglinfo -B -p surfaceless 2>&1 | grep -iE ' +
            '"renderer|error|fail" | head -4',
          200000,
        )
      ).out,
      4,
    );
    // GL-ZINK (W7): what Zink says before it gives up (first missing feature), and what kwvk offers
    // GL-ZINK: Alpine has no Vulkan validation layer, so print Mesa's own list of missing Zink requirements, whole (one line per run)
    const why = await run(
      'EGL_PLATFORM=surfaceless GALLIUM_DRIVER=zink timeout 120 eglinfo -B -p surfaceless 2>&1 | tr -d "\\n" | grep -oE "base Zink ' +
        'requirements:.{0,1500}" | head -1',
      200000,
    );
    info.zinkWhy = why.out.replace(/\s+/g, ' ').trim().slice(0, 1500);
    console.log('ZINKWHY', info.zinkWhy);
    info.kwvk = last(
      (
        await run(
          'vulkaninfo --summary 2>&1 | grep -iE "deviceName|driverName|apiVersion|conformance" | head -6; vulkaninfo 2>/dev/null | grep -ciE ' +
            '"VK_(KHR|EXT)_[a-z0-9_]+ *: extension" ; vulkaninfo 2>/dev/null | grep -iE "robustness|nullDescriptor" | head -4',
          120000,
        )
      ).out,
      12,
    );
    console.log('KWVK', info.kwvk);
    info.eglDefault = last(
      (await run('timeout 120 eglinfo -B -p surfaceless 2>&1 | grep -iE "renderer|version string" | head -4', 200000))
        .out,
      4,
    );
    // noise floor: pixels that change with no window open (cursor, meters); a drawing window must change more
    info.idlePixels = await changedPixels();
    console.log('IDLE pixels changed in 1 s with no window:', info.idlePixels);
    // windows: vkcube (Vulkan, the path's ceiling), es2gears_wayland on zink and on llvmpipe
    for (const [k, cmd, proc] of [
      ['vkcube', 'wland vkcube', 'vkcube'],
      ['gearsZink', 'wland env GALLIUM_DRIVER=zink es2gears_wayland', 'es2gears_wayland'],
      // GL-ZINK: EGL picks kopper (Vulkan swapchain) only when the loader is told zink; GALLIUM_DRIVER alone takes drisw
      ['gearsKopper', 'wland env MESA_LOADER_DRIVER_OVERRIDE=zink es2gears_wayland', 'es2gears_wayland'],
      ['gearsLlvmpipe', 'wland env LIBGL_ALWAYS_SOFTWARE=1 es2gears_wayland', 'es2gears_wayland'],
      [
        'gearsZinkNoVsync',
        'wland env GALLIUM_DRIVER=zink vblank_mode=0 es2gears_wayland -swapinterval 0',
        'es2gears_wayland',
      ],
    ]) {
      const st = await openWindow(cmd, 120);
      const fps = st && st.windows > 0 ? await rate(20) : null;
      const changed = st && st.windows > 0 ? await changedPixels() : 0;
      if (st && st.windows > 0)
        await p.screenshot({ path: path.join(process.env.SHOT_DIR || os.tmpdir(), `zink-${k}.png`) });
      // the page's vk meter: a row on Zink must show Vulkan submits; a silent fallback to llvmpipe has none
      const meter =
        st && st.windows > 0
          ? await p.evaluate(() => (document.body.innerText.match(/vk [\d.]+ fps · [^\n]*draws/) || [''])[0])
          : '';
      const submits = Number((meter.match(/([\d.]+) submits/) || [0, 0])[1]);
      const mem = await memLine(proc);
      const log = last((await run(`pkill ${proc}; sleep 2; tail -4 /tmp/app.log`, 30000)).out, 3);
      info[k] =
        `window ${st && st.windows > 0 ? 'yes' : 'no'}, ${changed} pixels changed in 1 s, ${fps} frames/s (CI), meter: ${meter || 'none'}, ${mem}, log: ${log}`;
      ok(`${k} opens a window`, st && st.windows > 0, info[k]);
      ok(
        `${k} draws (pixels change)`,
        changed > info.idlePixels + 500,
        `${changed} pixels changed in 1 s (idle ${info.idlePixels})`,
      );
      // a Zink row must run on Vulkan: a silent fallback to llvmpipe has no vk submits on the page's meter
      if (/Zink|Kopper/.test(k))
        ok(`${k} runs on Zink (vk submits > 0)`, submits > 0, meter || 'no vk meter: not on Vulkan');
      await p.waitForTimeout(3000);
    }
    // MESA-KOPPER: es2gears on Zink with the page's patched libEGL (vendor/mesa-egl, /usr/lib/inksoc/egl): kopper presents
    // on kwvk's swapchain. A new gating row: presents on the page's vk meter, GL_RENDERER "zink", and pixels above a tight
    // bar: 5x the run's empty window (a Zink row above that opened a window but showed no frames), at least idle + 500.
    {
      const k = 'gearsKopperEgl';
      const egl = await run(
        'for i in $(seq 60); do [ -e /usr/lib/inksoc/egl/libEGL.so.1 ] && break; sleep 1; done; ' +
          'ls -l /usr/lib/inksoc/egl/libEGL.so.1 /usr/lib/libgallium-26.1.6.so 2>&1 | sed "s/.* //"; ' +
          '[ -e /usr/lib/inksoc/egl/libEGL.so.1 ] && [ -e /usr/lib/libgallium-26.1.6.so ]; echo RC=$?',
        90000,
      );
      ok(
        `${k}: the page installed the Zink libEGL next to Alpine's libgallium 26.1.6`,
        /RC=0/.test(egl.out),
        last(egl.out, 3),
      );
      const st = await openWindow(
        'wland env LD_LIBRARY_PATH=/usr/lib/inksoc/egl MESA_LOADER_DRIVER_OVERRIDE=zink EGL_LOG_LEVEL=debug es2gears_wayland',
        120,
      );
      const open = !!(st && st.windows > 0);
      const fps = open ? await rate(20) : null;
      const changed = open ? await changedPixels() : 0;
      if (open) await p.screenshot({ path: path.join(process.env.SHOT_DIR || os.tmpdir(), `zink-${k}.png`) });
      const meter = open
        ? await p.evaluate(() => (document.body.innerText.match(/vk [\d.]+ fps · [^\n]*draws/) || [''])[0])
        : '';
      const presents = Number((meter.match(/vk ([\d.]+) fps/) || [0, 0])[1]);
      const mem = await memLine('es2gears_wayland');
      const lg = (
        await run('pkill es2gears_wayland; sleep 2; grep -m1 GL_RENDERER /tmp/app.log; tail -4 /tmp/app.log', 30000)
      ).out;
      // MESA-KOPPER diagnostic: which way the patched libEGL went (retry taken, kopper, No DRI config, fallback)
      const dbg = await run(
        'grep -viE "^\\[ *[0-9]" /tmp/app.log | grep -iE "libEGL|kopper|zink|dri|swrast|fallback|failed|error" | ' +
          'sed "s/0x[0-9a-f]*/0x/g" | sort | uniq -c | sort -rn | head -30',
        30000,
      );
      console.log('EGLDBG ' + k + ':', dbg.out.replace(/\s+/g, ' ').trim().slice(0, 2500));
      const renderer = (lg.match(/GL_RENDERER\s*=\s*([^\n]*)/) || ['', ''])[1].trim();
      const empty = Math.max(
        0,
        ...['gearsZink', 'gearsZinkNoVsync']
          .map((r) => Number(((info[r] || '').match(/(\d+) pixels changed/) || [0, -1])[1]))
          .filter((n) => n >= 0 && n <= info.idlePixels + 500),
      );
      const bar = Math.max(info.idlePixels + 500, 5 * empty);
      info[k] =
        `window ${open ? 'yes' : 'no'}, ${changed} pixels changed in 1 s (bar ${bar}: empty window ${empty}, idle ${info.idlePixels}), ` +
        `${fps} frames/s (CI; llvmpipe: ${(String(info.gearsLlvmpipe).match(/([\d.]+) frames\/s/) || ['', '?'])[1]}), ` +
        `meter: ${meter || 'none'}, GL_RENDERER: ${renderer || 'none'}, ${mem}, log: ${last(lg, 3)}`;
      console.log(k + ':', info[k]);
      ok(`${k} opens a window`, open, info[k]);
      ok(`${k} presents on the page (vk fps > 0)`, presents > 0, meter || 'no vk meter: not on Vulkan');
      ok(`${k} GL_RENDERER is zink`, /zink/i.test(renderer), renderer || 'no GL_RENDERER in the log');
      ok(`${k} draws above the tight bar`, changed > bar, `${changed} pixels changed in 1 s, bar ${bar}`);
      await p.waitForTimeout(3000);
    }
    // GL-ZINK: which Wayland buffer path Mesa's EGL takes with Zink (kopper = Vulkan swapchain, as vkcube; or DRI images)
    const wd = await run(
      'wland env MESA_LOADER_DRIVER_OVERRIDE=zink EGL_LOG_LEVEL=debug MESA_DEBUG=1 ZINK_DEBUG=validation timeout 10 es2gears_wayland > /tmp/wd.txt 2>&1; ' +
        'grep -oE "(zwp_linux_dmabuf_v1|zwp_linux_buffer_params_v1|zwp_linux_dmabuf_feedback_v1|wl_shm|wl_shm_pool|wl_drm|wp_[a-z_]+)@[0-9]+\\.[a-z_]+" ' +
        '/tmp/wd.txt | sed "s/@[0-9]*//" | sort | uniq -c | sort -rn | head -14; echo ---; ' +
        'grep -viE "^\\[ *[0-9]" /tmp/wd.txt | ' +
        'grep -iE "kopper|dri|swrast|fallback|libEGL|zink|failed|vk|error|screen" | sort | uniq -c | sort -rn | head -30; echo ---; ' +
        'vulkaninfo 2>/dev/null | grep -iE "VK_KHR_(wayland_surface|surface|swapchain)|VK_EXT_(image_drm_format_modifier|external_memory_dma_buf)|' +
        'VK_KHR_external_memory_fd" | sort -u | head -8',
      120000,
    );
    info.wlPath = wd.out.replace(/\s+/g, ' ').trim().slice(0, 2500);
    console.log('WLPATH', info.wlPath);
    info.vkErrs = vkErrs.size;
    for (const e of vkErrs) console.log('VKERR', e);
    await run('apk del -q mesa-demos mesa-utils mesa-dri-gallium vulkan-tools vulkan-loader; echo RC=$?', 120000);
  }

  if (MODE === 'cts') {
    const size = fs.statSync(CTS_TGZ).size;
    // put the package in OPFS from the page (fetched from this test's server), then mount it as /mnt/cts
    await p.evaluate(async (u) => {
      const r = await navigator.storage.getDirectory();
      const d = await r.getDirectoryHandle('cts', { create: true });
      const f = await (await d.getFileHandle('deqp-vk.tar.gz', { create: true })).createWritable();
      await (await fetch(u)).body.pipeTo(f);
    }, `/${CTS_TGZ}`);
    await p.evaluate(() => $('mount').click());
    await p.waitForFunction(() => mounted.has('/mnt/cts'), null, { timeout: 60000 });
    const add = await apkAdd('vulkan-loader vulkan-tools libstdc++ libgcc zlib libpng');
    const ex = await run(
      'cp /mnt/cts/deqp-vk.tar.gz /root/ && tar -C /root -xzf /root/deqp-vk.tar.gz && rm /root/deqp-vk.tar.gz && ls -la /root/deqp/deqp-vk && echo RC=0',
      900000,
    );
    info.ctsStart = last(
      (
        await run(
          'cd /root/deqp && ./deqp-vk --help 2>&1 | head -2; ./deqp-vk --deqp-case=dEQP-VK.info.device --deqp-log-filename=/tmp/i.qpa > /tmp/i.txt ' +
            '2>&1; echo rc=$?; tail -5 /tmp/i.txt; dmesg | tail -6; free -m | sed -n 2p; ulimit -v; vulkaninfo --summary 2>&1 | grep -E ' +
            '"deviceName|ERROR" | head -2',
          180000,
        )
      ).out,
      16,
    );
    console.log('ctsStart', info.ctsStart);
    ok(
      'deqp-vk in the guest',
      /RC=0/.test(ex.out) && /RC=0/.test(add.out),
      `${Math.round(size / 1048576)} MB package, ${ex.s} s`,
    );
    // groups: small, broad, and fast enough for a software GPU; each run writes its own log
    const groups = (
      process.env.CTS_GROUPS ||
      'dEQP-VK.api.smoke.*,dEQP-VK.api.info.*,dEQP-VK.api.version_check.*,dEQP-VK.api.device_init.*,dEQP-VK.memory.allocation.basic.*,' +
        'dEQP-VK.compute.pipeline.basic.*,dEQP-VK.ubo.single_basic_type.std140.*,dEQP-VK.draw.renderpass.simple_draw.*,' +
        'dEQP-VK.pipeline.monolithic.input_assembly.primitive_topology.triangle_list,dEQP-VK.glsl.arrays.constructor.*,' +
        'dEQP-VK.spirv_assembly.instruction.compute.opnop.*,' +
        'dEQP-VK.binding_model.shader_access.primary_cmd_buf.uniform_buffer.compute.single_descriptor.*,' +
        'dEQP-VK.synchronization.basic.fence.*,dEQP-VK.query_pool.occlusion_query.*'
    ).split(',');
    const tot = { pass: 0, fail: 0, ns: 0, warn: 0, other: 0 },
      per = [];
    for (const g of groups) {
      const r = await run(
        `cd /root/deqp && timeout 1500 ./deqp-vk --deqp-case='${g}' --deqp-log-images=disable ` +
          `--deqp-log-shader-sources=disable --deqp-log-filename=/tmp/q.qpa >/tmp/cts.txt 2>&1; ` +
          `echo RC=$?; grep -E "^ +(Passed|Failed|Not supported|Warnings|Waived):" /tmp/cts.txt | tr -s " " | tr "\\n" ";"; echo; ` +
          `grep -B1 -E "^ *Fail|Crash|Timeout" /tmp/cts.txt | grep -oE "dEQP-VK[^ ]+" | head -3 | tr "\\n" " "`,
        1700000,
      );
      const num = (k) => {
        const m = new RegExp(`${k}: (\\d+)/`).exec(r.out);
        return m ? +m[1] : 0;
      };
      const row = {
        g,
        pass: num('Passed'),
        fail: num('Failed'),
        ns: num('Not supported'),
        warn: num('Warnings'),
        s: r.s,
        rc: (/RC=(\d+)/.exec(r.out) || [])[1],
      };
      if (!row.pass && !row.fail && !row.ns) row.tail = last(r.out, 2);
      per.push(row);
      for (const k of ['pass', 'fail', 'ns', 'warn']) tot[k] += row[k];
      console.log('CTS', JSON.stringify(row));
    }
    const ran = tot.pass + tot.fail;
    info.cts =
      `${tot.pass} passed, ${tot.fail} failed, ${tot.ns} not supported, ${tot.warn} warnings; ` +
      `pass rate of supported = ${ran ? Math.round((tot.pass / ran) * 1000) / 10 : 0}%`;
    info.ctsGroups = JSON.stringify(per);
    ok('the CTS subset ran on kwvk', ran > 0, info.cts);
    await run('rm -rf /root/deqp; apk del -q vulkan-loader; echo RC=$?', 120000);
  }

  if (MODE === 'game') {
    const G = {
      gzdoom: {
        pkgs: 'gzdoom freedoom',
        proc: 'gzdoom',
        runs: [
          [
            'vulkan',
            'wland env SDL_VIDEODRIVER=wayland gzdoom -iwad $(find / -name "freedoom1.wad" 2>/dev/null | head -1) +vid_preferbackend 1 +vid_fps 1',
          ],
          [
            'gl-zink',
            'wland env SDL_VIDEODRIVER=wayland GALLIUM_DRIVER=zink gzdoom -iwad $(find / -name "freedoom1.wad" 2>/dev/null | head -1) ' +
              '+vid_preferbackend 0 +vid_fps 1',
          ],
        ],
      },
      luanti: {
        pkgs: 'luanti luanti-voxelibre mesa-dri-gallium mesa-egl mesa-gles wayland-libs-egl wayland-libs-cursor libxkbcommon libdecor',
        proc: 'luanti',
        runs: [
          [
            'gl-zink',
            'wland env SDL_VIDEODRIVER=wayland GALLIUM_DRIVER=zink luanti --go --world /root/ciworld --gameid voxelibre --name ci',
          ],
        ],
      },
      stk: {
        pkgs: 'supertuxkart supertuxkart-data mesa-dri-gallium mesa-egl mesa-gles wayland-libs-egl wayland-libs-cursor libxkbcommon libdecor',
        proc: 'supertuxkart',
        runs: [['gl-zink', 'wland env SDL_VIDEODRIVER=wayland GALLIUM_DRIVER=zink supertuxkart --benchmark']],
      },
    }[GAME];
    const before = (await run('df -m /root | tail -1', 30000)).out;
    const add = await apkAdd(`vulkan-loader mesa-vulkan-layers ${G.pkgs}`, 2400000);
    const after = (
      await run('df -m /root | tail -1; apk info -s ' + G.pkgs + ' 2>/dev/null | paste - - - | tr -s " "', 30000)
    ).out;
    info.install = `${add.s} s; ${last(after, 4)}`;
    ok(`apk add ${G.pkgs}`, /RC=0/.test(add.out), info.install);
    info.dfBefore = last(before, 1);
    for (const [k, cmd] of G.runs) {
      const t0 = Date.now();
      const st = await openWindow(cmd, 300);
      const open = st && st.windows > 0;
      const startS = Math.round((Date.now() - t0) / 1000);
      const fps = open ? await rate(30) : null;
      const shot = path.join(process.env.SHOT_DIR || os.tmpdir(), `game-${GAME}-${k}.png`);
      await p.screenshot({ path: shot });
      const mem = await memLine(G.proc);
      const log = last((await run(`pkill ${G.proc}; sleep 3; tail -6 /tmp/app.log`, 30000)).out, 4);
      info[`${GAME}-${k}`] =
        `window ${open ? 'yes' : 'no'} after ${startS} s, ${fps} frames/s (CI), ${mem}, log: ${log}`;
      ok(`${GAME} ${k} opens a window`, open, info[`${GAME}-${k}`]);
      await p.waitForTimeout(3000);
    }
    await run(`apk del -q ${G.pkgs}; rm -rf /root/ciworld; echo RC=$?`, 300000);
  }
} catch (e) {
  err = String((e && e.message) || e);
  console.log('ERROR', err);
}
const pass = !err && checks.length > 0 && checks.every((c) => c.pass);
console.log('\n=== SUMMARY ===');
console.log(
  `${TAG} EXE-WEB measure ${MODE}${MODE === 'game' ? ' ' + GAME : ''}: ${pass ? 'OK' : 'FAIL'} ` +
    `(${checks.filter((c) => c.pass).length}/${checks.length} checks${err ? ', error: ' + err : ''})`,
);
for (const [k, v] of Object.entries(info)) console.log(`${k}: ${v}`);
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
await ctx.close();
srv.close();
process.exit(pass ? 0 : 1);
