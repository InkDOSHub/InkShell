# X86-NUDGE-PY garbage workload: builds and drops big lists, dicts and strings (lots of short-lived objects).
import sys
n = int(sys.argv[1]) if len(sys.argv) > 1 else 20
h = 0
for r in range(n):
    d = {str(i) + 'k': [i, i * 2, 'v' * (i % 50)] for i in range(20000)}
    s = ''.join(k for k in d if len(k) & 1)
    l = sorted(d.values(), key=lambda v: (v[1] % 97, v[0]))
    h = (h * 1000003 + len(s) + l[r % len(l)][0]) % 1000000007
    del d, s, l
print('gc', n, h)
