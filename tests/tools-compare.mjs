// What:  TOOLS-DEFAULT: the answers of the catalog's sed, awk, diff and cmp next to the GNU programs of the host, BusyBox and mawk:
//        exit code, output and the files left behind, for the cases of tools-compare.json.
// Never: starts the guest or measures time. A catalog build that gets fewer cases right than the numbers in WANT fails.
// node tests/tools-compare.mjs DIR [-v]   (DIR/cat from tests/m3-prep.sh DIR sed onetrue-awk diffutils cmp; GNU sed, gawk, diffutils,
// busybox and mawk on the host; -v lists every case the catalog does not answer as GNU does; TOOL=file.wasm tries another build)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ME = fileURLToPath(import.meta.url);
/** The catalog's file, the programs to compare (GNU first) and how many cases the catalog must answer as GNU does. */
const TOOLS = {
  sed: { module: 'sed', others: { GNU: ['sed'], BusyBox: ['busybox', 'sed'] }, want: 221 },
  awk: { module: 'onetrue-awk', others: { GNU: ['gawk'], BusyBox: ['busybox', 'awk'], mawk: ['mawk'] }, want: 166 },
  diff: { module: 'diffutils', others: { GNU: ['diff'], BusyBox: ['busybox', 'diff'] }, want: 43 },
  cmp: { module: 'cmp', others: { GNU: ['cmp'], BusyBox: ['busybox', 'cmp'] }, want: 11 },
};
const EIGHT = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n';
const PAIR = {
  a: EIGHT,
  b: EIGHT.replace('two', '2') + 'nine\n',
  c: 'ONE\nTWO \nthree\n\nfour\nfive\nsix\nseven\neight',
  e: '',
  bin: 'a\0b',
  bin2: 'a\0c',
  é: 'one\n',
  'A/x': '1\n',
  'B/x': '2\n',
  'A/s/y': '1\n',
  'B/s/y': '1\n',
  'A/only': 'o\n',
  'B/s/new': 'n\n',
};
/** The files in the folder of every case. */
const FILES = {
  sed: { 'in.txt': 'alpha\nbeta\ngamma\n', 'two.txt': 'cat\ndog\n', 's.sed': 's/a/b/\n/foo/p\n', 'ro/in.txt': 'aa\n' },
  awk: {
    'in.txt': 'alice 1\nzed 2\n',
    'two.txt': 'bob 1\nalice 5\n',
    'p.awk': '# c\n{ x = $1\n  print x,\n   "y" }\n',
  },
  diff: PAIR,
  cmp: PAIR,
};

if (process.argv[2] === '--wasi') await runModule(...process.argv.slice(3));
else await compare(process.argv[2], process.argv.includes('-v'));

/** One program of the catalog in this process, in the current folder. */
async function runModule(file, name, ...args) {
  const { WASI } = await import('node:wasi');
  const wasi = new WASI({
    version: 'preview1',
    args: [name, ...args],
    env: process.env,
    preopens: { '/': '/', '.': process.cwd() },
    returnOnExit: true,
  });
  const { instance } = await WebAssembly.instantiate(fs.readFileSync(file), wasi.getImportObject());
  process.exitCode = wasi.start(instance);
}

function run(cmd, input, cwd, locale) {
  return new Promise((done) => {
    const p = spawn(cmd[0], cmd.slice(1), { cwd, env: { ...process.env, LC_ALL: locale }, timeout: 30000 });
    const out = [];
    const err = [];
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => err.push(d));
    p.stdin.on('error', () => {}); // a program that stops before it read its input
    p.on('error', (e) => done({ code: e.code, out: '', err: String(e) }));
    p.on('close', (code) =>
      done({ code, out: Buffer.concat(out).toString('latin1'), err: Buffer.concat(err).toString() }),
    );
    p.stdin.end(input);
  });
}

/** What a run left: how it ended, its output (file dates out of it) and the files. sed and awk: any failure is the same failure. */
function result(tool, r, dir) {
  const code = tool === 'sed' || tool === 'awk' ? r.code !== 0 : r.code;
  const out = r.out
    .replace(/\d{4}-\d\d-\d\d [\d:.]+ [+-]\d+/g, 'DATE')
    .replace(/\w{3} \w{3} +\d+ [\d:]+ \d{4}/g, 'DATE');
  const files = fs
    .readdirSync(dir)
    .sort()
    .map((n) => [n, fs.lstatSync(path.join(dir, n))])
    .filter(([, st]) => !st.isDirectory())
    .map(([n, st]) => [n, st.isSymbolicLink(), fs.readFileSync(path.join(dir, n), 'latin1')]);
  return JSON.stringify([code, out, files]);
}

async function oneCase(tool, cmd, c, input, dir) {
  for (const [n, text] of Object.entries(FILES[tool])) {
    fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true });
    fs.writeFileSync(path.join(dir, n), text);
  }
  if (tool === 'sed') fs.symlinkSync('in.txt', path.join(dir, 'link.txt'));
  // cmp in the C locale: in any other GNU says "byte" where C and the catalog, which has no locales, say "char"
  const r = await run([...cmd, ...c.args], c.in ?? input ?? '', dir, tool === 'cmp' ? 'C' : 'C.UTF-8');
  const seen = result(tool, r, dir);
  fs.rmSync(dir, { recursive: true, force: true });
  return { seen, r };
}

async function compare(dir, verbose) {
  const data = JSON.parse(fs.readFileSync(new URL('./tools-compare.json', import.meta.url), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tools-compare-'));
  const lines = [];
  let bad = 0;
  for (const [tool, t] of Object.entries(TOOLS)) {
    const module = path.resolve(process.env[tool.toUpperCase()] || path.join(dir, 'cat', t.module));
    const programs = { ...t.others, catalog: [process.execPath, '--no-warnings', ME, '--wasi', module, tool] };
    const right = Object.fromEntries(Object.keys(programs).map((k) => [k, 0]));
    const todo = data[tool].map((c, i) => [c, i]);
    const worker = async () => {
      for (let next = todo.shift(); next; next = todo.shift()) {
        const [c, i] = next;
        const got = {};
        for (const [k, cmd] of Object.entries(programs))
          got[k] = await oneCase(tool, cmd, c, data.input[tool], path.join(tmp, `${tool}-${i}-${k}`));
        // GNU's program itself crashed (code null: a signal): its "failure" is no answer to agree with
        if (got.GNU.r.code === null) {
          console.log(`${tool} ${JSON.stringify(c.args)}: the host's GNU program crashed`);
          continue;
        }
        for (const k in got) if (got[k].seen === got.GNU.seen) right[k]++;
        if (verbose && got.catalog.seen !== got.GNU.seen) {
          const others = Object.keys(t.others).filter((k) => k !== 'GNU' && got[k].seen === got.GNU.seen);
          const said = JSON.stringify(got.catalog.r.out.slice(0, 60)) + ' ' + got.catalog.r.err.slice(0, 100).trim();
          console.log(`${tool} ${JSON.stringify(c.args)}: catalog ${said}; right: ${others.join(', ') || 'only GNU'}`);
        }
      }
    };
    await Promise.all(Array.from({ length: os.availableParallelism() }, worker));
    const ok = right.catalog >= t.want;
    if (!ok) bad++;
    const counts = Object.entries(right).filter(([k]) => k !== 'GNU');
    const text = counts.map(([k, n]) => `${k} ${n}`).join(', ');
    lines.push(
      `${ok ? 'OK  ' : 'FAIL'} ${tool}: ${data[tool].length} cases, same as GNU: ${text} (catalog at least ${t.want})`,
    );
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  const sum = ['=== SUMMARY ===', 'TOOLS-COMPARE, bigger is better', ...lines].join('\n');
  console.log(sum);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum + '\n');
  process.exitCode = bad ? 1 : 0;
}
