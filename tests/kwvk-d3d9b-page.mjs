// Item KWVK-D3D9-B (path D rows 4-6, docs/briefs/DX9.md): a guest Vulkan program (tests/kwvk-d3d9b/draw.c, built by
// tests/kwvk-d3d9b/build.sh) draws with polygon modes LINE and POINT, with a cull distance, and writes a storage image
// declared without a format, on kwvk in the page, and reads the pixels back. Pass:
//   feat: fillModeNonSolid and shaderStorageImageWriteWithoutFormat reported (shaderCullDistance where clip-distances is)
//   line and linei (indexed): lit pixels only on the triangle's edges (none more than 2 pixels inside, centre unlit),
//     fewer than half the filled triangle's, the indexed draw as many as the plain one
//   point: 1 to 3 lit pixels (the 3 vertices)
//   cull: a cull distance of -1 at every vertex leaves no pixel; +1 draws as many as the filled triangle
//   store: 16/16 texels of an R32_SFLOAT view read back the values written
//   loc (KWVK-7A): vertex inputs at locations 20 and 17 and an output at 18 (past WebGPU's 16, renumbered by the
//     renderer) draw the triangle in the attribute's colour, as many pixels as the filled one
// Chromium headed under Xvfb with SwiftShader.   usage: HEADED=1 D3D9B_B64=d3d9b.b64 node tests/kwvk-d3d9b-page.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
const { chromium } = await import(process.env.PW || 'playwright');

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
};
const root = process.cwd(),
  PORT = +(process.env.PORT || 8158);
const srv = http
  .createServer((req, res) => {
    const u = new URL(req.url, 'http://x'),
      p = path.join(root, decodeURIComponent(u.pathname));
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
      };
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

const checks = [];
let err = '';
const ok = (name, pass, i) => {
  checks.push({ name, pass: !!pass, i });
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${i}`);
};
const b64 = fs.readFileSync(process.env.D3D9B_B64 || 'd3d9b.b64', 'utf8').trim();
const icd = crypto
  .createHash('sha256')
  .update(zlib.gunzipSync(fs.readFileSync('vendor/kwvk-icd/libvulkan_kw.so.gz')))
  .digest('hex');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'd3d9b-'));
const ctx = await chromium.launchPersistentContext(profile, {
  headless: process.env.HEADED !== '1',
  viewport: { width: 1200, height: 900 },
  args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'],
});
try {
  const p = ctx.pages()[0] || (await ctx.newPage());
  p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
  p.on('console', (m) => {
    const t = m.text();
    if (/\] vk\b|kwvk/.test(t)) console.log('LOG', t.slice(0, 240));
  });
  p.on('dialog', (d) => d.accept().catch(() => {}));
  const screen = () =>
    p.evaluate(() => {
      const b = term.buffer.active;
      let s = '';
      for (let i = 0; i < b.length; i++) {
        const l = b.getLine(i);
        if (!l) continue;
        s += (l.isWrapped || i === 0 ? '' : '\n') + l.translateToString(true);
      }
      return s + '\n';
    });
  let n = 0;
  const run = async (cmd, ms, during) => {
    const k = ++n,
      t0 = Date.now();
    await p.evaluate(() => term.clear());
    await p.evaluate((t) => send(t), `clear; ${cmd}; echo LT${k}-$((1+1))E\r`);
    let out = '',
      done = false;
    for (;;) {
      out = await screen();
      done = out.includes(`LT${k}-2E`);
      if (done || Date.now() - t0 > ms) break;
      if (during && (await during(out))) during = null;
      await p.waitForTimeout(300);
    }
    if (!done) {
      await p.evaluate(() => send('\x03'));
      await p.waitForTimeout(1500);
    } // the next command must find a shell
    return {
      done,
      line: done ? out : `still waiting after ${ms / 1000} s`,
      out,
      s: Math.round((Date.now() - t0) / 100) / 10,
    };
  };
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&vk=1`);
  await p.evaluate(() => {
    if (!w) $('start').click();
  });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 300000, polling: 500 });
  for (let i = 0; i < 30 && !(await run('echo READY$((40+2))', 10000)).out.includes('READY42'); i++)
    await p.waitForTimeout(1000);
  await run('rm -f /tmp/d.b64', 20000);
  for (let i = 0; i < b64.length; i += 600) await run(`echo ${b64.slice(i, i + 600)} >> /tmp/d.b64`, 20000);
  let put = '';
  for (let i = 0; i < 60; i++) {
    put = (
      await run(
        'base64 -d /tmp/d.b64 | gunzip > /tmp/d3d9b; chmod +x /tmp/d3d9b; sha256sum /usr/lib/kw/libvulkan_kw.so',
        20000,
      )
    ).out;
    if (put.includes(icd)) break;
    await p.waitForTimeout(1000);
  }
  ok('the driver of this checkout is in the guest', put.includes(icd), icd.slice(0, 12));

  const r = await run('/tmp/d3d9b', 180000);
  const get = (name) => {
    const m = new RegExp(`^D3D9B ${name} (.*)$`, 'm').exec(r.out);
    if (!m) return null;
    return Object.fromEntries([...m[1].matchAll(/(\w+)=([-\d.]+)/g)].map((x) => [x[1], +x[2]]));
  };
  console.log(
    r.out
      .split('\n')
      .filter((l) => l.startsWith('D3D9B'))
      .join('\n'),
  );
  ok(
    'the program ran to its end',
    /^D3D9B end/m.test(r.out),
    r.done ? (/^D3D9B fail.*$/m.exec(r.out) || ['ended'])[0] : 'timeout',
  );
  const feat = get('feat') || {};
  ok('features reported', feat.fill === 1 && feat.store === 1, JSON.stringify(feat));
  const fill = get('fill') || {};
  ok('FILL: the triangle is drawn', fill.lit > 100, `lit=${fill.lit}`);
  for (const k of ['line', 'linei']) {
    const l = get(k) || {};
    ok(
      `LINE${k === 'linei' ? ' indexed (compute-built list)' : ''}: pixels on the edges only`,
      l.lit > 20 && l.lit < fill.lit / 2 && l.inner === 0 && l.centre === 0,
      `lit=${l.lit} inner=${l.inner} centre=${l.centre} (filled ${fill.lit})`,
    );
  }
  ok(
    'LINE indexed draws as many pixels as LINE',
    get('linei')?.lit === get('line')?.lit,
    `${get('linei')?.lit} vs ${get('line')?.lit}`,
  );
  const pt = get('point') || {};
  ok('POINT: the 3 vertices only', pt.lit >= 1 && pt.lit <= 3, `lit=${pt.lit}`);
  if (feat.cull === 1) {
    ok('cull distance -1 at every vertex: no pixel', get('cull')?.lit === 0, `lit=${get('cull')?.lit}`);
    ok(
      'cull distance +1: drawn whole',
      get('cullp')?.lit === fill.lit,
      `lit=${get('cullp')?.lit} (filled ${fill.lit})`,
    );
  } else ok('shaderCullDistance not reported (no clip-distances here): cull checks not run', true, 'skipped');
  const st = get('store') || {};
  ok('storage image without format (R32_SFLOAT view) reads back right', st.good === 16, `good=${st.good}/16`);
  const lc = get('loc') || {};
  ok(
    'KWVK-7A: vertex inputs at locations 20 and 17, output at 18: the triangle drawn in the attribute colour',
    lc.lit === fill.lit && lc.r === 0 && lc.g === 0 && lc.b === 255,
    `lit=${lc.lit} (filled ${fill.lit}) centre=${lc.r},${lc.g},${lc.b}`,
  );
} catch (e) {
  err = String((e && e.message) || e);
  console.log('ERROR', err);
}
await ctx.close().catch(() => {});
srv.close();
fs.rmSync(profile, { recursive: true, force: true });
const pass = !err && checks.length >= 10 && checks.every((c) => c.pass);
console.log('\n=== SUMMARY ===');
for (const c of checks) console.log(`| ${c.name} | ${c.pass ? 'OK' : 'FAIL'} | ${c.i} |`);
console.log(
  `[CI-Chromium SwiftShader] KWVK-D3D9-B + KWVK-7A: ${pass ? 'OK' : 'FAIL'} ` +
    `(${checks.filter((c) => c.pass).length}/${checks.length} checks${err ? ', error: ' + err : ''})`,
);
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
process.stdout.write('', () => process.exit(pass ? 0 : 1));
