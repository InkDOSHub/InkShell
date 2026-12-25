# Compare a native step trace with an emulator step trace (same format: rip, 16 regs, flags in hex).
# On a rip divergence it reports it and resynchronises at the nearest common rip. Register differences are
# reported unless both values look like stack addresses. usage: tracediff.py native emu [maxRegDiffs] [maxDivergences]
import sys
def load(p): return [l.split() for l in open(p) if l.strip()]
a = load(sys.argv[1]); b = load(sys.argv[2])
maxr = int(sys.argv[3]) if len(sys.argv) > 3 else 5; maxd = int(sys.argv[4]) if len(sys.argv) > 4 else 5
names = 'rip rax rcx rdx rbx rsp rbp rsi rdi r8 r9 r10 r11 r12 r13 r14 r15 flags'.split()
stk = lambda v: v >= 0x7ff000000000 or 0x10000000 <= v < 0x10400000
i = j = 0; shownr = shownd = 0; resync = False
while i < len(a) and j < len(b):
    if a[i][0] != b[j][0]:
        print('RIP DIVERGES native step %d %s (prev %s) / emu step %d %s (prev %s)' % (i, a[i][0], a[i-1][0], j, b[j][0], b[j-1][0]))
        shownd += 1
        if shownd >= maxd: break
        best = None
        for d in range(1, 40000):
            for x in range(0, d + 1):
                ii, jj = i + x, j + d - x
                if ii < len(a) and jj < len(b) and a[ii][0] == b[jj][0] and a[ii+1:ii+4] and [r[0] for r in a[ii:ii+8]] == [r[0] for r in b[jj:jj+8]]:
                    best = (ii, jj); break
            if best: break
        if not best: print('no resync'); break
        print('  resync at native %d / emu %d rip %s' % (best[0], best[1], a[best[0]][0])); i, j = best; resync = True
        continue
    if not resync:
        for k in range(1, 18):
            xv, yv = int(a[i][k], 16), int(b[j][k], 16)
            if k == 17: xv &= 0x8d5; yv &= 0x8d5
            if xv != yv and not (stk(xv) and stk(yv)) and shownr < maxr:
                print('step %d rip %s: %s native %x emu %x' % (j, a[i][0], names[k], xv, yv)); shownr += 1
    i += 1; j += 1
print('compared up to native %d / emu %d' % (i, j))
