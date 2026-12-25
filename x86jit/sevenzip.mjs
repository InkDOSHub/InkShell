// 7-Zip test suite for the x86-64 front end: runs the official static `7zzs` (x86-64 Linux) on an in-memory
// file system and checks it against stored native results. Used by 7zip.html (in a worker) and tests/7zip-node.mjs.
import { makeMachine, loadElf, run, resetCaches, exportFiles } from './core.mjs?v=4'; // bump ?v= when core.mjs or x86.mjs changes

// Native numbers, measured on the x86 work machine (7-Zip 25.01 7zzs, same generated input and mtime).
export const NATIVE = {
  machine: 'x86 work machine (native 7zzs)',
  rating: { cRating: 6474, dRating: 5823, tot: 6148 },
  archiveSha256: '4bb94e1afc849a9e792493c55897972628891aeda06dcf90a153bfd661dd1743',
  aMs: 602, xMs: 17, // native 7zzs a -mmt1 and x of the 1 MB input, ms
};
export const MTIME_S = 1767225600n; // fixed mtime of the input file, so the archive bytes are reproducible
export const INPUT_SIZE = 1 << 20;

// Deterministic ~1 MB text-like input (compresses about like prose).
export function genInput(n = INPUT_SIZE) {
  const words = ('the of and to in is was for on that with as by at from his her it an be this which or are had not but were they all one have been ' +
    'their has more also when who will no if out so said what up its about into than them can only other new some could time these two may then do first').split(' ');
  const out = new Uint8Array(n), enc = new TextEncoder();
  let x = 12345, i = 0, col = 0;
  while (i < n) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    let w = words[(x >>> 16) % words.length];
    if ((x & 0x1f) === 0) w = String((x >>> 8) % 100000);
    const b = enc.encode(w + ((col += w.length + 1) > 72 ? (col = 0, '\n') : ' '));
    for (let k = 0; k < b.length && i < n; k++) out[i++] = b[k];
  }
  return out;
}

// Read-only host: a few files under /w (cwd) plus /tmp and the CPU count; anything else is missing.
function makeHost(files) {
  const ns = MTIME_S * 1000000000n;
  const dirs = new Set(['/', '/w', '/tmp', '/sys', '/sys/devices', '/sys/devices/system', '/sys/devices/system/cpu']);
  const st = (mode, size, ino) => ({ mode, size, ino, uid: 0, gid: 0, mtimeNs: ns, atimeNs: ns, ctimeNs: ns });
  const open = (p) => {
    if (dirs.has(p)) {
      const pre = p === '/' ? '/' : p + '/', names = new Map([['.', 4], ['..', 4]]);
      for (const k of [...dirs, ...files.keys()]) if (k.startsWith(pre) && k.length > pre.length && !k.slice(pre.length).includes('/')) names.set(k.slice(pre.length), dirs.has(k) ? 4 : 8);
      return { dir: true, entries: [...names], stat: st(0o40755, 4096, 2) };
    }
    const d = files.get(p); if (!d) return null;
    return { data: d, stat: st(p.endsWith('7zzs') ? 0o100755 : 0o100644, d.length, 1000 + [...files.keys()].indexOf(p)) };
  };
  return { open, stat: (p) => { const h = open(p); return h && h.stat; } };
}

function exec(bin, files, args, { tlb, count }) {
  resetCaches();
  const all = new Map(files); all.set('/w/7zzs', bin); all.set('/sys/devices/system/cpu/online', new TextEncoder().encode('0-3\n'));
  const m = makeMachine(makeHost(all)); m.cwd = '/w'; m.exe = '/w/7zzs';
  loadElf(m, bin, ['7zzs', ...args], []);
  const t0 = performance.now();
  let st = {}, error = null;
  try { st = run(m, { mode: 'jit', tlb, count }); } catch (e) { error = String(e.message || e); }
  const ms = performance.now() - t0;
  const r = { ms, out: m.out.join(''), exit: m.exited, error, files: exportFiles(m), interp: m.icount, compiles: st.compiles, jitMs: st.jitMs };
  if (count) r.pctInterp = typeof st.jitInsns === 'number' ? (100 * m.icount) / (m.icount + st.jitInsns) : NaN;
  return r;
}

const pct = (p) => (Number.isFinite(p) ? p.toFixed(2) : 'n/a');
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
export const sha256 = async (d) => hex(await crypto.subtle.digest('SHA-256', d));
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
// line 2 of the banner describes the host (locale, threads); it is shown, not compared
const body = (t) => t.split('\n').filter((_, i) => i !== 2).join('\n');

export function parseBench(text) {
  const row = text.split('\n').find((l) => /^18:/.test(l)), tot = text.split('\n').find((l) => /^Tot:/.test(l));
  if (!row || !tot) return null;
  const n = row.replace('|', ' ').trim().split(/\s+/).slice(1).map(Number), t = tot.trim().split(/\s+/).map(Number);
  return { cSpeed: n[0], cRating: n[3], dSpeed: n[4], dRating: n[7], tot: t[t.length - 1] };
}

// modes: list of 'tlb' | 'flat'. Returns { ok, rows } and logs progress lines through log().
export async function suite({ bin, nativeI, nativeA, log, modes = ['tlb', 'flat'], bench = true }) {
  const input = genInput(), rows = [];
  let ok = true;
  const check = (row, name, pass, detail = '') => { row.checks.push({ name, pass }); ok &&= pass; log(`  ${pass ? 'OK  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };
  for (const mode of modes) {
    const tlb = mode === 'tlb', row = { mode, checks: [] }; rows.push(row);
    log(`--- JIT ${mode} ---`);
    log('7zzs i ...');
    const i = exec(bin, new Map(), ['i'], { tlb, count: true });
    row.i = { ms: i.ms, pctInterp: i.pctInterp };
    log(`  ${i.ms.toFixed(0)} ms, ${pct(i.pctInterp)}% of instructions interpreted; host line: ${i.out.split('\n')[2]}`);
    check(row, 'i text = native', i.exit === 0 && body(i.out) === body(nativeI), i.error || '');

    log(`7zzs a -mmt1 t.7z in.txt (${input.length} bytes) ...`);
    const a = exec(bin, new Map([['/w/in.txt', input]]), ['a', '-mmt1', 't.7z', 'in.txt'], { tlb, count: true });
    const arc = a.files['/w/t.7z'];
    row.a = { ms: a.ms, pctInterp: a.pctInterp, size: arc ? arc.length : 0 };
    log(`  ${a.ms.toFixed(0)} ms, ${pct(a.pctInterp)}% interpreted, archive ${arc ? arc.length : 0} bytes`);
    check(row, 'a text = native', a.exit === 0 && body(a.out) === body(nativeA), a.error || '');
    const sha = arc ? await sha256(arc) : '';
    check(row, 'archive bytes = native (SHA-256)', sha === NATIVE.archiveSha256, sha.slice(0, 16));

    log('7zzs x t.7z ...');
    const x = exec(bin, new Map([['/w/t.7z', arc || new Uint8Array()]]), ['x', '-y', '-oout', 't.7z'], { tlb, count: true });
    const got = x.files['/w/out/in.txt'];
    row.x = { ms: x.ms, pctInterp: x.pctInterp };
    log(`  ${x.ms.toFixed(0)} ms, ${pct(x.pctInterp)}% interpreted`);
    check(row, 'x: CRC OK and bytes = input', x.exit === 0 && /Everything is Ok/.test(x.out) && !!got && same(got, input), x.error || '');

    if (bench) {
      log('7zzs b 1 -mmt1 -md18 ... (about a minute; keep this tab in front)');
      const b = exec(bin, new Map(), ['b', '1', '-mmt1', '-md18'], { tlb, count: false });
      row.b = { ms: b.ms, ...parseBench(b.out) };
      log(b.out.split('\n').filter((l) => /^(Dict|  |18:|Tot:)/.test(l) || /KiB\/s/.test(l)).join('\n'));
      check(row, 'b ran with no errors', b.exit === 0 && !!row.b.tot && !/error/i.test(b.out), b.error || '');
    }
  }
  return { ok, rows };
}

export function table(rows) {
  const N = NATIVE.rating, L = ['| run | compress rating | decompress rating | total rating | % of native total |', '|---|---|---|---|---|',
    `| ${NATIVE.machine} | ${N.cRating} | ${N.dRating} | ${N.tot} | 100 |`];
  for (const r of rows) if (r.b && r.b.tot) L.push(`| this browser, JIT ${r.mode} | ${r.b.cRating} | ${r.b.dRating} | ${r.b.tot} | ${((100 * r.b.tot) / N.tot).toFixed(1)} |`);
  return L.join('\n');
}
