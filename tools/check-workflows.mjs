// item CI-DIET: rules for .github/workflows, so runs nobody reads do not fill the CI queue.
// 1. Every workflow has the concurrency block below: a new push to a branch or PR stops the older run. Runs on main and
//    manual runs get a group of their own (run_id) and are never stopped (5 manual runs of one test = 5 results).
//    The group starts with the file's own name: in a workflow called with `uses:`, github.workflow and run_id are the
//    caller's, so without it all the workflows that nightly.yml calls would share one group and stop each other.
//    github.workflow stays in it, so a called run and a direct run of the same file do not stop each other either.
// 2. No workflow runs on pull_request and also on push to claude/ branches: that ran the same commit twice.
//    A branch without a PR: gh workflow run FILE --ref BRANCH.
// usage: node tools/check-workflows.mjs [DIR]
import fs from 'node:fs';
const DIR = process.argv[2] || '.github/workflows';
const block = (f) => `concurrency: # item CI-DIET: a new push to the branch or PR stops its older run; runs on main and manual runs are never stopped
  group: ${f.replace(/\.ya?ml$/, '')}-\${{ github.workflow }}-\${{ (github.ref == 'refs/heads/main' || github.event_name == 'workflow_dispatch') && github.run_id || github.ref }}
  cancel-in-progress: true
`;
const OWN = { // no cancelling here, and why
  'ci-summary.yml': 'reports other runs, each run is a different one', 'graph.yml': 'commits its result',
  'uk-kernel.yml': 'publishes a kernel build', 'wasm-tools.yml': 'publishes program builds',
};
const bad = [];
const files = fs.readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)).sort();
for (const f of files) {
  const s = fs.readFileSync(`${DIR}/${f}`, 'utf8');
  if (s.split(/^concurrency:/m).length > 2) bad.push(`${f}: two concurrency keys, GitHub refuses the file`);
  if (!OWN[f] && !s.includes(block(f))) bad.push(`${f}: no concurrency block, or not with its own file name (copy it from test.yml, above "jobs:", and start the group with "${f.replace(/\.ya?ml$/, '')}-")`);
  const on = (/^on:.*\n((?:[ #].*\n|\n)*)/m.exec(s) || [])[1] || '';
  const push = (/^ {2}push:.*\n((?: {3,}.*\n)*)/m.exec(on) || [])[0] || '';
  if (/^ {2}pull_request:/m.test(on) && /claude\//.test(push)) bad.push(`${f}: runs on pull_request and on push to claude/ branches, the same commit twice (drop push)`);
}
for (const b of bad) console.log('FAIL ' + b);
console.log(`=== SUMMARY ===\nCI-DIET: ${files.length} workflows, ${Object.keys(OWN).length} with their own rule\nRESULT ${bad.length ? 'FAIL' : 'OK'} ${bad.length} problems`);
process.exit(bad.length ? 1 : 0);
