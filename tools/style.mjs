// The code rules of CONTRIBUTING.md, checked on the files a branch changes (item TIDY).
//
//   node tools/style.mjs setup           install the three tools it uses, in tools/node_modules/ (once)
//   node tools/style.mjs check  [base]   compare with base (default origin/main); old problems may stay, new ones may not
//   node tools/style.mjs format FILE...  format files
//   node tools/style.mjs same   [base]   prove that a formatting change does not change the code
//   node tools/style.mjs big             list the served files and functions that are too big; it only reports
//
// Every rule compares a file with its older version, so there is no list of exceptions to keep: the count of old
// problems can only go down.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const MAX_LINE = 160;
const MAX_FUNCTION = 100;
const MAX_FILE = 600;
const BIOME = /schemas\/([\d.]+)\//.exec(readFileSync('biome.json', 'utf8'))[1];
const BIOME_FILE = resolve('tools/node_modules/.bin/biome');
const TOOLS = [`@biomejs/biome@${BIOME}`, 'acorn@8.15.0', 'esbuild@0.25.12'];
const BIG_OUTPUT = { encoding: 'utf8', maxBuffer: 1 << 28 };

const isScript = (file) => /\.m?js$/.test(file);
const isOurs = (file) => /\.(m?js|css|html|py|sh)$/.test(file) && !file.startsWith('vendor/');
const git = (...args) => execFileSync('git', args, BIG_OUTPUT);

// ---- What each rule counts ----

// Some files need two passes before the result stops changing.
function format(file, code) {
  let before = code;
  for (let pass = 0; pass < 5; pass++) {
    const { status, stdout, stderr } = spawnSync(BIOME_FILE, ['format', `--stdin-file-path=${file}`], {
      ...BIG_OUTPUT,
      input: before,
    });
    if (status !== 0) throw new Error(`${file} cannot be formatted:\n${stderr}`);
    if (stdout === before) return stdout;
    before = stdout;
  }
  throw new Error(`${file}: the formatter gives another result each time`);
}

// Each rule returns a list of { line, text }.
function longLines(code) {
  const all = code.split('\n').map((text, index) => ({ line: index + 1, text }));
  return all.filter(({ text }) => text.length > MAX_LINE);
}

// Every function with its lines in all, and its own lines: those without the lines of the functions inside it.
async function functionsIn(code) {
  const { parse } = await import('acorn');
  const found = [];
  const lines = (node) => node.loc.end.line - node.loc.start.line + 1;

  const visit = (node, parentFunction, name) => {
    if (!node || typeof node.type !== 'string') return;
    let owner = parentFunction;
    if (/Function/.test(node.type)) {
      const all = lines(node);
      owner = { name: node.id?.name || name || 'no name', line: node.loc.start.line, all, own: all };
      if (parentFunction) parentFunction.own -= owner.own - 1;
      found.push(owner);
    }
    const childName = node.id?.name || node.key?.name || node.left?.property?.name || node.left?.name || name;
    for (const key in node) {
      if (key === 'loc') continue;
      for (const child of [node[key]].flat()) visit(child, owner, /Function/.test(node.type) ? '' : childName);
    }
  };
  const options = { ecmaVersion: 'latest', locations: true, allowHashBang: true, allowReturnOutsideFunction: true };
  let tree;
  try {
    tree = parse(code, { ...options, sourceType: 'module' });
  } catch {
    tree = parse(code, { ...options, sourceType: 'script' });
  }
  visit(tree, null, '');
  return found;
}

// A function that only holds others is not long, so this rule counts its own lines.
async function longFunctions(code) {
  const long = (await functionsIn(code)).filter((f) => f.own > MAX_FUNCTION);
  return long.map((f) => ({ line: f.line, text: `${f.name}, ${f.own} lines` }));
}

// app.js and app/*.js are plain scripts that share their top-level names, so a name declared in one of them is known in all.
const isPageScript = (file) => file === 'app.js' || /^app\/[\w-]+\.js$/.test(file);

async function sharedNames() {
  const { parse } = await import('acorn');
  const files = ['app.js', ...readdirSync('app').map((name) => `app/${name}`)].filter(isPageScript);
  return files.flatMap((file) =>
    parse(readFileSync(file, 'utf8'), { ecmaVersion: 'latest' }).body.flatMap((node) => {
      if (node.type === 'FunctionDeclaration') return [node.id.name];
      return node.type === 'VariableDeclaration' ? node.declarations.map((d) => d.id.name).filter(Boolean) : [];
    }),
  );
}

// The linter prints a file it gets on stdin, not its findings, so it gets a copy of the file.
async function lintErrors(file, code) {
  const folder = mkdtempSync(join(tmpdir(), 'style-'));
  try {
    const copy = join(folder, file);
    mkdirSync(dirname(copy), { recursive: true });
    writeFileSync(copy, code);
    const config = JSON.parse(readFileSync('biome.json', 'utf8'));
    if (isPageScript(file)) config.javascript.globals.push(...(await sharedNames()));
    writeFileSync(join(folder, 'biome.json'), JSON.stringify(config));
    const options = ['--reporter=json', '--max-diagnostics=none', '--diagnostic-level=error'];
    const { stdout, stderr, error } = spawnSync(BIOME_FILE, ['lint', ...options, file], { ...BIG_OUTPUT, cwd: folder });
    if (error || !stdout.startsWith('{')) throw error || new Error(`no answer from the linter for ${file}:\n${stderr}`);
    return JSON.parse(stdout).diagnostics.map((d) => ({ line: d.location.start.line, text: d.message }));
  } finally {
    rmSync(folder, { recursive: true });
  }
}

// ---- The commands ----

function changedFiles(base) {
  // A shallow clone may not hold the commit where the branch started; then the base itself is compared.
  const common = spawnSync('git', ['merge-base', base, 'HEAD'], BIG_OUTPUT);
  const start = common.status === 0 ? common.stdout.trim() : base;
  const files = [
    ...git('diff', '--name-only', '--diff-filter=d', start).split('\n'),
    ...git('ls-files', '-o', '--exclude-standard').split('\n'),
  ];
  return files
    .filter((file) => file && isOurs(file))
    .map((file) => {
      const old = spawnSync('git', ['show', `${start}:${file}`], BIG_OUTPUT);
      return { file, now: readFileSync(file, 'utf8'), before: old.status === 0 ? old.stdout : null };
    });
}

async function check(base) {
  const problems = [];
  const files = changedFiles(base);
  for (const { file, now, before } of files) {
    const compare = (rule, today, earlier) => {
      if (today.length <= earlier.length) return;
      const old = new Set(earlier.map(({ text }) => text));
      const added = today.filter(({ text }) => !old.has(text));
      const list = added.map(({ line, text }) => `\n    line ${line}: ${text.trim().slice(0, 90)}`);
      problems.push(`${file}: ${rule}: ${today.length}, before ${earlier.length}. New or changed:${list.join('')}`);
    };
    compare(`lines over ${MAX_LINE} characters`, longLines(now), before === null ? [] : longLines(before));
    if (!isScript(file)) continue;
    const tidyNow = format(file, now);
    const tidyBefore = before === null ? null : format(file, before);
    if (tidyNow !== now && (before === null || tidyBefore === before)) {
      problems.push(`${file}: not formatted; run: node tools/style.mjs format ${file}`);
    }
    compare(
      `functions over ${MAX_FUNCTION} lines (line numbers after formatting)`,
      await longFunctions(tidyNow),
      before === null ? [] : await longFunctions(tidyBefore),
    );
    compare('linter errors', await lintErrors(file, now), before === null ? [] : await lintErrors(file, before));
  }
  report(`${files.length} changed files checked`, problems);
}

async function same(base) {
  const { transform } = await import('esbuild');
  const small = async (code) => (await transform(code, { minify: true, legalComments: 'none' })).code;
  const problems = [];
  const files = changedFiles(base).filter(({ file, before }) => isScript(file) && before !== null);
  for (const { file, now, before } of files) {
    if ((await small(now)) !== (await small(before))) problems.push(`${file}: the code is not the same`);
  }
  report(`${files.length} changed scripts compared after removing spaces and comments`, problems);
}

// The site serves the whole repository; these are the files that the page and its workers load as code.
const isServed = (file) => /^(app\/)?[\w-]+\.(js|css|html)$/.test(file);

// Counted as the formatter writes the file, so that long lines do not hide a big function.
async function big() {
  const files = git('ls-files').split('\n').filter(isServed);
  const bigFiles = [];
  const bigFunctions = [];
  for (const file of files) {
    const onDisk = readFileSync(file, 'utf8');
    const code = isScript(file) ? format(file, onDisk) : onDisk;
    const count = code.split('\n').length - 1;
    if (count > MAX_FILE) bigFiles.push({ file, count });
    if (!isScript(file)) continue;
    for (const f of await functionsIn(code)) if (f.all > MAX_FUNCTION) bigFunctions.push({ file, ...f });
  }
  console.log(`Files over ${MAX_FILE} lines:`);
  for (const { file, count } of bigFiles.sort((a, b) => b.count - a.count)) console.log(`${count}  ${file}`);
  console.log(`\nFunctions over ${MAX_FUNCTION} lines (in brackets: without the functions inside):`);
  for (const { file, line, name, all, own } of bigFunctions.sort((a, b) => b.all - a.all)) {
    console.log(`${all} (${own})  ${file}:${line}  ${name}`);
  }
  const alsoAlone = bigFunctions.filter((f) => f.own > MAX_FUNCTION).length;
  console.log('=== SUMMARY ===');
  console.log(`BIG: ${files.length} served files, ${bigFiles.length} over ${MAX_FILE} lines (less is better)`);
  console.log(
    `BIG: ${bigFunctions.length} functions over ${MAX_FUNCTION} lines, ${alsoAlone} without the functions inside`,
  );
}

function report(what, problems) {
  for (const problem of problems) console.log(`FAIL ${problem}`);
  console.log('=== SUMMARY ===');
  console.log(`TIDY: ${what}`);
  console.log(problems.length ? `RESULT FAIL ${problems.length} problems` : 'RESULT OK 0 problems');
  process.exitCode = problems.length ? 1 : 0;
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'setup') {
  execFileSync('npm', ['i', '--silent', '--no-save', '--no-package-lock', '--prefix', 'tools', ...TOOLS], {
    stdio: 'inherit',
  });
} else if (!existsSync(BIOME_FILE)) {
  console.log('The tools are missing. Run: node tools/style.mjs setup');
  process.exitCode = 1;
} else if (command === 'check') await check(rest[0] || 'origin/main');
else if (command === 'same') await same(rest[0] || 'origin/main');
else if (command === 'big') await big();
else if (command === 'format' && rest.length)
  for (const file of rest) writeFileSync(file, format(file, readFileSync(file, 'utf8')));
else console.log('Use: node tools/style.mjs setup | check [base] | same [base] | big | format FILE...');
