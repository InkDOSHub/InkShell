# Item JIT2-WHERE: shares of the warm time (samples of size 3 - size 1) from prof.sh's profiles in this directory; median of 3.
# Leaf frame decides: compiled guest code = a wasm module other than the kernel; compile = any frame under Jit(...).install,
# or V8's Module/Instance/compile/instantiate; kw_run = kw_run and the interpreter (a64.*exec*, a64.decode); idle is dropped.
import glob, json, statistics as st, sys
CATS = ('compiled guest code', 'kw_run + interpreter', 'compile', 'rest (kernel, V8, GC, JS)')
def split(d):
    f = glob.glob(f'{d}/*.cpuprofile')
    if not f: return None
    p = json.load(open(max(f, key=lambda x: len(open(x).read()))))
    nodes = {n['id']: n for n in p['nodes']}; par = {c: n['id'] for n in p['nodes'] for c in n.get('children', [])}
    memo = {}
    def cat(i):
        if i in memo: return memo[i]
        cf = nodes[i]['callFrame']; fn, url = cf['functionName'], cf['url']; x, c = i, None
        if fn == '(idle)': c = -1
        elif url.startswith('wasm://wasm/') and 'vmlinux' not in url: c = 0
        else:
            while x is not None:
                g = nodes[x]['callFrame']['functionName']
                if 'jitcore.Jit(' in g or g in ('Module', 'Instance', 'compile', 'instantiate'): c = 2; break
                x = par.get(x)
            if c is None: c = 1 if fn == 'kw_run' or fn.startswith('.La64.') and ('exec' in fn or 'decode' in fn) else 3
        memo[i] = c; return c
    n = [0] * 4
    for s in p['samples']:
        c = cat(s)
        if c >= 0: n[c] += 1
    return n
bad = 0
print('=== SUMMARY ===')
print('share of the warm time (size 3 - size 1, cpu-prof samples), median of 3 (runs)')
for p in ('sh', 'gz', 'py', 'gb'):
    R = []
    for r in 'abc':
        a, b = split(f'prof-{p}1-{r}'), split(f'prof-{p}3-{r}')
        if not a or not b: bad += 1; continue
        d = [max(y - x, 0) for x, y in zip(a, b)]; t = sum(d) or 1
        R.append([100 * v / t for v in d])
    if not R: continue
    print(p); [print('  %-28s %5.1f%%   (%s)' % (n, st.median(c), ' '.join('%.1f' % x for x in c))) for n, c in zip(CATS, zip(*R))]
print('FAIL %d runs without a profile' % bad if bad else 'OK')
sys.exit(bad > 0)
