// PY-FAST measure (item of Fila SPEED, 1 pt): where Python time goes. The catalog python3.wasm (CPython 3.12.0, wasm-tools-37)
// in Node's WASI vs the runner's native CPython 3.12, and the same python3.wasm after `wasm-opt -O3` (option 1 of PY-FAST:
// build flags). 7 small workloads timed inside Python (no start-up) + the start-up itself. [CI-Node]: V8, not Safari.
// node tests/py-fast.mjs PYWASM [PYWASM_O3]   (GitHub Actions only, .github/workflows/py-fast.yml)
// python3 imports the terminal functions of the page (inksoc.*); "not a tty" answers (item MAIN-RED)
const INKSOC_STUB = { tty_get: () => 1, tty_set: () => 1, tty_size: () => 1 };
import { WASI } from 'node:wasi';
import { readFileSync, writeFileSync, mkdtempSync, appendFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pyfast-'));
const BENCH = `
import time, json, re, hashlib, random
def t(name, fn):
    t0 = time.perf_counter(); fn(); print("%s %.0f" % (name, (time.perf_counter() - t0) * 1000), flush=True)
def loop():
    s = 0
    for i in range(3000000): s += i
def calls():
    def f(x): return x + 1
    x = 0
    for i in range(1000000): x = f(x)
def dicts():
    d = {}
    for i in range(200000): d["k%d" % i] = i
    s = 0
    for i in range(200000): s += d["k%d" % i]
def js():
    o = [{"id": i, "name": "item %d" % i, "tags": ["a", "b"], "v": i * 0.5} for i in range(10000)]
    for _ in range(5): json.loads(json.dumps(o))
def regex():
    text = "alpha 123 beta 4567 gamma 89 " * 70000
    len(re.findall(r"[a-z]+ (\\d+)", text))
def sha():
    hashlib.sha256(b"x" * (32 * 1024 * 1024)).hexdigest()
def sort():
    random.seed(1); a = [random.random() for _ in range(1000000)]; a.sort()
for n, f in [("loop", loop), ("calls", calls), ("dicts", dicts), ("json", js), ("regex", regex), ("sha256", sha), ("sort", sort)]: t(n, f)
`;
writeFileSync(join(dir, 'bench.py'), BENCH);
const parse = (out) => Object.fromEntries(out.trim().split('\n').map((l) => l.split(' ')).filter((p) => p.length === 2).map(([k, v]) => [k, +v]));

const native = () => {
  const r = parse(execFileSync('python3', [join(dir, 'bench.py')], { encoding: 'utf8' }));
  const t0 = performance.now(); for (let i = 0; i < 5; i++) execFileSync('python3', ['-c', 'pass']); r.start = Math.round((performance.now() - t0) / 5);
  return r;
};
const mods = new Map();
const runWasm = async (file, args) => {
  if (!mods.has(file)) mods.set(file, await WebAssembly.compile(readFileSync(file)));
  let out = '';
  const fd = join(dir, 'out.txt'); writeFileSync(fd, '');
  const { openSync, closeSync } = await import('node:fs');
  const o = openSync(fd, 'w');
  const w = new WASI({ version: 'preview1', args: ['python3', ...args], env: { HOME: '/w' }, preopens: { '/w': dir }, stdout: o, stderr: o, returnOnExit: true });
  const inst = await WebAssembly.instantiate(mods.get(file), { ...w.getImportObject(), inksoc: INKSOC_STUB });
  const t0 = performance.now(); const rc = w.start(inst); const ms = performance.now() - t0;
  closeSync(o); out = readFileSync(fd, 'utf8');
  return { rc, out, ms };
};
const wasm = async (file) => {
  const b = await runWasm(file, ['/w/bench.py']);
  if (b.rc !== 0) return { error: b.out.slice(-300) };
  const r = parse(b.out);
  let s = 0; for (let i = 0; i < 5; i++) s += (await runWasm(file, ['-c', 'pass'])).ms; r.start = Math.round(s / 5);
  return r;
};

const res = { native: native(), wasm: await wasm(process.argv[2]) };
// option 4 of PY-FAST: C accelerator modules missing in python3.wasm (pure-Python fallback = slower)
const ACC = ['_json', '_pickle', '_datetime', '_decimal', '_heapq', '_bisect', '_random', '_struct', '_csv', '_elementtree', 'pyexpat', '_sqlite3', '_sha2', '_sha256', '_blake2', '_md5', 'zlib', 'binascii', 'math', '_statistics', 'array', 'unicodedata', '_ctypes', '_lzma', '_bz2', 'select', '_socket', '_ssl', 'readline'];
writeFileSync(join(dir, 'acc.py'), 'import importlib\nm=[]\nfor n in ' + JSON.stringify(ACC) + ':\n    try: importlib.import_module(n)\n    except Exception: m.append(n)\nprint("missing " + (",".join(m) or "-"))\nimport json.decoder as d; print("json_c " + str(d.scanstring.__module__ != "json.decoder"))\n');
const acc = await runWasm(process.argv[2], ['/w/acc.py']);
if (process.argv[3] && existsSync(process.argv[3])) res.o3 = await wasm(process.argv[3]);
console.log(JSON.stringify(res, null, 1));
const names = ['loop', 'calls', 'dicts', 'json', 'regex', 'sha256', 'sort', 'start'];
const x = (a, b) => (a && b ? (a / b).toFixed(1) + 'x' : '?');
const sum = ['=== SUMMARY ===', 'PY-FAST measure [CI-Node, ubuntu runner]: ms native CPython 3.12 / python3.wasm / after wasm-opt -O3 (ratio to native)'];
if (res.wasm.error) sum.push('FAIL python3.wasm: ' + res.wasm.error.replace(/\s+/g, ' '));
for (const n of names) {
  const a = res.native[n], b = res.wasm[n], c = res.o3 && res.o3[n];
  sum.push(`${n}: ${a} / ${b} (${x(b, a)})` + (res.o3 ? ` / ${c} (${x(c, a)}; O3 vs now ${x(b, c)})` : ''));
}
const geo = (k) => { const v = names.filter((n) => res[k] && res[k][n] && res.native[n]).map((n) => res[k][n] / res.native[n]); return v.length ? Math.exp(v.reduce((s, y) => s + Math.log(y), 0) / v.length).toFixed(1) + 'x' : '?'; };
sum.push('python3.wasm C modules ' + acc.out.trim().replace(/\s*\n\s*/g, '; '));
sum.push(`geometric mean vs native: python3.wasm ${geo('wasm')}` + (res.o3 ? `, after wasm-opt -O3 ${res.o3.error ? 'FAIL ' + res.o3.error.slice(-120) : geo('o3')}` : ', wasm-opt -O3: not built'));
console.log(sum.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum.join('\n') + '\n');
process.exit(res.wasm.error ? 1 : 0);
