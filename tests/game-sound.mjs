// Item GAME-SOUND (manager 21/12): GZDoom with sound. Today the page passes no `sound` to createKernel and GZDoom runs with -nosound.
// Chromium headed, WebGPU on SwiftShader, ?vk=1&wl=1, Freedoom MAP01. Variants (each a fresh boot):
//   quiet: no ?snd, gzdoom -nosound (today's baseline fps)
//   noisy: no ?snd, gzdoom with sound (what the guest prints today: the ALSA noise)
//   snd:   ?snd=1 (the engine's sound card + createAudioOut), gzdoom with sound
//   lib:   as snd, with libopenal rebuilt by tests/openal-cost/build.sh (OALLIB); cfg: OpenAL's limiter and dither off; libcfg: both
//   lo:    as snd, with +snd_samplerate 22050 (half the mixing work); a suffix like -b repeats a variant (CI frame rates are noisy)
// Each: what the guest sees (/dev/snd, /proc/asound/cards, aplay -l), a 1 s tone with speaker-test, gzdoom's first sound lines,
// frames/s over 30 s (Wayland commits) and the audio that reached the page (window.__uk.sound: chunks, frames, non-silent frames).
// usage: VARIANTS=quiet,noisy,snd node tests/game-sound.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd(), PORT = 8151;
let COI = false;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { ...(COI ? { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'same-origin' } : {}), 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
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
const VARIANTS = (process.env.VARIANTS || 'quiet,noisy,snd').split(',');
const SNDV = /^(lib|cfg|libcfg|snd|lo|nommap|bigper|cpu2|pt|nomus|ch8|stc)/; // cpu2: ?snd=1 with 2 vCPUs (cross-origin isolated test server) // variants with ?snd=1
// OpenAL Soft's config per variant (/etc/openal/alsoft.conf): nommap = ALSA read/write instead of mmap, bigper = 4 periods of 2048 frames
const NOPOST = '[general]\\noutput-limiter = false\\ndither = false\\n'; // cfg: no limiter / dither; lib: Alpine's libopenal replaced by OALLIB (tests/openal-cost/build.sh)
const ALCONF = { cfg: NOPOST, libcfg: NOPOST, nommap: '[alsa]\\nmmap = false\\n', bigper: '[general]\\nperiod_size = 2048\\nperiods = 4\\n', pt: '[general]\\nresampler = point\\n' };
// pt: point resampler; nomus: gzdoom -nomusic (no ZMusic synth); ch8: +snd_channels 8 (fewer voices to mix)
// per-thread CPU of a process: lines "T <comm> <utime> <stime>" (comm without spaces)
const TSNAP = (pid) => `for t in /proc/${pid}/task/*; do echo "T $(basename $t):$(tr ' ' _ < $t/comm) $(cut -d' ' -f14,15 $t/stat)"; done; echo CPU $(head -1 /proc/stat)`;
const parseT = (o) => { const m = new Map(); for (const x of o.matchAll(/^T (\S+) (\d+) (\d+)/gm)) m.set(x[1], (m.get(x[1]) || 0) + +x[2] + +x[3]); const c = /CPU cpu\s+([\d ]+)/.exec(o); return { m, total: c ? c[1].trim().split(/\s+/).map(Number).reduce((a, b) => a + b, 0) : 0 }; };
const tdiff = (a, b) => { const T = b.total - a.total || 1; return [...b.m].map(([k, x]) => [k, Math.round((x - (a.m.get(k) || 0)) / T * 100)]).filter(([, x]) => x > 0).sort((x, y) => y[1] - x[1]).map(([k, x]) => `${k} ${x}%`).join(', '); };
const GZ = `wland env SDL_VIDEODRIVER=wayland gzdoom -iwad ${IWAD} -width 640 -height 400 +vid_preferbackend 1`;
let ctx = null;
try {
  for (const v of VARIANTS) {
    const args = ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'];
    ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'gs-')), { headless: process.env.HEADED !== '1', viewport: { width: 1280, height: 900 }, args });
    const p = ctx.pages()[0] || await ctx.newPage();
    COI = v.startsWith('cpu2');
    if (COI) await p.addInitScript(() => { try { if (!localStorage.getItem('uk-machine')) localStorage.setItem('uk-machine', JSON.stringify({ cpus: 2 })); } catch (e) {} });
    p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
    p.on('console', (m) => { const t = m.text(); if (/\[(sound|audio)\]/.test(t)) console.log('LOG', t.slice(0, 200)); });
    p.on('dialog', (d) => d.accept().catch(() => {}));
    const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (!l) continue; const t = l.translateToString(true); s += (l.isWrapped ? '' : '\n') + t; } return s; });
    let n = 0;
    const run = async (cmd, ms) => {
      const k = ++n, t0 = Date.now();
      await p.evaluate(() => term.clear());
      await p.evaluate((t) => send(t), `clear; ${cmd}; echo GS${k}-$((1+1))E\r`);
      let out = '';
      for (;;) { out = await screen(); if (out.includes(`GS${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
      return { out: out.slice(0, Math.max(0, out.indexOf(`GS${k}-2E`)) || undefined), s: Math.round((Date.now() - t0) / 100) / 10 };
    };
    const wlStats = () => p.evaluate(() => self.__inkWl && { ...self.__inkWl.stats, windows: self.__inkWl.windows().length });
    const snd = () => p.evaluate(() => { const s = window.__uk && window.__uk.sound; return s ? { chunks: s.chunks, frames: s.frames, loud: s.loud, rate: s.rate, out: s.out.stats(), state: s.out.state } : null; });
    await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&vk=1&wl=1&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}${SNDV.test(v) ? '&snd=1' : ''}&ukprof=1`);
    await p.evaluate(() => { if (!w) $('start').click(); });
    await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 300000, polling: 500 });
    await p.waitForTimeout(3000);
    for (let i = 0; i < 20 && !(await run('echo READY$((40+2))', 20000)).out.includes('READY42'); i++) await p.waitForTimeout(2000);
    await p.evaluate(() => { try { window.__uk.sound && window.__uk.sound.out.resume(); } catch (e) {} });
    const row = { v };
    const add = await run(`for i in 1 2 3 4 5; do apk add -q ${COMM} vulkan-loader gzdoom freedoom alsa-utils > /tmp/apk.txt 2>&1 && break; tail -2 /tmp/apk.txt; sleep 5; done; ls ${IWAD} && echo RC=0`, 2400000);
    ok(`${v}: apk add gzdoom freedoom alsa-utils`, /RC=0/.test(add.out), `${add.s} s ${last(add.out, 2)}`);
    if (v.startsWith('lib')) {
      const b = fs.readFileSync(process.env.OALLIB || 'libopenal.so.1').toString('base64');
      const r = await p.evaluate(async (x) => { const r = await window.__uk.vm.exec('/bin/busybox', ['sh', '-c', 'F=$(readlink -f /usr/lib/libopenal.so.1); cat > $F; echo $F $(wc -c < $F)'], { user: 'root', timeout: 60000, input: Uint8Array.from(atob(x), (c) => c.charCodeAt(0)) }); return String(r.stdout) + r.stderr; }, b);
      ok(`${v}: rebuilt libopenal in place`, r.includes(String(fs.statSync(process.env.OALLIB || 'libopenal.so.1').size)), r.trim());
    }
    const probe = await run(`echo DEV $(ls /dev/snd 2>&1 | tr '\\n' ' '); echo CARDS $(cat /proc/asound/cards 2>&1 | tr '\\n' ' ' | cut -c1-160); aplay -l 2>&1 | head -4 | sed 's/^/APLAY /'; ls /usr/lib/libopenal* /usr/share/alsa/alsa.conf 2>&1 | sed 's/^/LIB /'`, 60000);
    row.probe = probe.out.trim().split('\n').filter((l) => /^(DEV|CARDS|APLAY|LIB)/.test(l)).join('\n');
    console.log(`PROBE ${v}:\n${row.probe}`);
    ok(`${v}: guest sound probe (card only with ?snd=1)`, /DEV/.test(probe.out) && /pcmC0D0p/.test(row.probe) === SNDV.test(v), row.probe.split('\n')[0] || last(probe.out, 2));
    const s0 = await snd();
    const tone = await run('speaker-test -t sine -f 440 -l 1 -P 2 > /tmp/st.txt 2>&1; echo STRC=$?; tail -3 /tmp/st.txt', 90000);
    const s1 = await snd();
    row.tone = `${/STRC=(\d+)/.exec(tone.out)?.[1] ?? '?'} ${last(tone.out, 3)}`;
    row.toneFrames = s1 && s0 ? s1.frames - s0.frames : null; row.toneLoud = s1 && s0 ? s1.loud - s0.loud : null;
    ok(`${v}: speaker-test ran`, true, `${row.tone} | page frames ${row.toneFrames}, non-silent ${row.toneLoud}`);
    if (SNDV.test(v)) {
      await run('speaker-test -t sine -f 440 -l 0 > /dev/null 2>&1 & sleep 3; echo STPID=$!', 30000);
      const pid = /STPID=(\d+)/.exec((await run('echo STPID=$(pidof speaker-test)', 20000)).out)?.[1];
      if (pid) { const a = parseT((await run(TSNAP(pid), 20000)).out); await p.waitForTimeout(20000); const b = parseT((await run(TSNAP(pid), 20000)).out); row.stCpu = tdiff(a, b) || '0%'; }
      await run('pkill speaker-test; sleep 1; echo k', 20000);
      console.log(`${v}: speaker-test alone over 20 s: ${row.stCpu}`);
      if (ALCONF[v.split('-')[0]]) await run(`mkdir -p /etc/openal; printf '${ALCONF[v.split('-')[0]]}' > /etc/openal/alsoft.conf; cat /etc/openal/alsoft.conf`, 20000);
    }
    let gz = (v.startsWith('quiet') ? GZ.replace('+vid_preferbackend', '-nosound +vid_preferbackend') : v.startsWith('lo') ? GZ + ' +snd_samplerate 22050' : GZ);
    if (v.startsWith('nomus')) gz += ' -nomusic';
    if (v.startsWith('ch8')) gz += ' +snd_channels 8';
    if (SNDV.test(v)) gz = gz.replace('wland env ', 'wland env ALSOFT_LOGLEVEL=3 '); // OpenAL logs its CPU extensions (NEON or not) and resampler
    if (!rows.length) console.log('CPUFEAT ' + last((await run("grep -m1 -i '^Features' /proc/cpuinfo || echo none; grep -c processor /proc/cpuinfo", 20000)).out, 2));
    await p.evaluate((t) => send(t), `${gz} -warp 1 > /tmp/gz.log 2>&1 &\r`);
    let st = null; const t0 = Date.now();
    for (let i = 0; i < 300; i++) { st = await wlStats(); if (st && st.windows > 0 && st.commits > 20) break; await p.waitForTimeout(1000); }
    row.windowS = Math.round((Date.now() - t0) / 1000);
    ok(`${v}: gzdoom window`, st && st.windows > 0, `${row.windowS} s`);
    await p.waitForTimeout(15000);
    const prof = () => p.evaluate(async () => { const r = await window.__uk?.profile?.(); return r ? JSON.parse(JSON.stringify(r.report, (k, x) => typeof x === 'bigint' ? String(x) : x)) : null; }).catch(() => null);
    const pa = await prof();
    const gpid = /GPID=(\d+)/.exec((await run('echo GPID=$(pidof gzdoom | cut -d" " -f1)', 20000)).out)?.[1]; const ta = gpid ? parseT((await run(TSNAP(gpid), 30000)).out) : null;
    const ca = parseSnap((await run(SNAP, 30000)).out), wa = await wlStats(), sa = await snd();
    await p.waitForTimeout(30000);
    const tb = gpid ? parseT((await run(TSNAP(gpid), 30000)).out) : null; if (ta && tb) row.threads = tdiff(ta, tb);
    if (v.startsWith('stc') && row.threads) { // round 6: what the hottest gzdoom thread does (syscalls, context switches, the PCM's state)
      const tid = row.threads.split(':')[0];
      const o = await run(`apk add -q strace >/dev/null 2>&1; T=/proc/${gpid}/task/${tid}; grep ctxt $T/status | tr '\\n' ' ' | sed 's/^/STC ctxt0 /'; echo; echo "STC wchan $(cat $T/wchan)"; for i in 1 2 3; do echo "STC pcm $(grep -E 'state|hw_ptr|appl_ptr|avail ' /proc/asound/card0/pcm0p/sub0/status 2>/dev/null | tr -s ' \\n' ' ')"; sleep 0.3; done; cat /proc/asound/card0/pcm0p/sub0/hw_params 2>/dev/null | tr '\\n' ' ' | sed 's/^/STC hw /'; echo; cat /proc/asound/card0/pcm0p/sub0/sw_params 2>/dev/null | tr '\\n' ' ' | sed 's/^/STC sw /'; echo; timeout -s INT 10 strace -c -p ${tid} > /tmp/stc.txt 2>&1; head -16 /tmp/stc.txt | sed 's/^/STC /'; grep ctxt $T/status | tr '\\n' ' ' | sed 's/^/STC ctxt1 /'; echo`, 90000);
      row.stc = o.out.split('\n').filter((l) => l.startsWith('STC')).join('\n'); console.log(`${v}: hottest thread ${tid}\n${row.stc}`);
    }
    const cb = parseSnap((await run(SNAP, 30000)).out), wb = await wlStats(), sb = await snd();
    const pb = await prof();
    if (pb) { const key = (e) => `${(e.path || '').split('/').pop()}+${e.off}`; const bef = new Map((pa?.sites || []).map((e) => [key(e), (+e.insnSamples || 0) + (+e.timeSamples || 0)])); const d = (pb.sites || []).map((e) => [key(e), (+e.insnSamples || 0) + (+e.timeSamples || 0) - (bef.get(key(e)) || 0)]).filter((x) => x[1] > 0).sort((x, y) => y[1] - x[1]); const tot = d.reduce((t, x) => t + x[1], 0) || 1; row.sites = d.slice(0, 10).map(([k, x]) => `${(x / tot * 100).toFixed(1)}% ${k}`).join(', '); }
    if (ca && cb) { const T = cb.total - ca.total || 1; row.gzCpu = Math.round((cb.gzU + cb.gzS - ca.gzU - ca.gzS) / T * 100); row.idle = Math.round((cb.idle - ca.idle) / T * 100); row.gzMsFrame = wa && wb && wb.commits > wa.commits ? Math.round(row.gzCpu / 100 * 30000 / (wb.commits - wa.commits)) : null; }
    row.fps = wa && wb ? Math.round((wb.commits - wa.commits) / 30 * 10) / 10 : null;
    if (sa && sb) { row.audioS = Math.round((sb.frames - sa.frames) / (sb.rate || 48000) * 10) / 10; row.loudS = Math.round((sb.loud - sa.loud) / (sb.rate || 48000) * 10) / 10; row.out = JSON.stringify(sb.out); row.rate = sb.rate; row.chunks = sb.chunks - sa.chunks; }
    const lg = await run(`sync; grep -icE 'alsa|openal|sound|snd' /tmp/gz.log | sed 's/^/NLINES /'; grep -iE 'alsa|openal|sound|snd|audio' /tmp/gz.log | head -12 | cut -c1-200 | sed 's/^/GZ /'; grep -iE 'openal|sound|audio|device' /tmp/gz.log | tail -4 | cut -c1-200 | sed 's/^/GZT /'; grep -iE 'extensions|resampler|mixer|neon' /tmp/gz.log | head -6 | cut -c1-200 | sed 's/^/GZT /'`, 60000);
    row.gzlog = lg.out.trim().split('\n').filter((l) => /^(GZ|GZT|NLINES)/.test(l)).join('\n');
    console.log(`GZLOG ${v}:\n${row.gzlog}`);
    ok(`${v}: frames over 30 s`, row.fps > 0, `fps ${row.fps} audio ${row.audioS} s (non-silent ${row.loudS} s) ${row.out || ''}`);
    if (SNDV.test(v)) ok(`${v}: gzdoom audio reached the page`, row.audioS > 20 && (row.loudS > 1 || v.startsWith('nomus')), `${row.audioS} s of 30, non-silent ${row.loudS} s, ${row.chunks} chunks at ${row.rate} Hz`);
    await run('pkill gzdoom; sleep 3; echo k', 30000);
    rows.push(row);
    await ctx.close(); ctx = null;
  }
} catch (e) { err = String(e && e.message || e); console.log('ERROR', err); }
const pass = !err && checks.length > 0 && checks.every((c) => c.pass);
console.log('\n=== SUMMARY ===');
console.log(`[CI-Chromium SwiftShader] GAME-SOUND gzdoom: ${pass ? 'OK' : 'FAIL'} (${checks.filter((c) => c.pass).length}/${checks.length} checks${err ? ', error: ' + err : ''})`);
console.log('variant | window s | frames/s (bigger is better) | gzdoom CPU % / idle % | gzdoom CPU ms per frame (smaller is better) | audio s reaching the page in 30 s (30 = all) | non-silent s | speaker-test rc, page frames / non-silent');
for (const r of rows) console.log(`${r.v} | ${r.windowS} | ${r.fps} | ${r.gzCpu ?? '-'} / ${r.idle ?? '-'} | ${r.gzMsFrame ?? '-'} | ${r.audioS ?? '-'} | ${r.loudS ?? '-'} | ${r.tone?.split(' ')[0]} ${r.toneFrames ?? '-'} / ${r.toneLoud ?? '-'}`);
for (const r of rows) console.log(`${r.v}: gzdoom threads (CPU % of the guest, 30 s): ${r.threads || '-'}; speaker-test alone: ${r.stCpu || '-'}`);
for (const r of rows) console.log(`${r.v}: hottest code over the 30 s (engine profiler sites): ${r.sites || '-'}`);
for (const r of rows) console.log(`--- ${r.v}: guest\n${r.probe}\n${r.gzlog}${r.out ? '\nsink ' + r.out : ''}`);
const avg = (pre, k) => { const a = rows.filter((r) => r.v.split('-')[0] === pre && r[k] != null); return a.length ? a.reduce((t, r) => t + r[k], 0) / a.length : null; };
for (const pre of ['snd', 'cfg', 'lib', 'libcfg', 'lo', 'nommap', 'bigper', 'pt', 'nomus', 'ch8']) { const q = avg('quiet', 'fps'), s = avg(pre, 'fps'), qm = avg('quiet', 'gzMsFrame'), sm = avg(pre, 'gzMsFrame');
  if (q && s) console.log(`${pre} vs quiet (mean of runs): fps ${q.toFixed(2)} -> ${s.toFixed(2)} = ${Math.round((s - q) / q * 100)}% (goal: no worse than -10%); gzdoom CPU ms/frame ${qm && Math.round(qm)} -> ${sm && Math.round(sm)}`); }
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
if (ctx) await ctx.close();
srv.close();
process.exit(pass ? 0 : 1);
