#!/usr/bin/env python3
# PY-NUMPY: the "python" of meson's cross file. Meson asks it (python_info.py) what the target interpreter looks like; this wraps the
# build machine's CPython and answers for the wasm32 CPython 3.13 (PY-SCI-313) whose headers are in $INK_PY_INC. Every other call is plain
# pass-through (numpy's code generators, tempita, Cython run on the build machine). env: INK_PY_REAL (build python), INK_PY_INC.
import json, os, subprocess, sys
real = os.environ['INK_PY_REAL']
a = sys.argv[1:]
if a and a[0].endswith('python_info.py'):
    d = json.loads(subprocess.run([real] + a, capture_output=True, text=True, check=True).stdout)
    inc = os.environ['INK_PY_INC']
    d['version'] = '3.13.9'
    d['variables'] = dict(d['variables'], EXT_SUFFIX='.so', SO='.so', INCLUDEPY=inc, py_version_short='3.13', py_version_nodot='313',
                          LIBPL='', LIBDIR='', Py_ENABLE_SHARED=0, LDLIBRARY='', LIBRARY='libpython3.13.a')
    d['is_pypy'] = False; d['is_venv'] = False; d['link_libpython'] = False
    d['suffix'] = '.so'; d['limited_api_suffix'] = '.so'
    print(json.dumps(d))
else:
    os.execv(real, [real] + a)
