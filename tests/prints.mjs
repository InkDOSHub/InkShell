// README screenshots (no real names): the live page in WebKit, as iPhone and as iPad (landscape).
// Terminal after a few commands, then Settings and About. usage: PW=<playwright index.mjs> PRINT_URL=... node tests/prints.mjs
import fs from 'node:fs';
const { webkit, devices } = await import(process.env.PW || 'playwright');
const URL0 = process.env.PRINT_URL || 'https://hub.inkdos.workers.dev/InkShell/';
fs.mkdirSync('prints', { recursive: true });
const browser = await webkit.launch();
let bad = 0;
for (const [name, dev] of [['iphone', devices['iPhone 15']], ['ipad', devices['iPad Pro 11 landscape']]]) {
  const c = await browser.newContext({ ...dev });
  const p = await c.newPage();
  await p.goto(URL0);
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; });
  const until = async (re, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (re.test(await text())) return true; await p.waitForTimeout(300); } return false; };
  if (!await until(/[$#⇒] ?$/m, 180000)) { console.log(name + ': no prompt\n' + (await text()).slice(-1500)); bad++; await c.close(); continue; }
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
await browser.close();
process.exit(bad ? 1 : 0);
