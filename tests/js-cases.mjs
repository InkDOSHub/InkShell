// The guest command `js` (js.js), one case per module and per part of the program, for js-jit.mjs (Node) and
// js-page.mjs (the page in Chromium and WebKit). Each case is a script that the guest runs as `js NAME.js one "two words"`.
//   out   the whole standard output (or a pattern)   err   a pattern for standard error (none = it must be empty)
//   code  the exit code (default 0)       input what the script gets on standard input
const script = (text) => text.replace(/^\n/, '');

export const CASES = [
  {
    name: 'fs',
    script: script(`
const fs = require('fs');
fs.mkdirSync('d');
fs.mkdirSync('d', { recursive: true });
fs.writeFileSync('d/a.txt', 'one é\\n');
fs.appendFileSync('d/a.txt', 'two\\n');
fs.writeFileSync('d/b.bin', new Uint8Array([0, 255, 10]));
fs.writeFileSync('d/c.bin', new Uint16Array([258]));
fs.writeFileSync('d/n', 42);
console.log(JSON.stringify(fs.readFileSync('d/a.txt', 'utf8')), fs.readFileSync('d/a.txt', { encoding: 'utf8' }).length);
console.log(fs.readFileSync('d/b.bin'), fs.readFileSync('d/c.bin').join(), fs.readFileSync('d/n', 'utf8'));
console.log(fs.readdirSync('d').join(), fs.existsSync('d/a.txt'), fs.existsSync('d/zz'));
const big = 'x'.repeat(3000000);
fs.writeFileSync('d/big', big);
console.log(fs.readFileSync('d/big', 'utf8') === big);
for (const [call, ...args] of [
  ['readFileSync', 'no'], ['readFileSync', 'd'], ['mkdirSync', 'd'], ['rmdirSync', 'd'], ['unlinkSync', 'no'],
  ['readdirSync', 'd/a.txt'], ['writeFileSync', 'no/x', ''],
]) {
  try { fs[call](...args); console.log(call, 'no error'); }
  catch (e) { console.log(call, '|', e.message, '|', e.code, e.errno, e.syscall, e.path); }
}
for (const f of fs.readdirSync('d')) fs.unlinkSync('d/' + f);
fs.rmdirSync('d');
console.log(fs.existsSync('d'));
fs.writeFileSync(1, 'to 1\\n');
console.log(fs.readFileSync(0, 'utf8').toUpperCase(), fs === require('node:fs'));
`),
    input: 'typed',
    out: script(`
"one é\\ntwo\\n" 10
Uint8Array(3) [ 0, 255, 10 ] 2,1 42
a.txt,b.bin,c.bin,n true false
true
readFileSync | ENOENT: no such file or directory, open 'no' | ENOENT -2 open no
readFileSync | EISDIR: illegal operation on a directory, read 'd' | EISDIR -21 read d
mkdirSync | EEXIST: file already exists, mkdir 'd' | EEXIST -17 mkdir d
rmdirSync | ENOTEMPTY: directory not empty, rmdir 'd' | ENOTEMPTY -39 rmdir d
unlinkSync | ENOENT: no such file or directory, unlink 'no' | ENOENT -2 unlink no
readdirSync | ENOTDIR: not a directory, open 'd/a.txt' | ENOTDIR -20 open d/a.txt
writeFileSync | ENOENT: no such file or directory, open 'no/x' | ENOENT -2 open no/x
false
to 1
TYPED true
`),
  },
  {
    name: 'path',
    script: script(`
const path = require('path');
console.log(['/a/./b//../c/', 'a/../..', '', '/..', './x'].map(path.normalize).join(' '));
console.log(path.join('a', '', '../b', 'c'), path.join(), path.join('/', 'x'));
console.log(path.resolve('/a', 'b', '../c'), path.resolve('/a', '/b/'), path.resolve() === process.cwd(), path.resolve('q') === process.cwd() + '/q');
console.log(path.basename('/x/y.txt'), path.basename('/x/y.txt', '.txt'), path.basename('/x/y/'), path.basename('.txt', '.txt'));
console.log(path.dirname('/x/y'), path.dirname('/x'), path.dirname('x'), path.dirname('a/b/'));
console.log([path.extname('a.b.c'), path.extname('.rc'), path.extname('a'), path.extname('d.e/a')]);
console.log(path.isAbsolute('/a'), path.isAbsolute('a'), path.sep, path === require('node:path'));
`),
    out: script(`
/a/c .. . / x
b/c . /x
/a/c /b true true
y.txt y y .txt
/x / . a
[ '.c', '', '', '' ]
true false / true
`),
  },
  {
    name: 'os',
    script: script(`
const os = require('os');
console.log(JSON.stringify(os.EOL), os.platform(), os.type(), os.arch(), os.homedir(), os.tmpdir());
delete process.env.HOME;
process.env.TMPDIR = '/var/tmp';
console.log(os.homedir(), os.tmpdir(), os === require('node:os'));
`),
    out: script(`
"\\n" linux Linux x64 /root /tmp
/root /var/tmp true
`),
  },
  {
    name: 'util',
    script: script(`
const util = require('util');
console.log(util.format('%s|%d|%i|%f|%j|%o|%%|%s', 'a', '4', 5.9, '1.5', { a: 1 }, [1], { b: 2 }, 'more', 3));
console.log(util.format('100%', 1), util.format('%s'), util.format('%s %s', 'one'));
const loop = { name: 'x', 'a-b': [1, 'it\\'s'] };
loop.self = loop;
console.log(loop, [], {}, null, undefined, 10n, Symbol('s'), /r/g, new Date(0));
console.log(new Map([['k', { v: 1 }]]), new Set([1, 'a']), new (class Point { x = 1; })());
const zeros = util.inspect(new Uint8Array(60));
console.log(zeros.length, zeros.replaceAll('0, ', ''));
console.log([() => 1, function named() {}, class Q {}], { a: { b: { c: { d: 1 } } } }, { a: [[[[1]]]] });
console.log(util.inspect({ a: { b: { c: 1 } } }, { depth: 0 }), util.inspect('s'), util.inspect(['s']));
console.log(Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['key' + i, { value: 'text ' + i }])));
util.promisify((x, cb) => cb(null, x + 1))(1).then((v) => console.log('promise', v));
util.promisify((cb) => cb(new Error('refused')))().catch((e) => console.log('promise', e.message));
`),
    out: script(`
a|4|5|1.5|{"a":1}|[ 1 ]|%|{ b: 2 } more 3
100% 1 %s one %s
{ name: 'x', 'a-b': [ 1, 'it\\'s' ], self: [Circular] } [] {} null undefined 10n Symbol(s) /r/g 1970-01-01T00:00:00.000Z
Map(1) { 'k' => { v: 1 } } Set(2) { 1, 'a' } Point { x: 1 }
172 Uint8Array(60) [ ... ]
[ [Function (anonymous)], [Function: named], [Function: Q] ] { a: { b: { c: [Object] } } } { a: [ [ [Array] ] ] }
{ a: [Object] } s [ 's' ]
{
  key0: { value: 'text 0' },
  key1: { value: 'text 1' },
  key2: { value: 'text 2' },
  key3: { value: 'text 3' },
  key4: { value: 'text 4' },
  key5: { value: 'text 5' },
  key6: { value: 'text 6' },
  key7: { value: 'text 7' },
  key8: { value: 'text 8' },
  key9: { value: 'text 9' },
  key10: { value: 'text 10' },
  key11: { value: 'text 11' }
}
promise 2
promise refused
`),
  },
  {
    name: 'process',
    script: script(`
console.log(process.argv.length, process.argv[0], process.argv.slice(2), process.argv[1] === __filename, process.argv0);
console.log(__filename === __dirname + '/process.js', __dirname === process.cwd(), process.platform, process.pid, process.version, process.versions);
console.log(process.stdout.write('a'), process.stdout.isTTY, process.on('exit', 1) === process, process.once() === process);
const [s, n] = process.hrtime();
console.log(process.hrtime([s, n]).length, typeof process.hrtime.bigint(), process.uptime() > 0, process.memoryUsage());
console.log(typeof self, typeof postMessage, typeof importScripts, typeof onmessage, module.exports === exports);
process.nextTick((x) => console.log('tick', x), 1);
process.stderr.write('to stderr\\n');
setTimeout(() => process.exit(), 20);
setInterval(() => {}, 5);
process.exitCode = 3;
`),
    out: script(`
4 js [ 'one', 'two words' ] true js
true true linux 1 v0-inkshell { inkshell: '1' }
atrue false true true
2 bigint true { rss: 0, heapUsed: 0, heapTotal: 0 }
undefined undefined undefined undefined true
tick 1
`),
    err: /^to stderr\n$/,
    code: 3,
  },
  {
    name: 'console',
    script: script(`
console.info('info', 1);
console.debug('debug %s', 'x');
console.dir('text');
console.table([1]);
console.assert(1, 'not printed');
console.assert(0, 'why', 2);
console.assert(0);
console.error('error', { a: 1 });
console.warn('warn');
console.time('t');
console.timeEnd('t');
`),
    out: /^info 1\ndebug x\n'text'\n\[ 1 \]\nt: \d+\.\d{3}ms\n$/,
    err: /^Assertion failed: why 2\nAssertion failed\nerror \{ a: 1 \}\nwarn\n$/,
  },
  {
    name: 'timers',
    script: script(`
let n = 0;
const every = setInterval((step) => { n += step; if (n === 6) { clearInterval(every); console.log('interval', n); } }, 5, 2);
const never = setTimeout(() => console.log('never'), 10);
clearTimeout(never);
clearTimeout(never);
clearTimeout(undefined);
setTimeout(async () => { await null; console.log('after the last timer'); }, 60);
await new Promise((r) => setTimeout(r, 1));
console.log('awaited');
`),
    out: script(`
awaited
interval 6
after the last timer
`),
  },
  {
    name: 'shebang, module and exit after await',
    script: script(`
#!/usr/bin/env js
module.exports.a = 1;
console.log(module.exports, exports.a);
await null;
process.exit(5);
`),
    out: script(`
{ a: 1 } 1
`),
    code: 5,
  },
  {
    name: 'error in a file',
    script: 'console.log(1);\nfunction inner() { throw new TypeError("boom"); }\ninner();\n',
    out: '1\n',
    err: 'boom',
    code: 1,
  },
  {
    name: 'error in a timer',
    script: 'setTimeout(() => { throw new Error("late boom"); }, 5);\n',
    out: '',
    err: 'late boom',
    code: 1,
  },
  {
    name: 'error from a module',
    script: 'require("fs").readFileSync("/no/file");\n',
    out: '',
    err: "ENOENT: no such file or directory, open '/no/file'",
    code: 1,
  },
  {
    name: 'error printed by console.log', // WebKit's e.stack has no message
    script: 'console.log(new RangeError("shown"));\nconsole.log([new Error("in a list")]);\n',
    out: /^RangeError: shown\n[^]*Error: in a list\n/,
  },
  { name: 'error that is no Error', script: 'throw { a: 1 };\n', out: '', err: 'Uncaught { a: 1 }', code: 1 },
  { name: 'syntax error', script: 'let = = 1;\n', out: '', err: 'js: ', code: 1 },
  { name: 'no such module', script: 'require("left-pad");\n', out: '', err: "Cannot find module 'left-pad'", code: 1 },
];

// Runs every case with exec(command, input) -> { stdout, stderr, exitCode }, and returns [{ name, pass, why }].
export async function runCases(exec) {
  const folder = '/root/js-cases';
  const results = [];
  await exec(`rm -rf ${folder}; mkdir -p ${folder}`);
  for (const { name, script: text, input = '', out, err, code = 0 } of CASES) {
    const file = `${name.replace(/\W+/g, '-')}.js`;
    await exec(`cat > ${folder}/${file}`, text);
    const got = await exec(`cd ${folder} && timeout 20 js ${file} one "two words"`, input);
    const outOk = out instanceof RegExp ? out.test(got.stdout) : got.stdout === out;
    const errorOk = err instanceof RegExp ? err.test(got.stderr) : err ? got.stderr.includes(err) : got.stderr === '';
    const wrong = [];
    // the stack of an error names the lines of the script, not those of InkShell
    if (/js(-modules)?\.js|wasi/.test(got.stderr)) wrong.push(`InkShell's own files in ${JSON.stringify(got.stderr)}`);
    if (!outOk) wrong.push(`output ${JSON.stringify(got.stdout)}, expected ${out}`);
    if (!errorOk) wrong.push(`standard error ${JSON.stringify(got.stderr)}, expected ${err || 'nothing'}`);
    if (got.exitCode !== code) wrong.push(`exit code ${got.exitCode}, expected ${code}`);
    results.push({ name, pass: !wrong.length, why: wrong.join('; ') });
  }
  await exec(`rm -rf ${folder}`);
  return results;
}
