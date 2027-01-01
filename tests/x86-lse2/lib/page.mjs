// VERIFY-INKSHELL driver: serves an InkShell tree with the real site's headers, opens it in a fresh browser context and tells
// apart three stages that a page test must not mix up:
//   1. page loaded   - the document finished loading and the terminal (xterm `term`, `send`) exists;
//   2. Linux booted  - the shell prompt is on screen AND a probe command really ran in the guest (its output came back);
//   3. command ran   - a command's output and exit code came back between two markers that only the guest's printf can
//                      write: the typed line holds a nonce and `%s` placeholders, never the finished marker, so the echo of
//                      the typed text can never count as output.
// Used by tools/verify.mjs; new page tests may use it too. Old tests keep their own code (owner 27/12: no refactor now).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { REAL_HEADERS } from '../../real-headers.mjs';

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain',
};
export const PROMPT = /Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m;
// the page prints this line when its first-boot set-up has finished (unkernel.js): before it, /bin/sh may still be BusyBox
export const READY = /· type help/;

/** Serves `root` (Range support, real headers). `overrides` maps a URL path to replacement bytes (planted faults in tests). */
export function serve({ root, overrides = {} }) {
  const misses = [];
  const srv = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const h = { ...REAL_HEADERS, 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
    h['content-type'] = TYPES[path.extname(rel)] || 'application/octet-stream';
    let body = Object.hasOwn(overrides, rel) ? Buffer.from(overrides[rel]) : null;
    if (!body) {
      const p = path.join(root, rel);
      if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
        misses.push(rel);
        res.writeHead(404, h);
        res.end();
        return;
      }
      body = p;
    }
    const size = typeof body === 'string' ? fs.statSync(body).size : body.length;
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    const a = m ? (m[1] ? +m[1] : size - +m[2]) : 0,
      b = m && m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(m ? 206 : 200, {
      ...h,
      'content-length': b - a + 1,
      ...(m ? { 'content-range': `bytes ${a}-${b}/${size}` } : {}),
    });
    if (typeof body === 'string') fs.createReadStream(body, { start: a, end: b }).pipe(res);
    else res.end(body.subarray(a, b + 1));
  });
  return new Promise((ok) =>
    srv.listen(0, '127.0.0.1', () =>
      ok({ url: `http://127.0.0.1:${srv.address().port}`, misses, close: () => srv.close() }),
    ),
  );
}

const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a crashed page can leave a browser call pending forever: every such call gets a deadline
const within = (pr, ms, v) => Promise.race([Promise.resolve(pr).catch(() => v), sleep(ms).then(() => v)]);

/** One page of InkShell in a fresh context of `browser` (a Playwright Browser). Every event goes to `log(kind, data)`. */
export async function openInkShell(browser, { url, query = '', log = () => {} }) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } }); // fresh: no cookies, no storage
  const page = await ctx.newPage();
  let crashed = false;
  page.on('pageerror', (e) => log('pageerror', String(e.message || e)));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && log(`console.${m.type()}`, m.text()));
  page.on('crash', () => {
    crashed = true;
    log('crash', 'the page process crashed');
  });
  page.on('requestfailed', (r) => log('requestfailed', `${r.url()} ${r.failure()?.errorText || ''}`));
  page.on('response', (r) => r.status() >= 400 && log('http', `${r.status()} ${r.url()}`));

  const text = () =>
    page
      .evaluate(() => {
        // joins rows that xterm wrapped, so a long output line stays one line
        const b = term.buffer.active;
        let s = '';
        for (let i = 0; i < b.length; i++) {
          const l = b.getLine(i);
          s += (i && !l.isWrapped ? '\n' : '') + l.translateToString(true);
        }
        return s;
      })
      .then(strip);
  async function waitFor(test, ms) {
    const t0 = Date.now();
    for (;;) {
      if (crashed) return { ok: false, why: 'page crashed', ms: Date.now() - t0 };
      const s = await text().catch(() => '');
      const v = test(s);
      if (v) return { ok: true, value: v, ms: Date.now() - t0 };
      if (Date.now() - t0 > ms)
        return { ok: false, why: `no answer in ${ms} ms`, ms: Date.now() - t0, tail: s.slice(-1500) };
      await sleep(250);
    }
  }

  return {
    page,
    get crashed() {
      return crashed;
    },
    /** Stage 1: the document loaded and the terminal exists. Nothing about Linux. */
    async pageLoaded(ms = 60000) {
      const t0 = Date.now();
      try {
        await page.goto(`${url}/index.html${query}`, { waitUntil: 'load', timeout: ms });
        await page.waitForFunction(() => typeof term === 'object' && typeof send === 'function', null, { timeout: ms });
        return { ok: true, ms: Date.now() - t0 };
      } catch (e) {
        return { ok: false, why: String(e.message).split('\n')[0], ms: Date.now() - t0 };
      }
    },
    /** Stage 2: the prompt is on screen, then a probe proves the guest answers (output from the kernel, not the UI). */
    async linuxBooted(ms = 240000) {
      const p = await waitFor((s) => PROMPT.test(s), ms);
      if (!p.ok) return { ...p, why: `no shell prompt: ${p.why}` };
      // the prompt alone is not enough: the set-up runs until the ready line (found by the first fresh-agent test, 27/12)
      const r = await waitFor((s) => READY.test(s), Math.max(5000, ms - p.ms));
      if (!r.ok) return { ...r, ms: p.ms + r.ms, why: `prompt but no ready line: ${r.why}` };
      const probe = await this.run('cat /proc/version', 60000);
      const ok = probe.rc === 0 && /^Linux version /m.test(probe.stdout);
      return {
        ok,
        ms: p.ms + r.ms + probe.ms,
        prompt_ms: p.ms,
        probe: probe.stdout.slice(0, 200),
        why: ok ? '' : `probe failed: ${probe.why || probe.rc}`,
      };
    },
    /** Stage 3: runs one command in the guest shell; output and exit code only count between the two printf markers. */
    async run(cmd, ms = 60000) {
      const n = crypto.randomBytes(6).toString('hex');
      const line = `V_=${n}; printf '\\n@@S%s@@\\n' "$V_"; { ${cmd}\n} 2>&1; printf '\\n@@E%s:%s@@\\n' "$V_" "$?"`;
      const t0 = Date.now();
      await page.evaluate((t) => send(t), `${line}\r`);
      const re = new RegExp(`@@S${n}@@\\n([\\s\\S]*?)\\n?@@E${n}:(\\d+)@@`);
      const r = await waitFor((s) => re.exec(s), ms);
      if (!r.ok) {
        await page.evaluate(() => send('\x03')).catch(() => {}); // Ctrl-C, so the next step finds a prompt again
        return { rc: null, stdout: '', ms: Date.now() - t0, why: r.why, tail: r.tail };
      }
      return { rc: Number(r.value[2]), stdout: r.value[1].replace(/\n$/, ''), ms: Date.now() - t0 };
    },
    /** Live documents after a forced GC (Chromium only; null elsewhere). */
    async documents() {
      try {
        const c = await ctx.newCDPSession(page);
        await c.send('Performance.enable');
        for (let i = 0; i < 3; i++) {
          await c.send('HeapProfiler.collectGarbage');
          await sleep(500);
        }
        const v = (await c.send('Performance.getMetrics')).metrics.find((x) => x.name === 'Documents')?.value;
        await c.detach();
        return v ?? null;
      } catch {
        return null;
      }
    },
    async reload(ms = 60000) {
      await page.reload({ waitUntil: 'load', timeout: ms });
      await page.waitForFunction(() => typeof term === 'object', null, { timeout: ms });
    },
    /** Kills the page's renderer (Chromium only): for testing the recovery path. */
    async crash() {
      const c = await within(ctx.newCDPSession(page), 5000, null);
      if (c) within(c.send('Page.crash'), 3000); // never answers: the renderer is gone
      for (let i = 0; i < 20 && !crashed; i++) await sleep(250);
    },
    /** All text of the terminal and of the page body (null if the page cannot answer). */
    screenText: () =>
      crashed
        ? Promise.resolve('')
        : within(
            Promise.all([text(), page.evaluate(() => document.body.innerText)]).then((a) => a.join('\n')),
            10000,
            null,
          ),
    screenshot: (file) =>
      crashed ? Promise.resolve() : within(page.screenshot({ path: file, timeout: 15000 }), 20000).catch(() => {}),
    close: () => within(ctx.close(), 10000),
  };
}
