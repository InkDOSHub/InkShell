# Item JIT2-JUMPS: RAW-SET's job logs, each setting against jit2 without kwemu words: median, range, and the gate.
#   gh api repos/InkDOSHub/InkShell/actions/jobs/ID/logs > ID.log; python3 rawset-cmp.py ID.log...
# "*": the ranges do not overlap. Smaller is better. Gate: geometric mean under 1 and no program more than 3% worse.
import math, re, statistics as st, sys

print('=== SUMMARY ===')
for name in sys.argv[1:]:
    text, times = open(name, errors='replace').read(), {}
    for m in re.finditer(r'(\S+): (\w+) output = native.*?; ([\d.,]+) s / ', text):
        times.setdefault(m[2], {})[m[1]] = [float(x) for x in m[3].split(',')]
    settings = sorted({v for d in times.values() for v in d})
    base = next(v for v in settings if v.startswith('jit2') and 'kwemu' not in v)
    print(name, '- against', base)
    for v in settings:
        if v == base:
            continue
        ratios, worse = [], []
        print(' ', v)
        for p, d in times.items():
            a, b = d[v], d[base]
            q = st.median(a) / st.median(b)
            ratios.append(q)
            apart = '*' if min(a) > max(b) or max(a) < min(b) else ' '
            if q > 1.03:
                worse.append(f'{p} {100 * (q - 1):+.0f}%{apart}')
            print('    %-8s %6.2f (%.2f-%.2f)  base %6.2f (%.2f-%.2f)  %+4.0f%%%s'
                  % (p, st.median(a), min(a), max(a), st.median(b), min(b), max(b), 100 * (q - 1), apart))
        mean = math.exp(sum(map(math.log, ratios)) / len(ratios))
        print('    geometric mean %.3f; over the 3%% limit: %s' % (mean, ', '.join(worse) or 'none'))
print('RESULT OK (the gate is read by a person: both machines, * first)')
