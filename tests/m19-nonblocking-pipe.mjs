// M19: pipes between two WebAssembly programs on the unkernel engine must not hang (WebKit hung in M18) and must not be slower than M18.
// The guest stub (tools/inkwasi/inkwasi.c) never blocks a read/write on a pipe: it answers AGAIN and the program's Worker polls and asks again.
// One browser per run (BROWSER=webkit, else Chromium; PW = path of the playwright package to use), unkernel page (?engine=unkernel), in sequence:
//   busybox|busybox and WASM|WASM `cat FILE | wc -c` at 1 MB and 10 MB (MB/s, guest /proc/uptime, 10 ms steps, as M18),
//   `seq 1 300000 | gzip -c | gzip -dc | wc -c` with both gzip (and wc) as WASM, output compared with busybox's.
// A case that does not finish by its cap is HUNG; on a hang the guest process states are printed (63 read / 64 write on aarch64).
// Exit 1 when a case hangs or gives a wrong count. usage: node tests/m19-nonblocking-pipe.mjs (repo root)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const { chromium, webkit } = await import(process.env.PW || 'playwright');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8119);
const BASE = 'http://localhost:8119/index.html';
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const f2 = (v) => (v == null || !Number.isFinite(v) ? 'n/a' : v.toFixed(2));

const browser = await (WK ? webkit : chromium).launch();
const ver = browser.version();
say(TAG + ' ' + ver);
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const p = await ctx.newPage();
p.on('pageerror', (e) => say('[page error] ' + e.message));
p.on('console', (m) => { const t = m.text(); if (/^\[inkwasi\]|error/i.test(t)) say('[console] ' + t.slice(0, 300)); });
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(250); } };
const send = (t) => p.evaluate((t) => send(t), t);
let seq = 0;
async function sh(cmd, cap = 60000) {
  const id = ++seq;
  await p.evaluate(() => term.clear());
  await send(`${cmd}; echo M19E${id}$((1+1))\r`);
  return until(new RegExp(`M19E${id}2\\s*\\n`), cap);
}
const line = (s, label) => { const m = [...(s || '').matchAll(/M19\|([\w-]+)\|(-?\d+)\|(.*?)\s*$/gm)].find((x) => x[1] === label); return m ? { ms: +m[2], extra: m[3] } : null; };
async function bg(label, script, cap) { // in the background: a hang cannot stop the test
  const id = ++seq;
  await p.evaluate(() => term.clear());
  await send(`( ${script} ) & echo; echo M19B${id}$((1+1))\r`);
  const t0 = Date.now();
  for (;;) {
    const r = line(await text(), label);
    if (r) return { ...r, hung: false };
    if (Date.now() - t0 > cap) break;
    await p.waitForTimeout(500);
  }
  const d = await sh('for p in /proc/[0-9]*; do n=$(cat $p/comm 2>/dev/null); case "$n" in gzip*|cat|wc|coreutils|seq|busybox|inkwasi*) echo "M19P ${p#/proc/} $n $(cut -d" " -f3 $p/stat 2>/dev/null) syscall $(cut -d" " -f1 $p/syscall 2>/dev/null)";; esac; done', 30000);
  const ik = await p.evaluate(() => (window.__uk && window.__uk.inkwasi ? JSON.stringify(window.__uk.inkwasi) : 'none')).catch(() => 'err');
  return { hung: true, ms: -1, extra: '', diag: [...(d || '').matchAll(/^M19P (.*?)\s*$/gm)].map((m) => m[1]).join('; ') + ' inkwasi ' + ik };
}

const rows = []; let bad = 0, err = '';
try {
  const t0 = Date.now();
  await p.goto(BASE + '?engine=unkernel');
  await p.evaluate(() => { if (!w) $('start').click(); });
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
  const ready = await p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
  if (!ready || (await p.evaluate(() => window.__uk.wasi)) !== 'ready') throw new Error('WebAssembly catalog not ready');
  say(`[${TAG}] boot ${Date.now() - t0} ms, crossOriginIsolated ${await p.evaluate(() => !!self.crossOriginIsolated)}`);
  await send('apk add gzip coreutils 2>&1 | tail -n 3; echo apk-$((1+1))\r');
  if (!(await until(/^apk-2\s*$/m, 300000))) throw new Error('apk add gzip coreutils');
  const mg = await sh('echo "M19|magic|$((0))|$(head -c 4 /usr/local/bin/gzip | /bin/busybox od -An -tx1) / $(head -c 4 /usr/local/bin/wc | /bin/busybox od -An -tx1)"', 30000);
  say(`[${TAG}] gzip / wc start with: ${(line(mg, 'magic') || {}).extra} (00 61 73 6d = WebAssembly)`);
  await sh('ms(){ read u _ </proc/uptime; echo ${u%.*}${u#*.}0; }; head -c 10485760 /dev/zero > /tmp/10m; head -c 1048576 /dev/zero > /tmp/1mz; echo', 120000);
  const ref = line(await sh('echo "M19|ref|$((0))|$(/bin/busybox seq 1 300000 | /bin/busybox wc -c)"', 60000), 'ref')?.extra?.trim() || '?';
  const CASES = [
    ['bb|bb', '/bin/busybox cat', '/bin/busybox wc', 1, '/tmp/1mz', 120000], ['bb|bb', '/bin/busybox cat', '/bin/busybox wc', 10, '/tmp/10m', 240000],
    ['wasm|wasm', 'coreutils cat', '/usr/local/bin/wc', 1, '/tmp/1mz', 90000], ['wasm|wasm', 'coreutils cat', '/usr/local/bin/wc', 10, '/tmp/10m', 180000],
  ];
  for (const [name, A, B, mb, file, cap] of CASES) {
    const label = 'p' + rows.length;
    const r = await bg(label, `s=$(ms); ${A} ${file} | ${B} -c > /tmp/o.txt; e=$(ms); echo "M19|${label}|$((e-s))|$(cat /tmp/o.txt)"`, cap);
    const ok = !r.hung && r.extra.trim() === String(mb * 1048576);
    const row = { what: `cat | wc -c ${name} ${mb} MB`, ms: r.ms, hung: r.hung, ok, out: r.extra.trim(), want: String(mb * 1048576), mbs: r.hung ? NaN : mb / (r.ms / 1000), diag: r.diag };
    rows.push(row); if (!ok) bad++;
    say(`[${TAG}] ${row.what}: ` + (r.hung ? `HUNG (cap ${cap} ms) ${r.diag}` : `${r.ms} ms, ${f2(row.mbs)} MB/s, wc ${row.out} ${ok ? 'ok' : 'WRONG'}`));
    say(`[${TAG}] inkwasi stats: ` + await p.evaluate(() => JSON.stringify(window.__uk && window.__uk.inkwasi)).catch(() => 'err'));
    if (r.hung) await sh('killall cat wc coreutils 2>/dev/null; sleep 1; echo', 30000);
  }
  {
    const label = 'gz';
    const r = await bg(label, `s=$(ms); /bin/busybox seq 1 300000 | /usr/local/bin/gzip -c | /usr/local/bin/gzip -dc | /usr/local/bin/wc -c > /tmp/g.txt 2>&1; e=$(ms); echo "M19|${label}|$((e-s))|$(cat /tmp/g.txt)"`, 180000);
    const ok = !r.hung && r.extra.trim() === ref;
    rows.push({ what: 'seq 1 300000 | gzip -c | gzip -dc | wc -c (WASM gzip, gzip, wc)', ms: r.ms, hung: r.hung, ok, out: r.extra.trim(), want: ref, mbs: NaN, diag: r.diag });
    if (!ok) bad++;
    say(`[${TAG}] gzip pipe: ` + (r.hung ? `HUNG (cap 180000 ms) ${r.diag}` : `${r.ms} ms, wc ${r.extra.trim()} vs ${ref} ${ok ? 'ok' : 'WRONG'}`));
  }
} catch (e) { err = String(e && e.stack || e); say('ERROR ' + err); bad++; }
await browser.close().catch(() => {});

const out = [`### M19 non-blocking pipes, unkernel page [${TAG} ${ver}]`, '', '| case | ms | MB/s | output (want) | result |', '|---|---|---|---|---|',
  ...rows.map((x) => `| ${x.what} | ${x.hung ? 'cap' : x.ms} | ${f2(x.mbs)} | ${x.out || '-'} (${x.want}) | ${x.hung ? 'HUNG: ' + x.diag : x.ok ? 'ok' : 'WRONG'} |`),
  '', err ? 'ERROR: ' + err.split('\n')[0] : '', `M18 reference: WASM|WASM 10 MB 5.5 MB/s [CI-Chromium], hung on [CI-WebKit]. Times: guest /proc/uptime (10 ms steps).`].join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
say('RESULT_JSON ' + JSON.stringify(rows));
srv.close();
process.exit(bad ? 1 : 0);
