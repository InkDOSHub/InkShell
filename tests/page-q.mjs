// item FULLCHECK-PREP: any browser test with an extra page query, and the proof of which engine really booted.
// Preloaded, so no test changes:   PAGE_QUERY='jit2=1' NODE_OPTIONS="--import $PWD/tests/page-q.mjs" node tests/X.mjs
// - page.goto() of index.html gets PAGE_QUERY added ('' = the default page; 'default' is the same as '').
// - on the first load whose kernel answers, `uname -v` in the guest is compared with the build id inside the .wasm file that the query asks for
//   (vendor/unkernel or vendor/unkernel-jit2): one line "[page-q] engine OK jit2 #<id> ...". ?jit2=1 in the URL alone proves nothing.
// - at the end, a wrong engine, or no kernel seen at all, prints "[page-q] engine FAIL" and makes the exit code 1.
// PAGE_QUERY not set: does nothing. PAGE_Q_PROOF=0: only the query (tests that never boot the guest).
import fs from 'node:fs';

// the engine of the plain page, from uk-env.js
export const defaultEngine = /DEFAULT_ENGINE = '(\w+)'/.exec(
  fs.readFileSync(new URL('../uk-env.js', import.meta.url), 'utf8'),
)[1];

if (process.env.PAGE_QUERY !== undefined) {
  const ask = process.env.PAGE_QUERY.replace(/^[?&]+/, ''),
    query = ask === 'default' ? '' : ask;
  const flag = new URLSearchParams(query).get('jit2');
  const want = flag === '1' ? 'jit2' : flag === '0' ? 'jit1' : defaultEngine;
  const idOf = (dir) => {
    const m = /Linux version [^\0]*? (#[0-9a-f]{12}) /.exec(
      fs.readFileSync(new URL(`../vendor/${dir}/unkernel.wasm`, import.meta.url)).toString('latin1'),
    );
    return m ? m[1] : '?';
  };
  const ids = { jit1: idOf('unkernel'), jit2: idOf('unkernel-jit2') };
  if (ids.jit1 === ids.jit2 || Object.values(ids).includes('?'))
    throw new Error('page-q: the two kernels cannot be told apart: ' + JSON.stringify(ids));
  const proof = process.env.PAGE_Q_PROOF !== '0',
    seen = new Set(),
    busy = new WeakSet();

  const addQuery = (url) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return url;
    }
    if (!query || !/^https?:$/.test(u.protocol) || !/(\/|\/index\.html)$/.test(u.pathname)) return url;
    return u.origin + u.pathname + (u.search ? u.search + '&' : '?') + query + u.hash;
  };
  const check = async (page) => {
    // in the background: the test goes on
    if (seen.size || busy.has(page)) return;
    busy.add(page);
    for (const t0 = Date.now(); !seen.size && !page.isClosed() && Date.now() - t0 < 900000; ) {
      const v = await page
        .evaluate(async () => {
          const vm = window.__uk && window.__uk.vm;
          if (!vm) return null;
          const r = await vm.exec('/bin/busybox', ['uname', '-v'], { user: 'root', timeout: 20000 });
          const o = r && r.stdout !== undefined ? r.stdout : r;
          return typeof o === 'string' ? o : new TextDecoder().decode(o);
        })
        .catch(() => null); // the page is loading, or gone
      const m = v && /#[0-9a-f]{12}/.exec(v);
      if (m && !seen.size) {
        seen.add(m[0]);
        const got = Object.keys(ids).find((k) => ids[k] === m[0]) || 'unknown';
        console.log(
          `[page-q] engine ${got === want ? 'OK' : 'FAIL'} ${got} ${v.trim()} | asked ${want}, page query "${query}"`,
        );
      } else await new Promise((r) => setTimeout(r, 1000).unref());
    }
  };
  const pw = await import(process.env.PW || 'playwright'),
    patched = new WeakSet();
  const patch = (obj, name, make) => {
    const P = Object.getPrototypeOf(obj);
    if (patched.has(P)) return;
    patched.add(P);
    const f = P[name];
    P[name] = make(f);
  };
  const onPage = (page) =>
    patch(
      page,
      'goto',
      (goto) =>
        async function (url, ...a) {
          const r = await goto.call(this, addQuery(url), ...a);
          if (proof && /^http/.test(url)) check(this);
          return r;
        },
    );
  const onContext = (ctx) => {
    ctx.pages().forEach(onPage);
    patch(
      ctx,
      'newPage',
      (f) =>
        async function (...a) {
          const p = await f.apply(this, a);
          onPage(p);
          return p;
        },
    );
  };
  const onBrowser = (b) =>
    patch(
      b,
      'newContext',
      (f) =>
        async function (...a) {
          const c = await f.apply(this, a);
          onContext(c);
          return c;
        },
    );
  const type = Object.getPrototypeOf(pw.chromium || pw.default.chromium),
    launch = type.launch,
    persistent = type.launchPersistentContext;
  type.launch = async function (...a) {
    const b = await launch.apply(this, a);
    onBrowser(b);
    return b;
  };
  type.launchPersistentContext = async function (...a) {
    const c = await persistent.apply(this, a);
    onContext(c);
    return c;
  };

  process.on('exit', () => {
    if (!proof) return;
    if (!seen.size) console.log(`[page-q] engine FAIL no guest kernel answered | asked ${want}, page query "${query}"`);
    if (!seen.has(ids[want])) process.exitCode = 1;
  });
}
