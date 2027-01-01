// X86-WINE-ARM64 (measurement only): Alpine's aarch64 Wine in the page, FEX as Wine's x86 emulator DLL.
// Uses tests/lib/page.mjs (real headers, staged boot, marker-checked commands). Packages come from a caching mirror of
// dl-cdn (host mirror.test over a local Wisp relay), files from FILES (served at http://mirror.test/files/).
// usage (repository root): BROWSER=webkit|chromium PHASE=a|b node wine-arm.mjs
//   a: Alpine 3.24 wine 11.0 (owner's iPhone case), fresh-code probe (tcc), FEX Linux (Ubuntu PPA FEX + glibc) on a
//      static x86-64 hello, hello32.exe with 3.24 wine + edge fex-emu
//   b: edge wine (archs arm64ec,aarch64,i386) + edge fex-emu: hello32.exe (WoW64 xtajit.dll) and hello64.exe (ARM64EC,
//      PPA libarm64ecfex.dll)
// Ends with === SUMMARY ===.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const root = process.cwd();
const { serve, openInkShell } = await import('./lib/page.mjs');
const req = createRequire(import.meta.url);
const pw = req(process.env.PW || 'playwright');
const { WebSocketServer } = req(process.env.WS || 'ws');
const WK = process.env.BROWSER === 'webkit',
  TAG = WK ? '[container-WebKit]' : '[container-Chromium]';
const PHASE = process.env.PHASE || 'a',
  FILES = process.env.FILES,
  CACHE = process.env.CACHE;
const MIR = +(process.env.PORT0 || 8371),
  RELAY = MIR + 1;
const DL = 'https://dl-cdn.alpinelinux.org';
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

// ---- caching mirror: /alpine/... -> dl-cdn (cached in CACHE), /files/x -> FILES/x
const busy = new Map();
const get = (u) => {
  const f = path.join(CACHE, u.replace(/\W+/g, '_'));
  const idx = /APKINDEX/.test(u);
  if (fs.existsSync(f) && !idx) return Promise.resolve(f);
  if (fs.existsSync(f) && idx && Date.now() - fs.statSync(f).mtimeMs < 6 * 3600e3) return Promise.resolve(f);
  if (!busy.has(u))
    busy.set(
      u,
      (async () => {
        for (let k = 1; ; k++) {
          try {
            const r = await fetch(DL + u, { signal: AbortSignal.timeout(600000) });
            if (r.status === 404) return null;
            if (!r.ok) throw new Error('HTTP ' + r.status);
            fs.writeFileSync(f + '.t', Buffer.from(await r.arrayBuffer()));
            fs.renameSync(f + '.t', f);
            return f;
          } catch (e) {
            log(`MIRROR ${u} try ${k}: ${String(e).slice(0, 100)}`);
            if (k >= 4) return null;
            await new Promise((r) => setTimeout(r, 3000 * k));
          }
        }
      })().finally(() => busy.delete(u)),
    );
  return busy.get(u);
};
let mirBytes = 0;
http
  .createServer(async (q, s) => {
    const u = decodeURIComponent(new URL(q.url, 'http://x').pathname);
    let f = null;
    if (u.startsWith('/files/') && !u.includes('..')) {
      const p = path.join(FILES, u.slice(7));
      if (fs.existsSync(p)) f = p;
    } else if (/^\/alpine\/[\w./+~%-]+$/.test(u) && !u.includes('..')) f = await get(u);
    if (!f) {
      s.writeHead(404);
      s.end();
      return;
    }
    const n = fs.statSync(f).size;
    mirBytes += n;
    s.writeHead(200, { 'content-length': n });
    fs.createReadStream(f).pipe(s);
  })
  .listen(MIR, '127.0.0.1');
// ---- Wisp v1 relay: only mirror.test:80
new WebSocketServer({ port: RELAY }).on('connection', (ws) => {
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
        if (ws.bufferedAmount > 4 << 20) {
          s.pause();
          const t = setInterval(() => {
            if (ws.bufferedAmount < 1 << 20) {
              clearInterval(t);
              s.resume();
            }
          }, 5);
        }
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
// test only: the page may use a local ws:// relay (as tests/pkg-sweep.mjs)
const ukr = fs.readFileSync(path.join(root, 'uk-relay.js'), 'utf8'),
  a = "u.protocol !== 'wss:' || !u.hostname";
if (ukr.split(a).length !== 2) throw new Error('uk-relay.js relay check not found');
const env0 = fs.readFileSync(path.join(root, 'uk-env.js'), 'utf8'),
  ea = "return w.map((x) => ' kwemu.' + x).join('');";
if (process.env.ISA && env0.split(ea).length !== 2) throw new Error('uk-env.js kwemuArgs not found');
const extra = process.env.ISA
  ? { '/uk-env.js': env0.replace(ea, () => ea.replace(".join('')", `.join('') + ' kw.isa=${process.env.ISA}'`)) }
  : {};
const srv = await serve({
  root,
  overrides: {
    ...extra,
    '/uk-relay.js': ukr.replace(
      a,
      () => "(u.protocol !== 'wss:' && !(u.protocol === 'ws:' && u.hostname === 'localhost')) || !u.hostname",
    ),
  },
});

// ---- browser RSS (all processes under this Node process) and the largest map count of one of them
const me = process.pid;
function sample() {
  const kids = new Map(),
    kb = new Map();
  for (const line of execFileSync('ps', ['-eo', 'pid=,ppid=,rss='], { encoding: 'utf8' }).split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/);
    if (!m) continue;
    kb.set(+m[1], +m[3]);
    if (!kids.has(+m[2])) kids.set(+m[2], []);
    kids.get(+m[2]).push(+m[1]);
  }
  let rss = 0,
    maps = 0;
  for (const todo = [me]; todo.length; ) {
    const q = todo.pop();
    if (q !== me) {
      rss += kb.get(q) || 0;
      try {
        maps = Math.max(maps, fs.readFileSync(`/proc/${q}/maps`, 'utf8').split('\n').length - 1);
      } catch {}
    }
    todo.push(...(kids.get(q) || []));
  }
  return { rss: Math.round(rss / 1024), maps };
}
let peak = { rss: 0, maps: 0 },
  cur = { rss: 0, maps: 0 };
const timer = setInterval(() => {
  try {
    cur = sample();
    peak.rss = Math.max(peak.rss, cur.rss);
    peak.maps = Math.max(peak.maps, cur.maps);
  } catch {}
}, 1000);

// persistent context: the site gets the disk-based storage quota (an incognito context's quota is small)
const UDD = fs.mkdtempSync(path.join(process.env.UDD_BASE || '/tmp', 'wa-'));
const pctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(UDD, {
  viewport: { width: 1100, height: 760 },
});
if (process.env.CPUS)
  await pctx.addInitScript((n) => {
    try {
      localStorage.setItem('uk-machine', JSON.stringify({ cpus: n }));
    } catch {}
  }, +process.env.CPUS);
const browser = {
  newContext: async () => pctx,
  close: async () => {
    await pctx.close().catch(() => {});
    fs.rmSync(UDD, { recursive: true, force: true });
  },
};
const h = await openInkShell(browser, {
  url: srv.url,
  query: `?engine=unkernel&wisp=${encodeURIComponent(`ws://localhost:${RELAY}/`)}${process.env.QUERY || ''}`,
  log: (k, d) => /crash|pageerror/.test(k) && log(k, String(d).slice(0, 200)),
});
const res = [];
async function step(name, cmd, ms = 600000) {
  if (h.crashed) {
    res.push({ name, rc: null, why: 'page crashed earlier' });
    log(`SKIP ${name}`);
    return null;
  }
  peak = { ...cur };
  const before = { ...cur };
  const r = await h.run(cmd, ms);
  const row = {
    name,
    rc: r.rc,
    s: +(r.ms / 1000).toFixed(1),
    rss0: before.rss,
    rssPeak: peak.rss,
    rss1: cur.rss,
    mapsPeak: peak.maps,
    why: r.why || '',
  };
  res.push(row);
  log(
    `STEP ${name} rc=${r.rc} ${row.s}s RSS ${before.rss}->${peak.rss} MB (end ${cur.rss}) maps peak ${peak.maps} ${row.why}`,
  );
  console.log(
    (r.stdout || r.tail || '')
      .split('\n')
      .slice(-40)
      .map((l) => '  | ' + l)
      .join('\n'),
  );
  return r;
}
let t0 = Date.now();
const pl = await h.pageLoaded();
const lb = await h.linuxBooted(300000);
log(`page ${pl.ok} ${pl.ms} ms; linux ${lb.ok} ${lb.ms} ms ${lb.why || ''}; RSS ${cur.rss} MB maps ${cur.maps}`);
if (!lb.ok) {
  console.log('=== SUMMARY ===\nFAIL boot');
  process.exit(1);
}
const M = 'http://mirror.test/alpine';
await step(
  'info',
  `cat /etc/apk/repositories; cat /run/inksoc-room 2>/dev/null; df -m / /data | tail -2; free -m | head -2; nproc; uname -m`,
  60000,
);
await step(
  'repos',
  `cp /etc/apk/repositories /tmp/repos.orig; printf '${M}/v3.24/main\\n${M}/v3.24/community\\n' > /etc/apk/repositories; apk update 2>&1 | tail -3`,
  300000,
);
const W = 'export WINEDEBUG=-all;';
if (PHASE === 'x') {
  const X = '/usr/lib/wine/aarch64-windows';
  await step(
    'cpuinfo',
    'nproc; grep -m1 -iE "^Features" /proc/cpuinfo; LD_SHOW_AUXV=1 /bin/true 2>/dev/null | grep -i hwcap',
    60000,
  );
  await step(
    'gcc-ua',
    'apk add -q gcc musl-dev 2>&1 | tail -1; wget -q -O /tmp/ua.b64 http://mirror.test/files/ua.b64 && ' +
      'base64 -d /tmp/ua.b64 > /tmp/ua.c && gcc -O1 -o /tmp/ua /tmp/ua.c && /tmp/ua; echo faults=$(/tmp/ua | grep -c SIGBUS)',
    1200000,
  );
  await step(
    'stress',
    'wget -q -O /tmp/st.b64 http://mirror.test/files/st.b64 && base64 -d /tmp/st.b64 > /tmp/st.c && ' +
      'gcc -O1 -march=armv8.2-a -pthread -o /tmp/st /tmp/st.c && time /tmp/st 2 100000; time /tmp/st 4 50000',
    1800000,
  );
  if (!process.env.NOWINE) {
    await step(
      'apk-add-edge-wine',
      `apk add -X ${M}/edge/main -X ${M}/edge/community wine 2>&1 | tail -2; df -m / | tail -1`,
      5400000,
    );
    await step(
      'trim',
      `wget -q -O /tmp/trim.txt http://mirror.test/files/trim.txt && xargs rm -f < /tmp/trim.txt; df -m / | tail -1`,
      600000,
    );
    await step(
      'put-files',
      `wget -q -O /tmp/fexl.tgz http://mirror.test/files/fexl.tgz && ` +
        `tar -xzf /tmp/fexl.tgz -C /opt && rm /tmp/fexl.tgz && wget -q -O /tmp/ec.tgz http://mirror.test/files/ec.tgz && ` +
        `tar -xzf /tmp/ec.tgz -C /tmp && rm /tmp/ec.tgz && cp /tmp/ec/libwow64fex.dll ${X}/xtajit.dll && ` +
        `cp /tmp/ec/libarm64ecfex.dll ${X}/ && rm -rf /tmp/ec /opt/fexl/lib /opt/fexl/FEX* /opt/fexl/hellox64`,
      1200000,
    );
    await step('wineboot', `${W} time wineboot -i; wineserver -w`, 2400000);
    await step(
      'reg-amd64',
      `${W} wine reg add 'HKLM\\Software\\Microsoft\\Wow64\\amd64' /ve /d libarm64ecfex.dll /f; ${W} wineserver -w`,
      600000,
    );
    // HV: name=exe=ENV ENV;... (default: hello64 twice and hello32 once, TSO on)
    for (const v of (process.env.HV || 'h64a=hello64=;h64b=hello64=;h32=hello32=').split(';')) {
      const [n, exe, env] = v.split('=');
      await step(
        n,
        `cd /opt/fexl; (export WINEDEBUG=${process.env.WD || '-all'} ${env}; ` +
          `time timeout 1200 wine ${exe}.exe 2>&1 | grep -v -E 'trace:(module|loaddll)' | tail -25; echo rc=$?); cd ~`,
        1500000,
      );
    }
  }
} else if (PHASE === 'w') {
  // WINE-FEX-PKG: the owner's one command through the product path: winefex-setup (apk from the mirror, the FEX DLLs
  // with dl site: from the page's own server, sha256 checked), then winefex-test; a second setup must write nothing
  await step(
    'winefex-setup',
    'ls -la /usr/local/bin/winefex* 2>&1; df -m / | tail -1; s=$(date +%s); winefex-setup; r=$?; ' +
      'echo rc=$r wall_s=$(( $(date +%s) - s )); df -m / | tail -1; [ $r = 0 ]',
    3600000,
  );
  await step('winefex-test', 'winefex-test', 1800000);
  await step('winefex-setup-again', 'winefex-setup; r=$?; echo left=$(ls /tmp | grep -c winefex); [ $r = 0 ]', 600000);
} else if (PHASE === 'b') {
  // X86-LSE2 A/B: the COMPARE kinds (sh loop, GNU gzip, python, 7z) as Alpine aarch64 programs, REPS times
  await step(
    'native-add',
    'apk add -q --native 7zip python3 gzip 2>&1 | tail -2; ls -la /usr/bin/7zz /usr/bin/python3 /bin/gzip 2>&1 | cut -c1-90; ' +
      'seq 1 400000 > /tmp/s.txt; wc -c < /tmp/s.txt',
    1800000,
  );
  const T = (n, c) =>
    `s=$(cut -d' ' -f1 /proc/uptime | tr -d .); ${c}; e=$(cut -d' ' -f1 /proc/uptime | tr -d .); echo BENCH ${n} $(( (e - s) * 10 ))`;
  for (let i = 1; i <= +(process.env.REPS || 2); i++) {
    await step(
      `bench-${i}`,
      [
        T('shloop', "/bin/busybox sh -c 'i=0; while [ $i -lt 60000 ]; do i=$((i+1)); done'"),
        T('gzip', 'for k in 1 2 3; do /bin/gzip -6 -c /tmp/s.txt > /tmp/s.gz; done'),
        T('python', '/usr/bin/python3 -c "print(sum(i*i for i in range(1000000)))" > /dev/null'),
        T('7z', 'rm -f /tmp/a.7z; /usr/bin/7zz a -mx=3 -mmt1 /tmp/a.7z /tmp/s.txt > /dev/null'),
      ].join('; '),
      1800000,
    );
  }
} else if (PHASE === 'c2') {
  // 7-Zip benchmark: catalog WebAssembly through InkTools (no kernel) vs Alpine aarch64 7zz in the unkernel, alternating
  await h.page.evaluate(
    () =>
      new Promise((ok, no) => {
        const s = document.createElement('script');
        s.src = 'inktools/inktools.js';
        s.onload = ok;
        s.onerror = no;
        document.head.appendChild(s);
      }),
  );
  await step(
    'native-add',
    'apk add 7zip 2>&1 | tail -1; apk add --native 7zip 2>&1 | tail -1; ls -la /usr/bin/7zz /usr/local/bin/7zz',
    900000,
  );
  for (let i = 1; i <= 3; i++) {
    const t = Date.now();
    const r = await h.page.evaluate(() =>
      InkTools.run('7zz', ['b', '1', '-mmt1', '-md18']).then((x) => ({ code: x.code, out: x.stdout })),
    );
    const tot = (/Tot:.*$/m.exec(r.out) || [''])[0];
    log(`STEP 7zz-wasm-${i} code=${r.code} ${((Date.now() - t) / 1000).toFixed(1)}s ${tot}`);
    res.push({ name: `7zz-wasm-${i}`, rc: r.code, s: +((Date.now() - t) / 1000).toFixed(1), why: tot });
    await step(`7zz-termwasm-${i}`, 'time /usr/local/bin/7zz b 1 -mmt1 -md18 2>&1 | tail -4', 900000);
    await step(`7zz-arm-${i}`, 'time /usr/bin/7zz b 1 -mmt1 -md18 2>&1 | tail -4', 900000);
  }
} else if (PHASE === 'u') {
  await step(
    'cpuinfo',
    'grep -m1 -iE "^Features" /proc/cpuinfo; grep -m3 -iE "CPU (implementer|part|architecture)" /proc/cpuinfo; ' +
      'LD_SHOW_AUXV=1 /bin/true 2>/dev/null | grep -i hwcap',
    60000,
  );
  await step(
    'gcc',
    'apk add -q gcc musl-dev 2>&1 | tail -1; wget -q -O /tmp/ua.b64 http://mirror.test/files/ua.b64 && ' +
      'base64 -d /tmp/ua.b64 > /tmp/ua.c && gcc -O1 -o /tmp/ua /tmp/ua.c && /tmp/ua',
    1200000,
  );
} else if (PHASE === 'p') {
  await step(
    'probe',
    'df -m / /data /root /usr 2>&1; mount | grep -E " / | /data | /usr " ; ' +
      'ln /etc/hostname /hl-test && echo HARDLINK-OK; ls -li /etc/hostname /hl-test; rm -f /hl-test',
    60000,
  );
} else if (PHASE === 'd' || PHASE === 'e') {
  // X86-WINE-FEX-CI page check: the layout that printed on the arm runner (cell alp-ppaxta, run 52944262225)
  const X = '/usr/lib/wine/aarch64-windows',
    ok = (r) => r && /hello-exe bits=/.test(r.stdout || r.tail || '');
  await step(
    'apk-add-edge-wine',
    `time apk add -X ${M}/edge/main -X ${M}/edge/community wine 2>&1 | tail -4; ` +
      `apk info -v wine 2>/dev/null | head -1; ls /usr/lib/wine; du -sm /usr/lib/wine/*; df -m / | tail -1`,
    5400000,
  );
  await step(
    'trim',
    `wget -q -O /tmp/trim.txt http://mirror.test/files/trim.txt && ` +
      `wc -l < /tmp/trim.txt && xargs rm -f < /tmp/trim.txt; du -sm /usr/lib/wine/*; df -m / | tail -1`,
    600000,
  );
  await step('wine-version', 'time wine --version', 600000);
  await step(
    'put-files',
    `wget -q -O /tmp/fexl.tgz http://mirror.test/files/fexl.tgz && ` +
      `tar -xzf /tmp/fexl.tgz -C /opt && rm /tmp/fexl.tgz && wget -q -O /tmp/ec.tgz http://mirror.test/files/ec.tgz && ` +
      `tar -xzf /tmp/ec.tgz -C /tmp && rm /tmp/ec.tgz && cp /tmp/ec/libwow64fex.dll ${X}/xtajit.dll && ` +
      `cp /tmp/ec/libarm64ecfex.dll ${X}/ && rm -rf /tmp/ec /opt/fexl/lib /opt/fexl/FEX* /opt/fexl/hellox64 && ` +
      `ls -la ${X}/xtajit.dll ${X}/libarm64ecfex.dll`,
    1200000,
  );
  await step('wineboot', `${W} time wineboot -i; time wineserver -w; du -sm ~/.wine; df -m / | tail -1`, 2400000);
  await step(
    'reg-amd64',
    `${W} wine reg add 'HKLM\\Software\\Microsoft\\Wow64\\amd64' /ve /d libarm64ecfex.dll /f; ` +
      `${W} wineserver -w; ${W} wine reg query 'HKLM\\Software\\Microsoft\\Wow64\\amd64'; ` +
      `ls -la ~/.wine/drive_c/windows/system32/xtajit.dll ~/.wine/drive_c/windows/system32/libarm64ecfex.dll`,
    600000,
  );
  if (PHASE === 'e' && process.env.TSO) {
    await step(
      'h32-tso0-diag',
      `cd /opt/fexl; (export FEX_TSOENABLED=0; WINEDEBUG=+seh,+loaddll,+module,+wow timeout 600 wine hello32.exe > /tmp/a.txt 2>&1; ` +
        `echo rc=$?); T=$(grep -m1 'hello32.exe' /tmp/a.txt | cut -d: -f1); ` +
        `echo tid=$T; grep "^$T:" /tmp/a.txt | ` +
        `grep -v -E 'map_image_into_view|trace:module:(get_load_order|find_|load_so|get_dll_load_path)' ` +
        `| sed -n '/load_wow64_ntdll/,$p' | head -70 | cut -c1-220; cd ~`,
      1500000,
    );
    if (0)
      await step(
        'h32-tso1-diag',
        `cd /opt/fexl; (WINEDEBUG=+seh,+loaddll,+module,+wow timeout 600 wine hello32.exe > /tmp/c.txt 2>&1; ` +
          `echo rc=$?); T=$(grep -m1 'hello32.exe' /tmp/c.txt | cut -d: -f1); ` +
          `echo tid=$T; grep "^$T:" /tmp/c.txt | ` +
          `grep -v -E 'trace:module:(get_load_order|find_|load_so|load_builtin_dll|get_dll_load_path)' | head -30 | cut -c1-200; cd ~`,
        1500000,
      );
    for (const env of [])
      for (const e of ['hello32', 'hello64'])
        await step(
          `${e} ${env}`,
          `cd /opt/fexl; ${W} (export ${env}; time timeout 1200 wine ${e}.exe; echo rc=$?); cd ~`,
          1500000,
        );
  } else if (PHASE === 'e') {
    await step('apk-strace', 'apk add -q strace 2>&1 | tail -1; strace -V | head -1', 600000);
    for (const e of ['hello64', 'hello32']) {
      await step(
        `${e}-seh-first`,
        `cd /opt/fexl; WINEDEBUG=+seh,+loaddll timeout 1200 wine ${e}.exe > /tmp/${e}-seh.txt 2>&1; ` +
          `echo rc=$?; wc -l < /tmp/${e}-seh.txt; grep -c 'dispatch_exception code' /tmp/${e}-seh.txt; ` +
          `grep -n -m2 -B3 -A12 'dispatch_exception code' /tmp/${e}-seh.txt | cut -c1-180; ` +
          `grep -E 'loaddll' /tmp/${e}-seh.txt | cut -c1-150 | tail -12; cd ~`,
        1500000,
      );
      await step(
        `${e}-sig`,
        `cd /opt/fexl; ${W} timeout 1200 strace -f -o /tmp/${e}-st.txt ` +
          `-e trace=mmap,mprotect,munmap,mremap,madvise,rt_sigreturn wine ${e}.exe > /dev/null 2>&1; ` +
          `echo rc=$?; wc -l < /tmp/${e}-st.txt; grep -n -m4 -E 'SIGSEGV|SIGBUS|SIGILL|SIGTRAP' /tmp/${e}-st.txt | cut -c1-220; ` +
          `P=$(grep -m1 -E 'SIGSEGV|SIGBUS' /tmp/${e}-st.txt | cut -d' ' -f1); ` +
          `A=$(grep -m1 -E 'SIGSEGV|SIGBUS' /tmp/${e}-st.txt | grep -o 'si_addr=0x[0-9a-f]*' | cut -d= -f2 | cut -c1-6); ` +
          `echo "pid=$P addrprefix=$A"; grep "^$P " /tmp/${e}-st.txt | grep -E "\\($A|= $A" | tail -15 | cut -c1-200; cd ~`,
        2400000,
      );
    }
    await step('wine-maps-note', 'ls /usr/lib/wine/aarch64-windows | wc -l', 60000);
  } else {
    const run = (n, exe) => step(n, `cd /opt/fexl; ${W} time timeout 1200 wine ${exe}.exe; echo rc=$?; cd ~`, 1500000);
    const diag = async (exe) => {
      await step(
        `${exe}-seh`,
        `cd /opt/fexl; WINEDEBUG=+seh,+loaddll timeout 1200 wine ${exe}.exe > /tmp/${exe}-seh.txt 2>&1; ` +
          `echo rc=$?; wc -l /tmp/${exe}-seh.txt; grep -v -E 'winebth|ntoskrnl|XDG' /tmp/${exe}-seh.txt | grep -E 'loaddll|seh|err:|wine:' | tail -60; cd ~`,
        1500000,
      );
      if (process.env.STRACE)
        await step(
          `${exe}-strace`,
          `apk add -q strace 2>&1 | tail -1; cd /opt/fexl; ${W} timeout 1200 strace -f -o /tmp/${exe}-st.txt wine ${exe}.exe; ` +
            `echo rc=$?; wc -l /tmp/${exe}-st.txt; grep -n -m3 -E 'SIGSEGV|SIGILL|SIGBUS' /tmp/${exe}-st.txt; ` +
            `grep -E 'SIGSEGV|SIGILL|SIGBUS' /tmp/${exe}-st.txt | head -1 | cut -d' ' -f1 > /tmp/p; ` +
            `P=$(cat /tmp/p); grep "^$P " /tmp/${exe}-st.txt | grep -B40 -m1 -E 'SIGSEGV|SIGILL|SIGBUS' | cut -c1-200; cd ~`,
          2400000,
        );
    };
    const a1 = await run('hello32-run1', 'hello32');
    await run('hello32-run2', 'hello32');
    if (!ok(a1)) await diag('hello32');
    const b1 = await run('hello64-run1', 'hello64');
    await run('hello64-run2', 'hello64');
    if (!ok(b1)) await diag('hello64');
    await step(
      'x64name-setup',
      `${W} wine reg delete 'HKLM\\Software\\Microsoft\\Wow64\\amd64' /f; ${W} wineserver -w; cp ${X}/libarm64ecfex.dll ${X}/xtajit64.dll && ` +
        `cp ${X}/libarm64ecfex.dll ~/.wine/drive_c/windows/system32/xtajit64.dll && ` +
        `rm ${X}/libarm64ecfex.dll ~/.wine/drive_c/windows/system32/libarm64ecfex.dll && ls ${X} | grep -iE 'xtajit|fex'`,
      600000,
    );
    await run('hello64-xtajit64', 'hello64');
    await step(
      'hello64-xtajit64-tso0',
      `cd /opt/fexl; (export FEX_TSOENABLED=0; ${W} time timeout 1200 wine hello64.exe; echo rc=$?); cd ~`,
      1500000,
    );
    await step(
      'hello64-xtajit64-tso0-2',
      `cd /opt/fexl; (export FEX_TSOENABLED=0; ${W} time timeout 1200 wine hello64.exe; echo rc=$?); cd ~`,
      1500000,
    );
    await step(
      'hello32-tso0',
      `cd /opt/fexl; (export FEX_TSOENABLED=0; ${W} time timeout 1200 wine hello32.exe; echo rc=$?); cd ~`,
      1500000,
    );
  }
} else if (PHASE === 'c') {
  // layer cost: the same program as catalog WebAssembly (run by the browser) and as Alpine aarch64 (run by the unkernel)
  await step(
    'which-wasm',
    'command -v 7zz python3; ls -la $(command -v 7zz) $(command -v python3) 2>&1 | head; 7zz 2>&1 | head -3',
    300000,
  );
  for (let i = 1; i <= 3; i++) await step(`7zz-wasm-${i}`, 'time 7zz b 1 -mmt1 -md18 2>&1 | tail -4', 900000);
  await step('py-wasm-1', `time python3 -c "print(sum(i*i for i in range(3000000)))"`, 900000);
  await step('py-wasm-2', `time python3 -c "print(sum(i*i for i in range(3000000)))"`, 900000);
  await step(
    'native-add',
    'apk add --native 7zip python3 2>&1 | tail -3; ls -la /usr/bin/7zz /usr/bin/python3*; file -L /usr/bin/7zz 2>/dev/null | head -2',
    1800000,
  );
  for (let i = 1; i <= 3; i++) await step(`7zz-arm-${i}`, 'time /usr/bin/7zz b 1 -mmt1 -md18 2>&1 | tail -4', 900000);
  await step('py-arm-1', `time /usr/bin/python3 -c "print(sum(i*i for i in range(3000000)))"`, 900000);
  await step('py-arm-2', `time /usr/bin/python3 -c "print(sum(i*i for i in range(3000000)))"`, 900000);
} else if (PHASE === 'a') {
  await step(
    'apk-add-wine',
    `time apk add wine 2>&1 | tail -4; apk info -s wine | tail -2; du -sm /usr/lib/wine`,
    3600000,
  );
  await step('wine-version', 'time wine --version', 600000);
  await step('wine-run1', `${W} time wine cmd /c echo ola; du -sm ~/.wine`, 1800000);
  await step('wine-run2', `${W} time wine cmd /c echo ola`, 1800000);
  await step('wine-run3', `${W} time wine cmd /c echo ola`, 1800000);
  await step(
    'tcc',
    `apk add -q tcc tcc-libs tcc-libs-static tcc-dev musl-dev 2>&1 | tail -2; wget -q -O /tmp/fexl.tgz http://mirror.test/files/fexl.tgz && ` +
      `tar -xzf /tmp/fexl.tgz -C /opt && rm /tmp/fexl.tgz && ls /opt/fexl`,
    900000,
  );
  await step('jitprobe', 'cd /opt/fexl && tcc -o /tmp/jp jitprobe.c && time /tmp/jp; cd ~', 600000);
  await step(
    'fex-linux',
    'export PATH=/opt/fexl/bin:$PATH; time /opt/fexl/lib/ld-linux-aarch64.so.1 --library-path /opt/fexl/lib /opt/fexl/FEX /opt/fexl/hellox64; echo rc=$?',
    900000,
  );
  await step(
    'fex-linux-2',
    'export PATH=/opt/fexl/bin:$PATH; time /opt/fexl/lib/ld-linux-aarch64.so.1 --library-path /opt/fexl/lib /opt/fexl/FEX /opt/fexl/hellox64; echo rc=$?',
    900000,
  );
  await step('x86run-1', 'time x86run /opt/fexl/hellox64', 900000);
  await step('x86run-2', 'time x86run /opt/fexl/hellox64', 900000);
  await step(
    'fexemu-edge',
    `apk add -X ${M}/edge/testing fex-emu 2>&1 | tail -3; ls -la /usr/lib/wine/aarch64-windows/xtajit.dll; ls /usr/lib/wine`,
    900000,
  );
  await step('hello32-3.24', 'time timeout 600 wine /opt/fexl/hello32.exe 2>&1 | tail -15', 900000);
} else {
  await step(
    'apk-add-edge-wine',
    `time apk add -X ${M}/edge/main -X ${M}/edge/community -X ${M}/edge/testing wine fex-emu 2>&1 | tail -6; ` +
      `apk info -s wine | tail -2; ls /usr/lib/wine; du -sm /usr/lib/wine/*`,
    5400000,
  );
  await step('wine-version', 'time wine --version', 600000);
  await step('wine-run1', `${W} time wine cmd /c echo ola; du -sm ~/.wine`, 2400000);
  await step('wine-run2', `${W} time wine cmd /c echo ola`, 1800000);
  await step(
    'put-files',
    'wget -q -O /tmp/fexl.tgz http://mirror.test/files/fexl.tgz && tar -xzf /tmp/fexl.tgz -C /opt && rm /tmp/fexl.tgz && ls /opt/fexl',
    600000,
  );
  await step('hello32-run1', 'time timeout 1200 wine /opt/fexl/hello32.exe 2>&1 | tail -20', 1500000);
  await step('hello32-run2', `${W} time timeout 1200 wine /opt/fexl/hello32.exe 2>&1 | tail -20`, 1500000);
  await step(
    'ec-setup',
    `wget -q -O /tmp/ec.tgz http://mirror.test/files/ec.tgz && tar -xzf /tmp/ec.tgz -C /tmp && ` +
      `cp /tmp/ec/libarm64ecfex.dll /usr/lib/wine/aarch64-windows/ && ` +
      `cp /tmp/ec/libarm64ecfex.so /usr/lib/wine/aarch64-unix/ && ${W} wine reg add 'HKLM\\Software\\Microsoft\\Wow64\\amd64' /ve /d libarm64ecfex.dll /f; ` +
      `${W} wine reg query 'HKLM\\Software\\Microsoft\\Wow64\\amd64'`,
    1200000,
  );
  await step('hello64-run1', 'time timeout 1200 wine /opt/fexl/hello64.exe 2>&1 | tail -20', 1500000);
  await step('hello64-run2', `${W} time timeout 1200 wine /opt/fexl/hello64.exe 2>&1 | tail -20`, 1500000);
}
if (process.env.INTERACTIVE) {
  // test aid: run each new command written to INTERACTIVE (one per file write); 'quit' ends
  let last = '';
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    let c = '';
    try {
      c = fs.readFileSync(process.env.INTERACTIVE, 'utf8').trim();
    } catch {}
    if (!c || c === last) continue;
    last = c;
    if (c === 'quit') break;
    await step('cmd', c, 3600000);
    log('CMD-DONE');
  }
}
await step('disk', 'df -m / /data | tail -2; du -sm ~/.wine /usr/lib/wine 2>/dev/null; free -m | head -2', 120000);
clearInterval(timer);
console.log(
  `=== SUMMARY === ${TAG} phase ${PHASE} total ${Math.round((Date.now() - t0) / 1000)} s, mirror served ${Math.round(mirBytes / 1e6)} MB`,
);
for (const r of res)
  console.log(
    `${r.rc === 0 ? 'OK  ' : 'FAIL'} ${r.name} rc=${r.rc} ${r.s ?? '-'} s, RSS ${r.rss0}->${r.rssPeak} MB, maps peak ${r.mapsPeak} ${r.why || ''}`,
  );
await h.close();
await browser.close();
srv.close();
process.exit(0);
