// Item ICD-CALLCOST: two builds of the guest's Vulkan ICD against each other, in one boot of the page's Linux (?vk=1).
//  1 the same bytes: tests/vk-stream hashes every message each ICD sends (live compute work with readbacks, then a seeded random mix),
//    by default, with KWVK_BIN=0 and with KWVK_HOT=0. The old ICD runs twice: if it differs from itself, the test says nothing
//  2 the time: tests/vk-callcost, ROUNDS runs of each, interleaved; median and minimum ns per call
// usage (repo root): sh tests/vk-stream/build.sh vs; sh tests/vk-callcost/build.sh cc; HEADED=1 xvfb-run -a node tests/vk-icd-ab.mjs
//   OLD, NEW = libvulkan_kw.so.gz (default: origin/main's and this tree's), ROUNDS (default 8, 0 = no times), WISP = relay
// headless Chromium's software GPU loses the device: run it headed
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const root = process.cwd(),
  PORT = +(process.env.PORT || 8171),
  ROUNDS = +(process.env.ROUNDS ?? 8),
  F = 'vendor/kwvk-icd/libvulkan_kw.so.gz';
const WISP = process.env.WISP || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/',
  TSK_PASS = '1x00000000000000000000BB';
const icd = {
  old: process.env.OLD
    ? fs.readFileSync(process.env.OLD)
    : execFileSync('git', ['show', 'origin/main:' + F], { maxBuffer: 64 << 20 }),
  new: fs.readFileSync(process.env.NEW || F),
};
const T = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
};
const srv = http
  .createServer((q, r) => {
    const p = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      r.writeHead(404);
      return r.end();
    }
    const b = fs.readFileSync(p),
      h = {
        'content-type': T[path.extname(p)] || 'application/octet-stream',
        'accept-ranges': 'bytes',
        'cache-control': 'no-store',
      },
      m = /^bytes=(\d*)-(\d*)$/.exec(q.headers.range || '');
    if (!m) {
      r.writeHead(200, { ...h, 'content-length': b.length });
      return r.end(b);
    }
    const a = m[1] ? +m[1] : b.length - +m[2],
      e = m[1] && m[2] ? Math.min(+m[2], b.length - 1) : b.length - 1;
    r.writeHead(206, { ...h, 'content-range': `bytes ${a}-${e}/${b.length}`, 'content-length': e - a + 1 });
    r.end(b.subarray(a, e + 1));
  })
  .listen(PORT);
const out = [];
let bad = 0,
  br = null;
const ok = (c, m) => {
  const l = `${c ? 'OK  ' : 'FAIL'} ${m}`;
  out.push(l);
  console.log(l);
  if (!c) bad++;
};
try {
  const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: 'localhost' } : undefined;
  br = await chromium.launch({
    headless: process.env.HEADED !== '1',
    args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'],
    proxy,
  });
  const p = await br.newPage();
  await p.goto(
    `http://localhost:${PORT}/index.html?engine=unkernel&data=0&vk=1&wisp=${encodeURIComponent(WISP)}&tsk=${TSK_PASS}`,
  );
  await p.evaluate(() => {
    if (!w) $('start').click();
  });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 180000, polling: 300 });
  await p.waitForTimeout(3000);
  const ex = (c, input) =>
    p.evaluate(
      async ([c, i]) => {
        const o = { user: 'root', timeout: 100000 };
        if (i) o.input = Uint8Array.from(atob(i), (x) => x.charCodeAt(0));
        const r = await window.__uk.vm.exec(
          '/bin/busybox',
          ['sh', '-c', 'export PATH=/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin; ' + c],
          o,
        );
        return r.stdout + r.stderr;
      },
      [c, input && input.toString('base64')],
    );
  const add = await ex(
    'for i in 1 2 3 4 5; do /sbin/apk add -q vulkan-loader 2>&1 && break; sleep 2; done; ls /usr/lib/libvulkan.so.1 2>&1',
  );
  ok(/libvulkan\.so\.1$/.test(add.trim()), 'the Vulkan loader is installed ' + add.trim().slice(-120));
  for (const f of ['vs', 'cc'])
    if (f === 'vs' || ROUNDS) await ex(`cat > /tmp/${f}; chmod +x /tmp/${f}`, fs.readFileSync(f));
  for (const n of ['old', 'new'])
    await ex(
      `cat > /usr/lib/kw/t-${n}.so; chmod 755 /usr/lib/kw/t-${n}.so; ` +
        `echo '{"file_format_version":"1.0.0","ICD":{"library_path":"/usr/lib/kw/t-${n}.so","api_version":"1.1.0"}}' > /tmp/${n}.json`,
      zlib.gunzipSync(icd[n]),
    );
  const go = async (n, prog, env = '') =>
    (await ex(`${env} VK_DRIVER_FILES=/tmp/${n}.json VK_ICD_FILENAMES=/tmp/${n}.json /tmp/${prog}`))
      .split('\n')
      .filter((l) => /^(ST|CC)/.test(l));
  for (const env of ['', 'KWVK_BIN=0', 'KWVK_HOT=0']) {
    const a = await go('old', 'vs', env),
      again = await go('old', 'vs', env),
      b = await go('new', 'vs', env),
      name = env || 'default';
    console.log(a.join('\n'));
    ok(
      a.includes('STDONE') && a.filter((l) => /^ST /.test(l)).length === 7 && a.join() === again.join(),
      `${name}: the old ICD sends the same twice (7 parts)`,
    );
    ok(/ wrong 0$/.test(a[0]) && / wrong 0$/.test(b[0] || ''), `${name}: the GPU's results are right with both`);
    const diff = a.filter((l, i) => l !== b[i]).map((l) => l.split(' ')[1]);
    ok(
      !diff.length && a.length === b.length,
      `${name}: old and new send the same bytes${diff.length ? ', different in: ' + diff.join(' ') : ''}`,
    );
  }
  const t = { old: {}, new: {} };
  for (let k = 0; k < ROUNDS; k++)
    for (const n of k % 2 ? ['new', 'old'] : ['old', 'new'])
      for (const l of await go(n, 'cc')) {
        const m = /^CC (.+?) ([\d.]+)$/.exec(l);
        if (m) (t[n][m[1]] ||= []).push(+m[2]);
      }
  const s = (a) => {
    const v = [...(a || [])].sort((x, y) => x - y);
    return v.length ? `${Math.round(v[v.length >> 1])} (${Math.round(v[0])})` : '-';
  };
  if (ROUNDS)
    out.push(
      '',
      `| ns per call, median (min) of ${ROUNDS}, smaller is better | old | new |`,
      '|---|---|---|',
      ...Object.keys(t.old).map((c) => `| ${c} | ${s(t.old[c])} | ${s(t.new[c])} |`),
    );
} catch (e) {
  ok(false, 'the test did not finish: ' + String((e && e.message) || e).slice(0, 300));
}
if (br) await br.close().catch(() => {});
console.log(
  '\n=== SUMMARY ===\n' +
    out.join('\n') +
    `\n[CI-Chromium SwiftShader] vk-icd-ab: ${bad ? 'FAIL' : 'OK'}\n` +
    (bad ? `RESULT FAIL (${bad})` : 'RESULT OK'),
);
process.stdout.write('', () => process.exit(bad ? 1 : 0));
