// README screenshots (no real names): the live page in WebKit, as iPhone and as iPad (landscape).
// Terminal after a few commands, then Settings and About. usage: PW=<playwright index.mjs> PRINT_URL=... node tests/prints.mjs
import fs from 'node:fs';
const pw = await import(process.env.PW || 'playwright');
const { devices } = pw;
const URL0 = process.env.PRINT_URL || 'https://hub.inkdos.workers.dev/InkShell/';
fs.mkdirSync('prints', { recursive: true });
let bad = 0;
const B = {};
for (const [name, kind, dev] of [['chromium', 'chromium', { viewport: { width: 1280, height: 800 } }], ['iphone', 'webkit', devices['iPhone 15']], ['ipad', 'webkit', devices['iPad Pro 11 landscape']]]) {
  B[kind] = B[kind] || await pw[kind].launch();
  const c = await B[kind].newContext({ ...dev });
  const p = await c.newPage();
  const logs = [];
  p.on('console', (m) => logs.push(m.type() + ' ' + m.text().slice(0, 300)));
  p.on('pageerror', (e) => logs.push('pageerror ' + String(e).slice(0, 300)));
  await p.goto(URL0);
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; });
  const until = async (re, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (re.test(await text())) return true; await p.waitForTimeout(300); } return false; };
  if (!await until(/[$#⇒] ?$/m, 75000)) { const st = await p.evaluate(() => ({ UK, iso: self.crossOriginIsolated, sw: !!navigator.serviceWorker?.controller, uk: window.__uk && { wasi: window.__uk.wasi, stages: window.__uk.stages } })).catch((e) => String(e)); console.log(name + ': no prompt ' + JSON.stringify(st) + '\n' + (await text()).slice(-1500) + '\n--- console ---\n' + logs.slice(-40).join('\n')); await p.screenshot({ path: `prints/fail-${name}.png` }); bad++; await c.close(); continue; }
  const uk = await p.evaluate(() => UK);
  await p.evaluate(() => send('clear; uname -sm; cat /etc/alpine-release; ls /\r'));
  await until(/bin[\s\S]*[$#⇒] ?$/m, 20000);
  await p.waitForTimeout(800);
  await p.screenshot({ path: `prints/InkShell-${name}-terminal.png` });
  await p.evaluate(() => $('settings').click()); await p.waitForTimeout(4500);
  await p.screenshot({ path: `prints/InkShell-${name}-settings.png` });
  await p.evaluate(() => { $('fechar').click(); $('i').click(); }); await p.waitForTimeout(500);
  await p.screenshot({ path: `prints/InkShell-${name}-about.png` });
  console.log(name + ': ok, engine ' + (uk ? 'unkernel' : 'InkSoC'));
  await c.close();
}
for (const b of Object.values(B)) await b.close();
process.exit(bad ? 1 : 0);
