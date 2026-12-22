# Item JIT-HOPS: jumps per 1000 guest instructions from hops.sh's output files in this directory; median of 3 runs.
import re, statistics as st
def words(f):
    return [int(x) for x in re.search(r'\[KWWORDS\] (.*)', open(f, errors='replace').read())[1].split()]
HB = 11 + 192 + 2; GEN = HB + 192; JX = GEN + 40; CX = HB + 160 # kwemu.zig Stats, jitcore.zig Jx, Cx (tools/jit2/stats for CX + 4 on)
ROWS = [('in the module', JX + 15), ('to another module (chained)', CX), ('back to run', JX), ('hand-backs', JX + 1), ('compiles', GEN + 10), ('evictions', GEN + 14),
    ('chained, through a terminator', CX + 12), ('left: a self-loop module', CX + 4), ('left: one block, closed', CX + 5), ('left: one block, open', CX + 6), ('left: region of 2-7, open', CX + 7),
    ('left: region of 8+, open', CX + 8), ('left: full region (16)', CX + 9), ('left: closed by bytes', CX + 10)]
for p in ('sh', 'gz', 'py'):
    R = []
    for r in 'abc':
        a, b = words(f'out-{p}1-{r}.txt'), words(f'out-{p}3-{r}.txt')
        d = [y - x for x, y in zip(a, b)]; k = d[0] / 1000
        R.append([d[1 + i] / k for _, i in ROWS])
    print(p); [print('  %-34s %.2f   (%s)' % (n, st.median(c), ' '.join('%.2f' % x for x in c))) for (n, _), c in zip(ROWS, zip(*R))]
