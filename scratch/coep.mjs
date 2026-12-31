import { createRequire } from 'node:module';
import { serve, openInkShell } from '/home/user/InkShell/tests/lib/page.mjs';
const { chromium } = createRequire('/opt/node22/lib/node_modules/')('playwright');
const N = +process.argv[2] || 20;
const srv = await serve({ root: '/home/user/InkShell' });
const browser = await chromium.launch();
let hits = 0;
for (let i = 1; i <= N; i++) {
  const ev = [];
  const p = await openInkShell(browser, { url: srv.url, query: '?mem=384', log: (k, d) => ev.push([k, d]) });
  // every answer from Cloudflare's Turnstile host: status, CORP header, redirect target
  p.page?.on?.('response', (r) => /challenges\.cloudflare\.com/.test(r.url()) && ev.push(['cf', `${r.status()} corp=${r.headers()['cross-origin-resource-policy'] || '-'} ${r.url().slice(0, 90)}`]));
  // also catch every response blocked by COEP, with its URL and headers
  const l = await p.pageLoaded(60000);
  void 0;
  const b = l.ok ? await p.linuxBooted(60000) : l;
  await new Promise((r) => setTimeout(r, 3000));
  const bad = ev.filter(([k, d]) => k === 'cf' || /Coep|BLOCKED/.test(k + d));
  if (bad.length) hits++;
  console.log(`run ${i} booted=${b.ok} events=${bad.length}`);
  for (const [k, d] of bad) console.log('   ', k, d.slice(0, 300));
  await Promise.race([p.close(), new Promise((r) => setTimeout(r, 15000))]);
}
console.log(`=== SUMMARY ===\nruns with a COEP/failed request: ${hits}/${N}`);
await browser.close(); srv.close();
