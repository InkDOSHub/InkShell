#!/usr/bin/env python3
"""bench_ios.py: the same small Python benchmark on InkShell and on a native iOS shell (item BENCH-IOS).

Run it with the same file on both, on the same device, then compare the lines:
  a-Shell (native Python on iOS):  python3 bench_ios.py
  InkShell (Python in WebAssembly): apk add python3 && python3 bench_ios.py
Only the Python standard library; files are written in the current folder and removed at the end.
Each line: task, seconds (best of the repeats), and a rate where it means something.
"""
import hashlib, os, platform, random, sys, time, zlib

MB = 1 << 20
REPS = 2  # best of 2: the first run also warms caches


def best(fn):
    t = None
    for _ in range(REPS):
        t0 = time.perf_counter()
        fn()
        d = time.perf_counter() - t0
        t = d if t is None or d < t else t
    return t


def loop():  # interpreter speed: plain Python arithmetic
    s = 0
    for i in range(3_000_000):
        s += i * i % 7
    return s


data = random.Random(1).randbytes(32 * MB) if hasattr(random.Random, 'randbytes') else os.urandom(32 * MB)
lines = [b'line %d %d\n' % (i, (i * 7919) % 100003) for i in range(400_000)]
text = b''.join(lines)
rnd = random.Random(3)
nums = [rnd.random() for _ in range(1_000_000)]
PATH = 'bench_ios.tmp'


def sha():
    hashlib.sha256(data).hexdigest()  # 32 MB, C code inside Python


def comp():
    zlib.compress(text, 6)  # ~5 MB of text


def sort():
    sorted(nums)  # 1 million floats


def write():
    with open(PATH, 'wb') as f:
        for _ in range(4):
            f.write(data)  # 128 MB
        f.flush()
        os.fsync(f.fileno())


def read():
    with open(PATH, 'rb') as f:
        while f.read(4 * MB):
            pass


def spawn():  # starting small programs (shell work)
    for _ in range(20):
        os.system('true')


rows = []
for name, fn, size in [('python loop 3M', loop, 0), ('sha256 32 MB', sha, 32), ('zlib -6 %.1f MB text' % (len(text) / MB), comp, len(text) / MB),
                       ('sort 1M floats', sort, 0), ('write 128 MB + fsync', write, 128), ('read 128 MB', read, 128), ('20 x os.system(true)', spawn, 0)]:
    try:
        t = best(fn)
        rows.append((name, t, size / t if size else None))
    except Exception as e:  # a shell without os.system or a full disk: say so, go on
        rows.append((name, None, str(e)[:40]))
    print('.', end='', flush=True)
try:
    os.remove(PATH)
except OSError:
    pass
print()
print('=== BENCH-IOS === python %s on %s (%s)' % (platform.python_version(), platform.system(), platform.machine()))
for name, t, rate in rows:
    if t is None:
        print('%-24s  FAIL  %s' % (name, rate))
    else:
        print('%-24s %8.3f s%s' % (name, t, '  %7.1f MB/s' % rate if rate else ''))
print('copy these lines into the chat (one block from a-Shell, one from InkShell)')
