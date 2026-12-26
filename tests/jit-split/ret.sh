#!/usr/bin/env bash
# Item JIT2-RET step 1: would a return-prediction stack pay? Counts from the counting engine (tools/jit2/stats/0003: a simulated
# 16/32/64-entry stack), the price of a jump and of a store in compiled code (shape bench), and the warm time of each program in
# today's engine; ret.py prints the estimate and the go / no-go of docs/briefs/JIT2-RET.md.
#   ret.sh DIR     DIR as hops-prep.sh leaves it, plus stats.wasm and engine.wasm.  Needs Node 24.
here="$(cd "$(dirname "$0")" && pwd)"
RP=1 bash "$here/hops.sh" "$1" > "$1/hops.txt"
bash "$here/jumpcost.sh" "$1" > "$1/jump.txt"
cd "$1" || exit 1
job() { # NAME COMMAND: today's engine, the guest's own `time`
  printf 'export PATH=/bin:/usr/bin LANG=C.UTF-8 PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1\nmount -t proc p /proc; mount -t tmpfs t /mnt\ntime %s\npoweroff -f\n' "$2" > in.txt
  timeout 280 node npm/package/dist/cli.mjs --kernel engine.wasm --distro none --no-net --mem 1024 --disk "$PWD/d.ext4:ro" \
    --append 'console=hvc0 root=/dev/wda ro init=/bin/sh' --input "$(cat in.txt)"$'\n' > "time-$1.txt" 2>&1 || echo "$1 failed"
}
for r in a b c d e; do
  job sh1-$r 'env N=25000 sh /tmp/loop.sh'; job sh3-$r 'env N=75000 sh /tmp/loop.sh'
  job gz1-$r 'sh -c "gzip -6 -n -c /tmp/c4 | cksum"'; job gz3-$r 'sh -c "gzip -6 -n -c /tmp/c4 /tmp/c4 /tmp/c4 | cksum"'
  job py1-$r 'python3 /tmp/w5.py 1'; job py3-$r 'python3 /tmp/w5.py 3'
  job gb1-$r '/tmp/lrhost /usr/lib/libretro/mgba_libretro.so /tmp/gba.rom 400'; job gb3-$r '/tmp/lrhost /usr/lib/libretro/mgba_libretro.so /tmp/gba.rom 1200'
  job rp1-$r 'sh -c "cd /mnt && busybox cp /tmp/access.log /tmp/report.py . && python3 report.py"' # /mnt: report.py writes report.json, / is read-only; busybox cp: no cp link
  job rp3-$r 'sh -c "cd /mnt && busybox cp /tmp/access.log /tmp/report.py . && python3 report.py && python3 report.py && python3 report.py"'
done
cat hops.txt jump.txt
python3 "$here/ret.py"
