// VERIFY-INKSHELL: runs a list of steps in the real InkShell page (served from this checkout) and writes an evidence bundle.
// A step passes only on what came back from the guest (output and exit code between markers), never because the page drew.
// The bundle holds one commit and one browser: the full SHA, whether the tree had changes, browser and environment, every
// stage and step (command, output, exit code, time), console errors and screenshots, and a sha256 list of its own files.
// Secrets never enter it: the browser context is fresh (no cookies), host environment values are not recorded (only a fixed
// list of non-secret names), and every text written is scrubbed of secret-looking values and of the environment's secrets.
// usage: node tools/verify.mjs --steps FILE.json [--browser chromium|webkit] [--out DIR] [--root DIR]
//        node tools/verify.mjs --check DIR [--anchor DIGEST]   (re-hashes a bundle; this checkout's HEAD? the run's anchor?)
// steps file: { "query": "?mem=384", "allowConsole": ["regex"], "steps": [
//   { "name": "arch", "run": "uname -m", "expect": { "rc": 0, "stdout": "^aarch64$" }, "timeout": 30000 },
//   { "name": "docs", "probe": "documents", "expect": { "equals": 1 } },
//   { "name": "again", "reload": true } ] }
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { openInkShell, serve } from '../tests/lib/page.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// ---- secrets: what must never be written ----
const SECRET_NAME = /TOKEN|SECRET|KEY|PASS|COOKIE|AUTH|CREDENTIAL|SESSION|PRIVATE/i;
const envSecrets = Object.entries(process.env)
  .filter(([k, v]) => SECRET_NAME.test(k) && v && v.length >= 8)
  .map(([, v]) => v);
const PATTERNS = [
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, '[REDACTED]'],
  [/github_pat_[A-Za-z0-9_]{20,}/g, '[REDACTED]'],
  [/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 [REDACTED]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, '[REDACTED]'],
  [/([?&](?:tsk|token|key|secret|auth|sig|password)=)[^&\s"']+/gi, '$1[REDACTED]'],
  [/\b(cookie|set-cookie|authorization):\s*[^\n"]+/gi, '$1: [REDACTED]'],
];
export function scrub(s) {
  let t = String(s);
  for (const v of envSecrets) t = t.split(v).join('[REDACTED]');
  for (const [re, to] of PATTERNS) t = t.replace(re, to);
  return t;
}
// non-secret environment facts only (names fixed here; values of anything else are never read into the bundle)
const ENV_KEEP = [
  'CI',
  'GITHUB_ACTIONS',
  'GITHUB_RUN_ID',
  'GITHUB_RUN_ATTEMPT',
  'GITHUB_SHA',
  'GITHUB_REF',
  'RUNNER_OS',
  'RUNNER_ARCH',
];

function loadPlaywright() {
  const here = path.dirname(path.dirname(new URL(import.meta.url).pathname)); // the tool's own checkout
  const roots = [process.cwd(), here, ...(process.env.NODE_PATH || '').split(':').filter(Boolean)];
  try {
    roots.push(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim());
  } catch {}
  for (const r of roots) {
    try {
      return createRequire(path.join(r, 'x.js'))('playwright');
    } catch {}
  }
  throw new Error('playwright not found');
}

function repoState(root, skip = null) {
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
  const sha = git('rev-parse', 'HEAD');
  // tracked changes and new files both count: a new file can be served too (the bundle's own folder is left out)
  const changes = git('status', '--porcelain', '--untracked-files=all')
    .split('\n')
    .filter((l) => l && !(skip && path.resolve(root, l.slice(3)).startsWith(skip)))
    .join('\n');
  return {
    sha,
    clean: changes === '',
    changed_files: changes ? changes.split('\n').map((l) => l.slice(3)) : [],
    changes_sha256: changes ? sha256(git('diff', 'HEAD')) : null,
  };
}

function hashBundle(dir) {
  const out = [];
  for (const f of fs.readdirSync(dir).sort()) {
    if (f === 'bundle.sha256') continue;
    out.push(`${sha256(fs.readFileSync(path.join(dir, f)))}  ${f}`);
  }
  return `${out.join('\n')}\n`;
}

// What --check can and cannot prove. bundle.sha256 catches a file changed after the run, unless the manifest was rewritten too.
// Against that, the run prints the manifest's own sha256 ("ANCHOR ...") outside the bundle (CI log and job summary, which
// the bundle's holder cannot edit); --check --anchor DIGEST compares with it. Without an anchor, --check says so.
function checkBundle(dir, anchor) {
  const want = fs.readFileSync(path.join(dir, 'bundle.sha256'), 'utf8');
  const ev = JSON.parse(fs.readFileSync(path.join(dir, 'evidence.json'), 'utf8'));
  const intact = hashBundle(dir) === want;
  const digest = sha256(want);
  let head = null;
  try {
    head = repoState(process.cwd()).sha;
  } catch {}
  console.log(
    `=== SUMMARY ===\nbundle ${dir}: ${intact ? 'intact against its own manifest' : 'CHANGED after it was written'}`,
  );
  console.log(
    anchor
      ? `anchor: ${anchor === digest ? 'matches the digest printed by the run' : `ANCHOR MISMATCH (manifest ${digest})`}`
      : `anchor: none given (manifest ${digest}); a rewrite of files AND manifest is not detectable without one`,
  );
  console.log(`commit ${ev.repo.sha} (tree ${ev.repo.clean ? 'clean' : 'with changes'}), this checkout ${head || '-'}`);
  const ok = intact && ev.repo.sha === head && ev.repo.clean && (!anchor || anchor === digest);
  const how = anchor ? 'anchored' : 'unanchored';
  console.log(`RESULT ${ok ? `OK: evidence of this exact head (${how})` : 'NOT EVIDENCE OF THIS HEAD'}`);
  return ok ? 0 : 1;
}

function judge(step, got) {
  const e = step.expect || {};
  const why = [];
  if (step.run !== undefined) {
    if (got.rc === null) why.push(got.why || 'no exit code');
    else if ((e.rc ?? 0) !== got.rc) why.push(`exit ${got.rc}, wanted ${e.rc ?? 0}`);
    if (e.stdout && !new RegExp(e.stdout, 'm').test(got.stdout)) why.push(`output does not match /${e.stdout}/`);
    if (e.notStdout && new RegExp(e.notStdout, 'm').test(got.stdout)) why.push(`output matches /${e.notStdout}/`);
  }
  if (step.probe && e.equals !== undefined && got.value !== e.equals)
    why.push(`${step.probe} ${got.value}, wanted ${e.equals}`);
  if (step.probe && e.sameAs && got.value !== got.sameAsValue)
    why.push(`${step.probe} ${got.value}, wanted ${got.sameAsValue} (as step ${e.sameAs})`);
  return why;
}

async function main() {
  if (args.includes('--check')) return checkBundle(opt('--check'), opt('--anchor'));
  const stepsFile = opt('--steps');
  if (!stepsFile) {
    console.log('usage: node tools/verify.mjs --steps FILE.json [--browser chromium|webkit] [--out DIR] [--root DIR]');
    return 2;
  }
  const spec = JSON.parse(fs.readFileSync(stepsFile, 'utf8'));
  const root = path.resolve(opt('--root', process.cwd()));
  const browserName = opt('--browser', 'chromium');
  const sha0 = repoState(root).sha;
  const out = path.resolve(
    opt('--out', path.join(os.tmpdir(), `verify-${sha0.slice(0, 12)}-${browserName}-${Date.now()}`)),
  );
  const repo = repoState(root, out);
  // one bundle = one commit and one browser: never write into a folder that already holds something
  if (fs.existsSync(out) && fs.readdirSync(out).length) {
    console.log(`RESULT REFUSED: ${out} is not empty (a bundle holds one run only)`);
    return 3;
  }
  fs.mkdirSync(out, { recursive: true });
  if (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== repo.sha && !process.env.VERIFY_PR_HEAD)
    console.log(
      `note: GITHUB_SHA ${process.env.GITHUB_SHA.slice(0, 12)} is not the checked-out HEAD (a PR merge ref?)`,
    );

  const pw = loadPlaywright();
  const events = [];
  const log = (kind, data) => events.push({ t: new Date().toISOString(), kind, data: scrub(data).slice(0, 2000) });
  const srv = await serve({ root, overrides: spec.overrides || {} });
  const browser = await pw[browserName].launch();
  const env = {
    node: process.version,
    playwright: loadPlaywrightVersion(),
    browser: browserName,
    browser_version: browser.version(),
    os: `${os.platform()} ${os.release()} ${os.arch()}`,
    cpus: os.cpus().length,
    ...Object.fromEntries(ENV_KEEP.filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
  };
  const shots = [];
  const shot = async (p, name) => {
    const f = `${String(shots.length + 1).padStart(2, '0')}-${name.replace(/[^\w-]+/g, '_')}.png`;
    // an image cannot be scrubbed: with secret-shaped text on screen, the screenshot is not taken at all
    const screen = await p.screenText();
    if (screen === null || scrub(screen) !== screen) {
      shots.push(`${f} withheld: ${screen === null ? 'screen unreadable' : 'secret-shaped text on screen'}`);
      return;
    }
    await p.screenshot(path.join(out, f));
    if (fs.existsSync(path.join(out, f))) shots.push(f);
  };
  const stages = {};
  const results = [];
  let p = await openInkShell(browser, { url: srv.url, query: spec.query || '', log });
  const boot = async (label, page = p) => {
    stages[`${label}page_loaded`] = await page.pageLoaded();
    await shot(page, `${label}page`);
    stages[`${label}linux_booted`] = stages[`${label}page_loaded`].ok
      ? await page.linuxBooted(spec.bootTimeout || 240000)
      : { ok: false, why: 'page did not load' };
    await shot(page, `${label}linux`);
    return stages[`${label}linux_booted`].ok;
  };
  const run = {
    p,
    up: await boot(''),
    recoveries: 0,
    browserName,
    log,
    boot,
    shot,
    reopen: () => openInkShell(browser, { url: srv.url, query: spec.query || '', log }),
  };
  for (const step of spec.steps || []) results.push(await runStep(run, step, results));
  p = run.p;
  const recoveries = run.recoveries;
  await shot(p, 'end');
  await p.close();
  await browser.close();
  srv.close();

  return writeBundle({
    out,
    spec,
    stages,
    results,
    recoveries,
    events,
    shots,
    repo,
    env,
    misses: srv.misses,
    browserName,
  });
}

function writeBundle({ out, spec, stages, results, recoveries, events, shots, repo, env, misses, browserName }) {
  const allow = (spec.allowConsole || []).map((x) => new RegExp(x));
  const errorEvents = events.filter((e) => ['pageerror', 'console.error', 'crash'].includes(e.kind));
  const consoleErrors = errorEvents.filter((e) => !allow.some((re) => re.test(e.data)));
  // allowed errors are kept too (scrubbed, capped), so a reviewer sees what the allow list let through
  const consoleAllowed = errorEvents.filter((e) => allow.some((re) => re.test(e.data))).slice(0, 50);
  const stageOk = Object.values(stages).every((s) => s.ok);
  const why = [
    ...Object.entries(stages)
      .filter(([, s]) => !s.ok)
      .map(([k, s]) => `${k}: ${s.why}`),
    ...results.filter((r) => !r.pass).map((r) => `step ${r.name}: ${r.why.join('; ')}`),
    ...(consoleErrors.length ? [`${consoleErrors.length} console/page errors`] : []),
  ];
  const pass = why.length === 0 && stageOk;
  const evidence = {
    tool: 'tools/verify.mjs',
    written: new Date().toISOString(),
    verdict: pass ? 'PASS' : 'FAIL',
    exact_head: repo.clean,
    why,
    repo,
    environment: env,
    page: { query: scrub(spec.query || ''), served_root_is_checkout: true, missing_files: misses.slice(0, 50) },
    stages,
    steps: results,
    recoveries,
    console_errors: consoleErrors,
    console_allowed: consoleAllowed,
    events,
    screenshots: shots,
  };
  const text = scrub(JSON.stringify(evidence, null, 2));
  fs.writeFileSync(path.join(out, 'evidence.json'), text);
  const summary = [
    '=== SUMMARY ===',
    `VERIFY ${evidence.verdict} at ${repo.sha}${repo.clean ? '' : ' (tree with changes: not evidence of the head)'}`,
    `browser ${browserName} ${env.browser_version}; page loaded ${yes(stages.page_loaded)}, Linux booted ${yes(stages.linux_booted)}`,
    `steps ${results.filter((r) => r.pass).length}/${results.length} passed; console/page errors ${consoleErrors.length}; recoveries ${recoveries}`,
    ...results.map(stepLine),
    `bundle ${out}`,
    `RESULT ${pass ? 'OK' : 'FAIL'}`,
  ].join('\n');
  fs.writeFileSync(path.join(out, 'summary.txt'), `${scrub(summary)}\n`);
  const manifest = hashBundle(out);
  fs.writeFileSync(path.join(out, 'bundle.sha256'), manifest);
  console.log(scrub(summary));
  console.log(
    `ANCHOR ${sha256(manifest)} (sha256 of bundle.sha256; keep it outside the bundle: --check DIR --anchor DIGEST)`,
  );
  return pass ? 0 : 1;
}
const yes = (s) => (s?.ok ? 'yes' : 'no');
function stepLine(r) {
  const what = `${r.rc !== undefined ? ` rc=${r.rc}` : ''}${r.value !== undefined ? ` value=${r.value}` : ''}`;
  if (r.skipped) return `SKIP ${r.name} (${r.skipped})`;
  return `${r.pass ? 'OK  ' : 'FAIL'} ${r.name}${what} ${r.ms ?? 0} ms${r.pass ? '' : ` (${r.why.join('; ')})`}`;
}

async function runStep(run, step, results) {
  const r = {
    name: step.name,
    kind: step.run !== undefined ? 'run' : step.probe ? 'probe' : step.reload ? 'reload' : step.crash ? 'crash' : '?',
  };
  const t0 = Date.now();
  if (!run.up && !step.reload) return { ...r, pass: false, why: ['Linux not running: step not run'], ms: 0 };
  // a step limited to some browsers is recorded as skipped elsewhere: it neither passes nor fails the run
  if (step.browsers && !step.browsers.includes(run.browserName))
    return { ...r, pass: true, skipped: `only for ${step.browsers.join(', ')}`, why: [], ms: 0 };
  const p = run.p;
  if (r.kind === 'run' && scrub(step.run) !== step.run) {
    // a secret typed into the guest would reach the screen and the screenshots: such a step is never run
    Object.assign(r, {
      command: scrub(step.run),
      rc: null,
      stdout: '',
      ms: 0,
      why: ['the command holds a secret: not run'],
    });
  } else if (r.kind === 'run') {
    const got = await p.run(step.run, step.timeout || 60000);
    Object.assign(r, { command: scrub(step.run), rc: got.rc, stdout: scrub(got.stdout).slice(0, 4000), ms: got.ms });
    if (got.tail) r.screen_tail = scrub(got.tail).slice(-800);
    r.why = judge(step, got);
  } else if (r.kind === 'probe') {
    const value = step.probe === 'documents' ? await p.documents() : undefined;
    const sameAsValue = step.expect?.sameAs ? results.find((x) => x.name === step.expect.sameAs)?.value : undefined;
    Object.assign(r, { probe: step.probe, value, ms: Date.now() - t0 });
    r.why =
      value == null ? [`probe ${step.probe} gave no value in ${run.browserName}`] : judge(step, { value, sameAsValue });
  } else if (r.kind === 'reload') {
    await p.reload().catch((e) => run.log('reload', String(e.message)));
    run.up = await run.boot(`after-${step.name}-`, p);
    r.why = run.up ? [] : ['Linux did not come back after the reload'];
    r.ms = Date.now() - t0;
  } else if (r.kind === 'crash') {
    await p.crash();
    Object.assign(r, { crashed: p.crashed, why: ['the page crashed (planted)'], ms: Date.now() - t0 });
  } else r.why = ['unknown step kind'];
  // a crashed page: record it, then start a new page and boot again, so the steps after it still run
  if (p.crashed) {
    run.log('recovery', `page crashed during step ${step.name}; opening a new page`);
    await p.close();
    run.p = await run.reopen();
    run.up = await run.boot(`recovery${++run.recoveries}-`, run.p);
    r.recovered = run.up;
    if (!r.why.length) r.why = ['the page crashed'];
  }
  r.pass = r.why.length === 0;
  if (!r.pass) await run.shot(run.p, `fail-${step.name}`);
  return r;
}

function loadPlaywrightVersion() {
  const here = path.dirname(path.dirname(new URL(import.meta.url).pathname));
  for (const r of [process.cwd(), here, ...(process.env.NODE_PATH || '').split(':').filter(Boolean)]) {
    try {
      return createRequire(path.join(r, 'x.js'))('playwright/package.json').version;
    } catch {}
  }
  try {
    const g = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
    return createRequire(path.join(g, 'x.js'))('playwright/package.json').version;
  } catch {
    return null;
  }
}

main().then(
  (c) => process.exit(c),
  (e) => {
    console.log(`RESULT FAIL: ${scrub(e.stack || e.message)}`);
    process.exit(1);
  },
);
