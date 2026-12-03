// Item N2 step 0 (control, page JS only, no guest): speed of each candidate Wisp relay for a 32 MB Range of a real Alpine ISO,
// as ONE stream, as 4 streams on ONE WebSocket, and as 4 WebSockets (1 stream each). Runs in a plain WebKit page (no kernel).
// Tells whether the relay itself paces a stream (~0.5 MB/s, N1b) and whether parallel streams add up. usage: node tests/n2-relay-control.mjs
import { webkit, chromium } from 'playwright';
import fs from 'node:fs';
const RELAYS = (process.env.RELAYS || 'wss://wisp.mercurywork.shop/v86/,wss://anura.pro/,wss://wisp.run/').split(',');
const say = console.log, WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
let iso = null;
try { const idx = await (await fetch('http://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/')).text(); iso = (/href="(alpine-virt-[\d.]+-x86_64\.iso)"/.exec(idx) || [])[1]; } catch (e) { say('listing failed ' + e.message); }
if (!iso) { say('=== SUMMARY ===\nFAIL: no ISO listing'); process.exit(1); }
const HOST = 'dl-cdn.alpinelinux.org', PATHN = `/alpine/latest-stable/releases/x86_64/${iso}`;
const browser = await (WK ? webkit : chromium).launch();
const page = await (await browser.newContext()).newPage();
await page.goto('about:blank');
// job: [{ws: index, id, from, len}] ; returns per stream bytes, MB/s, gap stats, close reason
const RUN = ([relay, nws, perWs, totalMB, timeoutMs]) => new Promise((resolve) => {
  const per = (totalMB << 20) / (nws * perWs), res = { streams: [], err: null }, t00 = performance.now();
  let live = nws * perWs, opened = 0;
  const gaps = [], enc = new TextEncoder();
  const done = () => { if (--live > 0) return; res.ms = performance.now() - t00; res.bytes = res.streams.reduce((a, s) => a + s.bytes, 0); res.gaps = gaps; resolve(res); };
  const tm = setTimeout(() => { res.err = 'timeout'; res.ms = performance.now() - t00; res.bytes = res.streams.reduce((a, s) => a + s.bytes, 0); res.gaps = gaps; resolve(res); }, timeoutMs);
  for (let w = 0; w < nws; w++) {
    const ws = new WebSocket(relay); ws.binaryType = 'arraybuffer';
    const S = []; for (let k = 0; k < perWs; k++) { const s = { bytes: 0, msgs: 0, close: null, first: 0, last: 0, fin: false }; S.push(s); res.streams.push(s); }
    let up = false;
    const fin = (s) => { if (s.fin) return; s.fin = true; done(); };
    ws.onerror = () => { if (!res.err) res.err = 'ws error ' + relay; for (const s of S) fin(s); };
    ws.onclose = () => { for (const s of S) fin(s); };
    ws.onmessage = (e) => {
      const t = performance.now(), v = new Uint8Array(e.data, 0, Math.min(9, e.data.byteLength));
      if (v[0] === 3 && !up) {
        up = true; if (++opened === nws) res.tOpen = t - t00;
        S.forEach((s, k) => {
          const id = k + 1, idx = w * perWs + k, from = Math.round(idx * per), to = Math.round((idx + 1) * per) - 1;
          const h = enc.encode(HOST), c = new Uint8Array(8 + h.length); c[0] = 1; new DataView(c.buffer).setUint32(1, id, true); c[5] = 1; new DataView(c.buffer).setUint16(6, 80, true);
          const cc = new Uint8Array(5 + 3 + h.length); cc[0] = 1; new DataView(cc.buffer).setUint32(1, id, true); cc[5] = 1; new DataView(cc.buffer).setUint16(6, 80, true); cc.set(h, 8); ws.send(cc);
          const r = enc.encode(`GET ${PATHN} HTTP/1.1\r\nHost: ${HOST}\r\nRange: bytes=${from}-${to}\r\nConnection: close\r\n\r\n`), d = new Uint8Array(5 + r.length); d[0] = 2; new DataView(d.buffer).setUint32(1, id, true); d.set(r, 5); ws.send(d);
          s.want = to - from + 1;
        });
      } else if (v[0] === 2 || v[0] === 4) {
        const s = S[new DataView(e.data).getUint32(1, true) - 1]; if (!s) return;
        if (v[0] === 2) { if (s.last) gaps.push(t - s.last); if (!s.first) s.first = t; s.last = t; s.bytes += e.data.byteLength - 5; s.msgs++; if (s.bytes >= s.want) fin(s); }
        else { s.close = e.data.byteLength > 5 ? v[5] : -1; fin(s); }
      }
    };
  }
});
const pct = (a, q) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); return +b[Math.min(b.length - 1, Math.floor(q * b.length))].toFixed(1); };
const rows = [];
for (const relay of RELAYS) for (const [label, nws, per] of [['1 stream', 1, 1], ['4 streams / 1 WebSocket', 1, 4], ['4 WebSockets', 4, 1]]) {
  const r = await page.evaluate(RUN, [relay, nws, per, 32, 90000]).catch((e) => ({ err: String(e), bytes: 0, ms: 1, streams: [], gaps: [] }));
  const mbs = r.bytes ? +((r.bytes / 1048576) / (r.ms / 1000)).toFixed(2) : 0;
  const row = { relay: relay.replace('wss://', '').slice(0, 24), label, mbs, mb: +(r.bytes / 1048576).toFixed(1), ms: Math.round(r.ms), msgs: r.streams.reduce((a, s) => a + s.msgs, 0), gapMed: pct(r.gaps || [], .5), gapP90: pct(r.gaps || [], .9), close: r.streams.map((s) => s.close).join(','), err: r.err };
  rows.push(row); say(`[${TAG}] ` + JSON.stringify(row));
}
await browser.close();
const sum = ['=== SUMMARY ===', ...rows.map((x) => `${x.relay} ${x.label}: ${x.mbs} MB/s (${x.mb} MB, ${x.ms} ms, gap med ${x.gapMed} p90 ${x.gapP90} ms, close ${x.close}${x.err ? ', ' + x.err : ''}) [${TAG}]`)].slice(0, 15);
const out = sum.join('\n'); say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
process.exit(rows.some((x) => x.mbs > 0) ? 0 : 1);
