// BENCH-STOP: Ctrl+C (or a closed tab) really stops bench, xbench, realbench and memtest and leaves nothing behind; a program
// that fails is not counted as a fast one. The scripts run on the host with BusyBox sh and dash; no page, no network.
//   node tests/bench-stop.mjs        (memtest needs root: it mounts a small memory disk; without root its rows are skipped)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const bin = path.resolve(import.meta.dirname, '..') + '/overlay/usr/local/bin/';
let ok = 0, fail = 0, skip = 0;
const lines = [];
const check = (c, name, got) => {
  c ? ok++ : fail++;
  const l = (c ? 'OK   ' : 'FAIL ') + name;
  lines.push(l); console.log(l + (c ? '' : '\n     got: ' + JSON.stringify(got)));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bstop-'));
for (const x of ['tmp', 'cwd', 'fake', 'src/lua-5.4.6/src']) fs.mkdirSync(`${d}/${x}`, { recursive: true });
for (let i = 0; i < 300; i++) fs.writeFileSync(`${d}/src/lua-5.4.6/src/f${i}.c`, '#include "lua.h"\nint f(lua_State *L) {\n}\n'.repeat(40));
fs.writeFileSync(`${d}/src/lua-5.4.6/src/llimits.h`, '#define LUAI_MAXCCALLS 200\n');
spawnSync('tar', ['-czf', d + '/lua.tgz', '-C', d + '/src', 'lua-5.4.6']);
const env = { PATH: process.env.PATH, HOME: d + '/tmp', TMPDIR: d + '/tmp', REALBENCH_TGZ: d + '/lua.tgz' };
const ROOTDIR = new Set(fs.readdirSync('/'));
const litter = () => { const n = fs.readdirSync('/').filter((f) => !ROOTDIR.has(f)); n.forEach((f) => fs.rmSync('/' + f, { recursive: true, force: true })); return n; };

// start, wait for a line, signal the whole group as a terminal does; back: did it end, what is left
async function stop(sh, args, sig, when, ms = 0) {
  const c = spawn(sh[0], [...sh.slice(1), ...args], { cwd: d + '/cwd', env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let o = '', end = null; c.stdout.on('data', (x) => { o += x; }); c.stderr.on('data', (x) => { o += x; });
  c.on('exit', (rc, s) => { end = { rc, s }; });
  const t0 = Date.now(); while (!when.test(o) && !end && Date.now() - t0 < 60000) await sleep(10);
  await sleep(ms); const early = !!end, at = o.length;
  try { process.kill(-c.pid, sig); } catch (e) {}
  const t1 = Date.now(); while (!end && Date.now() - t1 < 4000) await sleep(20);
  const r = { early, stopped: !!end, rc: end && end.rc, after: o.slice(at).slice(0, 200) };
  try { process.kill(-c.pid, 'SIGKILL'); } catch (e) {}
  await sleep(100);
  r.left = [...fs.readdirSync(d + '/tmp'), ...fs.readdirSync(d + '/cwd'), ...litter()];
  for (const x of ['tmp', 'cwd']) { fs.rmSync(`${d}/${x}`, { recursive: true, force: true }); fs.mkdirSync(`${d}/${x}`); }
  return r;
}
const good = (r) => !r.early && r.stopped && r.rc === 130 && !r.left.length;
// FRESH-CUT: bench and realbench say why they stop, with the usual code of the signal
const CODE = { SIGINT: 130, SIGHUP: 129, SIGTERM: 143 }, WHY = { SIGINT: /Ctrl-C/, SIGHUP: /hung up \(HUP\)/, SIGTERM: /TERM signal/ };
const told = (sig) => (r) => !r.early && r.stopped && r.rc === CODE[sig] && WHY[sig].test(r.after) && !r.left.length;

for (const sh of [['busybox', 'sh'], ['dash']]) {
  const S = sh.join(' ');
  for (const sig of ['SIGINT', 'SIGHUP', 'SIGTERM']) {
    let r = await stop(sh, [bin + 'bench'], sig, /awk loop/); check(told(sig)(r), `${S}: bench stops on ${sig}, says why (exit ${CODE[sig]}), nothing left`, r);
    r = await stop(sh, [bin + 'xbench'], sig, /sort-300k/); check(good(r), `${S}: xbench stops on ${sig}, nothing left`, r);
    r = await stop(sh, [bin + 'realbench'], sig, /extract .*\n/);
    check(told(sig)(r), `${S}: realbench stops on ${sig}, says why (exit ${CODE[sig]}), nothing left here or in /`, r);
  }
}

// a program that ends with an error at once
fs.writeFileSync(d + '/fake/sort', '#!/bin/sh\nexit 3\n', { mode: 0o755 });
let o = spawnSync('dash', [bin + 'xbench'], { cwd: d + '/cwd', env: { ...env, PATH: d + '/fake:' + env.PATH }, encoding: 'utf8', timeout: 180000 }).stdout;
check(/^sort-300k .*FAIL \(exit 3\)/m.test(o) && / sort-300k=\d+F /.test(o), 'xbench: a failing sort says FAIL', o.split('\n').filter((l) => /sort|XBENCH/.test(l)));
const sum = [...(/^XBENCH.*/m.exec(o) || [''])[0].matchAll(/ [\w-]+=(\d+)(?= )/g)].reduce((a, m) => a + +m[1], 0), tot = +(/ total=(\d+)/.exec(o) || [0, -1])[1];
check(sum === tot, 'xbench: the failed row is not in the total', { sum, tot });
// bench: the "faster" programs are fixed paths, so a copy of the script points to the fake one
fs.writeFileSync(d + '/bench', fs.readFileSync(bin + 'bench', 'utf8').replaceAll('/usr/local/bin/sort', d + '/fake/sort'));
o = spawnSync('dash', [d + '/bench'], { cwd: d + '/cwd', env, encoding: 'utf8', timeout: 180000 }).stdout;
check(/Sort: 300,000 lines[^\n]*(\n[^\n]*)?FAIL/.test(o) && /^FAIL: .*sort/m.test(o), 'bench: a failing "faster" sort says FAIL, not a speedup', o.split('\n').filter((l) => /[Ss]ort|FAIL/.test(l)));

// memtest
const mt = (...a) => spawnSync('busybox', ['sh', bin + 'memtest', ...a], { env, encoding: 'utf8', timeout: 120000 });
const mem = process.getuid() === 0 && !fs.readFileSync('/proc/mounts', 'utf8').includes(' /run/memtest ') && (() => { fs.mkdirSync('/run/memtest', { recursive: true }); return spawnSync('mount', ['-t', 'tmpfs', '-o', 'size=300m', 'memtest', '/run/memtest']).status === 0; })();
if (mem) {
  try {
    let m = mt('0.05G'); check(m.status === 0 && /memtest: 51 MB;/.test(m.stdout) && /memtest OK: 51 MB/.test(m.stdout), 'memtest 0.05G: a size with a decimal point', m.stdout + m.stderr);
    m = mt('1x5G'); check(m.status === 1 && /bad size/.test(m.stdout) && !m.stderr, 'memtest 1x5G: bad size, no shell error', m.stdout + m.stderr);
    for (const sig of ['SIGINT', 'SIGHUP']) {
      const r = await stop(['busybox', 'sh'], [bin + 'memtest', '250M'], sig, /MB written/);
      const left = fs.readdirSync('/run/memtest'); left.forEach((f) => fs.rmSync('/run/memtest/' + f, { recursive: true, force: true }));
      check(good(r) && !left.length, `memtest stops on ${sig}, the memory is free again`, { ...r, left });
    }
    spawnSync('dd', ['if=/dev/zero', 'of=/run/memtest/full', 'bs=1M', 'count=400']);
    m = mt('32'); check(m.status === 1 && /memtest FAIL/.test(m.stdout), 'memtest with no room at all: FAIL, not "OK" on empty files', m.stdout + m.stderr);
  } finally { spawnSync('umount', ['/run/memtest']); }
} else { skip += 5; console.log('SKIP memtest (needs root and a mount)'); }

fs.rmSync(d, { recursive: true, force: true });
console.log(['=== SUMMARY ===', ...lines.filter((l) => l.startsWith('FAIL')), `OK ${ok} FAIL ${fail} SKIP ${skip}`].join('\n'));
process.exit(fail ? 1 : 0);
