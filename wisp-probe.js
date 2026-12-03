// Item N2: pick the fastest public Wisp relay. N1b/N2 measured the public relay at ~0.46 MB/s per WebSocket (a per-connection cap,
// the same for 1 or 4 streams on one socket), while another public relay gives ~1.5 MB/s or more. Probe: each candidate gets one
// WebSocket, a TCP stream to the Alpine CDN (plain HTTP, ~1.4 MB APKINDEX), time-boxed; the result is cached in localStorage for 1 h.
// The fallback (current relay) wins unless a candidate is at least 1.5x faster. Any failure = the fallback.
const KEY = 'inkshell.wisp.pick';
const HOST = 'dl-cdn.alpinelinux.org', PATH = '/alpine/latest-stable/main/x86_64/APKINDEX.tar.gz';
const enc = new TextEncoder();

function probe(url, boxMs) {
  return new Promise((resolve) => {
    let ws, bytes = 0, t0 = 0, done = false, up = false;
    const fin = () => {
      if (done) return; done = true; clearTimeout(tm);
      try { ws.close(); } catch (e) {}
      resolve(t0 ? bytes / 1048576 / Math.max(0.2, (performance.now() - t0) / 1000) : 0);
    };
    const tm = setTimeout(fin, boxMs);
    try { ws = new WebSocket(url); } catch (e) { resolve(0); return; }
    ws.binaryType = 'arraybuffer';
    ws.onerror = () => fin();
    ws.onclose = () => fin();
    ws.onmessage = (e) => {
      const v = new Uint8Array(e.data);
      if (v[0] === 3 && !up) {
        up = true;
        const h = enc.encode(HOST), c = new Uint8Array(8 + h.length);
        c[0] = 1; new DataView(c.buffer).setUint32(1, 1, true); c[5] = 1; new DataView(c.buffer).setUint16(6, 80, true); c.set(h, 8);
        ws.send(c);
        const r = enc.encode(`GET ${PATH} HTTP/1.1\r\nHost: ${HOST}\r\nConnection: close\r\n\r\n`), d = new Uint8Array(5 + r.length);
        d[0] = 2; new DataView(d.buffer).setUint32(1, 1, true); d.set(r, 5);
        t0 = performance.now(); ws.send(d);
      } else if (v[0] === 2) { bytes += v.length - 5; if (bytes >= 1048576) fin(); }
      else if (v[0] === 4) fin();
    };
  });
}

// -> { url, rates: {url: MB/s}, cached }. Never throws, never takes longer than boxMs + 1 s.
export async function pickRelay(fallback, candidates, boxMs = 2500) {
  const all = [fallback, ...candidates.filter((u) => u !== fallback)];
  try {
    const c = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (c && Date.now() - c.t < 3600000 && all.includes(c.url)) return { url: c.url, rates: c.rates, cached: true };
  } catch (e) {}
  const rates = {};
  try {
    const r = await Promise.race([Promise.all(all.map((u) => probe(u, boxMs).then((x) => { rates[u] = +x.toFixed(2); }))), new Promise((res) => setTimeout(res, boxMs + 1000))]);
    void r;
  } catch (e) {}
  let url = fallback;
  const base = rates[fallback] || 0;
  for (const u of all) if ((rates[u] || 0) > Math.max(base * 1.5, 0.05) && (rates[u] || 0) > (rates[url] || 0)) url = u;
  try { localStorage.setItem(KEY, JSON.stringify({ t: Date.now(), url, rates })); } catch (e) {}
  return { url, rates, cached: false };
}
