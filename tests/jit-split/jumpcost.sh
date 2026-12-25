#!/usr/bin/env bash
# Item JIT2-WHERE: cost of a taken jump in today's engine (DIR/engine.wasm), from shape.py's bench (built by hops-prep.sh into
# /tmp/shape): blocks of 5 instructions, each left by a taken jump (k_jump) or by a branch never taken (k_fall), in random
# order. ns per taken jump = (k_jump - k_fall) ps per instruction x (5 nb + 2) / (nb - 1) / 1000
# (nb - 1 more taken jumps per pass); 8 blocks fit one module (a jump
# inside a module), 512 do not (mostly jumps to another module). 3 runs, median. Smaller is better.
cd "$1" || exit 1
for r in a b c; do
  printf 'export PATH=/bin:/usr/bin\nmount -t proc p /proc\n/tmp/shape\npoweroff -f\n' > s.in
  timeout 280 node npm/package/dist/cli.mjs --kernel engine.wasm --distro none --no-net --mem 1024 --disk "$PWD/d.ext4:ro" \
    --append 'console=hvc0 root=/dev/wda ro init=/bin/sh' --input "$(cat s.in)"$'\n' > "shape-$r.txt" 2>&1 || echo "shape $r failed"
done
python3 - <<'P'
import re, statistics as st
v = {}
for r in 'abc':
    for k, ps in re.findall(r'^SH (\S+) (\d+) ps', open(f'shape-{r}.txt', errors='replace').read(), re.M): v.setdefault(k, []).append(int(ps))
print('=== SUMMARY ===')
print('ps per instruction, median of 3 (runs); ns per taken jump; smaller is better')
bad = 0
for nb in (8, 64, 512):
    for m in ('alu', 'load'):
        j, f = v.get(f'k_jump_{m}_{nb}'), v.get(f'k_fall_{m}_{nb}')
        if not j or not f: bad += 1; continue
        ns = (st.median(j) - st.median(f)) * (5 * nb + 2) / (nb - 1) / 1000
        print('%3d blocks %-4s  jump %5d (%s)  fall %5d (%s)  ns per taken jump %.1f' %
              (nb, m, st.median(j), ' '.join(map(str, j)), st.median(f), ' '.join(map(str, f)), ns))
print('FAIL %d shapes missing' % bad if bad else 'OK')
P
