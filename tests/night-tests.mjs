// Item NIGHT-TESTS: starts the workflows below on main, MAX at a time, waits for them and writes one summary, reds first.
// They are the ones #886 took off main (not graph: it commits its result; not realbench-ci: nightly.yml runs it) and the ones
// docs/CI-TESTS.md gives to the night. A red run is not repeated here: the row says which step failed and somebody reads it.
//   GITHUB_TOKEN (actions: write; issues: write to comment), GITHUB_REPOSITORY: from Actions. ONLY='a b': just these.
//   POST=1: write the result on #694, on top of the comment of the NIGHTLY run NIGHTLY_RUN, or as a new one without it.
//   SKIP_SAME=1: stop when main is still the commit of the last round. MAX, LIMIT_MIN: see below.
import fs from 'node:fs';

const LIST = `
  as1-ashell as2-gawk as3a-tools as3b-yq as3c-fq as3d-sg as4-xml as6b-graphviz bash-wasm browser-gap call-cost
  call-less call-trim close-lazy d2-dl dup-here find-root js-jit ls-lr m14-files m19-nonblocking-pipe m3-catalog m4-fs
  m7-hub open-read py-edit py-numpy r1-relay read-fast sh-wasm stale-refresh start-parts sub-self wake-message
  jit-fuzz net2 s1-swap soak st1
`
  .trim()
  .split(/\s+/);
// soak: started by hand it is 4 jobs of 40 min; here the short run that a push starts
const INPUTS = { soak: { minutes: '6', engines: '[""]', browsers: '["chromium"]' } };

const E = process.env,
  REPO = E.GITHUB_REPOSITORY || 'InkDOSHub/InkShell',
  ISSUE = '694';
const MAX = +(E.MAX || 6); // workflows at once: the runners are shared with the branches
const LIMIT = +(E.LIMIT_MIN || 160) * 60e3,
  POLL = 60e3; // one look a minute: the token has 1000 requests an hour
const sleep = (ms) => new Promise((f) => setTimeout(f, ms));
async function api(p, o = {}) {
  for (let i = 1; ; i++) {
    const headers = { authorization: 'Bearer ' + E.GITHUB_TOKEN, accept: 'application/vnd.github+json' };
    const r = await fetch(`https://api.github.com/repos/${REPO}${p}`, { ...o, headers }).catch((e) => ({
      ok: false,
      status: String(e),
    }));
    if (r.ok) return r.status === 204 ? null : r.json();
    // a POST is never repeated: it could start or comment twice
    if (i === 4 || o.method === 'POST' || r.status === 404) throw new Error(`HTTP ${r.status}`);
    await sleep(5000 * i);
  }
}
const post = (p, body) => api(p, { method: 'POST', body: JSON.stringify(body) });

const names = E.ONLY?.trim() ? E.ONLY.trim().split(/\s+/) : LIST;
const sha = (await api('/commits/main')).sha,
  t0 = Date.now();

// the last round and tonight's NIGHTLY comment: only this bot's own comments count (anyone can write in the issue)
let last = null;
let nightly = null;
const since = new Date(t0 - 21 * 864e5).toISOString();
for (let p = 1; ; p++) {
  const c = await api(`/issues/${ISSUE}/comments?since=${since}&per_page=100&page=${p}`);
  for (const x of c) {
    const row = x.user?.login === 'github-actions[bot]' && /<!-- nightly-row (\{.*\}) -->/.exec(x.body);
    if (row && E.NIGHTLY_RUN && row[1].includes(`"run":"${E.NIGHTLY_RUN}"`)) nightly = x.id;
    const m = x.user?.login === 'github-actions[bot]' && /<!-- night-tests (\{.*\}) -->/.exec(x.body);
    if (m)
      try {
        last = JSON.parse(m[1]);
      } catch {
        /* not a round */
      }
  }
  if (c.length < 100) break;
}
if (E.SKIP_SAME === '1' && last?.sha === sha) {
  console.log(
    `=== SUMMARY ===\nNIGHT-TESTS: OK, nothing to do: main is still ${sha.slice(0, 7)}, the commit of the last round`,
  );
  process.exit(0);
}

// --- start, MAX at a time, and wait ---
const done = [],
  going = [],
  queue = [...names];
const end = (r, result, why = '') => {
  done.push({ ...r, result, why });
  console.log(`${result === 'success' ? 'OK  ' : 'FAIL'} ${r.name}: ${result} ${why} ${r.url || ''}`);
};
async function failed(r) {
  // the first failed step of each job that is not green
  const { jobs } = await api(`/actions/runs/${r.id}/jobs?per_page=100`);
  return jobs
    .filter((j) => !['success', 'skipped'].includes(j.conclusion))
    .map(
      (j) => `${j.name}: ${j.steps?.find((s) => !['success', 'skipped'].includes(s.conclusion))?.name || j.conclusion}`,
    )
    .join('; ');
}
while (queue.length || going.length) {
  if (Date.now() - t0 > LIMIT) break;
  while (queue.length && going.length < MAX) {
    const r = { name: queue.shift() };
    try {
      const inputs = INPUTS[r.name] || {};
      const d = await post(`/actions/workflows/${r.name}.yml/dispatches`, {
        ref: 'main',
        inputs,
        return_run_details: true,
      });
      if (!d?.workflow_run_id) throw new Error('no run id in the answer');
      going.push({ ...r, id: d.workflow_run_id, url: d.html_url });
    } catch (e) {
      end(r, 'not started', e.message);
    }
  }
  if (!going.length) continue;
  await sleep(POLL);
  for (const r of [...going]) {
    const x = await api(`/actions/runs/${r.id}`).catch(() => null); // no answer: the next look
    if (x?.status !== 'completed') continue;
    going.splice(going.indexOf(r), 1);
    r.sha = x.head_sha;
    r.min = (Date.parse(x.updated_at) - Date.parse(x.run_started_at)) / 60e3;
    end(r, x.conclusion, x.conclusion === 'success' ? '' : await failed(r).catch(() => 'step not read'));
  }
}
for (const r of going) end(r, 'not finished', `after ${LIMIT / 60e3} min`);
for (const name of queue) end({ name }, 'not started', 'no time left');

// --- the summary ---
const red = done.filter((r) => r.result !== 'success'),
  green = done.filter((r) => r.result === 'success');
const old = new Set(last?.red || []),
  cell = (s) => String(s).replace(/\|/g, '\\|').slice(0, 200);
const isNew = (r) => (!last ? '-' : old.has(r.name) ? 'no' : 'yes');
red.sort((a, b) => old.has(a.name) - old.has(b.name));
const moved = done.filter((r) => r.sha && r.sha !== sha).map((r) => r.name);
const md = [
  `[NIGHT-TESTS→M] **${red.length} red**, ${green.length} green of ${names.length} workflows on main ${sha.slice(0, 7)}`,
];
if (red.length) {
  md.push('', '| Red | Result | Where it stopped | New since the last round? |', '|---|---|---|---|');
  for (const r of red)
    md.push(`| ${r.url ? `[${r.name}](${r.url})` : r.name} | ${r.result} | ${cell(r.why)} | ${isNew(r)} |`);
}
if (green.length) md.push('', `Green: ${green.map((r) => r.name).join(', ')}.`);
const back = green.filter((r) => old.has(r.name)).map((r) => r.name);
if (back.length) md.push('', `Red in the last round, green now: ${back.join(', ')}.`);
if (moved.length) md.push('', `main moved during the round; these ran on a newer commit: ${moved.join(', ')}.`);
const wall = Math.round((Date.now() - t0) / 60e3);
md.push('', `The round took ${wall} min, up to ${MAX} workflows at once. List and rules: tests/night-tests.mjs.`);
md.push('', `<!-- night-tests ${JSON.stringify({ sha, red: red.map((r) => r.name) })} -->`);
const body = md.join('\n');
if (E.GITHUB_STEP_SUMMARY) fs.appendFileSync(E.GITHUB_STEP_SUMMARY, body + '\n');
console.log('\n' + body);
if (E.POST === '1') {
  const p = `/issues/comments/${nightly}`;
  const c = nightly
    ? await api(p, { method: 'PATCH', body: JSON.stringify({ body: `${body}\n\n${(await api(p)).body}` }) })
    : await post(`/issues/${ISSUE}/comments`, {
        body: `${body}\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_`,
      });
  console.log(nightly ? "added to NIGHTLY's comment" : 'comment', c.html_url);
}
console.log(
  `\n=== SUMMARY ===\nNIGHT-TESTS: ${red.length ? 'FAIL' : 'OK'}, ${green.length} green, ${red.length} red of ${names.length}, ${wall} min`,
);
process.exit(red.length ? 1 : 0);
