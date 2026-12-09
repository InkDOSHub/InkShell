// Item CORES-AUTO step 1 (measure first): can the unkernel guest take extra CPUs offline (Linux CPU hotplug,
// /sys/devices/system/cpu/cpuN/online), and what does an idle extra CPU cost? Boots the page [CI-WebKit] with 1 and 2 cores
// (Settings `cpus` in localStorage 'uk-machine'; COOP/COEP served so the page is cross-origin isolated like the Hub) and per boot
// records: boot ms (start click -> prompt), single-thread BusyBox awk loop ms (min of 3), guest MemTotal/MemAvailable MB.
// On 2 cores it also probes hotplug: the sysfs files, CONFIG_HOTPLUG_CPU, `echo 0 > cpu1/online` (and back), and taskset/cpuset
// (soft alternative: keep work on CPU 0). Harness copied from tests/bench-par.mjs. 1 browser, 1 rep.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const COI = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'cross-origin' };
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404, COI); res.end(); return; }
  const size = fs.statSync(p).size, h = { ...COI, 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8134);
const BASE = 'http://localhost:8134/index.html';
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const CORES = (process.env.CORES || '1,2').split(',').map(Number);
const T0 = Date.now(), say = (s) => console.log(`[${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const R = {}; // R[cores] = { boot, awk, memTotal, memAvail, nproc, hp: {...}, err }
let err = '';
const dog = setTimeout(() => { err += 'watchdog: no end after 18 min; '; say('WATCHDOG'); finish(); }, 18 * 60000);
const AWK = `busybox awk 'BEGIN{for(i=0;i<1000000;i++)s+=i;print s}' >/dev/null`;
// output keys are written as "@""@KEY=" so the echoed command line never matches /@@KEY=/ (round 1 parsed the echo)
const K = (k) => `"@""@${k}="`;

async function one(cores) {
  const r = R[cores] = { boot: 0, awk: 0, memTotal: 0, memAvail: 0, nproc: '?', hp: null, err: '' };
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-')), { viewport: { width: 1400, height: 900 } });
  try {
    const p = ctx.pages()[0] || await ctx.newPage();
    p.on('pageerror', (e) => say('[page error] ' + e.message));
    p.on('console', (m) => { const t = m.text(); if (/\[host\]|Workers|CPUs|did not start/i.test(t)) say('[console] ' + t.slice(0, 200)); });
    const lim = (pr, ms, what) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('page did not answer in ' + ms + ' ms: ' + what)), ms))]);
    const text = () => lim(p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }), 30000, 'read the terminal').then(strip);
    const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(100); } };
    let seq = 0;
    const sh = async (cmd, ms = 60000) => {
      const id = ++seq; await p.evaluate(() => term.clear());
      await p.evaluate((t) => send(t), `${cmd}; echo CAE${id}$((1+1))\r`);
      const s = await until(new RegExp(`^CAE${id}2\\s*$`, 'm'), ms);
      return s == null ? '' : s.slice(0, s.search(new RegExp(`^CAE${id}2`, 'm')));
    };
    await p.addInitScript((n) => { try { if (!localStorage.getItem('uk-machine')) localStorage.setItem('uk-machine', JSON.stringify({ cpus: n })); } catch (e) {} }, cores);
    await lim(p.goto(BASE + '?engine=unkernel&mem=256'), 60000, 'load');
    const tb = Date.now();
    await lim(p.evaluate(() => { if (!w) $('start').click(); }), 30000, 'start');
    if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
    r.boot = Date.now() - tb;
    const np = await sh(`echo NP=$(grep -c ^processor /proc/cpuinfo) MT=$(awk '/^MemTotal/{print int($2/1024)}' /proc/meminfo) MA=$(awk '/^MemAvailable/{print int($2/1024)}' /proc/meminfo)`, 30000);
    r.nproc = (/NP=(\d+)/.exec(np) || [0, '?'])[1]; r.memTotal = +((/MT=(\d+)/.exec(np) || [0, 0])[1]); r.memAvail = +((/MA=(\d+)/.exec(np) || [0, 0])[1]);
    await sh(AWK, 120000); // warm-up
    const ts = [];
    for (let i = 0; i < 3; i++) {
      const o = await sh(`s=$(cut -d" " -f1 /proc/uptime); ${AWK}; e=$(cut -d" " -f1 /proc/uptime); echo ${K('AWKMS')}$(awk -v s=$s -v e=$e 'BEGIN{print int((e-s)*1000)}')`, 120000);
      const m = /@@AWKMS=(\d+)/.exec(o); if (m) ts.push(+m[1]);
    }
    r.awk = ts.length ? Math.min(...ts) : 0;
    say(`[${TAG}] cores ${cores}: boot ${r.boot} ms, nproc ${r.nproc}, awk 1M ${ts.join('/')} ms, MemTotal ${r.memTotal} MB, MemAvailable ${r.memAvail} MB`);
    if (cores > 1) {
      const C = '/sys/devices/system/cpu';
      const o = await sh([
        `echo ${K('ONLINE')}$(cat ${C}/online 2>&1)`, `echo ${K('POSSIBLE')}$(cat ${C}/possible 2>&1)`,
        `echo ${K('CPU1')}$(ls ${C}/cpu1 2>&1 | tr '\\n' ' ')`,
        `echo ${K('CFG')}$( (zcat /proc/config.gz 2>/dev/null || cat /proc/config 2>/dev/null) | grep -E 'HOTPLUG_CPU|^CONFIG_SMP=|^CONFIG_NR_CPUS=|^CONFIG_CPUSETS=' | tr '\\n' ' ')`,
        `[ -e ${C}/cpu1/online ] && echo ${K('HASFILE')}1 || echo ${K('HASFILE')}0`,
        `echo 0 > ${C}/cpu1/online 2>/tmp/hp.err; echo ${K('OFFRC')}$?; echo ${K('OFFERR')}$(cat /tmp/hp.err); echo ${K('AFTER')}$(cat ${C}/online)`,
        `echo 1 > ${C}/cpu1/online 2>/dev/null; echo ${K('ONRC')}$?`,
        `echo ${K('TASKSET')}$(command -v taskset || echo none)`, `echo ${K('CPUSET')}$(cat /sys/fs/cgroup/cpuset.cpus.effective 2>&1 | head -c 60)`,
      ].join('; '), 60000);
      const g = (k) => ((new RegExp('^@@' + k + '=(.*)$', 'm').exec(o) || [0, ''])[1]).trim();
      r.hp = { online: g('ONLINE'), possible: g('POSSIBLE'), cpu1: g('CPU1'), cfg: g('CFG'), file: g('HASFILE'), off: g('OFFRC') || '?', offErr: g('OFFERR'), after: g('AFTER') || '?', on: g('ONRC') || '?', taskset: g('TASKSET'), cpuset: g('CPUSET') };
      say(`[${TAG}] hotplug probe:\n${o.trim()}`);
    }
  } catch (e) { r.err = String(e && e.message || e).slice(0, 200); say('ERROR ' + (e && e.stack || e)); }
  await ctx.close().catch(() => {});
}
try { for (const c of CORES) await one(c); } catch (e) { err += String(e && e.message || e); }
clearTimeout(dog);
finish();
function finish() {
  const L = [];
  for (const c of CORES) {
    const r = R[c]; if (!r) continue;
    L.push(`[${TAG}] cores ${c}: ` + (r.err ? 'FAIL ' + r.err : `boot ${r.boot} ms, awk 1M ${r.awk} ms (min of 3, 10 ms steps), nproc ${r.nproc}, MemTotal ${r.memTotal} MB, MemAvailable ${r.memAvail} MB`));
  }
  const a = R[1], b = R[2];
  if (a && b && a.awk && b.awk) L.push(`[${TAG}] 2 cores (both online) vs 1: boot ${b.boot - a.boot >= 0 ? '+' : ''}${b.boot - a.boot} ms, awk ${((b.awk / a.awk - 1) * 100).toFixed(1)}%, MemAvailable ${b.memAvail - a.memAvail} MB`);
  const hp = b && b.hp;
  let verdict = 'INCOMPLETE';
  if (hp) {
    verdict = !hp.online ? 'INCOMPLETE' : hp.file === '1' && hp.off === '0' && /^0$/.test(hp.after) ? 'SUPPORTED' : 'UNSUPPORTED';
    L.push(`[${TAG}] sysfs online=${hp.online} possible=${hp.possible} cpu1/online file=${hp.file === '1' ? 'yes' : 'no'} (cpu1: ${hp.cpu1.slice(0, 60)}); config: ${hp.cfg || '(no /proc/config.gz)'}`);
    L.push(`[${TAG}] echo 0 > cpu1/online: rc ${hp.off} ${hp.offErr ? '(' + hp.offErr.slice(0, 80) + ')' : ''} -> online=${hp.after}; back on rc ${hp.on}; taskset ${hp.taskset}; cpuset ${hp.cpuset}`);
  }
  L.push(`[${TAG}] HOTPLUG: ${verdict}`);
  if (err) L.push(`[${TAG}] ERROR: ${err.slice(0, 200)}`);
  const sum = L.slice(0, 15).join('\n');
  fs.writeFileSync('cores-auto-summary.txt', sum + '\n');
  say('=== SUMMARY ===\n' + sum);
  srv.close();
  process.exit(verdict === 'INCOMPLETE' ? 1 : 0);
}
