// PING-ARGS: the ping script (overlay/usr/local/bin/ping) with options after the host, servers that close the connection, -w.
// Node + BusyBox on the host, a local web server; a fake "nc" sends HOST:80 to it. No page, no internet.
//   node tests/ping-args.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

const ping = path.resolve(import.meta.dirname, '..') + '/overlay/usr/local/bin/ping';
let ok = 0, fail = 0;
const lines = [];
const check = (c, name, got) => {
  c ? ok++ : fail++;
  const l = (c ? 'OK   ' : 'FAIL ') + name;
  lines.push(l); console.log(l + (c ? '' : '\n     got: ' + JSON.stringify(got)));
};
// by host name: keep = keep-alive; close = says "Connection: close"; rude = closes after each answer without saying it;
// old = HTTP/1.0; mute = never answers; every answer takes 30 ms
let conns = 0;
const srv = net.createServer((s) => {
  conns++; s.on('error', () => {}); let q = '';
  s.on('data', (b) => {
    q += b; if (!q.includes('\r\n\r\n')) return; const host = (/Host: (\S+)/.exec(q) || [])[1]; q = '';
    if (host === 'mute') return;
    setTimeout(() => {
      if (s.destroyed) return;
      s.write(`HTTP/1.${host === 'old' ? 0 : 1} 200 OK\r\nServer: t\r\n${host === 'close' ? 'Connection: close\r\n' : ''}\r\n`);
      if (/close|rude|old/.test(host)) s.end();
    }, 30);
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pingargs-'));
fs.writeFileSync(d + '/nc', `#!/bin/sh\nexec busybox nc 127.0.0.1 ${srv.address().port}\n`, { mode: 0o755 });
const left = () => fs.readdirSync('/tmp').filter((f) => /^ping\.\w{6}$/.test(f));
const before = new Set(left());
const run = (args, sigAfter = 0) => new Promise((res) => {
  conns = 0; const t0 = Date.now();
  // busybox sh runs its own nc applet first: the copy calls the fake one by its path
  fs.writeFileSync(d + '/ping', fs.readFileSync(ping, 'utf8').replace(/^  nc "\$host"/m, `  ${d}/nc "$host"`));
  const c = spawn('busybox', ['sh', d + '/ping', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let o = ''; c.stdout.on('data', (x) => { o += x; }); c.stderr.on('data', (x) => { o += x; });
  const t = setTimeout(() => c.kill('SIGKILL'), 20000); if (sigAfter) setTimeout(() => c.kill('SIGHUP'), sigAfter);
  c.on('exit', (rc, sig) => { clearTimeout(t); setTimeout(() => {
    const l = left().filter((f) => !before.has(f)); l.forEach((f) => fs.rmSync('/tmp/' + f, { recursive: true, force: true }));
    res({ rc, sig, s: (Date.now() - t0) / 1000, conns, left: l, n: (o.match(/^reply from/gm) || []).length, times: [...o.matchAll(/time=([\d.]+) ms/g)].map((m) => +m[1]), o: o.slice(-600) });
  }, 50); });
});
const full = (r, n) => r.rc === 0 && r.n === n && new RegExp(`${n} packets transmitted, ${n} received, 0% packet loss`).test(r.o) && !r.left.length;
let r;
r = await run(['-c', '3', '-i', '0.3', 'keep']); check(full(r, 3) && r.conns === 1, '-c 3 HOST: 3 replies on one connection', r);
r = await run(['keep', '-c', '3', '-i', '0.3']); check(full(r, 3), 'HOST -c 3: options after the host', r);
r = await run(['-i', '0.3', 'keep', '-qc2']); check(r.rc === 0 && r.n === 0 && /2 packets transmitted, 2 received/.test(r.o), '-i 0.3 HOST -qc2: before and after', r);
for (const h of ['close', 'rude', 'old']) {
  r = await run(['-c', '4', '-i', '0.3', h]); check(full(r, 4), `a server that closes after each answer (${h}): 4 of 4 replies, exit 0, no files left`, r);
  check(r.times.length === 4 && Math.max(...r.times) < 200, `  its times are one round trip (30 ms server)`, r.times);
}
r = await run(['-w', '2', 'mute']); check(r.rc === 1 && r.s < 3.2 && /100% packet loss/.test(r.o), '-w 2, no answer: ends after 2 s', r);
r = await run(['-w', '2', '-i', '9', 'keep']); check(r.rc === 0 && r.s < 3.2, '-w 2 with a long interval: ends after 2 s', r);
r = await run(['-c', '1', '-W', '1', 'mute']); check(r.rc === 1 && r.s < 2.5 && r.conns <= 2, '-c 1 -W 1, no answer: exit 1', r);
// ping HOST | head: the closed pipe ends ping, also when the server closes every connection
for (const h of ['keep', 'rude']) {
  const c = spawn('sh', ['-c', `busybox sh ${d}/ping -i 0.3 ${h} 2>/dev/null | head -n 3; echo end`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true }), t0 = Date.now();
  let o = ''; c.stdout.on('data', (x) => { o += x; });
  const rc = await new Promise((res) => { const t = setTimeout(() => { try { process.kill(-c.pid, 'SIGKILL'); } catch (e) {} }, 6000); c.on('close', (a) => { clearTimeout(t); res(a); }); });
  const l = left().filter((f) => !before.has(f)); l.forEach((f) => fs.rmSync('/tmp/' + f, { recursive: true, force: true }));
  check(rc === 0 && Date.now() - t0 < 4000 && (o.match(/^reply from/gm) || []).length === 2 && !l.length, `ping ${h} | head -n 3: ends, no files left`, { rc, l, o });
}
r = await run(['keep'], 1500); check(r.rc === 0 && /ping statistics/.test(r.o) && !r.left.length, 'the tab is closed (SIGHUP): no files left', r);
for (const a of [[], ['keep', 'other'], ['keep', '-c'], ['keep', '-c', 'x'], ['-Z', 'keep']]) { r = await run(a); check(r.rc === 2, `usage error, exit 2: ping ${a.join(' ')}`, r); }

fs.rmSync(d, { recursive: true, force: true }); srv.close();
console.log(['=== SUMMARY ===', ...lines.filter((l) => l.startsWith('FAIL')), `OK ${ok} FAIL ${fail}`].join('\n'));
process.exit(fail ? 1 : 0);
