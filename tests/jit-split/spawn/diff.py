import re, sys
HB = 11 + 192 + 2; GEN = HB + 192; JX = GEN + 40; CX = HB + 160
def get(f):
    t = open(f, errors='replace').read()
    w = [int(x) for x in re.search(r'\[KWWORDS\] (.*)', t)[1].split()]
    j = re.search(r'\[host\] jit: (\d+) compiled, (\d+) live \(max (\d+)\), (\d+) freed.*?(\d+) ms compiling (\d+) KiB', t)
    s = dict(re.findall(r'(\w+)=([\d.]+)', re.search(r'\[kwemu-stats\](.*)', t)[1]))
    fr = dict(re.findall(r'(\w+)=(\d+)', re.search(r'\[kwemu-free\](.*)', t)[1]))
    ex = dict(re.findall(r'(\w+)=(\d+)', re.search(r'\[kwemu-exits\](.*)', t)[1]))
    reals = re.findall(r'real\s+(\d+)m ([\d.]+)s', t)
    d = {'icount': w[0], 'compiles(GEN+10)': w[1 + GEN + 10], 'evictions(GEN+14)': w[1 + GEN + 14], 'to another module': w[1 + CX], 'back to run': w[1 + JX], 'handbacks': w[1 + JX + 1],
         'host modules compiled': int(j[1]), 'host freed': int(j[4]), 'host ms compiling': int(j[5]), 'host KiB': int(j[6]), 'live max': int(j[3])}
    d.update({'st.' + k: float(v) for k, v in s.items()}); d.update({'free.' + k: int(v) for k, v in fr.items()}); d.update({'exit.' + k: int(v) for k, v in ex.items()})
    d['time spawn s'] = 60 * int(reals[-1][0]) + float(reals[-1][1])
    return d
D = sys.argv[1]; vs = sys.argv[2:]
rows = {}
for v in vs:
    a, b = get(f'{D}/L200-{v}.txt'), get(f'{D}/L1200-{v}.txt')
    rows[v] = {k: (b[k] - a[k]) / 1000 for k in a}
keys = list(rows[vs[0]])
print('%-26s' % 'per spawn (1200-200)/1000' + ''.join('%22s' % v[:22] for v in vs))
for k in keys:
    print('%-26s' % k + ''.join('%22.3f' % rows[v][k] for v in vs))
