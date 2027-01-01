// DX9 step 1 (docs/briefs/DX9.md), measurement only: the product's winefex-setup (small disk: Direct3D 9, WineD3D and
// OpenGL now stay), Mesa Zink on kwvk (GL version and the extensions WineD3D reads), then a tiny Direct3D 9 program
// (tests/dx9/d3d9clear.c: clear + one triangle + read back + present) through Wine's WineD3D -> OpenGL on the Wayland
// driver, on Zink (kwvk -> WebGPU) and on llvmpipe (CPU), 64-bit (ARM64EC) and 32-bit (WoW64).
// Harness copied from tests/x86-lse2/la-x.mjs (local Alpine mirror + Wisp relay; files at http://mirror.test/files/).
// usage (repository root): BROWSER=webkit|chromium FILES=DIR(d3d9clear64.exe, d3d9clear32.exe) CACHE=DIR
//   QUERY='&data=0&mem=4096&vk=1&wl=1' PW=.../playwright WS=.../ws node tests/dx9/d9-page.mjs
//   SKIP_D3D9=1 skips the D3D9 rows; ZINK_ROW_S=N stops each Zink D3D9 row after N s (default 180).
//   DXVK=1 (item DXVK-D3D9-TRY): only kwvk's features, winefex-setup, then the sample with DXVK 1.10.3's d3d9.dll (not
//   committed: FILES also holds dxvk64-d3d9.dll and dxvk32-d3d9.dll from the release tarball) as a native override next
//   to each exe, on kwvk, 64-bit and 32-bit, with DXVK_LOG_LEVEL=info, VK_LOADER_DEBUG=error,warn and Wine's +vulkan.
//   DXVK_ROW_S=N stops each row after N s (default 100). KWVK_ICD_GZ=FILE serves FILE as the guest ICD (a probe build).
//   PHONE=1 (item DX9-PHONE): only the owner's device check, the product's commands as typed on the phone:
//   winefex-setup, then `winefex-test d3d9` (it fetches winefex/d3d9clear.tar.gz from the page's server with dl site:,
//   adds mesa-dri-gallium, sets Wine's Wayland driver, runs both samples on llvmpipe), then once more (writes nothing).
// KWVK-GUEST-FIND: rows vk-before and vulkaninfo fail when vulkaninfo names no kwvk device (before Wine; after
// winefex-setup + mesa-add). Ends with === SUMMARY ===.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const root = process.cwd();
const { serve, openInkShell } = await import('../x86-lse2/lib/page.mjs');
const req = createRequire(import.meta.url);
const pw = req(process.env.PW || 'playwright');
const { WebSocketServer } = req(process.env.WS || 'ws');
const WK = process.env.BROWSER === 'webkit',
  TAG = WK ? '[container-WebKit]' : '[container-Chromium]';
const FILES = process.env.FILES,
  CACHE = process.env.CACHE;
const MIR = +(process.env.PORT0 || 8371),
  RELAY = MIR + 1;
const DL = 'https://dl-cdn.alpinelinux.org';
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

// ---- caching mirror: /alpine/... -> dl-cdn (cached in CACHE), /files/x -> FILES/x
const busy = new Map();
const get = (u) => {
  const f = path.join(CACHE, u.replace(/\W+/g, '_'));
  const idx = /APKINDEX/.test(u);
  if (fs.existsSync(f) && !idx) return Promise.resolve(f);
  if (fs.existsSync(f) && idx && Date.now() - fs.statSync(f).mtimeMs < 6 * 3600e3) return Promise.resolve(f);
  if (!busy.has(u))
    busy.set(
      u,
      (async () => {
        for (let k = 1; ; k++) {
          try {
            const r = await fetch(DL + u, { signal: AbortSignal.timeout(600000) });
            if (r.status === 404) return null;
            if (!r.ok) throw new Error('HTTP ' + r.status);
            fs.writeFileSync(f + '.t', Buffer.from(await r.arrayBuffer()));
            fs.renameSync(f + '.t', f);
            return f;
          } catch (e) {
            log(`MIRROR ${u} try ${k}: ${String(e).slice(0, 100)}`);
            if (k >= 4) return null;
            await new Promise((r) => setTimeout(r, 3000 * k));
          }
        }
      })().finally(() => busy.delete(u)),
    );
  return busy.get(u);
};
let mirBytes = 0;
http
  .createServer(async (q, s) => {
    const u = decodeURIComponent(new URL(q.url, 'http://x').pathname);
    let f = null;
    if (u.startsWith('/files/') && !u.includes('..')) {
      const p = path.join(FILES, u.slice(7));
      if (fs.existsSync(p)) f = p;
    } else if (/^\/alpine\/[\w./+~%-]+$/.test(u) && !u.includes('..')) f = await get(u);
    if (!f) {
      s.writeHead(404);
      s.end();
      return;
    }
    const n = fs.statSync(f).size;
    mirBytes += n;
    s.writeHead(200, { 'content-length': n });
    fs.createReadStream(f).pipe(s);
  })
  .listen(MIR, '127.0.0.1');
// ---- Wisp v1 relay: only mirror.test:80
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
// test only: the page may use a local ws:// relay (as tests/pkg-sweep.mjs)
const ukr = fs.readFileSync(path.join(root, 'uk-relay.js'), 'utf8'),
  a = "u.protocol !== 'wss:' || !u.hostname";
if (ukr.split(a).length !== 2) throw new Error('uk-relay.js relay check not found');
const env0 = fs.readFileSync(path.join(root, 'uk-env.js'), 'utf8'),
  ea = "return w.map((x) => ' kwemu.' + x).join('');";
if (process.env.ISA && env0.split(ea).length !== 2) throw new Error('uk-env.js kwemuArgs not found');
const extra = process.env.ISA
  ? { '/uk-env.js': env0.replace(ea, () => ea.replace(".join('')", `.join('') + ' kw.isa=${process.env.ISA}'`)) }
  : {};
if (process.env.KWVK_ICD_GZ) extra['/vendor/kwvk-icd/libvulkan_kw.so.gz'] = fs.readFileSync(process.env.KWVK_ICD_GZ);
const srv = await serve({
  root,
  overrides: {
    ...extra,
    '/uk-relay.js': ukr.replace(
      a,
      () => "(u.protocol !== 'wss:' && !(u.protocol === 'ws:' && u.hostname === 'localhost')) || !u.hostname",
    ),
  },
});

// ---- browser RSS (all processes under this Node process) and the largest map count of one of them
const me = process.pid;
function sample() {
  const kids = new Map(),
    kb = new Map();
  for (const line of execFileSync('ps', ['-eo', 'pid=,ppid=,rss='], { encoding: 'utf8' }).split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/);
    if (!m) continue;
    kb.set(+m[1], +m[3]);
    if (!kids.has(+m[2])) kids.set(+m[2], []);
    kids.get(+m[2]).push(+m[1]);
  }
  let rss = 0,
    maps = 0;
  for (const todo = [me]; todo.length; ) {
    const q = todo.pop();
    if (q !== me) {
      rss += kb.get(q) || 0;
      try {
        maps = Math.max(maps, fs.readFileSync(`/proc/${q}/maps`, 'utf8').split('\n').length - 1);
      } catch {}
    }
    todo.push(...(kids.get(q) || []));
  }
  return { rss: Math.round(rss / 1024), maps };
}
let peak = { rss: 0, maps: 0 },
  cur = { rss: 0, maps: 0 };
const timer = setInterval(() => {
  try {
    cur = sample();
    peak.rss = Math.max(peak.rss, cur.rss);
    peak.maps = Math.max(peak.maps, cur.maps);
  } catch {}
}, 1000);

// persistent context: the site gets the disk-based storage quota (an incognito context's quota is small)
const UDD = fs.mkdtempSync(path.join(process.env.UDD_BASE || '/tmp', 'wa-'));
// Chromium: WebGPU on SwiftShader, as the gl-zink workflow (headed under Xvfb when HEADED=1); WebKit's Linux build has none
const pctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(UDD, {
  viewport: { width: 1100, height: 760 },
  ...(WK
    ? {}
    : {
        headless: process.env.HEADED !== '1',
        args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'],
      }),
});
if (process.env.CPUS)
  await pctx.addInitScript((n) => {
    try {
      localStorage.setItem('uk-machine', JSON.stringify({ cpus: n }));
    } catch {}
  }, +process.env.CPUS);
const browser = {
  newContext: async () => pctx,
  close: async () => {
    await pctx.close().catch(() => {});
    fs.rmSync(UDD, { recursive: true, force: true });
  },
};
const h = await openInkShell(browser, {
  url: srv.url,
  query: `?engine=unkernel&wisp=${encodeURIComponent(`ws://localhost:${RELAY}/`)}${process.env.QUERY || ''}`,
  log: (k, d) => /crash|pageerror/.test(k) && log(k, String(d).slice(0, 200)),
});
const res = [];
async function step(name, cmd, ms = 600000, lines = 40) {
  if (h.crashed) {
    res.push({ name, rc: null, why: 'page crashed earlier' });
    log(`SKIP ${name}`);
    return null;
  }
  peak = { ...cur };
  const before = { ...cur };
  const r = await h.run(cmd, ms);
  const row = {
    name,
    rc: r.rc,
    s: +(r.ms / 1000).toFixed(1),
    rss0: before.rss,
    rssPeak: peak.rss,
    rss1: cur.rss,
    mapsPeak: peak.maps,
    why: r.why || '',
  };
  res.push(row);
  log(
    `STEP ${name} rc=${r.rc} ${row.s}s RSS ${before.rss}->${peak.rss} MB (end ${cur.rss}) maps peak ${peak.maps} ${row.why}`,
  );
  console.log(
    (r.stdout || r.tail || '')
      .split('\n')
      .slice(-lines)
      .map((l) => '  | ' + l)
      .join('\n'),
  );
  return r;
}
let t0 = Date.now();
const pl = await h.pageLoaded();
const lb = await h.linuxBooted(300000);
log(`page ${pl.ok} ${pl.ms} ms; linux ${lb.ok} ${lb.ms} ms ${lb.why || ''}; RSS ${cur.rss} MB maps ${cur.maps}`);
if (!lb.ok) {
  console.log('=== SUMMARY ===\nFAIL boot');
  process.exit(1);
}
const M = 'http://mirror.test/alpine';
await step(
  'info',
  `cat /etc/apk/repositories; cat /run/inksoc-room 2>/dev/null; df -m / /data | tail -2; free -m | head -2; nproc; uname -m`,
  60000,
);
await step(
  'repos',
  `cp /etc/apk/repositories /tmp/repos.orig; printf '${M}/v3.24/main\\n${M}/v3.24/community\\n' > /etc/apk/repositories; apk update 2>&1 | tail -3`,
  300000,
);
function summary(what) {
  clearInterval(timer);
  console.log(`=== SUMMARY === ${TAG} ${what} total ${Math.round((Date.now() - t0) / 1000)} s`);
  let bad = 0;
  for (const r of res) {
    if (r.rc !== 0) bad++;
    console.log(
      `${r.rc === 0 ? 'OK  ' : 'FAIL'} ${r.name} rc=${r.rc} ${r.s ?? '-'} s, RSS ${r.rss0}->${r.rssPeak} MB ${r.why || ''}`,
    );
  }
  console.log(`RESULT ${bad ? 'FAIL' : 'OK'} ${res.length - bad}/${res.length} steps`);
  return bad;
}
if (process.env.PHONE) {
  await step(
    'winefex-setup',
    's=$(date +%s); winefex-setup > /tmp/ws.log 2>&1; r=$?; tail -4 /tmp/ws.log; echo rc=$r wall_s=$(( $(date +%s) - s )); [ $r = 0 ]',
    3600000,
  );
  // each sample run stops after 120 s here (the phone's default is 900 s); the second run must write nothing
  const D9 = 'df -m / | tail -1; WINEFEX_D9_S=120 winefex-test d3d9; r=$?; df -m / | tail -1; [ $r = 0 ]';
  const r1 = await step('winefex-test-d3d9', D9, 330000);
  if (r1?.rc === 0) await step('winefex-test-d3d9-again', D9, 330000);
  const bad = summary('DX9-PHONE');
  await h.close();
  await browser.close();
  srv.close();
  process.exit(bad ? 1 : 0);
}
if (process.env.DXVK) {
  // the DXVK 1.10.3 D3D9 features (src/d3d9/d3d9_device.cpp GetDeviceFeatures) as kwvk reports them in this browser
  await step(
    'vk-features',
    'apk add vulkan-loader vulkan-tools 2>&1 | tail -1; vulkaninfo --summary 2>&1 | grep -iE "deviceName|driverName|apiVersion" | head -4; ' +
      'vulkaninfo 2>/dev/null | grep -E "^\\s+(geometryShader|robustBufferAccess|shaderStorageImageWriteWithoutFormat|fillModeNonSolid|' +
      'shaderCullDistance|occlusionQueryPrecise|multiViewport|depthClamp|textureCompressionBC|shaderClipDistance|imageCubeArray|' +
      'depthBiasClamp|sampleRateShading|independentBlend|fullDrawIndexUint32|hostQueryReset)\\s+=" | sort -u | tr -s " " | paste -sd" "; ' +
      'vulkaninfo 2>/dev/null | grep -oE "VK_(KHR|EXT)_[a-z0-9_]+" | sort -u | paste -sd" "; ' +
      'vulkaninfo --summary 2>/dev/null | grep -qiE "deviceName *= *.*kwvk"',
    600000,
    60,
  );
  await step(
    'winefex-setup',
    's=$(date +%s); winefex-setup > /tmp/ws.log 2>&1; r=$?; tail -3 /tmp/ws.log; echo rc=$r wall_s=$(( $(date +%s) - s )); ' +
      'ls /usr/lib/wine/*/winevulkan* /usr/lib/wine/*/vulkan-1.dll 2>&1 | paste -sd" "; [ $r = 0 ]',
    3600000,
  );
  await step(
    'dxvk-files',
    'mkdir -p /tmp/d9/x64 /tmp/d9/x32 && cd /tmp/d9 && F=http://mirror.test/files && ' +
      'wget -q -O x64/d3d9clear64.exe $F/d3d9clear64.exe && wget -q -O x64/d3d9.dll $F/dxvk64-d3d9.dll && ' +
      'wget -q -O x32/d3d9clear32.exe $F/d3d9clear32.exe && wget -q -O x32/d3d9.dll $F/dxvk32-d3d9.dll && sha256sum x*/*; ' +
      `WINEDEBUG=-all wine reg add 'HKCU\\Software\\Wine\\Drivers' /v Graphics /d wayland /f; WINEDEBUG=-all wineserver -w; cd ~`,
    600000,
  );
  for (const b of ['64', '32']) {
    const d = `/tmp/d9/x${b}`;
    await step(
      `dxvk-${b}`,
      `cd ${d}; s=$(date +%s); wland env WINEDLLOVERRIDES=d3d9=n DXVK_LOG_LEVEL=info DXVK_LOG_PATH=${d} ` +
        'VK_LOADER_DEBUG=error,warn WINEDEBUG=err+all,fixme-all,+vulkan,+loaddll ' +
        `timeout -s KILL ${process.env.DXVK_ROW_S || 100} wine d3d9clear${b}.exe 10 > run.log 2>&1; ` +
        'r=$?; echo rc=$r wall_s=$(( $(date +%s) - s )) log_lines=$(wc -l < run.log); grep -E "^d3d9" run.log; ' +
        'echo "-- loaddll"; grep -E "loaddll" run.log | grep -iE "d3d9|vulkan|dxgi" | sed "s/^[0-9a-f]*://" | cut -c1-160 | awk \'!s[$0]++\' | head -8; ' +
        'echo "-- DXVK log"; cat *_d3d9.log 2>/dev/null | grep -vE "^info:  +[a-zA-Z0-9]+ +: " | cut -c1-200 | head -120; ' +
        'echo "-- loader and errors"; grep -vE "trace:|^d3d9|loaddll" run.log | grep -ivE "^\\[(host|wayland)\\]" | ' +
        "cut -c1-200 | awk '!s[$0]++' | head -30; " +
        'echo "-- last +vulkan calls"; grep "trace:vulkan" run.log | sed "s/^[0-9a-f]*:[0-9a-f]*://" | cut -c1-200 | tail -25; ' +
        `wineserver -k 2>/dev/null; cd ~; grep -q "^d3d9 OK" ${d}/run.log`,
      (+(process.env.DXVK_ROW_S || 100) + 60) * 1000,
      150,
    );
  }
  const bad = summary('DXVK-D3D9-TRY');
  await h.close();
  await browser.close();
  srv.close();
  process.exit(bad ? 1 : 0);
}
const W = 'export WINEDEBUG=-all;';
const E = `-X ${M}/edge/main -X ${M}/edge/community`;
const KEYEXT =
  'GL_ARB_shader_texture_lod GL_EXT_gpu_shader4 GL_ARB_framebuffer_object GL_EXT_framebuffer_object ' +
  'GL_ARB_texture_non_power_of_two GL_ARB_occlusion_query GL_ARB_texture_mirror_clamp_to_edge GL_EXT_blend_equation_separate ' +
  'GL_EXT_blend_func_separate GL_ARB_draw_buffers GL_ARB_vertex_program GL_ARB_fragment_program GL_ARB_texture_float ' +
  'GL_EXT_transform_feedback GL_ARB_sampler_objects GL_ARB_polygon_offset_clamp GL_ARB_instanced_arrays GL_EXT_texture_sRGB';
// 0. KWVK-GUEST-FIND: kwvk before Wine (v3.24 loader, as tests/vk-on.mjs), so a later miss is known to come from the setup
const HASKW = 'vulkaninfo --summary 2>/dev/null | grep -qiE "deviceName *= *.*kwvk|driverName *= *.*kw"';
const VKDIAG =
  'apk list -I "vulkan-*" "mesa-vulkan*" 2>/dev/null | cut -d" " -f1 | paste -sd" "; ' +
  'ls /usr/share/vulkan/icd.d /etc/vulkan/icd.d 2>&1 | paste -sd" "; ' +
  'cat /usr/share/vulkan/icd.d/*kw*.json 2>/dev/null | tr -d "\\n "; echo; env | grep -E "^VK_" ; ' +
  'VK_LOADER_DEBUG=error,warn,driver vulkaninfo --summary 2>&1 | ' +
  'grep -iE "deviceName|driverName|apiVersion|ERROR|WARNING|Found|icd|kw" | cut -c1-200 | awk \'!s[$0]++\' | head -30';
await step('vk-before', `apk add vulkan-loader vulkan-tools 2>&1 | tail -1; ${VKDIAG}; ${HASKW}`, 600000);
// 1. the product's one command (small disk here: trims, but keeps the 13 Direct3D / OpenGL files)
await step(
  'winefex-setup',
  'df -m / | tail -1; s=$(date +%s); winefex-setup > /tmp/ws.log 2>&1; r=$?; tail -7 /tmp/ws.log; echo rc=$r wall_s=$(( $(date +%s) - s )); ' +
    'ls /usr/lib/wine/aarch64-windows/d3d9.dll /usr/lib/wine/aarch64-windows/wined3d.dll /usr/lib/wine/i386-windows/d3d9.dll ' +
    '/usr/lib/wine/i386-windows/opengl32.dll /usr/lib/wine/aarch64-windows/winewayland.drv; df -m / | tail -1; [ $r = 0 ]',
  3600000,
);
// 2. Mesa drivers (same edge Mesa as Wine pulled) + eglinfo + vulkaninfo
await step(
  'mesa-add',
  `apk add ${E} vulkan-loader vulkan-tools mesa-dri-gallium mesa-utils mesa-demos 2>&1 | tail -2; apk info -v mesa-dri-gallium 2>/dev/null; df -m / | tail -1`,
  1800000,
);
await step('vk-diag', VKDIAG, 300000);
// KWVK-GUEST-FIND: fails when the guest Vulkan loader no longer finds kwvk after winefex-setup + mesa-add
await step(
  'vulkaninfo',
  'vulkaninfo --summary 2>&1 | grep -iE "deviceName|driverName|apiVersion" | head -4; ' +
    'vulkaninfo 2>/dev/null | grep -E "^\\s+(geometryShader|robustBufferAccess|shaderStorageImageWriteWithoutFormat|fillModeNonSolid|' +
    'shaderCullDistance|occlusionQueryPrecise|multiViewport|depthClamp|textureCompressionBC|shaderClipDistance|logicOp|' +
    'vertexPipelineStoresAndAtomics|independentBlend|fullDrawIndexUint32|imageCubeArray|sampleRateShading|depthBiasClamp)\\s+=" | ' +
    'sort -u | tr -s " " | paste -sd" "; ' +
    HASKW,
  300000,
);
// 3. Zink on kwvk: the compat profile WineD3D gets, and the extensions it reads
for (const [n, env] of [
  ['egl-zink', 'zink env EGL_PLATFORM=surfaceless'],
  ['egl-llvmpipe', 'env EGL_PLATFORM=surfaceless'],
]) {
  await step(
    n,
    `${env} timeout 120 eglinfo -p surfaceless > /tmp/${n}.txt 2>&1; ` +
      `grep -E "profile (renderer|version|shading)" /tmp/${n}.txt | head -8; ` +
      `sed -n '/OpenGL compatibility profile extensions:/,/^$/p' /tmp/${n}.txt | tr -s ', ' '\\n' | grep '^GL_' | sort -u > /tmp/${n}.ext; ` +
      `echo compat_ext_count=$(wc -l < /tmp/${n}.ext); for e in ${KEYEXT}; do grep -qx $e /tmp/${n}.ext && echo "has $e" || echo "NO  $e"; done | paste -sd" "`,
    300000,
  );
}
// 3b. the GL/EGL environment and eglinfo on each platform (run 2 [container-Chromium] 01/01 found libEGL could not load:
// the trim had removed libgallium-26.3.3.so, so Direct3DCreate9 returned NULL on every row)
await step(
  'diag-env',
  'cat /etc/profile.d/kw-gl.sh 2>/dev/null; wland env | grep -E "^(WAYLAND|XDG_RUNTIME|DISPLAY|LIBGL|GALLIUM|MESA|EGL|LD_|KWVK)" | sort; ' +
    'ls /usr/lib/wine/aarch64-unix | grep -E "wayland|x11|opengl|win32u"; ls /dev/dri 2>&1 | head -2; ' +
    'for p in surfaceless wayland; do for d in sw zink; do [ $d = zink ] && pre=zink || pre="env LIBGL_ALWAYS_SOFTWARE=1"; ' +
    'echo "-- eglinfo $p $d"; wland $pre timeout 60 eglinfo -B -p $p 2>&1 | ' +
    'grep -iE "version|renderer|error|fail|could|unable" | grep -v "^EGL client" | head -8; done; done',
  600000,
);
// 3c. KWVK-GUEST-FIND: Zink's own reason when it does not start on kwvk (a report: the row never fails; no ZINK_DEBUG=validation:
// Alpine has no validation layer, and Mesa then stops at "Failed to load validation layer")
await step(
  'zink-why',
  'cat "$(command -v zink)" 2>/dev/null | grep -v "^#" | head -8; ' +
    'for v in "zink" "env GALLIUM_DRIVER=zink MESA_LOADER_DRIVER_OVERRIDE=zink"; do echo "-- $v"; ' +
    'wland $v env EGL_PLATFORM=surfaceless MESA_LOG_LEVEL=debug LIBGL_DEBUG=verbose timeout 60 eglinfo -B -p surfaceless 2>&1 | ' +
    'grep -ivE "^\\[(host|vk|wayland)\\]" | grep -iE "zink|renderer|version string|error|fail|requir|missing|vk|device|driver" | ' +
    "cut -c1-240 | awk '!s[$0]++' | head -25; done; true",
  300000,
);
// 4. the D3D9 program through Wine's Wayland driver (GL through EGL), Zink and llvmpipe, 64-bit and 32-bit
await step(
  'd3d9-files',
  'mkdir -p /tmp/d9 && cd /tmp/d9 && wget -q http://mirror.test/files/d3d9clear64.exe http://mirror.test/files/d3d9clear32.exe && ls -la; ' +
    `${W} wine reg add 'HKCU\\Software\\Wine\\Drivers' /v Graphics /d wayland /f; ${W} wineserver -w; cd ~`,
  600000,
);
for (const [n, pre, exe] of process.env.SKIP_D3D9
  ? []
  : [
      // llvmpipe first: in run 3 [container-Chromium] 01/01 the first Zink row hung > 15 min (Zink: vkCreateInstance
      // VK_ERROR_INCOMPATIBLE_DRIVER in eglinfo) and the llvmpipe rows never ran; each row now stops after 180 s
      ['d3d9-llvmpipe-64', 'env LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe', 'd3d9clear64'],
      ['d3d9-llvmpipe-32', 'env LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe', 'd3d9clear32'],
      ['d3d9-zink-64', 'zink', 'd3d9clear64'],
      ['d3d9-zink-32', 'zink', 'd3d9clear32'],
    ]) {
  await step(
    n,
    `cd /tmp/d9; s=$(date +%s); wland ${pre} env WINEDEBUG=err+all,fixme-all,warn+d3d,warn+wgl,warn+waylanddrv,warn+opengl ` +
      `timeout -s KILL ${/zink/.test(n) ? process.env.ZINK_ROW_S || 180 : 180} wine ${exe}.exe 60 > /tmp/d9/${n}.log 2>&1; ` +
      `r=$?; echo rc=$r wall_s=$(( $(date +%s) - s )); ` +
      `grep -E "^d3d9" /tmp/d9/${n}.log; grep -E "err:|warn:(d3d|wgl|waylanddrv|opengl)" /tmp/d9/${n}.log | ` +
      `grep -vE "display_funcs_init|winemenubuilder|windowscodecs" | ` +
      `cut -c1-220 | sed "s/^[0-9a-f]*://" | awk '!seen[$0]++' | head -20; ` +
      `wineserver -k 2>/dev/null; cd ~; grep -q "^d3d9 OK" /tmp/d9/${n}.log`,
    300000,
  );
}
await step('disk', 'df -m / | tail -1; du -sm ~/.wine /usr/lib/wine 2>/dev/null; free -m | head -2', 120000);
clearInterval(timer);
console.log(
  `=== SUMMARY === ${TAG} DX9 step 1 total ${Math.round((Date.now() - t0) / 1000)} s, mirror served ${Math.round(mirBytes / 1e6)} MB`,
);
let bad = 0;
for (const r of res) {
  if (r.rc !== 0) bad++;
  console.log(
    `${r.rc === 0 ? 'OK  ' : 'FAIL'} ${r.name} rc=${r.rc} ${r.s ?? '-'} s, RSS ${r.rss0}->${r.rssPeak} MB ${r.why || ''}`,
  );
}
console.log(`RESULT ${bad ? 'FAIL' : 'OK'} ${res.length - bad}/${res.length} steps`);
await h.close();
await browser.close();
srv.close();
process.exit(0);
