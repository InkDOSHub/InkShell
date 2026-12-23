// item WEBKIT-LAB: the lab page (?lab=, lab.js) with a tiny list, in the real page with the real Linux.
//   1 without ?lab nothing of the lab is loaded and Linux starts as always; the owner's settings, saved disk and cached programs are noted
//   2 a full run after one tap: a test that hangs is given up, the engine of ?jit2=1 is proven, the report has every number
//   3 a tab that dies during a test: tried once more; twice: "tab ended", the list goes on; the 4th death stops the list
//   4 a reload in the middle and a hidden page are marked; Stop and Continue; an address that is not the next test runs nothing
//   5 nothing of the owner changed: every other localStorage key, the databases, the cached programs; Clear leaves nothing of the lab
// CASE=each: the real tests once each (?lab=short). Alpine's packages come over a local Wisp relay from a small mirror here (as in
//   tests/pkg-sweep.mjs; needs `ws` and curl), so the public relay is not used.
// usage: BROWSER=webkit|chromium node tests/lab.mjs   (repo root; PW = playwright package path, PORT)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFile } from 'node:child_process';

const pwm = await import(process.env.PW || 'playwright'),
  pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER === 'webkit',
  TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]',
  PORT = +process.env.PORT || 8171,
  root = process.cwd(),
  EACH = process.env.CASE === 'each';
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
};
const MEM = +process.env.MEM || 0,
  SMALL = WK || (MEM && MEM < 700); // MEM: the Linux memory in MB (WebKit in CI gets 320)
let asked = [];
let sent = 0; // bytes the guest took from the mirror
const MIR = PORT + 100,
  RELAY = PORT + 200,
  REPO = 'https://dl-cdn.alpinelinux.org/alpine/v3.24';
// test only (CASE=each): the page may use the local ws:// relay, the lab's addresses name it, and the guest's apk reads the mirror
// (/x/HOST/... on the mirror = https://HOST/..., for the catalog's programs that are not on this site, such as clang)
const EDIT = {
  '/uk-relay.js': [
    "u.protocol !== 'wss:' || !u.hostname",
    "(u.protocol !== 'wss:' && !(u.protocol === 'ws:' && u.hostname === 'localhost')) || !u.hostname",
  ],
  '/lab.js': [
    "const COMMON = 'data=0&ukworker=1'",
    `const COMMON = 'data=0&ukworker=1${MEM ? '&mem=' + MEM : ''}&wisp=${encodeURIComponent(`ws://localhost:${RELAY}/`)}'`,
    'i=0; while :; do apk add',
    "printf 'http://mirror.test/main\\\\nhttp://mirror.test/community\\\\n' > /etc/apk/repositories; i=0; while :; do apk add",
    'export REALBENCH_TGZ=',
    'printf "http://mirror.test/main\\\\nhttp://mirror.test/community\\\\n" > /etc/apk/repositories; ' +
      'sed -i "s,https://\\\\(registry.npmjs.org\\\\|github.com\\\\)/,http://mirror.test/x/\\\\1/," /etc/inksoc/wasm-catalog; ' +
      'export INKSOC_LIMIT_WAIT=1 REALBENCH_TGZ=',
    // when a step fails: the whole output, and whether programs still start afterwards (page console, printed by the test)
    'export REALBENCH_INSTALL=0; done;',
    `export REALBENCH_INSTALL=0; done; ${[
      'echo LAB-DIAG',
      '/bin/busybox df -k / /tmp',
      '/bin/busybox free',
      'python3 -c "print(1)"',
      'echo "python3 $?"',
      'head -c 40 /proc/uptime',
      'echo "head $?"',
      '/bin/busybox ls -la /tmp',
      '/bin/busybox ps',
      '/bin/busybox dmesg | /bin/busybox tail -n 15',
    ].join(' 2>&1; ')} 2>&1;`,
    'r.rounds = [];',
    "console.log('LAB-RAW ' + out); r.rounds = [];",
  ],
};
const consoleTail = []; // CASE=each: the page's last console lines, for a failed realbench
if (EACH) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labm-')),
    busy = new Map();
  const get = (u) => {
    const f = path.join(tmp, u.replace(/\W+/g, '_'));
    if (!busy.has(u))
      busy.set(
        u,
        new Promise((r) =>
          execFile(
            'curl',
            ['-sfL', '--retry', '3', '-o', f, u.startsWith('/x/') ? 'https://' + u.slice(3) : REPO + u],
            (e) => r(e ? null : f),
          ),
        ),
      );
    return busy.get(u);
  };
  http
    .createServer(async (q, s) => {
      const u = decodeURIComponent(q.url),
        f =
          /^\/[\w./+~%@-]+$/.test(u) &&
          (!u.startsWith('/x/') || /^\/x\/(registry\.npmjs\.org|github\.com\/InkDOSHub)\//.test(u)) &&
          !u.includes('..')
            ? await get(u)
            : null;
      if (!f) {
        console.log('MIRROR has no ' + u);
        s.writeHead(404);
        s.end();
        return;
      }
      sent += fs.statSync(f).size;
      s.writeHead(200, { 'content-length': fs.statSync(f).size });
      fs.createReadStream(f).pipe(s);
    })
    .listen(MIR, '127.0.0.1');
  process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
  const { WebSocketServer } = await import('ws');
  new WebSocketServer({ port: RELAY }).on('connection', (ws) => {
    // Wisp v1: mirror.test:80 = the mirror above, everything else refused
    const pk = (t, id, body) => {
        const b = Buffer.alloc(5 + body.length);
        b[0] = t;
        b.writeUInt32LE(id, 1);
        Buffer.from(body).copy(b, 5);
        if (ws.readyState === 1) ws.send(b);
      },
      st = new Map();
    const cont = (id) => {
      const c = Buffer.alloc(4);
      c.writeUInt32LE(1024);
      pk(3, id, c);
    };
    cont(0);
    ws.on('message', (d) => {
      const b = Buffer.from(d);
      if (b.length < 5) return;
      const id = b.readUInt32LE(1);
      if (b[0] === 1) {
        if (b[5] !== 1 || b.subarray(8).toString() !== 'mirror.test') {
          pk(4, id, [0x42]);
          return;
        }
        const s = net.connect(MIR, '127.0.0.1');
        st.set(id, s);
        s.n = 0;
        s.on('data', (x) => {
          for (let i = 0; i < x.length; i += 16384) pk(2, id, x.subarray(i, i + 16384));
        });
        s.on('error', () => {});
        s.on('close', () => {
          if (st.delete(id)) pk(4, id, [2]);
        });
      } else if (b[0] === 2 && st.has(id)) {
        const s = st.get(id);
        s.write(b.subarray(5));
        if (++s.n % 256 === 0) cont(id);
      } else if (b[0] === 4) {
        const s = st.get(id);
        st.delete(id);
        s?.destroy();
      }
    });
    ws.on('close', () => {
      for (const s of st.values()) s.destroy();
    });
  });
}
const srv = http
  .createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    asked.push(req.url);
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      res.writeHead(404);
      res.end();
      return;
    }
    const size = fs.statSync(p).size,
      h = {
        'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
        'accept-ranges': 'bytes',
        'cache-control': 'no-store',
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'credentialless',
        'cross-origin-resource-policy': 'same-origin',
      };
    const ed = EACH && EDIT[new URL(req.url, 'http://x').pathname];
    if (ed) {
      let s = fs.readFileSync(p, 'utf8');
      for (let i = 0; i < ed.length; i += 2) {
        if (s.split(ed[i]).length !== 2) throw new Error('not found: ' + ed[i]);
        s = s.replace(ed[i], () => ed[i + 1]);
      }
      res.writeHead(200, { ...h, 'content-length': Buffer.byteLength(s) });
      res.end(s);
      return;
    }
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m) {
      const a = m[1] ? +m[1] : size - +m[2],
        b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
      res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
      fs.createReadStream(p, { start: a, end: b }).pipe(res);
    } else {
      res.writeHead(200, { ...h, 'content-length': size });
      fs.createReadStream(p).pipe(res);
    }
  })
  .listen(PORT);
const URL0 = `http://localhost:${PORT}/index.html`;

const checks = [];
const ok = (pass, name, got = '') => {
  checks.push(!!pass);
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}${got === '' ? '' : ': ' + got}`);
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-'));
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(dir, {
  viewport: { width: 1000, height: 800 },
});
const newPage = async () => {
  const p = await ctx.newPage();
  p.on('dialog', (d) => d.accept().catch(() => {}));
  p.on('console', (m) => {
    if (!EACH || consoleTail.printed) return;
    const text = m.text();
    consoleTail.push(text.slice(0, 12000));
    if (consoleTail.length > 80) consoleTail.shift();
    if (!/^LAB-RAW/.test(text) || !/^\w+ +\d+ +FAIL/m.test(text)) return;
    consoleTail.printed = true; // the first failure is enough
    console.log(`REALBENCH FAILED, the page's console:\n${consoleTail.join('\n')}\nREALBENCH END`);
  });
  p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
  return p;
};
const st = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('inkshell-lab') || 'null')).catch(() => null); // null also while the page changes
const until = async (p, f, ms, what) => {
  const t0 = Date.now();
  let s;
  for (;;) {
    s = await st(p);
    if (s && f(s)) return s;
    if (Date.now() - t0 > ms)
      throw new Error(what + ' not seen in ' + ms / 1000 + ' s; state ' + JSON.stringify(s).slice(0, 700));
    await new Promise((r) => setTimeout(r, 150));
  }
};
const running = (n) => (s) => s.i === n && s.cur && s.cur.step === 'test running';
const out = async (p) => {
  await p.waitForSelector('#lab-out', { timeout: 60000 });
  return p.textContent('#lab-out');
};
async function kill(p) {
  // no pagehide: the process just goes away, then the browser loads the same address again, as Safari does
  const gone = new Promise((r) => p.once('crash', r)),
    url = p.url();
  if (WK) {
    const web = fs
      .readdirSync('/proc')
      .filter((d) => /^\d+$/.test(d))
      .filter((d) => {
        try {
          return /(WPE|Kit)WebProcess/.test(fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0')[0]);
        } catch (e) {
          return false;
        }
      });
    if (!web.length) throw new Error('no WebKit web process found');
    for (const d of web)
      try {
        process.kill(+d, 'SIGKILL');
      } catch (e) {}
  } else {
    const c = await ctx.newCDPSession(p);
    c.send('Page.crash').catch(() => {});
  }
  await Promise.race([gone, new Promise((r, j) => setTimeout(() => j(new Error('the page did not crash')), 20000))]);
  await p.close().catch(() => {});
  const n = await newPage();
  await n.goto(url);
  return n;
}
// what belongs to the owner: read on a page of the site that runs no code of ours
const owner = async () => {
  const p = await newPage();
  await p.goto(`http://localhost:${PORT}/vendor/xterm.css`);
  const r = await p.evaluate(async () => {
    const ls = {};
    for (const k of Object.keys(localStorage).sort()) ls[k] = localStorage.getItem(k);
    const c = await caches.open('inkshell-files-1');
    let opfs = [];
    try {
      for await (const [n] of (await navigator.storage.getDirectory()).entries()) opfs.push(n);
    } catch (e) {
      opfs = ['no OPFS'];
    }
    return {
      ls,
      dbs: indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name).sort() : [],
      opfs: opfs.sort(),
      prog: (await c.keys())
        .map((x) => x.url)
        .filter((u) => /[?&]sha=|unkernel-jit2|\/bench\//.test(u))
        .sort(),
    };
  });
  await p.close();
  return r;
};

// a program the owner installs in the normal page: in the browser's cache
const put = (p, n) =>
  p.evaluate(async (x) => {
    await (await caches.open('inkshell-files-1')).put(
      new URL(`catalog/${x}.wasm?sha=${x}`, location.href).href,
      new Response('mine'),
    );
  }, n);
const drop = (p, n) =>
  p.evaluate(async (x) => {
    await (await caches.open('inkshell-files-1')).delete(new URL(`catalog/${x}.wasm?sha=${x}`, location.href).href);
  }, n);

let err = '';
try {
  let p = await newPage();
  if (EACH) {
    await p.goto(URL0 + '?lab=short');
    await p.click('#lab-start');
    let last = -1;
    const s = await until(
      p,
      (x) => {
        if (x.i !== last) {
          last = x.i;
          console.log(`[${new Date().toISOString().slice(11, 19)}] at test ${x.i + 1}`);
        }
        return x.end;
      },
      2400000,
      'the end',
    );
    const t = await out(p);
    console.log(t);
    console.log(`INFO downloaded over the relay: ${(sent / 1e6).toFixed(0)} MB for the whole list`);
    ok(s.end === 'finished' && s.res.length === 6, 'the short list ends', s.end);
    ok(
      s.res
        .slice(0, 3)
        .every(
          (r) =>
            !r.why &&
            !r.note &&
            ['shell', 'awk', 'grep', 'sort', 'gzip', 'python3', 'sqlite3', '7zz', 'compile'].every(
              (n) => r.ms[n].length === (n === 'shell' ? 24 : 5) && r.ms[n].every((v) => v > 0),
            ),
        ),
      "programs: 5 values each (shell 24), Alpine's own programs",
      JSON.stringify(s.res.slice(0, 3).map((r) => r.why || r.note || r.ms)),
    );
    ok(
      s.res
        .slice(3, 5)
        .every(
          (r) =>
            !r.why &&
            r.rounds.length === 2 &&
            r.rounds.every((x) => x.ok) &&
            (!r.note ||
              (SMALL &&
                +(/^without the step build \(clang is not installed: (\d+) MB free/.exec(r.note) || [])[1] < 160)),
        ),
      'realbench: 2 rounds, every step OK' + (SMALL ? ' (clang may not fit in a small Linux, with the reason)' : ''),
      JSON.stringify(s.res.slice(3, 5).map((r) => r.why || [r.rounds, r.note])),
    );
    ok(
      // the vkwin pages have no processor part, so without WebGPU nothing ran and gfxtest says FAIL with this reason
      /^RESULT (OK|PARTIAL|FAIL: graphics did not run \(no usable WebGPU\), processor not needed)/m.test(
        s.res[5].text || '',
      ),
      'graphics test gives its summary (no WebGPU in CI: it says so)',
      s.res[5].why || (/^RESULT.*/m.exec(s.res[5].text) || [''])[0],
    );
    ok(/engine proven/.test(t), 'the other engine is proven');
    ok(!(await owner()).prog.length, 'the programs the lab loaded are gone from the cache');
  } else {
    // 1
    await p.goto(URL0 + '?net=0');
    await p.waitForFunction(() => ukBooted && window.__uk.wasi && window.__uk.wasi !== 'starting', null, {
      timeout: 240000,
    });
    ok(
      !asked.some((u) => /\/lab\.js|bench\/lab/.test(u)) && !(await p.$('#lab')) && !(await st(p)),
      'without ?lab: nothing of the lab is loaded or stored',
    );
    await p.evaluate(async () => {
      localStorage.setItem('uk-machine', JSON.stringify({ mem: 256, memUser: true, cpus: 1 }));
      localStorage.setItem('inkshell-gfx', '{"vk":true,"wl":false}');
      localStorage.setItem('inkshell-tails', '{"ver":"1","how":"run"}');
      await (await caches.open('inkshell-files-1')).put(
        new URL('catalog/x.wasm?sha=abc', location.href).href,
        new Response('mine'),
      );
    });
    await p.waitForTimeout(3000);
    await p.goto('about:blank');
    await p.waitForTimeout(1000);
    const was = await owner();
    console.log('INFO the owner has: ' + JSON.stringify(was).slice(0, 600));
    // 4a: nothing runs without the tap
    await p.goto(URL0 + '?lab=run&data=0&ukworker=1&jit2=1');
    await p.waitForSelector('#lab-start', { timeout: 30000 });
    ok(
      p.url().endsWith('?lab=1') && !(await st(p)) && !(await p.evaluate(() => !!window.__uk && !!window.__uk.vm)),
      'a test address without a started list: back to the lab, no Linux, nothing stored',
      p.url(),
    );
    await p.goto(URL0 + '?lab=constructor');
    await p.waitForSelector('#lab-start');
    ok(/Runs 15 tests/.test(await p.textContent('#lab')), 'an unknown list name gives the full list');
    // 2
    await p.goto(URL0 + '?lab=tiny');
    await p.click('#lab-start');
    let s = await until(p, (x) => x.end, 400000, 'the end'),
      t = await out(p);
    console.log(t);
    ok(s.end === 'finished' && s.res.length === 5, 'one tap runs the whole list', s.end);
    ok(
      [0, 1, 3, 4].every(
        (i) =>
          !s.res[i].why &&
          ['shell', 'awk', 'grep', 'sort'].every(
            (n) => s.res[i].ms[n].length === 3 && s.res[i].ms[n].every((v) => v > 0),
          ),
      ),
      'every number is there',
      JSON.stringify(s.res[0].ms),
    );
    ok(/no answer in 8 s/.test(s.res[2].why), 'a test that hangs is given up, the list goes on', s.res[2].why);
    ok(
      s.res[0].engine !== s.res[1].engine && s.res[0].engine === s.res[3].engine && /engine proven/.test(t),
      'the engine is proven by uname -v',
      s.res.map((r) => r.engine).join(' '),
    );
    ok(!s.res.some((r) => r.hidden || r.deaths), 'no false "hidden" or "ended"');
    let now = await owner();
    ok(
      JSON.stringify(now.prog) === JSON.stringify(was.prog),
      "what the lab put in the cache is gone, the owner's program is there",
      JSON.stringify(now.prog),
    );
    await put(p, 'later');
    await p.reload();
    await out(p);
    await p.click('#lab-clear');
    await p.waitForSelector('#lab-start');
    now = await owner();
    ok(
      now.prog.some((u) => /later/.test(u)),
      'a program installed after the list stays, with the result open again and after Clear',
      JSON.stringify(now.prog),
    );
    await drop(p, 'later');
    ok(!(await st(p)), 'Clear removes the results');
    // 3: death in test 1 (once), in test 2 (twice), in test 3 (the 4th)
    await p.click('#lab-start');
    await until(p, running(0), 200000, 'test 1');
    p = await kill(p);
    // until the new page has seen the death, the stored state is still the dead page's: "test running", no deaths
    s = await until(p, (x) => running(0)(x) && x.cur.deaths, 200000, 'test 1 again');
    ok(s.cur.deaths === 1, 'the tab died during a test: the test runs once more');
    s = await until(p, running(1), 200000, 'test 2');
    ok(
      s.res.length === 1 && !s.res[0].why && s.res[0].deaths === 1,
      'the second try counts, and says the tab ended before',
      JSON.stringify(s.res[0]).slice(0, 200),
    );
    p = await kill(p);
    await until(
      p,
      (x) => x.i === 1 && x.cur && x.cur.step === 'starting Linux' && x.cur.deaths === 1,
      60000,
      'test 2 again',
    );
    p = await kill(p);
    s = await until(p, running(2), 200000, 'test 3');
    ok(
      s.res.length === 2 && /^tab ended twice \(starting Linux\)/.test(s.res[1].why),
      'it died twice: "tab ended", the list goes on',
      s.res[1].why,
    );
    p = await kill(p);
    s = await until(p, (x) => x.end, 60000, 'the stop');
    t = await out(p);
    ok(/^stopped/.test(s.end) && s.res.length === 3, 'the 4th death stops the list', s.end);
    console.log(t.split('\n').slice(-14).join('\n'));
    await p.click('#lab-clear');
    await p.waitForSelector('#lab-start');
    // the same list, as if test 3 had ended too: the setting that ended the tab twice does not run again
    await p.evaluate((x) => localStorage.setItem('inkshell-lab', JSON.stringify(x)), {
      ...s,
      i: 3,
      cur: null,
      end: undefined,
      at: Date.now(),
    });
    await p.goto(URL0 + '?lab=tiny');
    await p.click('#lab-continue');
    s = await until(p, (x) => x.end, 200000, 'the end');
    await out(p);
    ok(
      s.end === 'finished' && s.res.length === 5 && !s.res[3].why && /^not run/.test(s.res[4].why) && !s.res[4].engine,
      'a setting that ended the tab twice is not run again',
      s.res[4].why,
    );
    await p.click('#lab-clear');
    await p.waitForSelector('#lab-start');
    // 4b
    await p.click('#lab-start');
    await until(p, running(0), 200000, 'test 1');
    await p.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    s = await until(p, running(1), 200000, 'test 2');
    ok(s.res[0].hidden === true, 'a page that was hidden is marked');
    await p.reload();
    s = await until(p, (x) => running(1)(x) && x.cur.reloads, 200000, 'test 2 after a reload');
    ok(
      s.cur.reloads === 1 && !s.cur.deaths && !s.deaths,
      'a reload is not a death, and the test runs again',
      JSON.stringify(s.cur),
    );
    await p.reload();
    await until(p, (x) => x.cur && x.cur.reloads === 2, 60000, 'the second reload'); // Stop while the page is still starting
    await p.click('#lab-stop');
    await p.waitForSelector('#lab-continue', { timeout: 30000 });
    ok(/do not trust/.test(await out(p)), 'Stop shows the results so far');
    await put(p, 'paused');
    await p.goto(URL0 + '?lab=run&data=0&ukworker=1&mem=4096');
    await p.waitForSelector('#lab-continue', { timeout: 30000 });
    ok(p.url().endsWith('?lab=tiny'), 'an address that is not the next test runs nothing', p.url());
    await p.click('#lab-continue');
    s = await until(p, running(1), 200000, 'test 2 after Continue');
    ok(s.res.length === 1, 'Continue goes on with the test it stopped at');
    // Safari gives the wake lock only after a tap: the warning goes away between finger down and finger up, and Stop must not move
    await p.evaluate(() => {
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
          request: async () => {
            throw new Error('no tap yet');
          },
        },
      });
      document.getElementById('lab').dispatchEvent(new Event('pointerdown'));
    });
    await p.waitForTimeout(300);
    await p.evaluate(() =>
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => ({}) } }),
    );
    await p.hover('#lab-stop');
    await p.mouse.down();
    await p.waitForTimeout(300);
    await p.mouse.up();
    const stopped = await p.waitForSelector('#lab-continue', { timeout: 30000 }).then(
      () => true,
      () => false,
    );
    ok(stopped, 'a slow tap on Stop works while the wake lock warning goes away');
    if (!stopped) throw new Error('not stopped: ' + p.url() + ' ' + JSON.stringify(await st(p)).slice(0, 500));
    await p.waitForTimeout(500);
    await p.click('#lab-clear');
    await p.waitForSelector('#lab-start');
    ok(
      (await owner()).prog.some((u) => /paused/.test(u)),
      'a program installed while the list was stopped stays',
    );
    await drop(p, 'paused');
    // 5
    await p.goto('about:blank');
    await p.waitForTimeout(1000);
    now = await owner();
    for (const k of ['ls', 'dbs', 'opfs', 'prog'])
      ok(
        JSON.stringify(now[k]) === JSON.stringify(was[k]),
        { ls: 'settings (localStorage)', dbs: 'databases', opfs: 'private files (OPFS)', prog: 'cached programs' }[k] +
          ': the same as before the lab',
        JSON.stringify(now[k]).slice(0, 300) +
          (JSON.stringify(now[k]) === JSON.stringify(was[k]) ? '' : ' WAS ' + JSON.stringify(was[k]).slice(0, 300)),
      );
  }
} catch (e) {
  err = String((e && e.stack) || e);
  ok(false, 'test ran', err.slice(0, 900));
}
await Promise.race([ctx.close().catch(() => {}), new Promise((r) => setTimeout(r, 10000))]);
try {
  fs.rmSync(dir, { recursive: true, force: true });
} catch (e) {}
srv.close();
const good = checks.filter(Boolean).length;
console.log(
  `=== SUMMARY ===\n${good === checks.length ? 'OK' : 'FAIL'} lab${EACH ? ' (each real test once)' : ''}: ${good}/${checks.length} ${TAG}`,
);
process.exit(good === checks.length ? 0 : 1);
