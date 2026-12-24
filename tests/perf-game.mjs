// Item PERF-GAME (owner 21/12: "medir tudo antes de decidir"; GZDoom 6 fps on the iPhone, CPU 82-100%).
// Where does GZDoom's CPU go? Chromium headed, WebGPU on SwiftShader (a software GPU: frame rates are CI numbers),
// ?vk=1&wl=1, Freedoom MAP01 with -nosound. For each variant (a fresh boot):
//   - frames/s: Wayland commits counted by wl.js over 30 s
//   - guest CPU split over the same 30 s from /proc: gzdoom user / gzdoom system / wlandr / other / idle (jiffies)
//   - if the page has the engine profiler (?ukprof=1 -> window.__uk.profile()), its report (top symbols)
//   - variant kwcmp: the same with LD_PRELOAD of tests/perf-game/kwcmp.c (bcmp/memcmp 8 bytes at a time): the profile put 98%
//     of GZDoom's CPU in musl's byte-loop memcmp, called by the Vulkan ICD's scan of mapped memory
//   - variant scan (VK-SCAN-BRIEF): LD_PRELOAD of tests/perf-game/kwspy.c + KWVK_STATS=1: per frame, which memory ranges the ICD
//     scans (memcmp calls over 4 KiB) and how many bytes it sends per Vulkan buffer (writeBuffer), with the buffers' sizes
//   - variant s20 (VK-SCAN2): KWVK_SCAN2=0, the ICD stops tracking a mapping at unmap (as VK-SCAN #755)
//   - GAME-BUSY variants (docs/GAMES.md's flags +r_scene_multithreaded 0 +gl_multithread 0): b-corr = MAP01 start corridor,
//     b-scene = the moving scene (tests/perf-game/scene.cfg: MAP18, monsters, open areas), b-map07 = MAP07 with no input
//   - VK-DEMO: g-corr / g-scene / g-map07 = the r-* scenes on GZDoom's OpenGL renderer (llvmpipe), Vulkan against GL
//   - DEMO-FIX: *-demo (freedoom2's DEMO1) was the busy scene until 22/12, but GZDoom refuses that demo and stays in its console.
//     r-demo is kept as the red case of the scene check: a run with it must FAIL "the scene moves"
// usage: VARIANTS=default,jittail=0 node tests/perf-game.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const VARIANTS = (process.env.VARIANTS || 'default,kwcmp').split(',');
const MT0 = '+r_scene_multithreaded 0 +gl_multithread 0';
const SCENE_FILE = 'tests/perf-game/scene.cfg', SCENE = '-warp 18 -skill 4 -rngseed 1 +exec /tmp/scene.cfg';
const BUSY = { 'b-corr': '-warp 1', 'b-scene': SCENE, 'b-map07': '-warp 7' };
// RAW-NATIVE (owner 21/12: "usar o jogo 'cru'"): the same scenes with gzdoom's default cvars (no mt0 flags)
// a variant name may end in ~N (a repeat of the same scene: r-scene~2); medians per scene in the summary
// JIT2: a variant may end in @QUERY (extra page query, e.g. r-corr@kwemu=spin=0.yield=0); ~N = a repeat
const base = (v) => v.replace(/@.*$/, '').replace(/~\d+$/, '');
const extraQ = (v) => (v.includes('@') ? '&' + v.slice(v.indexOf('@') + 1) : '');
// the guest ICD must be this checkout's (#764 review: a run that kept an older ICD reads as noise)
// ICD-HOT: the ICD's code symbols (vendor/kwvk-icd/build.sh writes them): file offset + delta = address; by function per frame
const ICD_SYMS = (() => { try { const l = fs.readFileSync('vendor/kwvk-icd/libvulkan_kw.syms', 'utf8').trim().split('\n'); const delta = parseInt(l[0].split(' ')[1], 16);
  return { delta, s: l.slice(1).map((x) => x.split(' ')).map(([a, n]) => [parseInt(a, 16), n]).sort((a, b) => a[0] - b[0]) }; } catch { return null; } })();
const icdFn = (off) => { if (!ICD_SYMS) return '?'; const a = off + ICD_SYMS.delta, s = ICD_SYMS.s; let lo = 0, hi = s.length - 1, r = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (s[m][0] <= a) { r = m; lo = m + 1; } else hi = m - 1; } return r < 0 ? '?' : s[r][1]; };
const ICD_SHA = crypto.createHash('sha256').update(zlib.gunzipSync(fs.readFileSync('vendor/kwvk-icd/libvulkan_kw.so.gz'))).digest('hex');
const OLD_ICD = `${process.env.OLD_DIR || 'old'}/vendor/kwvk-icd/libvulkan_kw.so.gz`, OLD_SHA = fs.existsSync(OLD_ICD) ? crypto.createHash('sha256').update(zlib.gunzipSync(fs.readFileSync(OLD_ICD))).digest('hex') : '';
const group = (v) => v.replace(/~\d+/, ''); // repeats of one variant, each @QUERY on its own
const RAW = { 'r-corr': '-warp 1', 'r-scene': SCENE, 'r-map07': '-warp 7', 'r-demo': '-playdemo demo1' };
// ICD-BIN: j-* = the raw scenes with the ICD's JSON commands (KWVK_BIN=0), to compare with the binary records (r-*)
for (const k of ['corr', 'scene', 'map07']) RAW['j-' + k] = RAW['r-' + k];
// ICD-HOT: h-* = the raw scenes with the ICD's bookkeeping fast paths off (KWVK_HOT=0)
for (const k of ['corr', 'scene', 'map07']) RAW['h-' + k] = RAW['r-' + k];
// VK-DEMO: g-* = the raw scenes on GZDoom's OpenGL renderer (+vid_preferbackend 0: Mesa's llvmpipe, the CPU), to compare with Vulkan (r-*)
for (const k of ['corr', 'scene', 'map07']) RAW['g-' + k] = RAW['r-' + k];
// VK-DEMO: d-* = the raw scenes on a page opened without ?vk=1 (Vulkan on by default since app 536, its ICD after first use)
for (const k of ['corr', 'scene', 'map07']) RAW['d-' + k] = RAW['r-' + k];
const PROF = process.env.PROF !== '0'; // ?ukprof=1 (UK-PROF #752): the profile covers the whole run, boot and install included
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd(), PORT = 8149;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);

const checks = [], rows = []; let err = '';
const ok = (name, pass, i) => { checks.push({ name, pass: !!pass }); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${i}`); };
const last = (o, k = 3) => o.trim().split('\n').filter(Boolean).slice(-k).join(' | ').slice(0, 400);
const COMM = '-X https://dl-cdn.alpinelinux.org/alpine/v3.24/community';
const IWAD = '/usr/share/games/doom/freedoom2.wad';
const GZ = `wland env SDL_VIDEODRIVER=wayland gzdoom -iwad ${IWAD} -width 640 -height 400 -nosound +vid_preferbackend 1`;
// guest jiffies: total cpu line fields, and utime/stime of a pid list
const SNAP = 'echo CPU $(head -1 /proc/stat); for q in $(pidof gzdoom) X $(pidof wlandr); do [ "$q" = X ] && { echo -n "W "; continue; }; echo "P $(cut -d" " -f14,15 /proc/$q/stat)"; done; echo SNAPEND';
const parseSnap = (o) => {
  const c = /CPU cpu\s+([\d ]+)/.exec(o); if (!c) return null;
  const f = c[1].trim().split(/\s+/).map(Number); // user nice system idle iowait irq softirq steal
  const s = o.slice(c.index);
  const wIdx = s.indexOf('W ');
  const procs = [...s.matchAll(/P (\d+) (\d+)/g)].map((m) => ({ at: m.index, u: +m[1], s: +m[2] }));
  const gz = procs.filter((p) => wIdx < 0 || p.at < wIdx), wl = procs.filter((p) => wIdx >= 0 && p.at > wIdx);
  const sum = (a, k) => a.reduce((t, p) => t + p[k], 0);
  return { total: f.reduce((a, b) => a + b, 0), idle: f[3] + (f[4] || 0), gzU: sum(gz, 'u'), gzS: sum(gz, 's'), wl: sum(wl, 'u') + sum(wl, 's') };
};


// UK-PROF (#752): window.__uk.profile() -> { text, report }; the report counts from boot, so the 30 s window is after - before,
// per entry of each list (rows by command and code page, files, pages, sites), keyed by its non-number fields
// VK-SCAN-BRIEF: /tmp/kwspy.txt (see kwspy.c) over the frames after f0 -> per-frame scan and write tables
const SPY_AWK = `
$1=="C" { j=$0; id=j; sub(/.*"id":/,"",id); sub(/[^0-9].*/,"",id); sz=j; sub(/.*"size":/,"",sz); sub(/[^0-9].*/,"",sz); us=j; sub(/.*"usage":/,"",us); sub(/[^0-9].*/,"",us);
  size[id]=sz; usage[id]=us; nb++; if (sz+0 >= 1048576) big++; r4=int((sz+3)/4)*4; bysize[r4]=bysize[r4] " " id; next }
$1=="F" { fr=$2+0; if (fr > f0) nf++; next }
fr <= f0 { next }
$1=="S" { sb[$3]+=$3*$4; sc[$3]+=$4; st+=$3*$4; next }
$1=="W" { wb[$2]+=$3; wm[$2]+=$4; wt+=$3; next }
END {
  if (!nf) { print "SPY no frames after " f0; exit }
  printf "SPY frames %d; buffers created %d (%d of 1 MiB or more); per frame: scanned %.1f MiB in ranges over 4 KiB, written %.1f KiB\\n", nf, nb, big, st/nf/1048576, wt/nf/1024
  for (n in sb) printf "SPYS %012d %.2f MiB/frame: range %d B x %.1f calls/frame; buffers of that size:%s\\n", sb[n], sb[n]/nf/1048576, n, sc[n]/nf, substr(bysize[n],1,60)
  for (i in wb) printf "SPYW %012d buffer %s size %s usage %s: %.1f KiB/frame in %.1f writes/frame\\n", wb[i], i, size[i], usage[i], wb[i]/nf/1024, wm[i]/nf
}`;
// gzip+base64 in 600-char lines (a 2000-char line left the shell waiting for input in CI)
const putB64 = async (run, b64, file, test = `LD_PRELOAD=${file} busybox true`) => {
  await run(`rm -f /tmp/put.b64`, 20000);
  for (let i = 0; i < b64.length; i += 600) await run(`echo ${b64.slice(i, i + 600)} >> /tmp/put.b64`, 20000);
  return run(`base64 -d /tmp/put.b64 | gunzip > ${file} && rm /tmp/put.b64 && ${test} && echo RC=0`, 60000);
};
// DEMO-FIX: the scene prints SCENE and the player's position at each place it leaves; the console prints neither.
// Read from GZDoom's own logfile, written line by line: its stdout waits in a buffer when it goes to a file
const sceneLog = async (run) => {
  const positions = "$(grep -a 'player position' $L | sort -u | wc -l)";
  const o = (await run(`L=/tmp/gz-console.txt; echo SC=$(grep -ac ^SCENE $L) ${positions} $(grep -ac 'Cannot play' $L)`, 30000)).out;
  const m = /SC=(\d+) (\d+) (\d+)/.exec(o);
  return m ? { places: +m[1], positions: +m[2], refused: +m[3] } : { places: 0, positions: 0, refused: 0 };
};
const profDiff = (A, B) => {
  if (!B) return null;
  const out = [];
  for (const [list, arr] of Object.entries(B)) {
    if (!Array.isArray(arr) || !arr.length || typeof arr[0] !== 'object') continue;
    const key = (e) => Object.entries(e).filter(([k, x]) => typeof x !== 'number').map(([k, x]) => `${k}=${x}`).join(' ');
    const before = new Map((A?.[list] || []).map((e) => [key(e), e]));
    const d = arr.map((e) => { const b = before.get(key(e)) || {}; const n = (k) => (e[k] || 0) - (b[k] || 0); return { k: key(e), time: n('timeSamples'), insns: n('insnSamples'), kernel: n('kernelSamples') }; })
      .map((e) => ({ ...e, all: e.time + e.insns + e.kernel })).filter((e) => e.all > 0).sort((x, y) => y.all - x.all);
    const tot = d.reduce((t, e) => t + e.all, 0) || 1;
    out.push(`[${list}] ${tot} samples`); for (const e of d.slice(0, 12)) out.push(`  ${(e.all / tot * 100).toFixed(1)}% time ${e.time} insn ${e.insns} kernel ${e.kernel} ${e.k.slice(0, 160)}`);
  }
  return out.length ? out.join('\n') : null;
};
let ctx = null;
try {
  for (const v of VARIANTS) {
    const args = ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'];
    ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'pg-')), { headless: process.env.HEADED !== '1', viewport: { width: 1280, height: 900 }, args });
    const p = ctx.pages()[0] || await ctx.newPage();
    p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
    let icdLine = '', relayLine = ''; p.on('console', (m) => { const t = m.text(); if (t.startsWith('[vk] icd')) icdLine = t.slice(0, 160); if (t.startsWith('[net] wisp connected')) relayLine = t.slice(12).replace(/\?t=[^ ]*/, ''); }); // APK-SLOW: which relay carried the install
    p.on('dialog', (d) => d.accept().catch(() => {}));
    const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (!l) continue; const t = l.translateToString(true); s += (l.isWrapped ? '' : '\n') + t; } return s; });
    let n = 0;
    const run = async (cmd, ms) => {
      const k = ++n, t0 = Date.now();
      await p.evaluate(() => term.clear());
      await p.evaluate((t) => send(t), `clear; ${cmd}; echo PG${k}-$((1+1))E\r`);
      let out = '';
      for (;;) { out = await screen(); if (out.includes(`PG${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
      return { out: out.slice(0, Math.max(0, out.indexOf(`PG${k}-2E`)) || undefined), s: Math.round((Date.now() - t0) / 100) / 10 };
    };
    const getProf = () => p.evaluate(async () => { const r = await window.__uk?.profile?.(); return r ? { text: r.text, report: JSON.parse(JSON.stringify(r.report, (k, x) => typeof x === 'bigint' ? String(x) : x)) } : null; }).catch((e) => (console.log('PROF error', String(e).slice(0, 200)), null));
    const wlStats = () => p.evaluate(() => self.__inkWl && { ...self.__inkWl.stats, windows: self.__inkWl.windows().length });
    const vkStats = () => p.evaluate(() => { // the engine's Vulkan renderer: its counters since boot
      const r = window.__uk?.vm?.vk?.stats?.renderer;
      return r ? Object.fromEntries(['encodeMs', 'parseMs', 'bytesWritten', 'draws'].map((k) => [k, Number(r[k] || 0)])) : null;
    }).catch(() => null);
    // CTS-CRASH (manager 21/12): the page's WebGPU validation errors since boot (each one may lose the device); smaller is better
    const vkErrors = () => p.evaluate(() => { try { return window.__uk.vm.vk.stats.renderer.errors ?? null; } catch { return null; } });
    const q = (['default', 'kwcmp', 'scan', 'wt0'].includes(v) || BUSY[base(v)] || RAW[base(v)] ? '' : '&' + v) + (PROF ? '&ukprof=1' : '');
    // NAME@old=1: the page of another version, checked out in ./OLD_DIR (same runner, interleaved with this one's)
    const dir = /[&.]old=1/.test(extraQ(v)) ? `${process.env.OLD_DIR || 'old'}/` : '';
    const vkq = base(v).startsWith('d-') ? '' : '&vk=1'; // d-*: Vulkan by default
    await p.goto(`http://localhost:${PORT}/${dir}index.html?engine=unkernel&data=0${vkq}&wl=1&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}${q}${extraQ(v)}`);
    await p.evaluate(() => { if (!w) $('start').click(); });
    await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 300000, polling: 500 });
    await p.waitForTimeout(3000);
    for (let i = 0; i < 20 && !(await run('echo READY$((40+2))', 20000)).out.includes('READY42'); i++) await p.waitForTimeout(2000);
    const glPkgs = base(v).startsWith('g-') ? ' mesa-gl mesa-egl mesa-dri-gallium' : ''; // VK-DEMO: GZDoom's OpenGL path
    const jit = await p.evaluate(() => (window.__uk && window.__uk.jitTail) || '');
    const add = await run(`for i in 1 2 3 4 5; do apk add -q ${COMM} vulkan-loader gzdoom freedoom${glPkgs} > /tmp/apk.txt 2>&1 && break; tail -2 /tmp/apk.txt; sleep 5; done; ls ${IWAD} && echo RC=0`, 2400000);
    ok(`${v}: apk add gzdoom freedoom`, /RC=0/.test(add.out), `${add.s} s ${last(add.out, 2)}; relay ${relayLine || '?'}`);
    const row = { v, jit };
    let gz = GZ;
    if (v === 'scan') { // tests/perf-game/kwspy.c built by the workflow (KWSPY_B64)
      const b64 = fs.readFileSync(process.env.KWSPY_B64 || 'kwspy.b64', 'utf8').trim();
      const put = await putB64(run, b64, '/usr/lib/libkwspy.so');
      ok(`${v}: libkwspy.so in the guest`, /RC=0/.test(put.out), last(put.out, 1));
      gz = GZ.replace('wland env ', 'wland env LD_PRELOAD=/usr/lib/libkwspy.so KWVK_STATS=1 ');
    }
    if (base(v).startsWith('j-')) gz = GZ.replace('wland env ', 'wland env KWVK_BIN=0 '); // ICD-BIN off: JSON commands
    if (base(v).startsWith('h-')) gz = GZ.replace('wland env ', 'wland env KWVK_HOT=0 '); // ICD-HOT off
    if (base(v).startsWith('g-')) gz = GZ.replace('+vid_preferbackend 1', '+vid_preferbackend 0'); // VK-DEMO: OpenGL
    if (v === 's20') gz = GZ.replace('wland env ', 'wland env KWVK_SCAN2=0 '); // VK-SCAN2 off: tracking restarts after each unmap
    if (v === 'wt0') gz = GZ.replace('wland env ', 'wland env KWVK_WRITE_TRACK=0 '); // VK-SCAN (#755) off: the full scan again
    gz = gz.replace('wland env ', 'wland env KWVK_STATS=1 ').replace('KWVK_STATS=1 LD_PRELOAD=/usr/lib/libkwspy.so KWVK_STATS=1 ', 'LD_PRELOAD=/usr/lib/libkwspy.so KWVK_STATS=1 ');
    if (v === 'kwcmp') { // tests/perf-game/kwcmp.c built by the workflow (KWCMP_B64 = gzip + base64 of the .so)
      const b64 = fs.readFileSync(process.env.KWCMP_B64 || 'kwcmp.b64', 'utf8').trim();
      const put = await putB64(run, b64, '/usr/lib/libkwcmp.so');
      ok(`${v}: libkwcmp.so in the guest`, /RC=0/.test(put.out), last(put.out, 1));
      gz = GZ.replace('wland env ', 'wland env LD_PRELOAD=/usr/lib/libkwcmp.so ');
    }
    // 1. playing MAP01 (no input): frames/s and CPU split over 30 s (GAME-BUSY variants: their own scene, multithreaded scene off)
    const scene = BUSY[base(v)] ? `${MT0} ${BUSY[base(v)]}` : RAW[base(v)] || '-warp 1';
    const moving = /-(scene|demo)$/.test(base(v));
    if (moving) {
      const put = await putB64(run, zlib.gzipSync(fs.readFileSync(SCENE_FILE)).toString('base64'), '/tmp/scene.cfg', 'grep -q kw_6 /tmp/scene.cfg');
      ok(`${v}: scene.cfg in the guest`, /RC=0/.test(put.out), last(put.out, 1));
    }
    await p.evaluate((t) => send(t), `${gz} +logfile /tmp/gz-console.txt ${scene} > /tmp/gz.log 2>&1 &\r`);
    let st = null; const t0 = Date.now();
    for (let i = 0; i < 300; i++) { st = await wlStats(); if (st && st.windows > 0 && st.commits > 20) break; await p.waitForTimeout(1000); }
    row.windowS = Math.round((Date.now() - t0) / 1000);
    ok(`${v}: gzdoom window`, st && st.windows > 0, `${row.windowS} s`);
    const why = 'tail -4 /tmp/gz.log | cut -c1-160; dmesg | tail -4 | cut -c1-160; free -m'; // VK-DEMO: why no window (GL: Killed)
    if (!(st && st.windows > 0)) console.log(`GZLOG ${v}\n${(await run(why, 30000)).out.trim()}`);
    await p.waitForTimeout(15000); // past the level load
        const pa = PROF ? await getProf() : null;
    const f0 = v === 'scan' ? +((/F0=(\d+)/.exec((await run('echo F0=$(grep -c ^F /tmp/kwspy.txt)', 30000)).out) || [])[1] || 0) : 0;
    const s0 = moving ? await sceneLog(run) : null;
    const a = parseSnap((await run(SNAP, 30000)).out), wa = await wlStats(), ra = await vkStats();
    await p.waitForTimeout(30000);
    const b = parseSnap((await run(SNAP, 30000)).out), wb = await wlStats(), rb = await vkStats();
    if (moving) {
      const s1 = await sceneLog(run), places = s1.places - s0.places;
      ok(`${v}: the scene moves`, places >= 2 && s1.positions >= 3, `${places} places in the window, ${s1.positions} positions so far` +
        (s1.refused ? '; "Cannot play non-GZDoom demos": this is the console' : ''));
    }
    const pb = PROF ? await getProf() : null;
    if (BUSY[base(v)] || RAW[base(v)]) { const sh = await run('sha256sum /usr/lib/kw/libvulkan_kw.so', 20000); const got = (/([0-9a-f]{64})/.exec(sh.out) || [])[1] || '?'; row.icd = got.slice(0, 12);
      const old = /[&.]old=1/.test(extraQ(v)), want = old ? OLD_SHA : ICD_SHA;
      ok(`${v}: the guest ICD is ${old ? 'the other version' : 'this checkout'}'s`, got === want, `guest ${got.slice(0, 12)}, checkout ${want.slice(0, 12)}; ${icdLine || 'no [vk] icd line'}`); }
    if (BUSY[base(v)] || RAW[base(v)]) { const al = await run('pidof gzdoom > /dev/null && echo ALIVE=1 || echo ALIVE=0', 20000); row.alive = /ALIVE=1/.test(al.out); ok(`${v}: gzdoom still running at the end of the window`, row.alive, row.alive ? 'yes' : 'no: the scene ended early'); }
    row.vkErrors = await vkErrors();
    row.fps = wa && wb ? Math.round((wb.commits - wa.commits) / 30 * 10) / 10 : null;
    // The page's work over the same window, per Wayland commit. Not from the page's meter: that one looks at the last second only,
    // and it counts each window frame twice
    const frames = wa && wb ? wb.commits - wa.commits : 0;
    if (ra && rb && frames) {
      const d = (k) => (rb[k] || 0) - (ra[k] || 0), per = (x, digits = 1) => +(x / frames).toFixed(digits);
      row.page = { ms: per(d('encodeMs') + d('parseMs')), parse: per(d('parseMs')), kb: per(d('bytesWritten') / 1024, 0), draws: per(d('draws'), 0) };
    }
    if (a && b) {
      const T = b.total - a.total || 1, pct = (x) => Math.round(x / T * 100);
      row.split = { gzUser: pct(b.gzU - a.gzU), gzSys: pct(b.gzS - a.gzS), wlandr: pct(b.wl - a.wl), idle: pct(b.idle - a.idle) };
      row.split.other = 100 - row.split.gzUser - row.split.gzSys - row.split.wlandr - row.split.idle;
    }
    ok(`${v}: CPU split measured`, !!row.split, JSON.stringify(row.split) + ` fps ${row.fps}`);
    { const ks = await run(`grep -E 'kwvk (stats|json|submit)' /tmp/gz.log | tail -12 | cut -c1-600`, 30000);
      row.kw = ks.out.trim().split('\n').filter((l) => /^kwvk (stats|json|submit)/.test(l)).join('\n'); }
    if (v === 'scan') {
      await run(`echo ${Buffer.from(SPY_AWK).toString('base64')} | base64 -d > /tmp/spy.awk`, 30000); // ~1.5 KB: one line
      // the frames of the 30 s window and after (gzdoom keeps running until the pkill below)
      const sp = await run(`awk -v f0=${f0} -f /tmp/spy.awk /tmp/kwspy.txt > /tmp/spy.out; head -1 /tmp/spy.out; grep ^SPYS /tmp/spy.out | sort -r | head -12 | cut -c19-240; grep ^SPYW /tmp/spy.out | sort -r | head -15 | cut -c19-240; grep 'kwvk stats' /tmp/gz.log | tail -3 | cut -c1-400; ls -l /tmp/kwspy.txt`, 120000);
      row.spy = sp.out.trim().split('\n').filter((l) => /SPY|MiB|KiB|kwvk|kwspy/.test(l)).join('\n');
      ok(`${v}: scan and write tables`, /SPY frames/.test(sp.out), row.spy.split('\n')[0] || last(sp.out, 2));
    }
    if (PROF) {
      row.prof = profDiff(pa?.report, pb?.report);
      { // RAW-NATIVE: where the guest's samples go, per frame: gzdoom (spin page 0x13c000 apart), musl, kwfast, the ICD, the rest
        const fr = wa && wb ? wb.commits - wa.commits : 0, sum = (rep, f) => (rep?.files || []).filter(f).reduce((t, e) => t + (+e.insnSamples || 0) + (+e.timeSamples || 0) + (+e.kernelSamples || 0), 0);
        const pg = (rep) => (rep?.pages || []).filter((e) => /gzdoom$/.test(e.path || '') && /0x13c000/.test(String(e.page))).reduce((t, e) => t + (+e.insnSamples || 0) + (+e.timeSamples || 0) + (+e.kernelSamples || 0), 0);
        const d = (f) => sum(pb?.report, f) - sum(pa?.report, f), all = d(() => true), spin = pg(pb?.report) - pg(pa?.report);
        const parts = { gzdoom: d((e) => /gzdoom$/.test(e.path || '')) - spin, spin, musl: d((e) => /ld-musl/.test(e.path || '')), kwfast: d((e) => /kwfast/.test(e.path || '')), icd: d((e) => /libvulkan_kw/.test(e.path || '')) };
        parts.other = all - Object.values(parts).reduce((a, b) => a + b, 0);
        // E (owner 21/12, "70% do limite teórico"): the app's own share of the guest CPU. musl is not split by caller yet: E counts it
        // as bridge (low bound), E+ as the app's (high bound). ours = the ICD + kwfast (InkShell's code, target <= 10%)
        if (fr && all) row.eff = { e: Math.round(parts.gzdoom / all * 100), ep: Math.round((parts.gzdoom + parts.musl) / all * 100), ours: Math.round((parts.icd + parts.kwfast) / all * 100), spin: Math.round(parts.spin / all * 100) };
        if (fr) { const by = new Map(), add = (rep, sg) => { for (const e of rep?.sites || []) if (/libvulkan_kw/.test(e.path || '')) { const f = icdFn(parseInt(e.off, 16)); by.set(f, (by.get(f) || 0) + sg * ((+e.insnSamples || 0) + (+e.timeSamples || 0))); } };
          add(pb?.report, 1); add(pa?.report, -1);
          row.icdFn = [...by].filter(([, x]) => x > 0).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([f, x]) => `${f} ${(x / fr).toFixed(2)}`).join(', '); }
        if (fr && all) row.parts = Object.entries(parts).map(([k, x]) => `${k} ${(x / fr).toFixed(1)} (${Math.round(x / all * 100)}%)`).join(', ');
      }
      const ins = (r) => (r?.files || []).filter((e) => /gzdoom|musl|vulkan|kwfast|kwcmp|wayland|stdc/.test(JSON.stringify(e))).reduce((t, e) => t + (+e.insnSamples || 0) + (+e.timeSamples || 0), 0);
      row.frames = wa && wb ? wb.commits - wa.commits : 0;
      row.insPerFrame = row.frames ? Math.round((ins(pb?.report) - ins(pa?.report)) / row.frames) : null;
      ok(`${v}: engine profile over the 30 s`, !!row.prof, row.prof || `no report (${pb ? 'no rows' : 'no window.__uk.profile'})`);
      if (pb?.text) console.log(`PROFILE TEXT (whole run) ${v}:\n${pb.text.slice(0, 5000)}`);
    }
    await run('pkill gzdoom; sleep 3; echo k', 30000);
    rows.push(row);
    await ctx.close(); ctx = null;
  }
} catch (e) { err = String(e && e.message || e); console.log('ERROR', err); }
const pass = !err && checks.length > 0 && checks.every((c) => c.pass);
console.log('\n=== SUMMARY ===');
console.log(`[CI-Chromium SwiftShader] PERF-GAME gzdoom: ${pass ? 'OK' : 'FAIL'} (${checks.filter((c) => c.pass).length}/${checks.length} checks${err ? ', error: ' + err : ''})`);
console.log('variant | jitTail | window s | frames/s (bigger is better) | guest CPU % gzdoom user / gzdoom sys / wlandr / other / idle');
console.log('variant | frames in 30 s | gzdoom CPU ms per frame (smaller is better) | engine samples per frame, gzdoom process files (smaller is better)');
for (const r of rows) console.log(`${r.v} | ${r.frames} | ${r.split && r.frames ? Math.round((r.split.gzUser + r.split.gzSys) / 100 * 30000 / r.frames) : '-'} | ${r.insPerFrame}`);
for (const r of rows) if (r.kw) console.log(`--- kwvk stats, ${r.v}:\n${r.kw}`);
for (const { v, page } of rows.filter((r) => r.page)) {
  console.log(`PAGE ${v} | page work ${page.ms} ms/frame (of it parse ${page.parse}; smaller is better) | ${page.kb} KB in/frame | ${page.draws} draws/frame`);
}
for (const r of rows) console.log(`VKERR ${r.v} | page WebGPU validation errors since boot: ${r.vkErrors ?? '?'} (smaller is better)`);
for (const r of rows) if (r.eff) console.log(`EFF ${r.v} | E ${r.eff.e}% (E+ ${r.eff.ep}% with musl as the app's; bigger is better, floor 70) | ours ${r.eff.ours}% (ICD + kwfast; smaller is better, target <= 10) | spin ${r.eff.spin}%`);
for (const r of rows) if (r.icdFn) console.log(`ICDFN ${r.v} | ICD samples per frame by function (smaller is better): ${r.icdFn}`);
for (const r of rows) if (r.parts) console.log(`PARTS ${r.v} | engine samples per frame by file (smaller is better): ${r.parts}`);
{ const gms = (r) => (r.split && r.frames ? Math.round((r.split.gzUser + r.split.gzSys) / 100 * 30000 / r.frames) : null), by = new Map();
  for (const r of rows.filter((x) => RAW[base(x.v)] || BUSY[base(x.v)])) { const k = group(r.v); if (!by.has(k)) by.set(k, []); if (gms(r) != null) by.get(k).push(gms(r)); }
  const med = (a) => { const o = [...a].sort((x, y) => x - y); return o.length ? o[(o.length - 1) >> 1] : '-'; };
  for (const [k, a] of by) { const pg = rows.filter((x) => group(x.v) === k && x.page?.ms != null).map((x) => x.page.ms);
    console.log(`MEDIAN ${k} | gzdoom CPU ${med(a)} ms/frame (median of ${a.join(', ')}; smaller is better) | page work ${med(pg)} ms/frame (of ${pg.join(', ')}) | ICD ${rows.find((x) => group(x.v) === k)?.icd || '?'}`); } }
for (const r of rows.filter((x) => RAW[base(x.v)] || BUSY[base(x.v)])) console.log(`GUEST ${r.v} ${r.split && r.frames ? Math.round((r.split.gzUser + r.split.gzSys) / 100 * 30000 / r.frames) : '-'}`);
{ // GAME-BUSY: the owner's iPhone ran the MAP01 corridor at 10 ms a frame (75 fps, 1 CPU); scale the busy scenes by this run's corridor
  const ms = (r) => (r.split && r.frames ? (r.split.gzUser + r.split.gzSys) / 100 * 30000 / r.frames : null), c = rows.find((r) => r.v === 'b-corr');
  if (c && ms(c)) for (const r of rows.filter((x) => BUSY[base(x.v)])) { const m = ms(r), ip = m ? m * 10 / ms(c) : null;
    const fl = /flush ([\d.]+) ms/.exec(r.kw || '')?.[1] ?? '-';
    console.log(`BUSY ${r.v} | gzdoom CPU ${m ? Math.round(m) : '-'} ms/frame (smaller is better) | engine samples/frame ${r.insPerFrame} | kwvk flush ${fl} ms/frame | iPhone ESTIMATE ${ip ? ip.toFixed(1) + ' ms = ' + Math.round(1000 / ip) + ' fps' : '-'}${r.alive === false ? ' | scene ended early' : ''}`); }
}
for (const r of rows) console.log(`${r.v} | ${r.jit} | ${r.windowS} | ${r.fps} | ${r.split ? `${r.split.gzUser} / ${r.split.gzSys} / ${r.split.wlandr} / ${r.split.other} / ${r.split.idle}` : '-'}`);
for (const r of rows) if (r.spy) console.log(`--- ICD scan and writes, ${r.v} (SPYS = range scanned by memcmp, SPYW = bytes sent per buffer):\n${r.spy}`);
for (const r of rows) if (r.prof) console.log(`--- profile, ${r.v}, the 30 s of play:\n${r.prof}`);
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
if (ctx) await ctx.close();
srv.close();
process.stdout.write("", () => process.exit(pass ? 0 : 1)); // ICD-BIN run: exit() cut a long log before RESULT (stdout to a pipe is async)
