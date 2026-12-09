// PY-LIBS measure (1 pt): can numpy/pandas/Pillow run on the catalog python3.wasm? [CI-Node]
// node tests/py-libs.mjs PYWASM   (GitHub Actions only, .github/workflows/py-libs.yml)
// python3 imports the terminal functions of the page (inksoc.*); "not a tty" answers (item MAIN-RED)
const INKSOC_STUB = { tty_get: () => 1, tty_set: () => 1, tty_size: () => 1 };
import { WASI } from 'node:wasi';
import { readFileSync, writeFileSync, mkdtempSync, appendFileSync, openSync, closeSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const file = process.argv[2];
const dir = mkdtempSync(join(tmpdir(), 'pylibs-'));
const PROBE = `
import sys, time
print("ver", sys.version.split()[0], sys.platform)
import importlib.machinery as m
print("extsuffix", m.EXTENSION_SUFFIXES)
for mod in ("numpy", "pandas", "PIL", "_ctypes", "ctypes", "threading", "_multiprocessing"):
    try:
        __import__(mod); print("import", mod, "OK")
    except Exception as e:
        print("import", mod, "FAIL", type(e).__name__, str(e)[:60].replace("\\n", " "))
def t(name, fn):
    t0 = time.perf_counter(); fn(); print("t_%s %.0f" % (name, (time.perf_counter() - t0) * 1000), flush=True)
N = 1000000
def vec():
    a = list(range(N)); b = [x * 0.5 for x in a]; s = 0.0
    for x, y in zip(a, b): s += x * y + 1.0
t("pyvec", vec)
try:
    import zlib, struct
    from PIL import Image
    im = Image.new("RGB", (1024, 1024)); px = im.load()
    for y in range(0, 1024, 4):
        for x in range(1024): px[x, y] = (x & 255, y & 255, (x ^ y) & 255)
    im.save("/w/a.png")
    t("pil_open_resize", lambda: Image.open("/w/a.png").resize((256, 256), Image.LANCZOS).save("/w/b.png"))
    print("pil OK", Image.open("/w/b.png").size)
except Exception as e:
    print("pil FAIL", type(e).__name__, e)
`;
writeFileSync(join(dir, 'probe.py'), PROBE);
const mod = await WebAssembly.compile(readFileSync(file));
const o = join(dir, 'out.txt'); writeFileSync(o, ''); const fd = openSync(o, 'w');
const w = new WASI({ version: 'preview1', args: ['python3', '/w/probe.py'], env: { HOME: '/w' }, preopens: { '/w': dir }, stdout: fd, stderr: fd, returnOnExit: true });
const inst = await WebAssembly.instantiate(mod, { ...w.getImportObject(), inksoc: INKSOC_STUB });
const rc = w.start(inst); closeSync(fd);
const wasmOut = readFileSync(o, 'utf8');
console.log(wasmOut);

const NATIVE = `
import time, numpy as np
N = 1000000
a = np.arange(N); b = a * 0.5
t0 = time.perf_counter(); s = float((a * b + 1.0).sum()); print("native_numpy_ms %.1f" % ((time.perf_counter() - t0) * 1000))
print("arange_sum", np.arange(10).sum(), "numpy", np.__version__)
t0 = time.perf_counter()
x = list(range(N)); y = [v * 0.5 for v in x]; s = 0.0
for p, q in zip(x, y): s += p * q + 1.0
print("native_pyloop_ms %.0f" % ((time.perf_counter() - t0) * 1000))
`;
let nat = '';
try { writeFileSync(join(dir, 'n.py'), NATIVE); nat = execFileSync('python3', [join(dir, 'n.py')], { encoding: 'utf8' }); }
catch (e) { nat = 'native numpy FAIL ' + String(e.message).slice(0, 80); }
console.log(nat);

const g = (re, s) => (s.match(re) || [])[1];
const imp = (n) => (wasmOut.match(new RegExp('import ' + n + ' (OK|FAIL[^\\n]*)')) || [, '?'])[1];
const sum = ['=== SUMMARY ===', 'PY-LIBS measure [CI-Node]: catalog python3.wasm (CPython ' + g(/ver (\S+)/, wasmOut) + ') rc=' + rc,
  'size: ' + (statSync(file).size / 1048576).toFixed(1) + ' MB (with Pillow built in)',
  'import numpy: ' + imp('numpy'), 'import pandas: ' + imp('pandas'), 'import PIL: ' + imp('PIL'), 'import _ctypes: ' + imp('_ctypes') + ' (no dlopen)',
  'PIL 1024x1024 png open+LANCZOS resize to 256: ' + (g(/t_pil_open_resize (\d+)/, wasmOut) || '?') + ' ms',
  '1e6 vector op, pure-Python in wasm: ' + g(/t_pyvec (\d+)/, wasmOut) + ' ms; native CPython: ' + g(/native_pyloop_ms (\d+)/, nat) + ' ms; native numpy: ' + g(/native_numpy_ms ([\d.]+)/, nat) + ' ms (target a wasm numpy would approach, x2-4 slower [ESTIMADO])'];
console.log(sum.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum.join('\n') + '\n');
