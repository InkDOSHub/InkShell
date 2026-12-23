// item JITTAIL-IOS: WebAssembly tail calls on an iPhone/iPad, with an automatic way back (app/start-safety.js `tails`, unkernel.js IPAD-JIT).
// The real page boots the real Linux here with an iPhone's or iPad's user agent; "the tab dies" = its process is killed (Chromium:
// Page.crash; WebKit: kill -9 of the web process), so no pagehide, as on the device. ?jittail=auto = the rules, while the default is off.
//   1 who gets them: default, version 27.2 / none / 27.3 / 27.10 / 28, iPhone and Mac-looking iPad, not a Mac
//   2 a crash while starting: the next load has them off, says so once, and memory, cores and the crash marks are untouched
//   3 a crash while running, on the screen: the same. In the background: they stay on, the usual "tab closed" note is shown
//   4 another browser version: on again. A reload, a second open tab, a crashed tab of an older version: nothing is turned off
//   5 a start that hangs over 60 s and is reloaded by the user: off
//   6 ?jittail=2 / 0 still win over the remembered "off"
//   7 with TAILS_IOS = true (changed by this test's server) the normal address follows the same rules
//   8 the iPad address of docs/DEVICE-CHECK.md: no saved disk, `cat /run/inksoc/jittail` says ON, and OFF with the reason after a crash
// usage: BROWSER=webkit|chromium node tests/jittail-ios.mjs   (repo root)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pwm = await import(process.env.PW || 'playwright'), pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER === 'webkit', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]', PORT = 8163, root = process.cwd();
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const srv = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  if (flip && p.endsWith('/app/start-safety.js')) { const t = fs.readFileSync(p, 'utf8'), n = t.replace('const TAILS_IOS = false;', 'const TAILS_IOS = true;'); if (n === t) console.log('FLIP: the constant was not found'); res.writeHead(200, { 'content-type': TYPES['.js'], 'cache-control': 'no-store' }); res.end(n); return; }
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);
let flip = false; // case 7: app/start-safety.js is served with the default switched on

const checks = [];
const ok = (pass, name, got = '') => { checks.push(!!pass); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}${got === '' ? '' : ': ' + got}`); };
const IPHONE = (v) => `Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${v ? `Version/${v} ` : ''}Mobile/15E148 Safari/604.1`;
const IPAD = (v) => `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) ${v ? `Version/${v} ` : ''}Safari/605.1.15`;
const Q = '?net=0&swap=0&ukworker=1';

// the browser's profile lives through the crashes and through a "browser update" (another user agent)
class Device {
  constructor() { this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jt-')); }
  async open(ua, touch = 5) {
    if (this.ctx) await this.ctx.close();
    this.ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(this.dir, { viewport: { width: 1000, height: 800 }, userAgent: ua });
    await this.ctx.addInitScript(({ mac, touch }) => {
      Object.defineProperty(Navigator.prototype, 'platform', { configurable: true, get: () => mac ? 'MacIntel' : 'iPhone' });
      Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { configurable: true, get: () => touch });
      // what the page finds at its load, before the page's scripts touch it
      if (location.protocol === 'http:') window.__was = { boot: localStorage.getItem('inkshell-boot'), alive: localStorage.getItem('inkshell-alive') };
    }, { mac: /Macintosh/.test(ua), touch });
  }
  async page(q, old) {
    const p = old || await this.ctx.newPage();
    if (!old) { p.on('dialog', (d) => d.accept().catch(() => {})); p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200))); }
    await p.goto(`http://localhost:${PORT}/index.html${Q}${q}`);
    await p.evaluate(() => { if (!w) $('start').click(); });
    return p;
  }
  async kill(p) { // no pagehide: the process just goes away
    const gone = new Promise((r) => p.once('crash', r));
    if (WK) {
      const procs = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).map((d) => { try { return { pid: +d, cmd: fs.readFileSync(`/proc/${d}/cmdline`, 'utf8') }; } catch (e) { return { cmd: '' }; } });
      const web = procs.filter((x) => /(WPE|Kit)WebProcess/.test(x.cmd.split('\0')[0]));
      if (!web.length) throw new Error('no WebKit web process found');
      for (const x of web) try { process.kill(x.pid, 'SIGKILL'); } catch (e) {}
    } else { const c = await this.ctx.newCDPSession(p); c.send('Page.crash').catch(() => {}); }
    await Promise.race([gone, new Promise((r, j) => setTimeout(() => j(new Error('the page did not crash')), 20000))]);
    await p.close().catch(() => {});
  }
}
const choice = (p) => p.waitForFunction(() => window.__uk && window.__uk.jitTail, null, { timeout: 60000 }).then((h) => h.jsonValue());
const prompt = (p) => p.waitForFunction(() => !!w && ukBooted, null, { timeout: 240000, polling: 200 });
const state = (p) => p.evaluate(() => ({ mem: UKP.mem, memUser: UKP.memUser, cpus: UKP.cpus, fallback: !!window.__bootFallback, was: window.__was, hint: lowHint, off: JSON.parse(localStorage.getItem('inkshell-tails') || 'null'), live: Object.keys(localStorage).filter((k) => k.startsWith('inkshell-tails-live:')).map((k) => JSON.parse(localStorage.getItem(k)).st), boot: localStorage.getItem('inkshell-boot'), alive: localStorage.getItem('inkshell-alive') }));
const screen = (p) => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); s += (l.isWrapped ? '' : '\n') + l.translateToString(true); } return s; });
const counted = async (p) => { await p.waitForFunction(() => ((window.__uk.jitTailProof || {}).mods || 0) >= 100, null, { timeout: 60000 }).catch(() => {}); return p.evaluate(() => window.__uk.jitTailProof || {}); };
const setMem = (p) => p.evaluate(() => { localStorage.setItem('uk-machine', JSON.stringify({ ...JSON.parse(localStorage.getItem('uk-machine') || '{}'), mem: 512, memUser: true, cpus: 1 })); });
const NOTE = /That mode is now off on this device until the browser is updated/, DROP = /The browser closed this tab last time/;
const safe = (s) => s.mem === 512 && s.memUser === true && !s.fallback && !s.was.boot;
const brief = (s) => JSON.stringify({ mem: s.mem, memUser: s.memUser, fallback: s.fallback, off: s.off && s.off.how, live: s.live, boot: !!s.boot, alive: s.alive });
let err = '', dev = null;
try {
  // 1: who gets them
  for (const [name, ua, q, want, touch] of [
    ['iPhone 27.3, normal address (the default)', IPHONE('27.3'), '', /^off$/],
    ['iPad 27.3, normal address (the default)', IPAD('27.3'), '', /^off$/],
    ['iPhone 27.2', IPHONE('27.2'), '&jittail=auto', /^off: .*version 27\.2/],
    ['iPad 27.2.1 (it crashed on 13/12)', IPAD('27.2.1'), '&jittail=auto', /^off: .*version 27\.2\.1/],
    ['iPad app without "Version/"', IPAD(''), '&jittail=auto', /^off: .*does not say its version/],
    ['iPhone 27.3', IPHONE('27.3'), '&jittail=auto', /^on: /],
    ['iPad 27.3 (Mac user agent)', IPAD('27.3'), '&jittail=auto', /^on: /],
    ['iPad 27.10', IPAD('27.10'), '&jittail=auto', /^on: /],
    ['iPhone 28.0', IPHONE('28.0'), '&jittail=auto', /^on: /],
    ['a Mac, 27.3 (no touch: the engine chooses, as today)', IPAD('27.3'), '&jittail=auto', /^SDK choice/, 0],
  ]) {
    dev = new Device(); await dev.open(ua, touch); const got = await choice(await dev.page(q)); ok(want.test(got), name, got); await dev.ctx.close();
  }

  // 2: a crash while starting
  dev = new Device(); await dev.open(IPAD('27.3'));
  let p = await dev.page('&jittail=auto'); await prompt(p); await setMem(p);
  let c = await counted(p), s = await state(p);
  ok(c.from === 'worker' && c.mods >= 20 && c.tail > c.mods / 2, 'on: the engine really uses them', JSON.stringify(c));
  ok(s.live.join() === 'run' && !s.boot && !s.alive, 'on: only their own mark while Linux runs', brief(s));
  await dev.page('&jittail=auto', p); s = await state(p); let got = await choice(p);
  ok(/^on: /.test(got) && !s.off, 'a reload while running turns nothing off', got);
  await p.waitForFunction(() => window.__uk.bootStep === 'createKernel', null, { timeout: 60000, polling: 10 });
  s = await state(p); ok(s.live.join() === 'start' && !s.boot, 'starting: only their own mark', brief(s));
  await dev.kill(p);
  p = await dev.page('&jittail=auto'); got = await choice(p); await prompt(p); s = await state(p); c = await counted(p);
  ok(/^off: .*starting/.test(got) && s.off && s.off.how === 'start', 'crash while starting: off at the next load', got);
  ok(c.mods >= 20 && c.tail === 0, 'crash while starting: the engine really runs without them', JSON.stringify(c));
  ok(safe(s) && !s.hint, 'crash while starting: memory setting untouched', brief(s));
  ok(NOTE.test((await screen(p)).replace(/\n/g, ' ')), 'crash while starting: the terminal says it');
  await dev.page('&jittail=auto', p); got = await choice(p); await prompt(p);
  ok(/^off: /.test(got) && !NOTE.test((await screen(p)).replace(/\n/g, ' ')), 'the load after that: still off, said only once', got);
  // 6: the address wins
  await dev.page('&jittail=2', p); got = await choice(p); ok(got === 'on (?jittail=2)', '?jittail=2 still forces them on', got);
  await dev.page('&jittail=0', p); got = await choice(p); ok(got === 'off', '?jittail=0 still forces them off', got);
  await prompt(p); await p.goto('about:blank'); await p.waitForTimeout(7000); // Chromium writes localStorage to the disk a few seconds later

  // 4: a browser update; 3: a crash while running
  await dev.open(IPAD('27.4'));
  p = await dev.page('&jittail=auto'); got = await choice(p); await prompt(p); s = await state(p);
  ok(/^on: /.test(got) && !s.off, 'after a browser update: on again', got);
  const p2 = await dev.page('&jittail=auto'); got = await choice(p2); s = await state(p2);
  ok(/^on: /.test(got) && !s.off, 'a second tab next to an open one: nothing is turned off', got + ' ' + brief(s));
  await p2.close({ runBeforeUnload: false }); await p.waitForTimeout(1000);
  await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('inkshell-tails-live:') && JSON.parse(localStorage.getItem(k)).st !== 'run') localStorage.removeItem(k); }); // Playwright's close may skip pagehide
  // a tab that takes its lock and writes its mark just after the locks were read is not dead
  got = await p.evaluate(async () => { const L = navigator.locks, real = L.query.bind(L); L.query = async () => { const r = await real(); localStorage.setItem('inkshell-tails-live:late', JSON.stringify({ ver: '27.4', st: 'start' })); return r; };
    const t = await tails.start(); tails.running(); delete L.query; localStorage.removeItem('inkshell-tails-live:late'); return JSON.stringify({ on: t.on, why: t.why, off: localStorage.getItem('inkshell-tails') }); });
  ok(/"on":true/.test(got) && /"off":null/.test(got), 'a tab that starts at the same moment is not taken for a dead one', got);
  await p.evaluate(() => { localStorage.removeItem('inkshell-tails'); });
  // the user switches to another app while Linux starts
  await dev.page('&jittail=auto', p); await p.waitForFunction(() => window.__uk && window.__uk.bootStep === 'createKernel', null, { timeout: 60000, polling: 10 });
  const seen = await p.evaluate(() => { const o = [], see = (h) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); document.dispatchEvent(new Event('visibilitychange')); o.push(Object.keys(localStorage).filter((k) => k.startsWith('inkshell-tails-live:')).map((k) => JSON.parse(localStorage.getItem(k)).st).join() || 'none'); }; see(true); see(false); see(true); return [ukBooted, ...o, localStorage.getItem('inkshell-boot') ? 'boot mark' : 'no boot mark'].join(' '); });
  ok(seen === 'false none start none no boot mark', 'while starting: no mark in the background, back on the screen', seen);
  await dev.kill(p);
  p = await dev.page('&jittail=auto'); got = await choice(p); await prompt(p); s = await state(p);
  ok(/^on: /.test(got) && !s.off && safe(s), 'closed in the background while starting: they stay on, memory untouched', got + ' ' + brief(s));
  // in the background first: iOS closing a tab there is no sign against them
  await p.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  s = await state(p); ok(!s.live.length && s.alive === '512', 'in the background: the usual mark, not theirs', brief(s));
  await dev.kill(p);
  p = await dev.page('&jittail=auto'); got = await choice(p); await prompt(p); s = await state(p);
  ok(/^on: /.test(got) && !s.off && safe(s), 'closed in the background: they stay on', got);
  ok(DROP.test((await screen(p)).replace(/\n/g, ' ')), 'closed in the background: the usual note is shown');
  // hidden and back: their mark returns
  await p.evaluate(() => { for (const h of [true, false]) { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); document.dispatchEvent(new Event('visibilitychange')); } });
  s = await state(p); ok(s.live.join() === 'run' && !s.alive, 'back on the screen: their own mark again', brief(s));
  await dev.kill(p);
  p = await dev.page('&jittail=auto'); got = await choice(p); await prompt(p); s = await state(p);
  ok(/^off: .*running/.test(got) && s.off && s.off.how === 'run', 'crash while running: off at the next load', got);
  ok(safe(s) && !s.hint, 'crash while running: memory untouched, no lower one suggested', brief(s));
  await p.goto('about:blank');

  // 4: the crash was on the version before the update
  await p.goto(`http://localhost:${PORT}/VERSION-none`).catch(() => {});
  await p.evaluate(() => { localStorage.removeItem('inkshell-tails'); localStorage.setItem('inkshell-tails-live:old', JSON.stringify({ ver: '27.3', st: 'run' })); });
  p = await dev.page('&jittail=auto', p); got = await choice(p); s = await state(p);
  ok(/^on: /.test(got) && !s.off, 'a tab that died before the update does not count', got);
  // 5: a start that hangs
  await prompt(p);
  await p.evaluate(() => { bootTail = null; ukBooted = false; tails.end(); return tails.start(); }); // the prompt is never seen
  await p.evaluate(() => { window.__uk.t0 -= 61000; });
  await dev.page('&jittail=auto', p); got = await choice(p); s = await state(p);
  ok(/^off: .*prompt/.test(got) && s.off && s.off.how === 'stuck' && safe(s), 'a start that hangs, reloaded after 60 s: off', got + ' ' + brief(s));
  await dev.ctx.close();

  // 7: the default switched on
  flip = true;
  for (const [name, ua, q, want] of [['iPhone 27.3', IPHONE('27.3'), '', /^on: /], ['iPad 27.2', IPAD('27.2'), '', /^off: /], ['iPhone 27.3, ?jittail=0', IPHONE('27.3'), '&jittail=0', /^off$/]]) {
    dev = new Device(); await dev.open(ua); got = await choice(await dev.page(q)); ok(want.test(got), 'default switched on: ' + name, got); await dev.ctx.close();
  }
  flip = false;

  // 8: the owner's iPad lines
  const doc = (/InkShell\/(\?data=0[^`\s]*jittail=auto[^`\s]*)`/.exec(fs.readFileSync('docs/DEVICE-CHECK.md', 'utf8')) || [])[1] || '';
  dev = new Device(); await dev.open(IPAD('27.3'));
  p = await dev.ctx.newPage(); p.on('dialog', (d) => d.accept().catch(() => {}));
  const guest = (cmd) => p.evaluate((c) => window.__uk.vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: 60000 }).then((r) => (r.stdout || '').trim()), cmd);
  const line = async (re) => { let t = ''; for (let i = 0; i < 60 && !re.test(t); i++) { await p.waitForTimeout(1000); t = await guest('cat /run/inksoc/jittail 2>/dev/null; ls /run/gfxtest 2>/dev/null'); } return t.replace(/\n/g, ' '); };
  const go = async () => { await p.goto(`http://localhost:${PORT}/index.html${doc}`); await p.evaluate(() => { if (!w) $('start').click(); }); await prompt(p); };
  await go(); let t = await line(/tail calls: ON.*\n.*gfxtest/s);
  ok(doc && /tail calls: ON .*the page chose on: browser version 27\.3/.test(t), 'the iPad address: ON', doc + ' ' + t);
  s = await state(p); t = await guest('grep " /data " /proc/mounts; true'); ok(!t && !s.boot && !s.alive && s.live.join() === 'run', 'the iPad address: no saved disk, no memory mark', brief(s));
  await dev.kill(p); p = await dev.ctx.newPage(); p.on('dialog', (d) => d.accept().catch(() => {}));
  await go(); t = await line(/tail calls: OFF.*\n.*gfxtest/s); s = await state(p);
  ok(/tail calls: OFF .*the page chose off: the page died while Linux was running/.test(t) && !s.fallback && !s.hint && !s.was.boot && !s.was.alive, 'the iPad address after a crash: OFF, with the reason', t);
  await dev.ctx.close();
} catch (e) { err = String((e && e.stack) || e).slice(0, 600); console.log('ERROR', err); }
const N = 40, pass = !err && checks.length === N && checks.every(Boolean);
console.log('\n=== SUMMARY ===');
console.log(`${TAG} jittail-ios: ${pass ? 'OK' : 'FAIL'} ${checks.filter(Boolean).length}/${N} checks (bigger is better)${err ? ', error: ' + err.split('\n')[0] : ''}`);
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
if (dev && dev.ctx) await dev.ctx.close().catch(() => {});
srv.close();
process.stdout.write('', () => process.exit(pass ? 0 : 1));
