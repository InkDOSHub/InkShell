// HANG-CHECK driver: runs tests/hang-check.mjs as a child process (one VM, the cases of one group in a row). A WebAssembly program stuck in the host blocks the whole Node event loop, so
// the child's own timers stop; the driver (a separate process) sees that the heartbeat (hc-alive.json), the step mark (hc-cur.json) and the guest trace (OUT/case-N.log) all stopped for 60 s,
// kills the child, records the case as HANG with the last trace lines, and restarts the child at the next case. Then it writes the SUMMARY (hc-summary.txt) and details (hc-details.txt).
// node tests/hang-check-run.mjs DIR OUT GROUP [PKGS...]   (cwd = a scratch folder, OUT = an empty folder the guest can write to)
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, rmSync, statSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [DIR, OUT, GROUP, ...PKGS] = process.argv.slice(2);
const child = fileURLToPath(new URL('./hang-check.mjs', import.meta.url));
for (const f of ['hc-rows.jsonl', 'hc-cur.json', 'hc-alive.json', 'hc-done', 'hc-info.json']) rmSync(f, { force: true });
mkdirSync(OUT, { recursive: true });
const T0 = Date.now(), BUDGET = 1080000, SILENCE = 60000, SETUP_SILENCE = 120000;
const rj = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return {}; } };
const num = (f) => { try { return +readFileSync(f, 'utf8') || 0; } catch { return 0; } };
const mt = (f) => { try { return statSync(f).mtimeMs; } catch { return 0; } };
const tail = (f, n = 2) => { try { return readFileSync(f, 'utf8').trim().split('\n').slice(-n).join(' / ').replace(/\s+/g, ' ').slice(0, 200); } catch { return '(no trace)'; } };
const rows = () => (existsSync('hc-rows.jsonl') ? readFileSync('hc-rows.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
let start = 0, starts = 0, note = '';
const hangs = [];
while (!existsSync('hc-done') && Date.now() - T0 < BUDGET && starts < 12) {
  starts++; rmSync('hc-cur.json', { force: true });
  console.log(`--- child ${starts}, start at case ${start}`);
  const p = spawn(process.execPath, [...process.execArgv, child, DIR, OUT, GROUP, ...PKGS], { env: { ...process.env, HC_START: String(start) }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => process.stdout.write(String(d).split('\n').filter((l) => !l.startsWith('[inkwasi]')).join('\n')));
  p.stderr.on('data', (d) => process.stderr.write(d));
  const exited = new Promise((ok) => p.on('exit', (c) => ok(c)));
  let killed = '';
  const iv = setInterval(() => {
    const c = rj('hc-cur.json'), trace = c.idx === undefined ? 0 : mt(`${OUT}/case-${c.idx}.log`);
    const last = Math.max(c.t || Date.now(), num('hc-alive.json'), trace), age = Date.now() - last;
    if (age > (c.idx === undefined ? SETUP_SILENCE : SILENCE)) { killed = `no progress for ${(age / 1000).toFixed(0)} s (event loop, step mark and guest trace all stopped)`; p.kill('SIGKILL'); }
    else if (Date.now() - T0 > BUDGET + 60000) { killed = 'time budget'; p.kill('SIGKILL'); }
  }, 3000);
  const code = await exited; clearInterval(iv);
  if (existsSync('hc-done')) break;
  const c = rj('hc-cur.json');
  console.log(`--- child ended: code ${code}${killed ? ', killed: ' + killed : ''}, where: ${JSON.stringify(c)}`);
  if (c.idx === undefined) { note = `child died in setup (${c.stage || '?'}): ${killed || 'code ' + code}`; hangs.push({ idx: -1, setup: c.stage || '?', why: killed || 'code ' + code }); break; }
  if (!rows().some((r) => r.idx === c.idx)) hangs.push({ idx: c.idx, name: c.name, label: c.label, why: killed || 'child exited code ' + code, last: tail(`${OUT}/case-${c.idx}.log`) });
  start = c.idx + 1;
}
const all = rows();
for (const h of hangs) if (h.idx >= 0) all.push({ idx: h.idx, name: h.name, label: h.label, status: 'HANG', ms: SILENCE, last: h.last, why: h.why });
all.sort((a, b) => a.idx - b.idx);
const info = rj('hc-info.json'), done = existsSync('hc-done');
const f0 = (v) => v.toFixed(0);
const out = ['=== SUMMARY ==='];
const bad = all.filter((r) => r.status !== 'OK'), ok = all.filter((r) => r.status === 'OK');
out.push(`${bad.length ? 'FAIL' : 'OK  '} ${GROUP}: ${ok.length} OK, ${all.filter((r) => r.status === 'HANG').length} HANG, ${all.filter((r) => r.status === 'STUCK').length} STUCK, ${all.filter((r) => r.status === 'FAIL').length} FAIL of ${info.n ?? '?'} cases, ${starts} child run(s)${done ? '' : ' (NOT finished: ' + (note || 'time budget') + ')'} [CI-Node]`);
out.push(`/bin/sh: ${info.sh || '?'}; guest trace mount: ${info.trace ? 'yes' : 'NO'}`);
out.push(`OK: ${ok.map((r) => `${r.name} ${f0(r.ms)} ms`).join(', ') || '-'}`);
for (const r of bad) out.push(`${r.status} ${r.label} (${f0(r.ms)} ms${r.why ? ', ' + r.why : ', rc ' + r.rc}): last output: ${r.last || '-'}`.slice(0, 400));
for (const h of hangs) if (h.idx < 0) out.push(`HANG in setup, stage "${h.setup}": ${h.why}`);
const text = out.slice(0, 15).join('\n');
console.log(text);
writeFileSync('hc-summary.txt', text + '\n');
writeFileSync('hc-details.txt', all.map((r) => `${r.status} ${r.label} ${f0(r.ms)} ms rc ${r.rc ?? '-'} | ${r.last || ''}${r.why ? ' | ' + r.why : ''}`).join('\n') + '\n');
process.exit(bad.length || !done ? 1 : 0);
