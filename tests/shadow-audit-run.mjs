// SHADOW-AUDIT driver: runs tests/shadow-audit.mjs as a child process, restarts it after the case that hung the whole VM (a hung WebAssembly program blocks the Node event loop,
// so no timer inside the child can fire), then builds the SUMMARY from the rows the child appended (sa-rows.jsonl).
// node tests/shadow-audit-run.mjs DIR PKGS...   (cwd = a scratch folder; writes shadow-audit-summary.txt and shadow-audit-details.txt there)
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const child = fileURLToPath(new URL('./shadow-audit.mjs', import.meta.url));
for (const f of ['sa-rows.jsonl', 'sa-cur.json', 'sa-done', 'sa-shadow.json']) rmSync(f, { force: true });
const T0 = Date.now(), BUDGET = 780000, SETUP_SILENCE = 300000, CASE_SILENCE = 50000;
const cur = () => { try { return JSON.parse(readFileSync('sa-cur.json', 'utf8')); } catch { return {}; } };
let start = 0, starts = 0, hangs = [], note = '';
while (!existsSync('sa-done') && Date.now() - T0 < BUDGET && starts < 9) {
  starts++; rmSync('sa-cur.json', { force: true });
  console.log(`--- child ${starts}, start at case ${start}`);
  const p = spawn(process.execPath, [...process.execArgv, child, ...process.argv.slice(2)], { env: { ...process.env, SA_START: String(start) }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => process.stdout.write(String(d).split('\n').filter((l) => !l.startsWith('[inkwasi]')).join('\n')));
  p.stderr.on('data', (d) => process.stderr.write(d));
  const exited = new Promise((ok) => p.on('exit', (c) => ok(c)));
  let killed = '';
  const iv = setInterval(() => {
    const c = cur(), age = Date.now() - (c.t || Date.now());
    if (age > (c.idx === undefined ? SETUP_SILENCE : CASE_SILENCE)) { killed = `no progress for ${(age / 1000).toFixed(0)} s`; p.kill('SIGKILL'); }
    else if (Date.now() - T0 > BUDGET + 60000) { killed = 'time budget'; p.kill('SIGKILL'); }
  }, 3000);
  const code = await exited; clearInterval(iv);
  if (existsSync('sa-done')) break;
  const c = cur();
  console.log(`--- child ended: code ${code}${killed ? ', killed: ' + killed : ''}, where: ${JSON.stringify(c)}`);
  if (c.idx === undefined) { note = `child died in setup (${c.stage || '?'}): ${killed || 'code ' + code}`; break; }
  hangs.push({ idx: c.idx, name: c.name, label: c.label, impl: c.impl, why: killed || 'child exited code ' + code });
  start = c.idx + 1;
}
const rows = existsSync('sa-rows.jsonl') ? readFileSync('sa-rows.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
for (const h of hangs) rows.push({ idx: h.idx, name: h.name, label: h.label, ok: false, why: `${h.impl === 'wasm' ? 'WASM program' : 'BusyBox'} hung the VM (${h.why}), child killed`, wms: h.impl === 'wasm' ? 60000 : 0, bms: 1, hang: h.impl === 'wasm' });
rows.sort((p, q) => p.idx - q.idx);
const sh = existsSync('sa-shadow.json') ? JSON.parse(readFileSync('sa-shadow.json', 'utf8')) : { shadow: [], tested: [], untested: [], apk: false };
const done = existsSync('sa-done');
const ran = sh.tested.filter((n) => rows.some((r) => r.name === n));
const verdict = {};
for (const name of ran) {
  const rs = rows.filter((r) => r.name === name), bad = rs.filter((r) => !r.ok);
  const slow = rs.filter((r) => r.ok && r.wms > 2 * r.bms && r.wms - r.bms > 150).sort((p, q) => (q.wms - q.bms) - (p.wms - p.bms));
  verdict[name] = { v: bad.length ? 'WORSE' : slow.length ? 'SLOWER' : 'OK', bad, slow, n: rs.length };
}
const vs = (k) => ran.filter((n) => verdict[n].v === k);
const f0 = (v) => (v >= 100 ? v.toFixed(0) : v.toFixed(1));
const short = (r) => `${r.label}: ${r.why}`.slice(0, 120);
const out = ['=== SUMMARY ==='];
out.push(`${sh.apk ? 'OK  ' : 'FAIL'} apk add; ${sh.shadow.length} BusyBox applets resolve to a catalog program (${sh.shadow.join(' ')}); ${rows.length} cases on ${ran.length} commands, ${starts} child run(s) ${done ? '' : '(NOT finished: ' + (note || 'time budget') + ')'} [CI-Node]`);
out.push(`OK (${vs('OK').length}): ${vs('OK').join(' ') || '-'}`);
out.push(`SLOWER (${vs('SLOWER').length}; WASM > 2x and > 150 ms more): ${vs('SLOWER').map((n) => { const s = verdict[n].slow[0]; return `${n} (${s.label} ${f0(s.wms / s.bms)}x, ${f0(s.wms)} vs ${f0(s.bms)} ms)`; }).join('; ') || '-'}`);
for (const n of vs('WORSE')) out.push(`WORSE ${n} (${verdict[n].bad.length}/${verdict[n].n}): ${short(verdict[n].bad[0])}${verdict[n].bad.length > 1 ? `; also: ${verdict[n].bad.slice(1, 4).map((r) => r.label).join(', ')}` : ''}`);
if (sh.untested.length) out.push(`UNTESTED (no table): ${sh.untested.join(' ')}`);
const nr = sh.tested.filter((n) => !ran.includes(n));
if (nr.length) out.push(`NOT RUN: ${nr.join(' ')}`);
const fix = [...vs('WORSE'), ...vs('SLOWER')];
out.push(`RECOMMEND: ${fix.length ? `fall back to BusyBox or fix: ${fix.join(', ')}; every case in shadow-audit-details.txt (artifact)` : 'no shadowed applet is worse than BusyBox on this table'}`);
const det = rows.map((r) => `${r.ok ? 'ok   ' : 'WORSE'} ${r.name} [${r.label}] wasm ${f0(r.wms)} ms bb ${f0(r.bms)} ms${r.why ? ' | ' + r.why : ''}`);
const text = out.join('\n');
console.log(text);
writeFileSync('shadow-audit-summary.txt', text + '\n');
writeFileSync('shadow-audit-details.txt', det.join('\n') + '\n');
process.exit(done && sh.apk ? 0 : 1);
