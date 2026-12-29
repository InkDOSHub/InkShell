# per variant and command: median of all measures, and per-round medians (min / median / max, stdev, n rounds) in ms
import sys, re, statistics as st, collections as C
d = C.defaultdict(lambda: C.defaultdict(list))
for f in sys.argv[1:]:
    for l in open(f):
        m = re.match(r'SB (\d+) (\S+) (\S+) (\d+) (\d+)', l)
        if m: d[(m[2], m[3])][(f, int(m[1]))].append(int(m[5]) / 1000)
vs = sorted({k[0] for k in d}, key=len); cs = sorted({k[1] for k in d})
for c in cs:
    if c == 'S': continue
    base = None
    for v in vs:
        if (v, c) not in d: continue
        rr = [st.median(x) for x in d[(v, c)].values()]; allx = [y for x in d[(v, c)].values() for y in x]
        m = st.median(allx); base = base or m
        print('%-3s %-40s all n=%3d median %7.0f ms %+5.1f%% | per-round medians: n=%2d min %7.0f med %7.0f max %7.0f sd %5.0f'
              % (c, v.split('@')[1] if '@' in v else v, len(allx), m, 100 * (m / base - 1), len(rr), min(rr), st.median(rr), max(rr), st.stdev(rr) if len(rr) > 1 else 0))
