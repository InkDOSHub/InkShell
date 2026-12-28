# X86-NUDGE-PY CPU workload: pure-Python integer loops, function calls and attribute access (pystone-like), little garbage.
import sys
class P:
    __slots__ = ('a', 'b')
    def __init__(s, a, b):
        s.a = a
        s.b = b
def step(p, i):
    p.a = (p.a * 31 + i) & 0xFFFFFFF
    p.b ^= p.a >> 3
    return p.a & 7
n = int(sys.argv[1]) if len(sys.argv) > 1 else 300000
p, acc = P(1, 2), 0
for i in range(n):
    acc += step(p, i)
    if acc & 1:
        acc += 3
print('cpu', n, acc, p.a, p.b)
