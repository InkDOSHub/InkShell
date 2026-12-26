# Item JIT-HOPS: jumps per 1000 guest instructions from hops.sh's output files in this directory; median of 3 runs.
import re, statistics as st
def words(f):
    return [int(x) for x in re.search(r'\[KWWORDS\] (.*)', open(f, errors='replace').read())[1].split()]
HB = 11 + 192 + 2; GEN = HB + 192; JX = GEN + 40; CX = HB + 160 # kwemu.zig Stats, jitcore.zig Jx, Cx (tools/jit2/stats for CX + 4 on)
ROWS = [('in the module', JX + 15), ('to another module (chained)', CX), ('back to run', JX), ('hand-backs', JX + 1), ('compiles', GEN + 10), ('evictions', GEN + 14),
    ('chained, through a terminator', CX + 12), ('left: a self-loop module', CX + 4), ('left: one block, closed', CX + 5), ('left: one block, open', CX + 6), ('left: region of 2-7, open', CX + 7),
    ('left: region of 8+, open', CX + 8), ('left: full region (16)', CX + 9), ('left: closed by bytes', CX + 10)]
# JIT2-WHERE (tools/jit2/stats/0002): branches by kind, leaving the module / staying in it (an indirect one counts in "left"
# when it runs, so left = runs - stayed for RET/BR/BLR, done below), taken side branches, SoftTLB checks
KINDS = ('B', 'B.cond', 'CBZ/TBZ', 'BL', 'RET', 'BR', 'BLR')
ROWS += [('left by ' + k, CX + 13 + i) for i, k in enumerate(KINDS)] + [('stayed by ' + k, CX + 20 + i) for i, k in enumerate(KINDS)]
ROWS += [('side branch taken, left', CX + 27), ('side branch taken, stayed', CX + 28), ('SoftTLB checks, read', CX + 29), ('SoftTLB checks, write', CX + 30)]
NAMES = [n for n, _ in ROWS]
import os
for p in ('sh', 'gz', 'py', 'gb', 'rp'):
    if not os.path.exists(f'out-{p}1-a.txt'): continue
    R = []
    for r in 'abc':
        a, b = words(f'out-{p}1-{r}.txt'), words(f'out-{p}3-{r}.txt')
        d = [y - x for x, y in zip(a, b)]; k = d[0] / 1000
        v = [d[1 + i] / k for _, i in ROWS]
        for kd in ('RET', 'BR', 'BLR'): v[NAMES.index('left by ' + kd)] -= v[NAMES.index('stayed by ' + kd)]
        R.append(v)
    print(p); [print('  %-34s %.2f   (%s)' % (n, st.median(c), ' '.join('%.2f' % x for x in c))) for (n, _), c in zip(ROWS, zip(*R))]
    # whole runs of size 3, boot included: what the engine compiled, and most modules alive at once
    line = r'\[host\] jit: (\d+) compiled, \d+ live \(max (\d+)\).*?(\d+) ms compiling (\d+) KiB'
    jit = [re.search(line, open(f'out-{p}3-{r}.txt', errors='replace').read()) for r in 'abc']
    names = ('modules compiled, whole run', 'modules alive, most', 'ms compiling', 'KiB compiled, whole run')
    if all(jit):
        for i, n in enumerate(names, 1):
            print('  %-34s %d   (%s)' % (n, st.median(int(j[i]) for j in jit), ' '.join(j[i] for j in jit)))
