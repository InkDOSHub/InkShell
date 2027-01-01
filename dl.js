// What: the command `dl`: downloads a URL with the browser's own network into a file of Linux.
// Never: hold the whole file in memory, or go through the relay.
// dl (item D2): `dl URL [OUT]` downloads through the BROWSER's network stack (fetch in the program's Worker), not the guest's
// Wisp relay (D1: page fetch ~99 MB/s vs guest wget over Wisp 0.58 MB/s), and streams the bytes into a guest file in
// chunks of ~1 MB (never the whole file in JS). Only hosts that send CORS "*" (registry.npmjs.org, files.pythonhosted.org,
// pypi.org); the browser does the TLS, which the guest cannot. It is a "JS program" like inkvideo (wasi.js jsProgram): the
// stub /usr/local/bin/dl is a wasm module with only a custom section "inkshell.js" = "dl".
// WINE-FEX-PKG: `dl site:PATH` fetches PATH from InkShell's own site (the folder this file is served from, e.g. GitHub
// Pages): same origin, so no CORS question; used by winefex-setup for the FEX DLLs (winefex/).
export const HOSTS = ['registry.npmjs.org', 'files.pythonhosted.org', 'pypi.org'];
const USAGE =
  `usage: dl [-s] URL [OUT]   download URL (https, hosts: ${HOSTS.join(', ')}; or site:PATH = a file of InkShell's ` +
  `own site) through the browser into OUT (default: the URL's file name)\n` +
  `  -s  one streamed request instead of 2 MB range requests (more memory garbage in the page)\n`;
/** site:PATH -> URL of a file of this site (same folder as dl.js), or null */
export function siteUrl(arg, base = import.meta.url) {
  const p = arg.slice(5);
  if (!p || /^[a-z][\w+.-]*:|^\/\/|(^|\/)\.\.(\/|$)|\\/i.test(p)) return null;
  const b = new URL('./', base),
    u = new URL(p.replace(/^\/+/, ''), b);
  return u.origin === b.origin && u.pathname.startsWith(b.pathname) ? u : null;
}
const enc = new TextEncoder();
const MB = 1048576;
const PIECE = 2 * MB; // range mode: one request and one guest write per piece (the piece is the only buffer)

export function main({ args, sys, base: BASE, size: SIZE }) {
  const cstr = (s) => {
    const b = enc.encode(s),
      o = new Uint8Array(b.length + 1);
    o.set(b);
    return o;
  };
  const write = (fd, data) => {
    for (let o = 0; o < data.length; ) {
      const c = data.subarray(o, o + Math.min(SIZE, data.length - o));
      const { r } = sys(1, [fd, BASE, c.length], c);
      if (r <= 0) return false;
      o += r;
    }
    return true;
  };
  const say = (s) => write(1, enc.encode(s + '\n')),
    err = (s) => write(2, enc.encode('dl: ' + s + '\n'));
  const pos = args.slice(1).filter((a) => !(a === '-s' || a === '--stream')),
    stream = pos.length < args.length - 1,
    url = pos[0],
    argOut = pos[1];
  if (!url || url === '-h' || url === '--help') {
    write(url ? 1 : 2, enc.encode(USAGE));
    return url ? 0 : 2;
  }
  let u;
  const site = url.startsWith('site:');
  try {
    u = site ? siteUrl(url) : new URL(url);
  } catch {
    u = null;
  }
  if (!u) {
    err((site ? 'not a path of this site: ' : 'not a URL: ') + url);
    return 2;
  }
  if (!site && (u.protocol !== 'https:' || !HOSTS.includes(u.hostname))) {
    err(
      `${u.hostname}: not on the list of hosts the browser can fetch (${HOSTS.join(', ')}); they send CORS ` +
        `headers, others do not. Use: wget ${u.protocol === 'https:' ? 'http://...' : url} (slower, no https)`,
    );
    return 2;
  }
  if (typeof fetch !== 'function') {
    err('no fetch() here');
    return 1;
  }
  let out = argOut || decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '') || 'download';
  return run().catch((e) => {
    err((e && e.message) || String(e));
    return 1;
  });

  async function run() {
    const t0 = performance.now(),
      opts = { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' };
    let r = null,
      total = 0,
      ranged = false;
    if (!stream) {
      // the first piece; a server that ignores Range (200) is streamed, a refused Range header (CORS preflight) falls back too
      try {
        r = await fetch(u.href, { ...opts, headers: { Range: `bytes=0-${PIECE - 1}` } });
        const m = r.status === 206 && /\/(\d+)\s*$/.exec(r.headers.get('content-range') || '');
        if (m) {
          ranged = true;
          total = +m[1];
        } else if (r.status === 206) {
          try {
            await r.body.cancel();
          } catch {}
          r = null;
        }
      } catch {
        r = null;
      }
    }
    if (!r) {
      try {
        r = await fetch(u.href, opts);
      } catch (e) {
        err('the browser could not fetch it (network or CORS): ' + ((e && e.message) || e));
        return 1;
      }
    }
    if (!r.ok) {
      err('HTTP ' + r.status + ' ' + r.statusText);
      return 1;
    }
    if (!ranged) total = +r.headers.get('content-length') || 0;
    const fd = sys(257, [-100, BASE, 0x241 | 0x80000, 0o644], cstr(out)).r; // O_WRONLY|O_CREAT|O_TRUNC
    if (fd < 0) {
      err(`cannot create ${out} (error ${-fd})`);
      try {
        await r.body.cancel();
      } catch {}
      return 1;
    }
    const CH = ranged ? PIECE : Math.min(SIZE || MB, MB),
      buf = ranged ? null : new Uint8Array(CH);
    let fill = 0,
      bytes = 0,
      wms = 0,
      lastP = t0,
      lastB = 0,
      ok = true;
    const put = (data) => {
      const a = performance.now(),
        good = write(fd, data);
      wms += performance.now() - a;
      return good;
    };
    const flush = () => {
      if (!fill) return true;
      const good = put(buf.subarray(0, fill));
      fill = 0;
      return good;
    }; // one guest write per ~1 MB
    const progress = () => {
      const now = performance.now();
      if (now - lastP >= 2000) {
        say(
          `dl: ${(bytes / MB).toFixed(1)}${total ? ' / ' + (total / MB).toFixed(1) : ''} MB, ` +
            `${((bytes - lastB) / MB / ((now - lastP) / 1000)).toFixed(1)} MB/s`,
        );
        lastP = now;
        lastB = bytes;
      }
    };
    let rd = null;
    if (ranged) {
      for (let pos = 0; ok; ) {
        let piece;
        try {
          piece = new Uint8Array(await r.arrayBuffer());
        } catch (e) {
          err('download broke: ' + ((e && e.message) || e));
          ok = false;
          break;
        }
        if (!piece.length || !put(piece)) {
          err(piece.length ? 'write failed (disk full?)' : 'empty piece');
          ok = false;
          break;
        }
        bytes += piece.length;
        pos += piece.length;
        progress();
        if (pos >= total) break;
        try {
          r = await fetch(u.href, { ...opts, headers: { Range: `bytes=${pos}-${Math.min(pos + PIECE, total) - 1}` } });
        } catch (e) {
          err('download broke: ' + ((e && e.message) || e));
          ok = false;
          break;
        }
        if (r.status !== 206) {
          err('HTTP ' + r.status + ' on a range request');
          ok = false;
        }
      }
    } else {
      rd = r.body.getReader();
      for (;;) {
        let x;
        try {
          x = await rd.read();
        } catch (e) {
          err('download broke: ' + ((e && e.message) || e));
          ok = false;
          break;
        }
        if (x.done) break;
        let v = x.value;
        while (v.length) {
          const n = Math.min(CH - fill, v.length);
          buf.set(v.subarray(0, n), fill);
          fill += n;
          bytes += n;
          v = v.subarray(n);
          if (fill === CH && !flush()) {
            err('write failed (disk full?)');
            ok = false;
            break;
          }
        }
        if (!ok) break;
        progress();
      }
      if (ok && !flush()) {
        err('write failed (disk full?)');
        ok = false;
      }
    }
    sys(3, [fd]);
    if (!ok) {
      try {
        if (rd) await rd.cancel();
      } catch {}
      err(`${out} is incomplete (${(bytes / MB).toFixed(1)} MB), remove it`);
      return 1;
    }
    if (total && bytes !== total) {
      err(`${out}: got ${bytes} bytes, expected ${total}`);
      return 1;
    }
    const s = (performance.now() - t0) / 1000;
    say(
      `dl: ${out}: ${bytes} bytes (${(bytes / MB).toFixed(1)} MB) in ${s.toFixed(1)} s = ` +
        `${(bytes / MB / Math.max(s, 0.001)).toFixed(1)} MB/s (guest writes ${(wms / 1000).toFixed(1)} s, chunk ` +
        `${CH / 1024} KB, ${ranged ? 'range' : 'stream'})`,
    );
    return 0;
  }
}
