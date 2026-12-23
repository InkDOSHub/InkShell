// Item VK-LOST-HANG: when the page loses its WebGPU device, a guest Vulkan program must get an error and go on, never wait
// for ever; and a program must not lose the device by itself (tests/vk-lost/lost.c, built by tests/vk-callcost/build.sh).
//  1. many: 2048 buffers of 16 MiB without memory. The page made each one on the GPU: 32 GiB, the GPU process died.
//  2. loop: the browser's GPU process is killed during the copies: every wait gives VK_ERROR_DEVICE_LOST
//  3. pend: after a loss the browser never answers requestAdapter() (played by the test): the program gets an error
//  4. new:  the browser answers again: the next program works, without loading the page again
// Chromium headed under Xvfb with SwiftShader.   usage: HEADED=1 LOST_B64=lost.b64 node tests/vk-lost.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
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
const b64 = fs.readFileSync(process.env.LOST_B64 || 'lost.b64', 'utf8').trim();
const icd = crypto
  .createHash('sha256')
  .update(zlib.gunzipSync(fs.readFileSync('vendor/kwvk-icd/libvulkan_kw.so.gz')))
  .digest('hex');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'vklost-'));
const ctx = await chromium.launchPersistentContext(profile, {
  headless: process.env.HEADED !== '1',
  viewport: { width: 1200, height: 900 },
  args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'],
});
try {
  await ctx.addInitScript(() => {
    if (!navigator.gpu) return;
    window.__losses = 0;
    const ra = GPU.prototype.requestAdapter,
      rd = GPUAdapter.prototype.requestDevice;
    GPU.prototype.requestAdapter = function (...a) {
      return window.__pend ? new Promise(() => {}) : ra.apply(this, a);
    };
    GPUAdapter.prototype.requestDevice = function (...a) {
      return rd.apply(this, a).then((d) => {
        d.lost.then((i) => {
          if (i.reason !== 'destroyed') window.__losses++;
        });
        return d;
      });
    };
  });
  const p = ctx.pages()[0] || (await ctx.newPage());
  p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
  p.on('console', (m) => {
    const t = m.text();
    if (/\] vk\b/.test(t)) console.log('LOG', t.slice(0, 200));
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
      line: done
        ? (/^LOST .*$/m.exec(out) || ['no LOST line: ' + out.trim().slice(-200)])[0]
        : `still waiting after ${ms / 1000} s`,
      out,
      s: Math.round((Date.now() - t0) / 100) / 10,
    };
  };
  const losses = () => p.evaluate(() => window.__losses);
  const gpuPids = () =>
    execFileSync('ps', ['-eo', 'pid,args'], { maxBuffer: 1 << 26 })
      .toString()
      .split('\n')
      .filter((l) => l.includes('--type=gpu-process') && l.includes(profile))
      .map((l) => +l.trim().split(/\s+/)[0]);

  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&vk=1`);
  await p.evaluate(() => {
    if (!w) $('start').click();
  });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 300000, polling: 500 });
  for (let i = 0; i < 30 && !(await run('echo READY$((40+2))', 10000)).out.includes('READY42'); i++)
    await p.waitForTimeout(1000);
  await run('rm -f /tmp/l.b64', 20000);
  for (let i = 0; i < b64.length; i += 600) await run(`echo ${b64.slice(i, i + 600)} >> /tmp/l.b64`, 20000);
  let put = '';
  for (let i = 0; i < 60; i++) {
    put = (
      await run(
        'base64 -d /tmp/l.b64 | gunzip > /tmp/lost; chmod +x /tmp/lost; sha256sum /usr/lib/kw/libvulkan_kw.so',
        20000,
      )
    ).out;
    if (put.includes(icd)) break;
    await p.waitForTimeout(1000);
  }
  ok('the driver of this checkout is in the guest', put.includes(icd), icd.slice(0, 12));

  const first = await run('/tmp/lost new', 90000);
  ok('before any loss: a program works', /^LOST new ok/.test(first.line), first.line);
  const many = await run('/tmp/lost many', 180000),
    l1 = await losses();
  ok(
    '1. 2048 buffers of 16 MiB without memory: the device stays',
    /^LOST many ok/.test(many.line) && l1 === 0,
    `${many.line}; ${l1} losses`,
  );

  let killed = 0;
  const loop = await run('/tmp/lost loop', 90000, (out) => {
    if (!/^LOOPING/m.test(out)) return false;
    for (const pid of gpuPids()) {
      process.kill(pid, 'SIGKILL');
      killed++;
    }
    return true;
  });
  ok(
    '2. GPU process killed during the copies: every wait gives VK_ERROR_DEVICE_LOST',
    killed > 0 &&
      /first=-4 WaitForFences=-4 GetFenceStatus=-4 QueueSubmit=-4 QueueWaitIdle=-4 DeviceWaitIdle=-4/.test(loop.line),
    `${loop.line}; ${killed} killed`,
  );

  await p.evaluate(() => {
    window.__pend = true;
  });
  const pend = await run('/tmp/lost new', 60000);
  ok(
    '3. the browser never answers: the program gets an error',
    pend.done && /stopped at vkCreateInstance result=-9/.test(pend.line),
    pend.line,
  );

  await p.evaluate(() => {
    window.__pend = false;
  });
  const again = await run('/tmp/lost new', 90000);
  ok('4. the browser answers again: the next program works', /^LOST new ok/.test(again.line), again.line);
} catch (e) {
  err = String((e && e.message) || e);
  console.log('ERROR', err);
}
await ctx.close().catch(() => {});
srv.close();
fs.rmSync(profile, { recursive: true, force: true });
const pass = !err && checks.length === 6 && checks.every((c) => c.pass);
console.log('\n=== SUMMARY ===');
for (const c of checks) console.log(`| ${c.name} | ${c.pass ? 'OK' : 'FAIL'} | ${c.i} |`);
console.log(
  `[CI-Chromium SwiftShader] VK-LOST-HANG: ${pass ? 'OK' : 'FAIL'} (${checks.filter((c) => c.pass).length}/6 checks${err ? ', error: ' + err : ''})`,
);
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
process.stdout.write('', () => process.exit(pass ? 0 : 1));
