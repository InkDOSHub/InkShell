// X86-SYSROOT-COPY: what copying files into the guest costs the browser, without starting Wine (test only).
// MODE=steps (owner question A): the steps of wine-page.mjs before Wine, one by one, in one page:
//   part1   = wine-page.mjs part 1 (winepage-x86 copied as one base64 string, x86run off, X86_MEM=wine)
//   sysroot = the Wine sysroot: the page fetches WINE_TAR and puts it (copy), tar -xzf in the guest (unpack), rm (rm)
//   STEPS=part1 | sysroot | part1,sysroot. Probes: unpack2 (sysroot again, to a second folder), zero (dd 262 MB of
//   zeros to /tmp/z), readz / copyz (after zero: /tmp/z to /dev/null, to /tmp/z2), cpu (a guest shell loop of CPU_N
//   steps), gunzip (the tarball to /dev/null; GZIP='/bin/busybox gzip' for BusyBox's). UNTAR='/bin/busybox tar' unpacks
//   without the catalog gzip. QUERY='&ukjit=0' is added to the page's URL. After the last step: IDLE seconds, sampled
//   every 10 s (collected late, or kept?).
// MODE=pairs (owner question B): FILE copied with each of WAYS (guest-put.mjs: b64, fetch, chunk, pieces), one fresh browser
//   per copy, PAIRS pairs in alternating order; sha256 in the guest vs the host, copy time, peak and settled memory,
//   then IDLE seconds. UNPACK=1 also unpacks FILE (a .tar.gz) in the guest after the copy.
// Per step: the web process's smaps_rollup (Rss, Pss, Private_Dirty, Shared), the whole browser (every process below
// this Node process: Rss and Pss sums, as wine-page.mjs's "browser RSS" which sums Rss), the guest's free -m, and with
// JSC_logGC=1 DEBUG=pw:browser (WebKit) the collections of the page's main-thread heap (the heap with the largest M)
// during the step. MB, lower = better. Container/local only. Ends with === SUMMARY ===.
//   usage (repository root): [BROWSER=webkit] [MEM=3072] MODE=steps [STEPS=part1,sysroot] WINE_TAR=/abs/wine.tar.gz
//     [IDLE=150] node x86jit/tests/sysroot-copy.mjs
//   MODE=pairs FILE=/abs/file [WAYS=fetch,chunk] [PAIRS=3] [CHUNK=4] [UNPACK=0] [IDLE=70] node x86jit/tests/sysroot-copy.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { guestPut, servePiece } from './guest-put.mjs';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const root = process.cwd(),
  MEM = process.env.MEM || '3072',
  MODE = process.env.MODE || 'steps',
  STEPS = (process.env.STEPS || 'part1,sysroot').split(','),
  TAR = process.env.WINE_TAR || '',
  FILE = process.env.FILE || TAR,
  WAYS = (process.env.WAYS || 'fetch,chunk').split(','),
  PAIRS = +(process.env.PAIRS || 3),
  CHUNK = +(process.env.CHUNK || 4),
  UNPACK = process.env.UNPACK === '1',
  // the guest's tar: its /usr/local/sbin/tar stub pipes a .tgz through the catalog's WebAssembly gzip (a Worker, every
  // byte through the page's bridge); UNTAR='/bin/busybox tar' unpacks with BusyBox's own gunzip, all in the guest
  UNTAR = process.env.UNTAR || 'tar',
  IDLE = +(process.env.IDLE ?? (MODE === 'steps' ? 150 : 70));
const T = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
};
const srv = http
  .createServer((q, r) => {
    const u = decodeURIComponent(new URL(q.url, 'http://x').pathname);
    // the caller's file (never in the repository) at /__file
    const p = u === '/__file' && FILE ? FILE : path.join(root, u);
    if ((p !== FILE && !p.startsWith(root)) || !fs.existsSync(p) || !fs.statSync(p).isFile())
      return r.writeHead(404).end();
    r.writeHead(200, {
      'content-type': T[path.extname(p)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
      'cross-origin-resource-policy': 'same-origin',
    });
    (p === FILE ? servePiece(q, FILE) : fs.createReadStream(p)).pipe(r);
  })
  .listen(0);
await new Promise((ok) => srv.on('listening', ok));
const PORT = srv.address().port;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const f0 = (x) => (x == null ? '-' : Math.round(x).toString());
const now = () => new Date().toISOString();
const tr = (...cells) => `| ${cells.join(' | ')} |`; // a Markdown table row
const sg = (x) => `${x >= 0 ? '+' : ''}${f0(x)}`; // a signed MB change

// ---------------------------------------------------------------- JavaScriptCore's GC log (stderr of pw:browser)
// one heap per thread; the page's main thread is the first heap past 1 GB of M (it counts the guest RAM as live, from
// the boot on; a Wine-mode x86 Worker's heap, which comes later, can be bigger)
const heaps = new Map(); // id -> max M kb
const gcs = []; // { t, id, kind, m, ca }
const write = process.stderr.write.bind(process.stderr);
let gcTail = '';
process.stderr.write = (chunk, ...a) => {
  const s = gcTail + String(chunk);
  const lines = s.split('\n');
  gcTail = lines.pop();
  // the log lines of several threads can be cut into each other: a START may lose its kind (counted as "other")
  for (const l of lines)
    for (const m of l.matchAll(/\[GC<(0x[0-9a-f]+)>: START M (\d+)kb(?: => (\w+), ca=([\d.]+)kb)?/g)) {
      const M = +m[2];
      heaps.set(m[1], Math.max(heaps.get(m[1]) || 0, M));
      if (!mainId && M > 1048576) mainId = m[1];
      gcs.push({ t: Date.now(), id: m[1], kind: m[3] || 'other', m: M, ca: m[4] ? +m[4] : null });
    }
  return write(chunk, ...a);
};
let mainId = null;
const mainHeap = () => mainId || [...heaps.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
const gcSince = (t) => {
  const id = mainHeap(),
    g = gcs.filter((x) => x.id === id && x.t >= t);
  if (!heaps.size) return 'no GC log';
  const full = g.filter((x) => x.kind === 'FullCollection'),
    eden = g.filter((x) => x.kind === 'EdenCollection'),
    other = g.length - full.length - eden.length;
  const big = g.filter((x) => x.kind !== 'EdenCollection');
  return (
    `${full.length} full, ${eden.length} eden${other ? `, ${other} cut` : ''}` +
    (big.length
      ? ` (M ${big.map((x) => `${f0(x.m / 1024)}${x.ca != null ? ` ca ${f0(x.ca / 1024)}` : ''}`).join('/')} MB)`
      : '')
  );
};

// ---------------------------------------------------------------- memory of the browser (Linux /proc)
function kids() {
  const k = new Map();
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const st = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
      const pp = +st.slice(st.lastIndexOf(')') + 2).split(' ')[1];
      if (!k.has(pp)) k.set(pp, []);
      k.get(pp).push(+d);
    } catch {}
  }
  return k;
}
// web: the web process with the largest Rss; all: every process below this Node process (Rss, Pss sums)
function mem() {
  const k = kids(),
    o = { web: null, all: { rss: 0, pss: 0 } };
  const walk = (pp) => {
    for (const c of k.get(pp) || []) {
      try {
        const id =
          fs.readFileSync(`/proc/${c}/cmdline`, 'utf8').replace(/\0/g, ' ') +
          fs.readFileSync(`/proc/${c}/comm`, 'utf8');
        const t = fs.readFileSync(`/proc/${c}/smaps_rollup`, 'utf8');
        const g = (n) => +(t.match(new RegExp(`^${n}:\\s+(\\d+)`, 'm')) || [0, 0])[1] / 1024;
        const r = {
          rss: g('Rss'),
          pss: g('Pss'),
          pd: g('Private_Dirty'),
          shared: g('Shared_Clean') + g('Shared_Dirty'),
        };
        o.all.rss += r.rss;
        o.all.pss += r.pss;
        if (/WebKitWebProces|WPEWebProcess|WebContent|--type=renderer/.test(id) && (!o.web || r.rss > o.web.rss)) {
          o.web = r;
          o.pid = c;
        }
      } catch {}
      walk(c);
    }
  };
  walk(process.pid);
  o.web = o.web || { rss: 0, pss: 0, pd: 0, shared: 0 };
  return o;
}
// the web process's mappings, "start-end" -> { size, rss, name } (MB): which ones a step grew
function maps(pid) {
  const out = new Map();
  let cur = null;
  try {
    for (const l of fs.readFileSync(`/proc/${pid}/smaps`, 'utf8').split('\n')) {
      const h = l.match(/^([0-9a-f]+-[0-9a-f]+) (\S+) \S+ \S+ \S+\s*(.*)$/);
      if (h) {
        const [a, b] = h[1].split('-').map((x) => Number.parseInt(x, 16));
        cur = { size: (b - a) / 1048576, rss: 0, name: `${h[2]} ${h[3] || 'anon'}` };
        out.set(h[1], cur);
      } else if (cur && l.startsWith('Rss:')) cur.rss = +l.split(/\s+/)[1] / 1024;
    }
  } catch {}
  return out;
}
// Rss change between two maps(): the biggest mappings, the sum in mappings of 128 MB or more (a guest RAM or Wasm
// memory is one big reservation) and the sum in smaller ones (malloc, JavaScript objects, buffers)
function mapDiff(a, b) {
  const d = [...b.entries()].map(([k, v]) => ({ k, ...v, d: v.rss - (a.get(k)?.rss || 0), was: a.has(k) }));
  const gone = [...a.entries()].filter(([k]) => !b.has(k)).reduce((n, [, v]) => n + v.rss, 0);
  const big = d.filter((x) => x.size >= 128).reduce((n, x) => n + x.d, 0),
    small = d.filter((x) => x.size < 128).reduce((n, x) => n + x.d, 0) - gone;
  const top = d
    .sort((x, y) => y.d - x.d)
    .slice(0, 4)
    .map((x) => `${f0(x.size)} MB ${x.name.slice(0, 5)}${x.was ? '' : ' new'} ${x.d >= 0 ? '+' : ''}${f0(x.d)}`)
    .join(', ');
  return `mappings >=128 MB ${big >= 0 ? '+' : ''}${f0(big)}, smaller ${small >= 0 ? '+' : ''}${f0(small)} (${b.size} maps; top: ${top})`;
}
// peak while a step runs (sampled every 250 ms)
function peakWatch() {
  const pk = { web: 0, all: 0, webPss: 0, allPss: 0 };
  const id = setInterval(() => {
    const m = mem();
    pk.web = Math.max(pk.web, m.web.rss);
    pk.webPss = Math.max(pk.webPss, m.web.pss);
    pk.all = Math.max(pk.all, m.all.rss);
    pk.allPss = Math.max(pk.allPss, m.all.pss);
  }, 250);
  return () => {
    clearInterval(id);
    return pk;
  };
}
// until the web process's Rss stays within 4 MB for 1 s (at least 3 s, at most 20 s)
const settle = async () => {
  let a = mem();
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    const c = mem();
    if (i >= 2 && Math.abs(c.web.rss - a.web.rss) < 4) return c;
    a = c;
  }
  return a;
};

// ---------------------------------------------------------------- one browser + page, driven as wine-page.mjs does
async function openPage() {
  const b = await engine.launch();
  const p = await b.newPage();
  const st = { b, p, crashed: false, k: 0 };
  p.on('crash', () => {
    st.crashed = true;
    console.log('[page crashed]');
  });
  p.on('pageerror', (e) => console.log('[page error]', String(e).slice(0, 160)));
  // test-only: the page's live Workers by script name (window.Worker wrapped before the page loads)
  await p.addInitScript(() => {
    const W = window.Worker;
    const c = (window.__wk = {});
    window.Worker = class extends W {
      constructor(u, o) {
        super(u, o);
        this.__k = String(u)
          .replace(/[?#].*$/, '')
          .split('/')
          .pop();
        c[this.__k] = (c[this.__k] || 0) + 1;
      }
      terminate() {
        if (!this.__ended) {
          this.__ended = true;
          c[this.__k]--;
        }
        return super.terminate();
      }
    };
  });
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&net=0&mem=${MEM}${process.env.QUERY || ''}`);
  await p.evaluate(() => (window.w ? 0 : document.getElementById('start')?.click())).catch(() => {});
  const textOf = () =>
    p.evaluate(() => {
      const bb = term.buffer.active;
      let s = '';
      for (let i = 0; i < bb.length; i++) {
        const l = bb.getLine(i);
        if (l) s += (l.isWrapped ? '' : '\n') + l.translateToString(true);
      }
      return s;
    });
  const text = () => {
    let t;
    return Promise.race([
      textOf().finally(() => clearTimeout(t)),
      new Promise((r) => {
        t = setTimeout(() => {
          st.crashed = true;
          r('');
        }, 90000);
      }),
    ]);
  };
  const t0 = Date.now();
  for (; Date.now() - t0 < 300000; await sleep(1000))
    if (/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m.test(await text())) break;
  await sleep(3000);
  // a command through the terminal, as wine-page.mjs's sh (its polling of the screen is part of what it costs)
  st.sh = async (cmd, ms = 300000) => {
    const id = 'm' + ++st.k;
    if (st.crashed) return null;
    await p.evaluate(() => term.clear());
    // biome-ignore lint/correctness/noUndeclaredVariables: send is the page terminal's input function (app/terminal.js)
    await p.evaluate((c) => send(c), `${cmd}; echo ${id}""-END\r`);
    for (const e = Date.now(); Date.now() - e < ms; await sleep(50)) {
      const s = await text();
      if (st.crashed) return null;
      if (s.includes(id + '-END')) return s;
    }
    console.log(`[no answer in ${ms} ms to: ${cmd.slice(0, 80)}]`);
    return null;
  };
  st.free = async () => {
    const o = await st.sh('free -m | sed -n 2p | sed "s/^/FREE /"', 60000);
    const m = o?.match(/FREE Mem:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/);
    return m ? { used: +m[2], shared: +m[4], cache: +m[5] } : null;
  };
  return st;
}

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const tag = () => `container-${engine.name() === 'webkit' ? 'WebKit' : 'Chromium'}`;
const fails = [];
const out = [];

// a measured step: the work, then settle; peak while it runs; GC of the main heap from its start to the settle
async function step(st, label, work) {
  console.log(`${now()} MARK ${label} start`);
  const t = Date.now(),
    m0 = maps(mem().pid),
    stop = peakWatch();
  const r = await work();
  const secs = (Date.now() - t) / 1000;
  const s = await settle();
  const pk = stop();
  const g = await st.free();
  const row = { label, secs, s, pk, g, gc: gcSince(t), r };
  const wk = await st.p.evaluate(() => JSON.stringify(window.__wk)).catch(() => '?');
  console.log(`${now()} ${label}: ${mapDiff(m0, maps(s.pid))}; Workers alive ${wk}`);
  console.log(
    `${now()} MARK ${label} end ${secs.toFixed(1)} s | web rss ${f0(s.web.rss)} pss ${f0(s.web.pss)} pdirty ${f0(s.web.pd)}` +
      ` shared ${f0(s.web.shared)} | all rss ${f0(s.all.rss)} pss ${f0(s.all.pss)} | peak web ${f0(pk.web)} all ${f0(pk.all)}` +
      ` | guest used ${g?.used} cache ${g?.cache} shmem ${g?.shared} | main heap GC ${row.gc}`,
  );
  return row;
}
const guestMem = (g) => (g ? `${g.used} / ${g.cache} / ${g.shared}` : '-');
const row = (x, prev) =>
  tr(
    x.label,
    x.secs.toFixed(1),
    `${f0(x.s.web.rss)}${prev ? ` (${sg(x.s.web.rss - prev.s.web.rss)})` : ''}`,
    f0(x.s.web.pss),
    f0(x.s.web.pd),
    f0(x.s.web.shared),
    f0(x.s.all.rss),
    f0(x.s.all.pss),
    x.pk ? `${f0(x.pk.web)} / ${f0(x.pk.all)}` : '-',
    guestMem(x.g),
    x.gc,
  );
const head =
  tr(
    'step',
    's',
    'web Rss (change)',
    'web Pss',
    'web Private_Dirty',
    'web Shared',
    'browser Rss',
    'browser Pss',
    'peak web / browser Rss',
    'guest used / cache / shmem',
    'main heap GC in the step',
  ) + '\n|---|---|---|---|---|---|---|---|---|---|---|';

if (MODE === 'steps') {
  const st = await openPage();
  const rows = [await step(st, 'booted (settled)', async () => null)];
  // which tar and gzip the guest runs (a WebAssembly catalog program goes through the page's bridge; busybox does not)
  const which = await st.sh(
    'for c in tar gzip; do p=$(command -v $c); echo "WHICH $c $p $(head -c 4 $p | od -An -c | tr -d " ")"; done',
    60000,
  );
  for (const m of (which || '').matchAll(/^WHICH .*$/gm)) out.push(m[0].slice(6));
  if (STEPS.includes('part1')) {
    const size = fs.statSync('x86jit/tests/bin/winepage-x86').size;
    rows.push(
      await step(st, `part 1: copy winepage-x86 (${f0(size / 1024)} KB, base64)`, () =>
        guestPut(st.p, '/tmp/winepage-x86', 'x86jit/tests/bin/winepage-x86', { way: 'b64', guest: st.sh }),
      ),
    );
    await st.sh('chmod +x /tmp/winepage-x86', 60000);
    const off = await step(st, 'part 1: x86run winepage-x86 10 (mode off)', () =>
      st.sh('cd /tmp && x86run /tmp/winepage-x86 10 2>&1; echo C=$?', 300000),
    );
    rows.push(off);
    if (!/^probe: x86jit=1 wine=0/m.test(off.r || '')) fails.push('part 1 off: no probe line');
    const on = await step(st, 'part 1: X86_MEM=wine x86run winepage-x86 10', () =>
      st.sh('cd /tmp && X86_MEM=wine x86run /tmp/winepage-x86 10 2>&1; echo C=$?', 300000),
    );
    rows.push(on);
    if (!/forkwait: 10\/10/.test(on.r || '')) fails.push('part 1 wine: no forkwait 10/10');
  }
  if (STEPS.includes('sysroot')) {
    if (!TAR) throw new Error('STEPS=sysroot needs WINE_TAR=/abs/wine.tar.gz');
    const size = fs.statSync(TAR).size;
    // wine-page.mjs's copy of the tarball: the page fetches it from the test's server and puts the whole Blob
    rows.push(
      await step(st, `sysroot: copy ${path.basename(TAR)} (${f0(size / 1048576)} MB, page fetch + put)`, () =>
        guestPut(st.p, '/tmp/w.tgz', TAR, { way: 'fetch', url: '/__file', guest: st.sh }),
      ),
    );
    const hs = await st.sh('/bin/busybox sha256sum /tmp/w.tgz', 120000);
    if (!hs?.includes(sha(TAR))) fails.push('sysroot: sha256 in the guest differs from the host');
    else console.log('sysroot tarball sha256 in the guest = host');
    const un = await step(st, `sysroot: ${UNTAR} -xzf in the guest (262 MB)`, () =>
      st.sh(`mkdir -p /tmp/wr && ${UNTAR} -xzf /tmp/w.tgz -C /tmp/wr; echo X=$?`, 900000),
    );
    rows.push(un);
    if (!/X=0/.test(un.r || '')) fails.push('sysroot: tar failed');
    rows.push(await step(st, 'sysroot: rm the tarball', () => st.sh('rm -f /tmp/w.tgz', 60000)));
    // unpack2: the same tarball unpacked a second time (copied again first), to a second folder: does it cost again?
    if (STEPS.includes('unpack2')) {
      rows.push(
        await step(st, 'sysroot: copy the tarball again', () =>
          guestPut(st.p, '/tmp/w.tgz', TAR, { way: 'fetch', url: '/__file', guest: st.sh }),
        ),
      );
      rows.push(
        await step(st, `sysroot: ${UNTAR} -xzf again, to a second folder`, () =>
          st.sh(`mkdir -p /tmp/wr2 && ${UNTAR} -xzf /tmp/w.tgz -C /tmp/wr2; echo X=$?; rm -f /tmp/w.tgz`, 900000),
        ),
      );
    }
  }
  // zero: 262 MB of zeros written to a guest file (no copy from the host, no gzip): the guest's own file writes
  if (STEPS.includes('zero'))
    rows.push(
      await step(st, 'guest: dd 262 MB of zeros to /tmp/z', () =>
        st.sh('dd if=/dev/zero of=/tmp/z bs=1M count=262 2>&1 | tail -1', 900000),
      ),
    );
  // readz / copyz (after zero): /tmp/z read to /dev/null, or copied to a second guest file (guest file reads and writes)
  if (STEPS.includes('readz'))
    rows.push(await step(st, 'guest: cat /tmp/z > /dev/null', () => st.sh('cat /tmp/z > /dev/null', 900000)));
  if (STEPS.includes('copyz'))
    rows.push(await step(st, 'guest: cat /tmp/z > /tmp/z2', () => st.sh('cat /tmp/z > /tmp/z2', 900000)));
  // cpu: a shell loop in the guest (guest compute, no file and no host copy)
  if (STEPS.includes('cpu'))
    rows.push(
      await step(st, `guest: sh loop of ${process.env.CPU_N || 200000} steps`, () =>
        st.sh(`i=0; while [ $i -lt ${process.env.CPU_N || 200000} ]; do i=$((i+1)); done; echo I=$i`, 900000),
      ),
    );
  // gunzip: the tarball decompressed to /dev/null in the guest (gzip's work, no file written)
  if (STEPS.includes('gunzip')) {
    rows.push(
      await step(st, 'gunzip: copy the tarball (page fetch + put)', () =>
        guestPut(st.p, '/tmp/w.tgz', TAR, { way: 'fetch', url: '/__file', guest: st.sh }),
      ),
    );
    rows.push(
      await step(st, `guest: ${process.env.GZIP || 'gzip'} -dc the tarball > /dev/null`, () =>
        st.sh(`${process.env.GZIP || 'gzip'} -dc /tmp/w.tgz > /dev/null; echo X=$?; rm -f /tmp/w.tgz`, 900000),
      ),
    );
  }
  console.log(`${now()} MARK idle start`);
  const t = Date.now(),
    mI = maps(mem().pid),
    idle = [];
  for (let s = 10; s <= IDLE && !st.crashed; s += 10) {
    await sleep(10000);
    const m = mem();
    idle.push({ s, m, gc: gcSince(t) });
    console.log(
      `${now()} idle ${s} s web rss ${f0(m.web.rss)} pss ${f0(m.web.pss)} pdirty ${f0(m.web.pd)} all ${f0(m.all.rss)} | main heap GC ${gcSince(t)}`,
    );
  }
  const wkI = await st.p.evaluate(() => JSON.stringify(window.__wk)).catch(() => '?');
  console.log(`${now()} idle ${IDLE} s: ${mapDiff(mI, maps(mem().pid))}; Workers alive ${wkI}`);
  const g = await st.free();
  if (STEPS.includes('sysroot') && process.env.TREE !== '0') {
    // the unpacked tree, file by file, as the host unpacks it (TREE_HOST: its sha256 list's own sha256)
    const o = await st.sh(
      'cd /tmp/wr && find . -type f | /bin/busybox sort | xargs /bin/busybox sha256sum | /bin/busybox sha256sum | ' +
        'sed "s/^/TREE /"; find . -type f | wc -l | sed "s/^/FILES /"',
      900000,
    );
    const tr = o?.match(/TREE ([0-9a-f]{64})/)?.[1];
    out.push(`unpacked tree in the guest: ${o?.match(/FILES (\d+)/)?.[1]} files, sha256 of the sorted list ${tr}`);
    if (process.env.TREE_HOST && tr !== process.env.TREE_HOST)
      fails.push('sysroot: unpacked tree differs from the host');
  }
  console.log(
    `\n=== SUMMARY ===\n[${tag()} ${st.b.version()}] X86-SYSROOT-COPY steps ${STEPS.join(',')}, ?mem=${MEM}, MB`,
  );
  console.log(head);
  rows.forEach((x, i) => console.log(row(x, rows[i - 1])));
  const last = idle.at(-1);
  if (last)
    console.log(
      tr(
        `idle ${last.s} s after the last step`,
        '-',
        `${f0(last.m.web.rss)} (${sg(last.m.web.rss - rows.at(-1).s.web.rss)})`,
        f0(last.m.web.pss),
        f0(last.m.web.pd),
        f0(last.m.web.shared),
        f0(last.m.all.rss),
        f0(last.m.all.pss),
        '-',
        guestMem(g),
        last.gc,
      ),
    );
  const low = idle.length ? idle.reduce((a, x) => (x.m.web.rss < a.m.web.rss ? x : a)) : null;
  if (low) out.push(`lowest web Rss in the idle time: ${f0(low.m.web.rss)} at ${low.s} s`);
  for (const l of out) console.log(l);
  if (st.crashed) fails.push('the page crashed');
  console.log(fails.length ? `FAIL: ${fails.join(' / ')}` : 'OK');
  await st.b.close().catch(() => {});
} else {
  // ---------------------------------------------------------------- pairs: one fresh browser per copy
  const size = fs.statSync(FILE).size,
    want = sha(FILE),
    trials = [];
  for (let i = 0; i < PAIRS; i++) {
    const order = i % 2 ? [...WAYS].reverse() : WAYS;
    for (const way of order) {
      const st = await openPage();
      const base = await settle();
      console.log(`${now()} MARK pair ${i + 1} ${way} copy start`);
      const t = Date.now(),
        stop = peakWatch();
      // a copy that kills the page (Chromium, b64 of 83 MB: "Target page, context or browser has been closed") is a FAIL row
      let err = '';
      const ok = await guestPut(st.p, '/tmp/copy.bin', FILE, {
        way,
        chunkMB: CHUNK,
        url: '/__file',
        guest: st.sh,
      }).catch((e) => {
        err = String(e.message || e).split('\n')[0];
        return false;
      });
      if (err) {
        stop();
        console.log(`${now()} pair ${i + 1} ${way}: the copy failed: ${err}`);
        fails.push(`pair ${i + 1} ${way}: ${err.slice(0, 120)}`);
        trials.push({ pair: i + 1, way, failed: err });
        await st.b.close().catch(() => {});
        continue;
      }
      const secs = (Date.now() - t) / 1000;
      const pk = stop();
      const gcCopy = gcSince(t);
      const s = await settle();
      const h = await st.sh('/bin/busybox sha256sum /tmp/copy.bin', 300000);
      const same = !!h?.includes(want);
      let un = null;
      if (UNPACK) {
        const stopU = peakWatch(),
          tu = Date.now();
        const o = await st.sh(
          `mkdir -p /tmp/wr && ${UNTAR} -xzf /tmp/copy.bin -C /tmp/wr; echo X=$?; rm -f /tmp/copy.bin`,
          900000,
        );
        un = { ok: /X=0/.test(o || ''), secs: (Date.now() - tu) / 1000, pk: stopU(), s: await settle() };
      }
      const tI = Date.now();
      await sleep(IDLE * 1000);
      const idle = mem(),
        gcIdle = gcSince(tI);
      const g = await st.free();
      const tr = { pair: i + 1, way, ok, same, secs, base, pk, s, un, idle, g, gcCopy, gcIdle, crashed: st.crashed };
      trials.push(tr);
      console.log(
        `${now()} pair ${i + 1} ${way}: ok ${ok} sha256 same ${same} ${secs.toFixed(1)} s` +
          ` | web rss ${f0(base.web.rss)} -> peak ${f0(pk.web)} -> settled ${f0(s.web.rss)} (pss ${f0(s.web.pss)})` +
          ` -> idle ${IDLE} s ${f0(idle.web.rss)}` +
          ` | browser rss ${f0(base.all.rss)} -> peak ${f0(pk.all)} -> ${f0(s.all.rss)} -> ${f0(idle.all.rss)}` +
          `${un ? ` | unpack ${un.ok} ${un.secs.toFixed(1)} s peak web ${f0(un.pk.web)} settled ${f0(un.s.web.rss)}` : ''}` +
          ` | GC copy ${gcCopy}, idle ${gcIdle}`,
      );
      if (!ok || !same) fails.push(`pair ${i + 1} ${way}: ${ok ? 'sha256 differs' : 'copy did not end'}`);
      if (un && !un.ok) fails.push(`pair ${i + 1} ${way}: unpack failed`);
      if (st.crashed) fails.push(`pair ${i + 1} ${way}: the page crashed`);
      await st.b.close().catch(() => {});
    }
  }
  console.log(
    `\n=== SUMMARY ===\n[${tag()}] X86-SYSROOT-COPY pairs: ${path.basename(FILE)} (${(size / 1048576).toFixed(1)} MB), ` +
      `ways ${WAYS.join(' vs ')}${WAYS.includes('chunk') ? ` (chunk ${CHUNK} MB)` : ''}, ${PAIRS} pairs, ?mem=${MEM}, MB (lower = better)`,
  );
  const cols = [
    'pair',
    'way',
    'sha256 guest = host',
    'copy s',
    'web Rss before',
    'peak web Rss',
    'peak web Pss',
    'settled web Rss / Pss / Private_Dirty',
    `web Rss after ${IDLE} s idle`,
    'browser Rss before / peak / settled / idle',
    'guest used / cache',
    ...(UNPACK ? ['unpack s / peak web Rss / settled'] : []),
    'main heap GC copy; idle',
  ];
  console.log(tr(...cols));
  console.log(`|${'---|'.repeat(cols.length)}`);
  for (const x of trials.filter((t) => t.failed))
    console.log(`| ${x.pair} | ${x.way} | FAIL: ${x.failed.slice(0, 100)} |`);
  for (const x of trials.filter((t) => !t.failed))
    console.log(
      tr(
        x.pair,
        x.way,
        x.same ? 'yes' : 'NO',
        x.secs.toFixed(1),
        f0(x.base.web.rss),
        f0(x.pk.web),
        f0(x.pk.webPss),
        `${f0(x.s.web.rss)} / ${f0(x.s.web.pss)} / ${f0(x.s.web.pd)}`,
        f0(x.idle.web.rss),
        `${f0(x.base.all.rss)} / ${f0(x.pk.all)} / ${f0(x.s.all.rss)} / ${f0(x.idle.all.rss)}`,
        x.g ? `${x.g.used} / ${x.g.cache}` : '-',
        ...(UNPACK ? [x.un ? `${x.un.secs.toFixed(1)} / ${f0(x.un.pk.web)} / ${f0(x.un.s.web.rss)}` : '-'] : []),
        `${x.gcCopy}; ${x.gcIdle}`,
      ),
    );
  const med = (a) => {
    const s = [...a].sort((x, y) => x - y);
    return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
  };
  console.log(
    '| median | way | | copy s | | peak web Rss (over before) | | settled web Rss (over before) | idle (over before) | | |',
  );
  for (const way of WAYS) {
    const t = trials.filter((x) => x.way === way && !x.failed);
    if (!t.length) continue;
    const md = (fn) => sg(med(t.map(fn)));
    console.log(
      tr(
        'median',
        way,
        `${t.filter((x) => x.same).length}/${t.length}`,
        med(t.map((x) => x.secs)).toFixed(1),
        '',
        md((x) => x.pk.web - x.base.web.rss),
        '',
        md((x) => x.s.web.rss - x.base.web.rss),
        md((x) => x.idle.web.rss - x.base.web.rss),
        '',
        '',
      ),
    );
  }
  console.log(fails.length ? `FAIL: ${fails.join(' / ')}` : 'OK');
}
srv.close();
process.exit(fails.length ? 1 : 0);
