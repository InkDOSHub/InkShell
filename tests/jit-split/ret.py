# Item JIT2-RET step 1: from ret.sh's files in this directory. Per program, per 1000 guest instructions (warm part: size 3 -
# size 1, median of 3): calls (BL, BLR, BLs folded into their block), RETs, RETs that leave the module, and the share of
# those a 16/32/64-entry return stack predicts (tools/jit2/stats/0003). Then the estimate of docs/briefs/JIT2-RET.md:
#   saved = RET exits x hit rate x ns per jump to another module (shape bench: 64 and 512 blocks, alu and load)
#   paid  = (calls + RETs) x ns per store in compiled code (shape bench: k_fall_st - k_fall_alu), a push at each call and
#           a check at each RET; a store with its SoftTLB check costs more than the push to a table in the cpu would
# as a share of the program's warm time in today's engine (ns per 1000 instructions: size 3 - size 1, median of 5).
import re, statistics as st
def words(f):
    m = re.search(r'\[KWWORDS\] (.*)', open(f, errors='replace').read())
    return [int(x) for x in m[1].split()] if m else None
HB = 11 + 192 + 2; CX = HB + 160; RS = HB + 140  # kwemu.zig Stats; jitcore.zig Cx (stats/0002), Rs (stats/0003)
OUT, IN = CX + 13, CX + 20; BL, RET, BLR = 3, 4, 6
NAMES = {'sh': 'sh loop', 'gz': 'gzip', 'py': 'python3 (w5)', 'gb': 'mGBA', 'rp': 'python3 (realbench)'}
SIZES = (16, 32, 64)
bad = 0

def secs(f):
    m = re.search(r'real\s+(\d+)m\s+([\d.]+)s', open(f, errors='replace').read())
    return 60 * int(m[1]) + float(m[2]) if m else None

# a run counts only if the program printed its result (realbench's Python step: once per run of report.py)
def ran(p, f, n):
    return p != 'rp' or open(f, errors='replace').read().count('pages 10 codes') == n

v = {}
for r in 'abc':
    try: t = open(f'shape-{r}.txt', errors='replace').read()
    except OSError: continue
    for k, ps in re.findall(r'^SH (\S+) (\d+) ps', t, re.M): v.setdefault(k, []).append(int(ps))
med = {k: st.median(x) for k, x in v.items()}
J = [(med[f'k_jump_{m}_{nb}'] - med[f'k_fall_{m}_{nb}']) * (5 * nb + 2) / (nb - 1) / 1000
     for nb in (64, 512) for m in ('alu', 'load') if f'k_jump_{m}_{nb}' in med and f'k_fall_{m}_{nb}' in med]
S = [(med[f'k_fall_st_{nb}'] - med[f'k_fall_alu_{nb}']) * (5 * nb + 2) / nb / 1000
     for nb in (8, 64) if f'k_fall_st_{nb}' in med and f'k_fall_alu_{nb}' in med]
if len(J) < 4 or len(S) < 2: bad += 1
J = J or [0]; S = S or [0]
print('=== SUMMARY ===')
print('JIT2-RET step 1: per 1000 guest instructions, warm, median of 3 (runs)')
print('ns per jump to another module %.1f-%.1f; ns per store in compiled code %.2f-%.2f (8 / 64 blocks)' % (min(J), max(J), min(S), max(S)))
res = {}
for p in NAMES:
    R = []
    for r in 'abc':
        try: a, b = words(f'out-{p}1-{r}.txt'), words(f'out-{p}3-{r}.txt')
        except OSError: a = b = None
        if not a or not b or not ran(p, f'out-{p}1-{r}.txt', 1) or not ran(p, f'out-{p}3-{r}.txt', 3): bad += 1; continue
        d = [y - x for x, y in zip(a, b)]
        if d[0] <= 0: bad += 1; continue
        k = d[0] / 1000; w = lambda i: d[1 + i] / k
        calls = w(OUT + BL) + w(IN + BL) + w(RS + 0) + w(OUT + BLR)
        rets, exits = w(OUT + RET), w(OUT + RET) - w(IN + RET)
        hits = [w(RS + 1 + n) - w(RS + 4 + n) for n in range(3)]
        if calls <= 0 or rets <= 0 or not all(0 <= w(RS + 1 + n) <= rets for n in range(3)): bad += 1; continue
        # RET exits (runs - stayed) swing from run to run: what stays depends on when modules got compiled (in the background),
        # and size 3 - size 1 can even go below 0. Their median is used. A run with no exits gives no hit rate; the rate is
        # capped at 1: a few stays miss statRetStay (hits - hit_stay above exits by 0.06% seen), so it reads a bit high.
        R.append([calls, rets, exits] + [min(1, h / exits) if exits > 0 else None for h in hits] + [d[0]])
    if not R: continue
    c = [st.median([y for y in x if y is not None] or [0]) for x in zip(*R)]
    calls, rets, exits, rate, icount = c[0], c[1], c[2], c[3:6], c[6]
    exits = max(exits, 0)
    warm = []
    for r in 'abcde':
        try: t1, t3 = secs(f'time-{p}1-{r}.txt'), secs(f'time-{p}3-{r}.txt')
        except OSError: t1 = t3 = None
        if t1 is None or t3 is None or t3 <= t1 or not ran(p, f'time-{p}1-{r}.txt', 1) or not ran(p, f'time-{p}3-{r}.txt', 3): bad += 1; continue
        warm.append(t3 - t1)
    if not warm: continue
    ns = st.median(warm) * 1e9 / (icount / 1000); spread = 100 * (max(warm) - min(warm)) / st.median(warm)
    print(NAMES[p])
    print('  calls %.2f  RETs %.2f  RET exits %.2f   (%s)' % (calls, rets, exits, ' / '.join('%.2f %.2f %.2f' % (x[0], x[1], x[2]) for x in R)))
    print('  hit rate of RET exits: ' + '  '.join('%d: %.0f%%' % (n, 100 * h) for n, h in zip(SIZES, rate)))
    print('  warm time %.0f ns per 1000 (run-to-run range %.1f%%)' % (ns, spread))
    for n, h in zip(SIZES, rate):
        lo = exits * h * min(J) - (calls + rets) * max(S); hi = exits * h * max(J) - (calls + rets) * min(S)
        print('  %2d entries: saved %.0f-%.0f ns, paid %.0f-%.0f ns, net %+.0f..%+.0f ns = %+.1f%%..%+.1f%% (bigger is better)' % (
            n, exits * h * min(J), exits * h * max(J), (calls + rets) * min(S), (calls + rets) * max(S), lo, hi, 100 * lo / ns, 100 * hi / ns))
    lo = exits * rate[2] * min(J) - (calls + rets) * max(S)
    res[p] = (100 * lo / ns, spread)
# the brief's rule, at 64 entries and the cautious end: go if python3 or sh gains more than its run-to-run range, and no
# program is predicted to lose more than 3%
go = any(res[p][0] > res[p][1] for p in ('sh', 'py', 'rp') if p in res) and all(x[0] >= -3 for x in res.values()) and len(res) == len(NAMES)
why = ', '.join('%s %+.1f%% vs range %.1f%%' % (p, x[0], x[1]) for p, x in res.items())
print('VERDICT %s (64 entries, cautious end: %s)' % ('GO' if go else 'NO-GO', why))
print('FAIL %d runs missing' % bad if bad else 'OK')
