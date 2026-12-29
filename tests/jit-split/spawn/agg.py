import sys, re, statistics as st, collections as C
d = C.defaultdict(list)
for f in sys.argv[1:]:
    for l in open(f):
        m = re.match(r'SB (\d+) (\S+) (\S+) (\d+) (\d+)', l)
        if m: d[(m[2], m[3])].append(int(m[5]) / 1000)
vs = sorted({k[0] for k in d}, key=len); cs = sorted({k[1] for k in d})
for c in cs:
    b = st.median(d[(vs[0], c)])
    for v in vs:
        x = d[(v, c)]
        if not x: continue
        q = sorted(x); n = len(q)
        print('%-4s %-42s n=%3d median %8.1f ms  q1-q3 %7.1f-%7.1f  %+5.1f%%' % (c, v, n, st.median(x), q[n // 4], q[3 * n // 4], 100 * (st.median(x) / b - 1)))
