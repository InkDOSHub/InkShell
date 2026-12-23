// Item NIGHTLY (manager 22/12): one trend row per night from the logs of the run's own jobs (compat, realbench, Vulkan CTS, RAW-SET).
// Reads the finished jobs' logs through the API, compares with the last nights (rows kept in this bot's own comments on issue
// #694) and, with POST=1, adds tonight's comment there. Measurement only.
//   GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA: from Actions. LOGS=dir: read *.txt and jobs.json there instead.
//   HISTORY=file.json: previous rows from a file instead of the comments. POST=1: write the comment.
import fs from 'node:fs';
import path from 'node:path';
const E = process.env, REPO = E.GITHUB_REPOSITORY || 'InkDOSHub/InkShell', ISSUE = E.ISSUE || '694';
const api = async (p, o = {}) => {
  for (let i = 1; ; i++) {
    const r = await fetch('https://api.github.com/repos/' + REPO + p, { ...o, headers: { authorization: 'Bearer ' + E.GITHUB_TOKEN, accept: 'application/vnd.github+json' } }).catch((e) => ({ ok: false, status: String(e) }));
    if (r.ok) return r;
    if (i === 4 || o.method === 'POST') throw new Error(`${p.split('?')[0]}: ${r.status}`); // a POST is never repeated: it could post twice
    await new Promise((f) => setTimeout(f, 5000 * i));
  }
};
// the benches serve the real site's isolation headers since this name; the nights before are under 'times native' and never compared
const HEADERS_ON = 'times native, headers on';
const med = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const geo = (a) => a.length ? Math.exp(a.reduce((s, v) => s + Math.log(v), 0) / a.length) : null;

// --- the jobs and their logs ---
let jobs = [];
if (E.LOGS) for (const d of E.LOGS.split(',')) {
  for (const j of JSON.parse(fs.readFileSync(path.join(d, 'jobs.json'), 'utf8')).jobs) jobs.push({ ...j, log: fs.readFileSync(path.join(d, j.id + '.txt'), 'utf8') });
} else {
  for (let p = 1; ; p++) { const j = (await (await api(`/actions/runs/${E.GITHUB_RUN_ID}/jobs?per_page=100&page=${p}`)).json()).jobs; jobs.push(...j); if (j.length < 100) break; }
  jobs = jobs.filter((j) => j.status === 'completed' && j.conclusion !== 'skipped');
  for (const j of jobs) j.log = await (await api(`/actions/jobs/${j.id}/logs`)).text().catch(() => '');
}

// --- numbers: key -> list (one per machine); how a key is judged: its first part ---
const all = {}, put = (k, v) => { if (Number.isFinite(v) && v > 0) (all[k] ||= []).push(v); };
const cts = {}, bad = [];
for (const j of jobs) {
  const t = j.log.replace(/^\d{4}-\S+Z /gm, ''), name = j.name.replace(/^[^/]*\/ /, '');
  if (j.conclusion !== 'success') bad.push(`${name.split(', ^')[0].replace('(', '')} (${j.conclusion})`);
  let m;
  // the runners are not one machine: arm64 is Neoverse-V3 or N2, and the same commit is up to 60% slower against native on N2
  // (runs 50946419708, 50948049847), so every time is kept per CPU and compared only with the same CPU
  const cpu = (/^Model name:\s*(.+)$/m.exec(t)?.[1] || 'cpu ?').replace(/Neoverse-|\((R|TM)\)|CPU|Processor|\d+-Core|@.*/g, '').replace(/\s+/g, ' ').trim();
  const cb = /^\[CI-Chromium\] COMPAT-SCORE/m.test(t) ? 'Chromium ' : ''; // WebKit has no name, as in the rows of earlier nights
  if ((m = /^out of the box: COMPAT .*?total (\d+)\/(\d+)/m.exec(t))) put(`compat|${cb}out of the box|of ${m[2]}`, +m[1]);
  if ((m = /^after apk add: COMPAT .*?total (\d+)\/(\d+)/m.exec(t))) put(`compat|${cb}after apk add|of ${m[2]}`, +m[1]);
  if ((m = /^BENCH-NORM \[CI-(\w+)\].*? total \S+ = ([\d.]+)x/m.exec(t))) put(`realbench|${m[1]}|${HEADERS_ON}|${cpu}`, +m[2]);
  if ((m = /shard \(([\w-]+)/.exec(name))) {
    const c = /^cts: (\d+) cases: (\d+) pass, (\d+) fail, (\d+) crash, (\d+) not supported/m.exec(t);
    cts[m[1]] = c && +c[1] ? { cases: +c[1], pass: +c[2], crash: +c[4], sup: +c[1] - +c[5], part: /^partial: /m.test(t) } : null;
    if (cts[m[1]] && !cts[m[1]].part) put(`cts|${m[1]}|pass`, +c[2]);
  }
  if ((m = /^(cpu|vk) (\w+) \(machine/.exec(name))) {
    const s = t.slice(t.lastIndexOf('=== SUMMARY ===')), head = /^(?:program|scene [^|]*) \| native[^|]*\| (.*)$/m.exec(s);
    const cols = head ? head[1].split(' | ') : [];
    if (head) for (const l of s.slice(head.index + head[0].length).trim().split('\n')) {
      const c = l.split(' | '); if (c.length !== cols.length + 2) break;
      cols.forEach((h, i) => { if (m[1] === 'vk') put(`vkmark|${c[0]}|${h}|${cpu}`, +c[i + 2]); else if (h.endsWith(' / native')) put(`raw ${m[2]}|${c[0]}|${h.replace(' / native', '')}|${cpu}`, parseFloat(c[i + 2])); });
    }
  }
}
const now = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, +med(v).toFixed(2)]));

// --- the row ---
const ks = (re) => Object.entries(now).filter(([k]) => re.test(k));
const cpus = (re) => [...new Set(ks(re).map(([k]) => k.split('|')[3]))].sort();
const num = (v) => v ? v.toFixed(v < 100 ? 1 : 0) : '-';
const g = (kind, v, c) => num(geo(ks(kind).filter(([k]) => k.split('|')[2] === v && k.split('|')[3] === c).map((x) => x[1])));
const per = (re, f) => cpus(re).map((c) => `${c}: ${f(c)}`).join('<br>') || '-';
const cs = Object.values(cts), c1 = cs.filter(Boolean), sum = (f) => c1.reduce((s, c) => s + f(c), 0);
const of = (re) => { const e = ks(re)[0]; return e ? `${e[1]}/${e[0].split('|of ')[1]}` : '-'; };
const compat = (b, k) => `${b} ${of(new RegExp(`^compat\\|${k}out`))}, ${of(new RegExp(`^compat\\|${k}after`))}`;
const raw = (b) => per(new RegExp(`^raw ${b}\\|`), (c) => `${g(new RegExp(`^raw ${b}\\|`), 'default', c)}x → ${g(new RegExp(`^raw ${b}\\|`), 'jit2', c)}x`);
const rb = (b) => ks(new RegExp(`^realbench\\|${b}`)).map(([k, v]) => `${b} ${v}x (${k.split('|')[3]})`)[0] || `${b} -`;
const row = {
  date: (E.NIGHT_DATE || new Date(Date.now() - 3 * 3600e3).toISOString()).slice(0, 10), sha: (E.GITHUB_SHA || '').slice(0, 7), run: E.GITHUB_RUN_ID || '', m: now,
  cells: [`${compat('WebKit', '')}<br>${compat('Chromium', 'Chromium ')}`, `${rb('WebKit')}<br>${rb('Chromium')}`,
    `${sum((c) => c.pass)}/${sum((c) => c.sup)}${sum((c) => c.sup) ? ` (${(100 * sum((c) => c.pass) / sum((c) => c.sup)).toFixed(1)}%)` : ''}, ${c1.length} of ${cs.length} shards`,
    raw('webkit'), raw('chromium'), per(/^vkmark\|/, (c) => g(/^vkmark\|/, 'default', c))],
};

// --- earlier nights: only this bot's own comments count (anyone can write in the issue) ---
let hist = [];
if (E.HISTORY) hist = JSON.parse(fs.readFileSync(E.HISTORY, 'utf8'));
else if (!E.LOGS) for (let p = 1; ; p++) {
  const c = await (await api(`/issues/${ISSUE}/comments?since=${new Date(Date.now() - 21 * 864e5).toISOString()}&per_page=100&page=${p}`)).json();
  for (const x of c) { const m = x.user?.login === 'github-actions[bot]' && /<!-- nightly-row (\{.*\}) -->/.exec(x.body); if (m) try { hist.push(JSON.parse(m[1])); } catch { /* not a row */ } }
  if (c.length < 100) break;
}
hist = hist.filter((h) => h.run !== row.run);
const LIM = 5, NEED = 3, flags = [], gone = [], base = hist.slice(-5);
const noCpu = (k) => k.split('|').slice(0, 3).join('|'), have = new Set(Object.keys(now).map(noCpu));
const before = new Set(base.flatMap((h) => Object.keys(h.m)).map(noCpu));
for (const k of before) {
  if (have.has(k) || /^realbench\|\w+\|times native$/.test(k)) continue; // that name: the nights before the headers
  gone.push(k);
}
for (const [k, v] of Object.entries(now)) { // the last 5 nights that have this number on this CPU
  const old = hist.map((h) => h.m[k]).filter(Number.isFinite).slice(-5), b = med(old); if (b == null) continue;
  const up = /^(compat|cts|vkmark)\|/.test(k), count = /^(compat|cts)\|/.test(k), worse = 100 * (up ? (b - v) / b : (v - b) / b);
  // a count (compat, CTS) repeats exactly, one night is enough; a time needs NEED nights before "new" means anything
  if (count ? v < b : worse >= LIM) flags.push({ k, b, v, n: old.length, worse, out: (count || old.length >= NEED) && (up ? v < Math.min(...old) : v > Math.max(...old)) });
}
const cnt = (f) => /^(compat|cts)\|/.test(f.k); // counts first: they do not vary by themselves
flags.sort((a, b) => b.out - a.out || cnt(b) - cnt(a) || b.worse - a.worse);
const nm = (k) => k.split('|').join(' ');
const real = flags.filter((f) => f.out), HEAD = '| night | main | compat (plain, after apk add) | realbench vs native (WebKit, Chromium) | CTS pass | RAW-SET WebKit, default → jit2 | RAW-SET Chromium, default → jit2 | vkmark f/s | worse |\n|---|---|---|---|---|---|---|---|---|';
row.worse = !base.length ? 'first' : String(real.length);
const line = (r) => `| ${r.date} | ${r.sha} | ${r.cells.join(' | ')} | ${r.worse ?? '-'} |`;
const md = [`[NIGHTLY→M] ${!base.length ? 'first night, nothing to compare yet' : real.length ? `**${real.length} number(s) worse than on every one of the nights compared**` : `nothing worse beyond the range of the earlier nights`}${bad.length ? `; ${bad.length} job(s) not green` : ''}`, '',
  HEAD, ...[...hist.slice(-7), row].map(line), '',
  'Bigger is better: compat, CTS, vkmark. Smaller is better: realbench and RAW-SET (times slower than native on the same runner; geometric mean over the programs). N2, V3 and so on = the CPU of the runner; only the same CPU is comparable. Runners, not a device.'];
md.push('realbench: headers on from 2026-12-24; the rows before measured a slower way to run programs and are not comparable.');
if (flags.length) md.push('', `**Worse than the median of up to 5 earlier nights on the same CPU** (times and frames: ${LIM}% or more; compat and CTS: any loss). "new" = worse than every one of them; a time needs ${NEED} nights for that. The rest is noise or not known yet:`, '', '| number | nights | before | now | worse by | |', '|---|---|---|---|---|---|', ...flags.slice(0, 25).map((f) => `| ${nm(f.k)} | ${f.n} | ${+f.b.toFixed(2)} | ${f.v} | ${f.worse.toFixed(1)}% | ${f.out ? 'new' : ''} |`));
if (flags.length > 25) md.push('', `and ${flags.length - 25} more in the run's artifact.`);
if (gone.length) md.push('', `**No number tonight:** ${gone.slice(0, 25).map(nm).join('; ')}${gone.length > 25 ? ` and ${gone.length - 25} more` : ''}.`);
if (bad.length) md.push('', `**Not green:** ${bad.join('; ')}.`);
const part = Object.entries(cts).filter(([, c]) => !c || c.part).map(([n, c]) => `${n} ${c ? 'cut at its deadline' : 'no result'}`);
if (part.length) md.push('', `**CTS shards not complete:** ${part.join('; ')}.`);
md.push('', `Run: https://github.com/${REPO}/actions/runs/${row.run}`, '', `<!-- nightly-row ${JSON.stringify(row)} -->`, '', '---', '_Generated by [Claude Code](https://claude.ai/code)_');
const body = md.join('\n');
fs.writeFileSync('nightly.json', JSON.stringify({ row, all, cts, flags, gone, bad }, null, 1));
if (E.GITHUB_STEP_SUMMARY) fs.appendFileSync(E.GITHUB_STEP_SUMMARY, body + '\n');
console.log(body);
const n = Object.keys(now).length, okRow = n > 0;
if (okRow && E.POST === '1') console.log('comment', (await (await api(`/issues/${ISSUE}/comments`, { method: 'POST', body: JSON.stringify({ body }) })).json()).html_url);
console.log(`\n=== SUMMARY ===\nNIGHTLY: ${okRow ? 'OK' : 'FAIL (no number in any log)'}; ${jobs.length} jobs read, ${bad.length} not green, ${n} numbers, ${base.length} earlier night(s), ${flags.length} worse (${real.length} new), ${gone.length} missing\nRESULT ${okRow ? 'OK' : 'FAIL'}`);
process.exit(okRow ? 0 : 1);
