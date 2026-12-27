// VERIFY-SELFTEST: tests tools/verify.mjs itself. A verifier that cannot fail is worth nothing, so most cases plant a fault
// and require a FAIL with the right reason; the known-good suite must pass every one of its repetitions.
//   P1-Pn  tests/verify/basic.json, n times (no false red)
//   F1 a served file broken: the page loads, Linux must not count as booted
//   F2 wrong output expected            F3 a command that hangs (and the next step still runs)
//   F4 an error thrown in the page      F5 the expected text only in the typed command, not in the output
//   F6 the page process crashes; a new page boots and the next step runs (Chromium)
//   F7 secrets: none of them may appear in any file of the bundle
//   F8 bundles: a used folder is refused; a changed bundle is caught by --check
//   H  (--history) the night soak of 27/12 reproduced: live documents at fbef2bd (before #1009), 140e320 (red night) and
//      33fdef2 (PR #1031): the old rule "1 document" fails at 140e320, the new rule "as on the first load" passes
// usage: node tests/verify-selftest.mjs [--browser chromium|webkit] [--reps N] [--history]
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const browser = args.includes('--browser') ? args[args.indexOf('--browser') + 1] : 'chromium';
const reps = Number(args.includes('--reps') ? args[args.indexOf('--reps') + 1] : 3);
const root = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-self-'));
const basic = JSON.parse(fs.readFileSync('tests/verify/basic.json', 'utf8'));
const allow = basic.allowConsole;
let n = 0;

function verify(spec, { env = {}, rootDir = root, out, extra = [] } = {}) {
  const f = path.join(tmp, `steps-${++n}.json`);
  fs.writeFileSync(f, JSON.stringify(spec));
  const o = out || path.join(tmp, `bundle-${n}`);
  const r = spawnSync(
    process.execPath,
    [path.join(root, 'tools/verify.mjs'), '--steps', f, '--browser', browser, '--out', o, '--root', rootDir, ...extra],
    { cwd: rootDir, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 900000 },
  );
  const evf = path.join(o, 'evidence.json');
  return {
    code: r.status,
    out: (r.stdout || '') + (r.stderr || ''),
    dir: o,
    ev: fs.existsSync(evf) ? JSON.parse(fs.readFileSync(evf, 'utf8')) : null,
  };
}

const rows = [];
const check = (name, ok, note) => {
  rows.push({ name, ok: !!ok, note: String(note).replace(/\n/g, ' ').slice(0, 140) });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${String(note).replace(/\n/g, ' ').slice(0, 200)}`);
};
const errs = (r) => (r.ev?.console_errors || []).map((e) => `${e.kind}: ${e.data}`).join(' | ');
const failsFor = (r, re) => r.code === 1 && r.ev?.verdict === 'FAIL' && r.ev.why.some((w) => re.test(w));

let p1Out = '';
for (let i = 1; i <= reps; i++) {
  const r = verify(basic);
  if (i === 1) p1Out = r.out;
  check(
    `P${i} known-good suite passes`,
    r.code === 0 && r.ev?.verdict === 'PASS',
    r.ev ? `${r.ev.verdict}: ${r.ev.why.join('; ') || 'all steps'} ${errs(r)}` : r.out.slice(-300),
  );
}

let r = verify({ ...basic, bootTimeout: 30000, overrides: { '/app.js': 'this is not JavaScript (' } });
check(
  'F1 broken app.js: page loads, Linux not booted, FAIL',
  failsFor(r, /linux_booted/) && r.ev.stages.page_loaded.ok && !r.ev.stages.linux_booted.ok,
  r.ev ? r.ev.why.join('; ') : r.out.slice(-200),
);
r = verify({
  query: basic.query,
  allowConsole: allow,
  steps: [{ name: 'arch', run: 'uname -m', expect: { stdout: '^x86_64$' } }],
});
check('F2 wrong output: FAIL', failsFor(r, /does not match/), r.ev?.why.join('; '));
r = verify({
  query: basic.query,
  allowConsole: allow,
  steps: [
    { name: 'hang', run: 'sleep 600', timeout: 4000 },
    { name: 'after', run: 'uname -m', expect: { stdout: '^aarch64$' } },
  ],
});
check(
  'F3 hang: FAIL, next step still runs',
  failsFor(r, /hang: no answer/) && r.ev.steps[1]?.pass,
  r.ev?.why.join('; '),
);
const tema = fs.readFileSync('hub/tema.js', 'utf8');
r = verify({
  ...basic,
  overrides: { '/hub/tema.js': `${tema}\nsetTimeout(() => { throw new Error('PLANTED-CONSOLE-ERROR'); }, 0);\n` },
});
check(
  'F4 page error: FAIL',
  failsFor(r, /console\/page errors/) && JSON.stringify(r.ev.console_errors).includes('PLANTED'),
  r.ev?.why.join('; '),
);
r = verify({
  query: basic.query,
  allowConsole: allow,
  steps: [{ name: 'echo-trap', run: 'true # aarch64', expect: { stdout: 'aarch64' } }],
});
check('F5 text only in the typed command: FAIL', failsFor(r, /does not match/), r.ev?.why.join('; '));
if (browser === 'chromium') {
  r = verify({
    query: basic.query,
    allowConsole: allow,
    steps: [
      { name: 'crash', crash: true },
      { name: 'after', run: 'uname -m', expect: { stdout: '^aarch64$' } },
    ],
  });
  const s = r.ev?.steps || [];
  check(
    'F6 crash: FAIL, recovered, next step runs',
    failsFor(r, /crash/) && s[0]?.recovered === true && s[1]?.pass,
    r.ev?.why.join('; '),
  );
}

// F7: secrets in the environment, the query, a typed step, the guest's output, and a page error message; none may reach
// any bundle file, and no screenshot is taken while secret-shaped text is on screen (an image cannot be scrubbed)
const tok = `ghp_${'A1b2C3d4'.repeat(5)}`,
  envOnly = `envsecret-${Date.now()}-value`,
  qs = 'QUERYSECRET123456',
  inError = `github_pat_${'Z9y8X7w6'.repeat(4)}`;
const temaJs = fs.readFileSync('hub/tema.js', 'utf8');
r = verify(
  {
    query: `${basic.query}&tsk=${qs}`,
    allowConsole: [...allow, '.'],
    overrides: {
      '/hub/tema.js': `${temaJs}\nconsole.error('auth failed for ${inError}');\nsetTimeout(() => { throw new Error('token ${inError}'); }, 0);\n`,
    },
    steps: [
      { name: 'typed', run: `echo ${tok}` },
      { name: 'printed', run: "printf 'gh%s_%s\\n' p A1b2C3d4A1b2C3d4A1b2C3d4A1b2C3d4" },
      {
        name: 'error-text',
        run: "printf 'Authorization: Bearer %s\\n' abcdefghijklmnop1234 >&2; exit 3",
        expect: { rc: 3 },
      },
    ],
  },
  { env: { FAKE_API_TOKEN: tok, OTHER_SECRET: envOnly } },
);
const blob = fs.existsSync(r.dir)
  ? fs
      .readdirSync(r.dir)
      .map((f) => fs.readFileSync(path.join(r.dir, f)).toString('latin1'))
      .join('\n')
  : '';
const leaks = [tok, envOnly, qs, inError, 'ghp_A1b2C3d4A1b2C3d4', 'abcdefghijklmnop1234'].filter((x) =>
  blob.includes(x),
);
const withheld = (r.ev?.screenshots || []).filter((x) => /withheld: secret/.test(x));
check(
  'F7a no secret in any bundle file (env, query, output, stderr, page error)',
  blob &&
    !leaks.length &&
    JSON.stringify(r.ev?.console_allowed).includes('[REDACTED]') &&
    JSON.stringify(r.ev?.steps[2]).includes('[REDACTED]'),
  leaks.length ? `LEAK ${leaks.length}` : `0 leaks in ${fs.readdirSync(r.dir).length} files`,
);
check(
  'F7b a typed secret is not run',
  r.ev?.steps[0]?.why.includes('the command holds a secret: not run'),
  r.ev?.steps[0]?.why,
);
check(
  'F7c no screenshot while secret-shaped text is on screen',
  withheld.length > 0,
  `${withheld.length} withheld: ${withheld[0]}`,
);

// F8: a used folder is refused; an edited bundle is caught
const used = verify(basic, { out: path.join(tmp, 'bundle-1') });
check(
  'F8a used bundle folder refused',
  used.code === 3 && /REFUSED/.test(used.out),
  used.out.trim().split('\n').at(-1),
);
const copy = path.join(tmp, 'edited');
fs.cpSync(path.join(tmp, 'bundle-1'), copy, { recursive: true });
fs.writeFileSync(
  path.join(copy, 'evidence.json'),
  fs.readFileSync(path.join(copy, 'evidence.json'), 'utf8').replace('"tools/verify.mjs"', '"tools/verify.mjs "'),
);
const chk = spawnSync(process.execPath, ['tools/verify.mjs', '--check', copy], { encoding: 'utf8' });
check(
  'F8b edited bundle caught by --check',
  chk.status === 1 && /CHANGED/.test(chk.stdout),
  chk.stdout.trim().split('\n').slice(1, 2),
);
// F8d: files AND manifest rewritten: without an anchor --check cannot tell (and says so); with the run's anchor it can
const forged = path.join(tmp, 'forged');
fs.cpSync(path.join(tmp, 'bundle-1'), forged, { recursive: true });
fs.writeFileSync(
  path.join(forged, 'evidence.json'),
  fs.readFileSync(path.join(forged, 'evidence.json'), 'utf8').replace('"tools/verify.mjs"', '"tools/verify.mjs "'),
);
const crypto = await import('node:crypto');
const man = fs
  .readdirSync(forged)
  .filter((f) => f !== 'bundle.sha256')
  .sort()
  .map(
    (f) =>
      `${crypto
        .createHash('sha256')
        .update(fs.readFileSync(path.join(forged, f)))
        .digest('hex')}  ${f}`,
  );
fs.writeFileSync(path.join(forged, 'bundle.sha256'), `${man.join('\n')}\n`);
const anchor = /^ANCHOR ([0-9a-f]{64})/m.exec(p1Out)?.[1];
const noAnchor = spawnSync(process.execPath, ['tools/verify.mjs', '--check', forged], { encoding: 'utf8' });
const withAnchor = spawnSync(process.execPath, ['tools/verify.mjs', '--check', forged, '--anchor', anchor || 'none'], {
  encoding: 'utf8',
});
check(
  'F8d forged files and manifest: unanchored check says it cannot tell; anchored check catches it',
  anchor &&
    /a rewrite of files AND manifest is not detectable/.test(noAnchor.stdout) &&
    withAnchor.status === 1 &&
    /ANCHOR MISMATCH/.test(withAnchor.stdout),
  `${anchor ? 'anchor read' : 'NO ANCHOR in the run output'}; anchored: ${withAnchor.stdout.trim().split('\n')[1]}`,
);
const chk0 = spawnSync(process.execPath, ['tools/verify.mjs', '--check', path.join(tmp, 'bundle-1')], {
  encoding: 'utf8',
});
// a bundle is evidence of this head only if it was written from this head with no change in the tree
const b1 = JSON.parse(fs.readFileSync(path.join(tmp, 'bundle-1', 'evidence.json'), 'utf8'));
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const should = b1.exact_head && b1.repo.sha === head;
check(
  'F8c --check of an untouched bundle: OK only when written from this exact head',
  /intact/.test(chk0.stdout) && chk0.status === (should ? 0 : 1),
  `bundle ${b1.exact_head ? 'clean' : 'with changes'}: ${chk0.stdout.trim().split('\n').at(-1)}`,
);

if (args.includes('--history') && browser === 'chromium') {
  const docsSpec = (rule) => ({
    query: basic.query,
    allowConsole: [...allow, '.'],
    steps: [
      { name: 'first', probe: 'documents', ...(rule === 'old' ? { expect: { equals: 1 } } : {}) },
      { name: 'reload', reload: true },
      { name: 'after', probe: 'documents', expect: rule === 'old' ? { equals: 1 } : { sameAs: 'first' } },
    ],
  });
  const at = {};
  for (const [c, label] of [
    ['fbef2bd', 'before #1009'],
    ['140e320', 'red night'],
    ['33fdef2', 'PR #1031'],
  ]) {
    const wt = path.join(tmp, `wt-${c}`);
    execFileSync('git', ['worktree', 'add', '--detach', wt, c], { stdio: 'ignore' });
    const old = verify(docsSpec('old'), { rootDir: wt });
    const now = verify(docsSpec('new'), { rootDir: wt });
    at[c] = { label, old, now, docs: now.ev?.steps.map((s) => s.value).filter((v) => v !== undefined) };
    execFileSync('git', ['worktree', 'remove', '--force', wt], { stdio: 'ignore' });
    console.log(
      `H ${c} (${label}): documents ${at[c].docs?.join(' -> ')}, old rule ${old.ev?.verdict}, new rule ${now.ev?.verdict}`,
    );
    if (!now.ev) console.log(now.out.slice(-600));
  }
  check(
    'H1 before #1009: 1 document, old rule passes',
    at.fbef2bd.old.ev?.verdict === 'PASS',
    at.fbef2bd.docs?.join(' -> '),
  );
  check(
    'H2 red night 140e320: old rule fails (2 documents)',
    at['140e320'].old.ev?.verdict === 'FAIL' && at['140e320'].docs?.[0] === 2,
    at['140e320'].docs?.join(' -> '),
  );
  check(
    'H3 PR #1031 33fdef2: new rule passes',
    at['33fdef2'].now.ev?.verdict === 'PASS',
    at['33fdef2'].docs?.join(' -> '),
  );
}

fs.rmSync(tmp, { recursive: true, force: true });
const pos = rows.filter((x) => /^P/.test(x.name)),
  neg = rows.filter((x) => /^F/.test(x.name)),
  hist = rows.filter((x) => /^H/.test(x.name));
const pass = rows.every((x) => x.ok);
console.log('\n=== SUMMARY ===');
console.log(
  `[${browser}] VERIFY-SELFTEST known-good runs passed: ${pos.filter((x) => x.ok).length}/${pos.length} (bigger is better)`,
);
console.log(`[${browser}] planted faults caught: ${neg.filter((x) => x.ok).length}/${neg.length} (bigger is better)`);
if (hist.length) console.log(`[${browser}] soak history cases: ${hist.filter((x) => x.ok).length}/${hist.length}`);
for (const x of rows.filter((y) => !y.ok)) console.log(`FAIL ${x.name}: ${x.note}`);
console.log(`RESULT ${pass ? 'OK' : 'FAIL'}`);
process.exit(pass ? 0 : 1);
