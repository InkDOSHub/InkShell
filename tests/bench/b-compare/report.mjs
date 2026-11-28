// Merges the outputs of b.py (tests/bench/b-compare/b.py) from several engines into one markdown table.
// usage: node tests/bench/b-compare/report.mjs "label=file" "label=file" ...   (first label = the reference for the ratios)
// A file is the raw output of b.py, or tests/bench-engine.mjs output (MS<TAB>line<TAB>...), both are accepted.
import fs from 'node:fs';
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const parse = (label, file) => {
  const o = { label, ok: false, rc: null, levels: {}, steps: {}, order: [], hashes: {}, v: {}, stopped: '', err: '' };
  if (!fs.existsSync(file)) { o.err = 'no log'; return o; }
  let labels = null, inTable = false;
  for (let raw of strip(fs.readFileSync(file, 'utf8')).split('\n')) {
    const m0 = /^\d+(?:\.\d+)?\t(.*?)(?:\t[\d.]+\t[\d.]+)?$/.exec(raw); // bench-engine stamp
    const l = (m0 ? m0[1] : raw).trimEnd();
    let m;
    if ((m = /^@@V (\S+) ?(.*)$/.exec(l))) { o.v[m[1] + (m[1] === 'which' ? ' ' + m[2].split('=')[0] : '')] = m[1] === 'which' ? m[2].split('=')[1] : m[2]; continue; }
    if ((m = /^@@RC b (\d+)/.exec(l))) { o.rc = +m[1]; continue; }
    if (l === '@@T done') { o.ok = true; continue; }
    if ((m = /^(L\d) => shell ([\d.]+)s \| python ([\d.]+)s \| total ([\d.]+)s/.exec(l))) { o.levels[m[1]] = { sh: +m[2], py: +m[3], total: +m[4] }; continue; }
    if (/^parei antes de (L\d)/.test(l)) { o.stopped = l; continue; }
    if (/^etapa \(segundos\)/.test(l)) { labels = l.split(/\s+/).slice(2, -1); inTable = true; continue; }
    if (inTable && labels) {
      const t = l.split(/\s+/);
      if (t.length < labels.length + 2) { if (!l.trim()) continue; inTable = false; continue; }
      const hash = t[t.length - 1], cells = t.slice(t.length - 1 - labels.length, t.length - 1), name = t.slice(0, t.length - 1 - labels.length).join(' ');
      if (!name) { inTable = false; continue; }
      o.order.push(name); o.steps[name] = {};
      labels.forEach((L, i) => { if (cells[i] !== '-') o.steps[name][L] = +cells[i]; });
      o.hashes[name] = hash;
    }
  }
  return o;
};
const runs = process.argv.slice(2).map((a) => { const i = a.indexOf('='); return parse(a.slice(0, i), a.slice(i + 1)); });
const f = (v) => (v == null ? 'n/a' : v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
const L = [];
L.push('## b.py on each engine (seconds, lower is better)', '');
L.push('| engine | finished | rc | arch | python3 | shell tools (sort, grep, awk) |', '|---|---|---|---|---|---|');
for (const r of runs) L.push(`| ${r.label} | ${r.ok ? 'yes' : '**no**' + (r.err ? ' (' + r.err + ')' : '')} | ${r.rc ?? '?'} | ${r.v.arch || '?'} | ${r.v.python || '?'} | ${['sort', 'grep', 'awk'].map((p) => (r.v['which ' + p] || '?').replace('/usr/local/bin/', 'WASM:')).join(', ')} |`);
const levels = [...new Set(runs.flatMap((r) => Object.keys(r.levels)))].sort();
L.push('', '### Totals per level (shell / python / total)', '', '| level | ' + runs.map((r) => r.label).join(' | ') + ' |', '|---|' + runs.map(() => '---|').join(''));
for (const lv of levels) L.push(`| ${lv} | ` + runs.map((r) => r.levels[lv] ? `${f(r.levels[lv].sh)} / ${f(r.levels[lv].py)} / **${f(r.levels[lv].total)}**` : 'n/a').join(' | ') + ' |');
for (const r of runs) if (r.stopped) L.push('', `- ${r.label}: ${r.stopped}`);
// steps at the highest level every engine reached
const common = levels.filter((lv) => runs.every((r) => r.levels[lv])).pop();
if (common) {
  L.push('', `### Steps at ${common} (highest level all engines finished), seconds`, '', '| step | ' + runs.map((r) => r.label).join(' | ') + ' | same output? |', '|---|' + runs.map(() => '---:|').join('') + '---|');
  const names = runs[0].order.filter((n) => !n.startsWith('base:'));
  for (const n of names) {
    const hs = runs.map((r) => r.hashes[n]).filter(Boolean);
    const lastOf = (r) => Object.keys(r.steps[n] || {}).sort().pop();
    const sameLevel = runs.every((r) => lastOf(r) === lastOf(runs[0]));
    const same = !sameLevel ? 'level differs' : hs.length < runs.length || hs.includes('FALHOU') || hs.includes('TIMEOUT') ? '**FAILED**' : new Set(hs).size === 1 ? 'yes' : '**no**';
    L.push(`| ${n.replace(/\|/g, '/')} | ` + runs.map((r, i) => { const v = r.steps[n]?.[common]; const ratio = i && v != null && runs[0].steps[n]?.[common] ? ` (${(v / runs[0].steps[n][common]).toFixed(1)}x)` : ''; return f(v) + ratio; }).join(' | ') + ` | ${same} |`);
  }
  L.push('', `Ratios in parentheses are against **${runs[0].label}**. "same output?" compares the sha256 of each step's output: yes = identical, so the engines did the same work.`);
}
const base = runs.find((r) => r.steps['base: 100x /bin/true']);
if (base) { L.push('', '### Process start (100 x /bin/true, L0)', '', runs.map((r) => `${r.label}: ${f(r.steps['base: 100x /bin/true']?.L0)}s`).join(' · ')); }
const md = L.join('\n');
console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
