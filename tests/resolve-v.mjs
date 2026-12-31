// item X86-RESOLVE-V: tools/resolve-v.mjs on a temporary repository: a conflict of numbers only, a chain of imports, a
// real conflict in the code, and overlay.tar. usage: node tests/resolve-v.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOL = fileURLToPath(new URL('../tools/resolve-v.mjs', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-v-'));
const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
const read = (file) => fs.readFileSync(path.join(dir, file), 'utf8');
const write = (files) => {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
};
const served = () =>
  spawnSync(process.execPath, [path.join(path.dirname(TOOL), 'check-versions.mjs'), '--write-served'], { cwd: dir });
const commit = (message, files) => {
  write(files);
  execFileSync('sh', [path.join(dir, 'overlay/build.sh')]);
  git('add', '-A');
  served();
  git('add', '-A');
  git('commit', '-qm', message);
};
const run = () => spawnSync(process.execPath, [TOOL], { cwd: dir, encoding: 'utf8' });

let ok = 0;
let fail = 0;
const check = (name, good, more = '') => {
  console.log(`${good ? 'OK  ' : 'FAIL'} ${name}${good || !more ? '' : `\n${more}`}`);
  good ? ok++ : fail++;
};

// index.html -> app.js -> mid.js -> leaf.js, and other.js -> a.js, b.js (both sides change one of its two lines)
const page = (app, other, tar) =>
  `<script src="app.js?v=${app}"></script>\n\n\n\n<script src="other.js?v=${other}"></script>\n\n\n\n<a href="overlay.tar?v=${tar}">\n`;
const mid = (leaf, note) => `import './leaf.js?v=${leaf}';\n${note}\n`;
const leaf = (first, last) => `export const first = '${first}';\n//\n//\n//\n//\nexport const last = '${last}';\n`;
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'test');
git('config', 'user.email', 'test@localhost');
commit('base', {
  'catalog/mirror.txt': '# none\n',
  'index.html': page(1, 1, 1),
  'overlay/build.sh': fs.readFileSync(new URL('../overlay/build.sh', import.meta.url), 'utf8'),
  'overlay/etc/a': 'base\n',
  'overlay/usr/b': 'base\n',
  'app.js': "import './mid.js?v=1';\n",
  'mid.js': mid(1, '// mid'),
  'leaf.js': leaf('base', 'base'),
  'other.js': "export const n = 'base';\n",
  'docs/note.md': 'see leaf.js?v=1\n',
});
git('checkout', '-q', '-b', 'side');
commit('side', {
  'index.html': page(2, 2, 2),
  'overlay/etc/a': 'side\n',
  'app.js': "import './mid.js?v=2';\n",
  'mid.js': mid(3, '// mid'),
  'leaf.js': leaf('side', 'base'),
  'other.js': "export const n = 'side';\n",
  'docs/note.md': 'see leaf.js?v=3\n',
});
git('checkout', '-q', 'main');
commit('main', {
  'index.html': page(5, 2, 2),
  'overlay/usr/b': 'main\n',
  'app.js': "import './mid.js?v=4';\n",
  'mid.js': mid(2, '// mid'),
  'leaf.js': leaf('base', 'main'),
  'other.js': "export const n = 'main';\n",
  'docs/note.md': 'see leaf.js?v=2\n',
});
git('checkout', '-q', 'side');
check('the merge stops on conflicts', spawnSync('git', ['merge', 'main'], { cwd: dir }).status !== 0);

let r = run();
check('a real conflict: exit 1 and listed', r.status === 1 && r.stdout.includes('LEFT other.js'), r.stdout + r.stderr);
check('the real conflict keeps its markers', read('other.js').includes('<<<<<<< '));
check('SERVED.sha256 waits for it', r.stdout.includes('LEFT SERVED.sha256'), r.stdout);
check('numbers only: higher + 1 when both changed', read('mid.js') === mid(4, '// mid'), read('mid.js'));
check('a file outside the page code too', read('docs/note.md') === 'see leaf.js?v=4\n', read('docs/note.md'));
check('chain: app.js imports the changed mid.js anew', read('app.js') === "import './mid.js?v=5';\n", read('app.js'));
check(
  'chain: index.html imports the changed app.js anew',
  read('index.html').includes('app.js?v=6"'),
  read('index.html'),
);

check('overlay.tar made again', r.stdout.includes('resolved overlay.tar'), r.stdout);
const inTar = (file) => execFileSync('tar', ['-xOf', 'overlay.tar', file], { cwd: dir, encoding: 'utf8' });
check('overlay.tar holds both sides', inTar('etc/a') === 'side\n' && inTar('usr/b') === 'main\n');
check(
  'overlay.tar gets a number above both sides',
  read('index.html').includes('overlay.tar?v=3"'),
  read('index.html'),
);

write({ 'other.js': "export const n = 'both';\n" });
git('add', 'other.js');
r = run();
check('second run: all resolved, exit 0', r.status === 0 && r.stdout.includes('0 left'), r.stdout + r.stderr);
check(
  'the fixed file gets a number above both sides',
  read('index.html').includes('other.js?v=3"'),
  read('index.html'),
);
check(
  'a second run raises nothing again',
  read('index.html').includes('app.js?v=6"') && read('mid.js') === mid(4, '// mid'),
);
check('nothing is left unmerged', git('ls-files', '-u') === '');
git('commit', '-qm', 'merge');
const after = spawnSync(process.execPath, [path.join(path.dirname(TOOL), 'check-versions.mjs')], {
  cwd: dir,
  encoding: 'utf8',
  env: { ...process.env, BASE: 'main' },
});
check('check-versions against main passes on the merge commit', after.status === 0, after.stdout);
check('without a merge: exit 2', run().status === 2);

fs.rmSync(dir, { recursive: true, force: true });
console.log('=== SUMMARY ===');
console.log(`RESOLVE-V test: OK ${ok}, FAIL ${fail}`);
process.exit(fail ? 1 : 0);
