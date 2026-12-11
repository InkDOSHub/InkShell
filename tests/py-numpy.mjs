// PY-NUMPY, PY-SCI-313: python3-sci.wasm (catalog) = python3 (CPython 3.13) + NumPy 2.2.6 built in; python3 stays as it was. [CI-Node]
// node tests/py-numpy.mjs PY_SCI_WASM PY3_WASM   (GitHub Actions only, .github/workflows/py-numpy.yml)
// python3 imports the terminal functions of the page (inksoc.*); "not a tty" answers (item MAIN-RED)
const INKSOC_STUB = { tty_get: () => 1, tty_set: () => 1, tty_size: () => 1 };
import { WASI } from 'node:wasi';
import { readFileSync, writeFileSync, mkdtempSync, appendFileSync, openSync, closeSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [sci, plain] = [process.argv[2], process.argv[3]];
const dir = mkdtempSync(join(tmpdir(), 'pynumpy-'));
async function run(file, script, name) {
  writeFileSync(join(dir, name), script);
  const mod = await WebAssembly.compile(readFileSync(file));
  const o = join(dir, name + '.out'); writeFileSync(o, ''); const fd = openSync(o, 'w');
  const w = new WASI({ version: 'preview1', args: ['python3', '/w/' + name], env: { HOME: '/w' }, preopens: { '/w': dir }, stdout: fd, stderr: fd, returnOnExit: true });
  const inst = await WebAssembly.instantiate(mod, { ...w.getImportObject(), inksoc: INKSOC_STUB });
  let rc; try { rc = w.start(inst); } catch (e) { rc = 'trap ' + String(e.message).slice(0, 100); }
  closeSync(fd);
  return { rc, out: readFileSync(o, 'utf8') };
}
const SCI = `
import sys, time
import traceback
try:
    import numpy._core._multiarray_umath as _m; print("probe _multiarray_umath OK")
except BaseException:
    print("probe FAIL " + traceback.format_exc().replace("\\n", " | ")[-1200:]); 
t0 = time.perf_counter()
import numpy as np
print("t_import %.0f" % ((time.perf_counter() - t0) * 1000))
print("numpy", np.__version__, "int_", np.dtype(np.int_).name, "longdouble", np.finfo(np.longdouble).bits)
def chk(name, ok, extra=""):
    print("chk", name, "OK" if ok else "FAIL", extra, flush=True)
def tryit(name, fn):
    try: fn()
    except Exception as e: print("chk", name, "FAIL", type(e).__name__, str(e)[:120].replace("\\n", " "), flush=True)
tryit("arange_sum", lambda: chk("arange_sum", int(np.arange(10).sum()) == 45))
def vec():
    N = 1000000
    a = np.arange(N); b = a * 0.5; best = 1e9
    for _ in range(5):
        t0 = time.perf_counter(); s = float((a * b + 1.0).sum()); best = min(best, time.perf_counter() - t0)
    print("t_vec1e6 %.1f" % (best * 1000)); chk("vec_value", abs(s - (0.5 * (N - 1) * N * (2 * N - 1) / 6 + N)) < 1e-3 * s)
tryit("vec", vec)
def inv():
    m = np.array([[4.0, 7.0], [2.0, 6.0]]); i = np.linalg.inv(m)
    chk("linalg_inv", np.allclose(i, [[0.6, -0.7], [-0.2, 0.4]]) and np.allclose(m @ i, np.eye(2)))
    chk("linalg_solve_det", np.allclose(np.linalg.solve(m, [1.0, 2.0]), np.linalg.inv(m) @ [1.0, 2.0]) and abs(np.linalg.det(m) - 10.0) < 1e-9)
    chk("linalg_svd_eig", np.allclose(np.sort(np.linalg.eigvals(np.array([[2.0, 0.0], [0.0, 3.0]]))), [2.0, 3.0]) and abs(np.linalg.svd(np.eye(3))[1].sum() - 3.0) < 1e-9)
tryit("linalg", inv)
def rnd():
    np.random.seed(42); a = np.random.rand(3); np.random.seed(42); b = np.random.rand(3)
    chk("random_seed_repro", np.array_equal(a, b) and abs(a[0] - 0.3745401188473625) < 1e-15, repr(a[0]))
    g1 = np.random.default_rng(123).random(3); g2 = np.random.default_rng(123).random(3)
    chk("default_rng_repro", np.array_equal(g1, g2) and abs(g1[0] - 0.6823518632481435) < 1e-15, repr(g1[0]))
    print("info randint(RandomState(0))", np.random.RandomState(0).randint(0, 100, 5).tolist(), "normal", repr(float(np.random.default_rng(1).normal())))
tryit("random", rnd)
def misc():
    f = np.fft.fft(np.arange(8)); chk("fft", abs(f[0] - 28) < 1e-9 and abs(f[1] - (-4 + 9.65685424949238j)) < 1e-9)
    chk("sort_unique", np.unique(np.array([3, 1, 2, 3, 1])).tolist() == [1, 2, 3] and np.sort(np.array([5.0, 1.0, 3.0])).tolist() == [1.0, 3.0, 5.0])
    chk("strings_dates", np.array(["a", "bb"]).dtype.itemsize == 8 and str(np.datetime64("2024-03-01") + 5) == "2024-03-06")
    chk("poly_ma", np.polynomial.Polynomial([1, 2, 3])(2) == 17 and np.ma.masked_array([1, 2, 3], mask=[0, 1, 0]).sum() == 4)
    ld = np.longdouble(1) / 3; chk("longdouble", abs(float(ld) - 1 / 3) < 1e-15, repr(ld))
tryit("misc", misc)
def mm():
    n = 120; a = np.arange(n * n, dtype=np.float64).reshape(n, n) / n; t0 = time.perf_counter(); c = a @ a; dt = time.perf_counter() - t0
    print("t_matmul120 %.1f" % (dt * 1000)); chk("matmul", abs(c[1, 1] - float(sum(a[1, k] * a[k, 1] for k in range(n)))) < 1e-6 * abs(c[1, 1]))
tryit("matmul", mm)
def pil():
    from PIL import Image
    im = Image.fromarray(np.arange(64, dtype=np.uint8).reshape(8, 8)); chk("pillow_fromarray", im.size == (8, 8) and int(np.asarray(im).sum()) == 2016)
tryit("pillow", pil)
def edit():
    import lzma, readline
    d = bytes(range(256)) * 40; z = lzma.compress(d)
    chk("lzma_roundtrip", lzma.decompress(z) == d and len(z) < len(d), str(len(z)))
    chk("readline_mod", hasattr(readline, "parse_and_bind") and hasattr(readline, "set_completer"))
tryit("lzma_readline", edit)
`;
const PLAIN = `
import sys
try:
    import numpy; print("plain numpy", "PRESENT")
except ImportError: print("plain numpy ImportError (expected)")
from PIL import Image
im = Image.new("RGB", (4, 4), (1, 2, 3)); print("plain PIL OK", im.getpixel((0, 0)), sys.version.split()[0])
print("plain sum", sum(range(10)))
`;
const NATIVE = `
import time, numpy as np
N = 1000000
a = np.arange(N); b = a * 0.5; best = 1e9
for _ in range(5):
    t0 = time.perf_counter(); s = float((a * b + 1.0).sum()); best = min(best, time.perf_counter() - t0)
print("native_numpy_ms %.1f" % (best * 1000))
n = 120; m = np.arange(n * n, dtype=np.float64).reshape(n, n) / n; t0 = time.perf_counter(); m @ m; print("native_matmul120_ms %.2f" % ((time.perf_counter() - t0) * 1000))
`;
const r = await run(sci, SCI, 'sci.py'); console.log(r.out, 'rc', r.rc);
const p = await run(plain, PLAIN, 'plain.py'); console.log(p.out, 'rc', p.rc);
let nat = ''; try { writeFileSync(join(dir, 'n.py'), NATIVE); nat = execFileSync('python3', [join(dir, 'n.py')], { encoding: 'utf8' }); } catch (e) { nat = 'native FAIL ' + String(e.message).slice(0, 80); }
console.log(nat);
const g = (re, s) => (s.match(re) || [])[1];
const checks = [...r.out.matchAll(/^chk (\S+) (OK|FAIL)(.*)$/gm)];
const bad = checks.filter((m) => m[2] !== 'OK').map((m) => m[1] + m[3]);
const need = ['lzma_roundtrip', 'readline_mod', 'arange_sum', 'vec_value', 'linalg_inv', 'random_seed_repro', 'default_rng_repro'];
const missing = need.filter((n) => !checks.some((m) => m[1] === n && m[2] === 'OK'));
const plainOk = /plain numpy ImportError/.test(p.out) && /plain PIL OK/.test(p.out) && /plain sum 45/.test(p.out);
const tw = +g(/t_vec1e6 ([\d.]+)/, r.out), tn = +g(/native_numpy_ms ([\d.]+)/, nat);
const mw = +g(/t_matmul120 ([\d.]+)/, r.out), mn = +g(/native_matmul120_ms ([\d.]+)/, nat);
const ok = r.rc === 0 && bad.length === 0 && missing.length === 0 && plainOk;
const sum = ['=== SUMMARY ===', 'PY-NUMPY [CI-Node] (incl. PY-SCI-REBUILD: import lzma, readline): ' + (ok ? 'PASS' : 'FAIL') + ' (python3-sci rc=' + r.rc + ', plain python3 rc=' + p.rc + ')',
  'size: python3-sci ' + (statSync(sci).size / 1048576).toFixed(1) + ' MB, python3 ' + (statSync(plain).size / 1048576).toFixed(1) + ' MB, delta ' + ((statSync(sci).size - statSync(plain).size) / 1048576).toFixed(1) + ' MB (budget 12)',
  'numpy ' + (g(/numpy (\S+) int_/, r.out) || '?') + ', import ' + (g(/t_import (\d+)/, r.out) || '?') + ' ms',
  'checks OK ' + checks.filter((m) => m[2] === 'OK').length + '/' + checks.length + (bad.length ? ' FAIL: ' + bad.join('; ') : '') + (missing.length ? ' MISSING: ' + missing.join(',') : ''),
  '1e6 vector op (a*b+1).sum(): wasm ' + tw + ' ms, native numpy ' + tn + ' ms = ' + (tw / tn).toFixed(1) + 'x (target <= 4x)',
  'matmul 120x120 (no BLAS): wasm ' + mw + ' ms, native ' + mn + ' ms = ' + (mw / mn).toFixed(0) + 'x [informational]',
  'plain python3 unchanged (no numpy, Pillow OK): ' + (plainOk ? 'OK' : 'FAIL')];
if (!r.out.includes('t_import')) sum.push('output tail: ' + r.out.slice(0, 1800).replace(/\n/g, ' | '));
console.log(sum.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum.join('\n') + '\n');
process.exit(ok ? 0 : 1);
