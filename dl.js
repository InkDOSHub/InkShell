// dl (item D2): `dl URL [OUT]` downloads through the BROWSER's network stack (fetch in the program's Worker), not the guest's
// Wisp relay (D1: page fetch ~99 MB/s vs guest wget over Wisp 0.58 MB/s), and streams the bytes into a guest file in
// chunks of ~1 MB (never the whole file in JS). Only hosts that send CORS "*" (registry.npmjs.org, files.pythonhosted.org,
// pypi.org); the browser does the TLS, which the guest cannot. It is a "JS program" like inkvideo (wasi.js jsProgram): the
// stub /usr/local/bin/dl is a wasm module with only a custom section "inkshell.js" = "dl".
export const HOSTS = ['registry.npmjs.org', 'files.pythonhosted.org', 'pypi.org'];
const USAGE = `usage: dl URL [OUT]   download URL (https, hosts: ${HOSTS.join(', ')}) through the browser into OUT (default: the URL's file name)\n`;
const enc = new TextEncoder();
const MB = 1048576;

export function main({ args, sys, base: BASE, size: SIZE }) {
  const cstr = (s) => { const b = enc.encode(s), o = new Uint8Array(b.length + 1); o.set(b); return o; };
  const write = (fd, data) => { for (let o = 0; o < data.length;) { const c = data.subarray(o, o + Math.min(SIZE, data.length - o)); const { r } = sys(1, [fd, BASE, c.length], c); if (r <= 0) return false; o += r; } return true; };
  const say = (s) => write(1, enc.encode(s + '\n')), err = (s) => write(2, enc.encode('dl: ' + s + '\n'));
  const url = args[1], argOut = args[2];
  if (!url || url === '-h' || url === '--help') { write(url ? 1 : 2, enc.encode(USAGE)); return url ? 0 : 2; }
  let u;
  try { u = new URL(url); } catch { err('not a URL: ' + url); return 2; }
  if (u.protocol !== 'https:' || !HOSTS.includes(u.hostname)) {
    err(`${u.hostname}: not on the list of hosts the browser can fetch (${HOSTS.join(', ')}); they send CORS headers, others do not. Use: wget ${u.protocol === 'https:' ? 'http://...' : url} (slower, no https)`);
    return 2;
  }
  if (typeof fetch !== 'function') { err('no fetch() here'); return 1; }
  let out = argOut || decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '') || 'download';
  return run().catch((e) => { err(e && e.message || String(e)); return 1; });

  async function run() {
    const t0 = performance.now();
    let r;
    try { r = await fetch(u.href, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' }); }
    catch (e) { err('the browser could not fetch it (network or CORS): ' + (e && e.message || e)); return 1; }
    if (!r.ok) { err('HTTP ' + r.status + ' ' + r.statusText); return 1; }
    const total = +r.headers.get('content-length') || 0;
    const fd = sys(257, [-100, BASE, 0x241 | 0x80000, 0o644], cstr(out)).r; // O_WRONLY|O_CREAT|O_TRUNC
    if (fd < 0) { err(`cannot create ${out} (error ${-fd})`); try { await r.body.cancel(); } catch {} return 1; }
    const CH = Math.min(SIZE || MB, MB), buf = new Uint8Array(CH);
    let fill = 0, bytes = 0, wms = 0, lastP = t0, lastB = 0, ok = true;
    const flush = () => { // one guest write per ~1 MB
      if (!fill) return true;
      const a = performance.now(), good = write(fd, buf.subarray(0, fill)); wms += performance.now() - a; fill = 0; return good;
    };
    const rd = r.body.getReader();
    for (;;) {
      let x;
      try { x = await rd.read(); } catch (e) { err('download broke: ' + (e && e.message || e)); ok = false; break; }
      if (x.done) break;
      let v = x.value;
      while (v.length) {
        const n = Math.min(CH - fill, v.length);
        buf.set(v.subarray(0, n), fill); fill += n; bytes += n; v = v.subarray(n);
        if (fill === CH && !flush()) { err('write failed (disk full?)'); ok = false; break; }
      }
      if (!ok) break;
      const now = performance.now();
      if (now - lastP >= 2000) {
        say(`dl: ${(bytes / MB).toFixed(1)}${total ? ' / ' + (total / MB).toFixed(1) : ''} MB, ${((bytes - lastB) / MB / ((now - lastP) / 1000)).toFixed(1)} MB/s`);
        lastP = now; lastB = bytes;
      }
    }
    if (ok && !flush()) { err('write failed (disk full?)'); ok = false; }
    sys(3, [fd]);
    if (!ok) { try { await rd.cancel(); } catch {} err(`${out} is incomplete (${(bytes / MB).toFixed(1)} MB), remove it`); return 1; }
    if (total && bytes !== total) { err(`${out}: got ${bytes} bytes, expected ${total}`); return 1; }
    const s = (performance.now() - t0) / 1000;
    say(`dl: ${out}: ${bytes} bytes (${(bytes / MB).toFixed(1)} MB) in ${s.toFixed(1)} s = ${(bytes / MB / Math.max(s, 0.001)).toFixed(1)} MB/s (guest writes ${(wms / 1000).toFixed(1)} s, chunk ${CH / 1024} KB)`);
    return 0;
  }
}
