#!/usr/bin/env bash
# Item JIT-HOPS: runs the counting engine (tools/jit2/build.sh stats) in the engine's own Node CLI on four programs (JIT2-WHERE
# added the Game Boy Advance one) at size 1
# and size 3, three times; hops.py then prints jumps per 1000 guest instructions for the warm part (size 3 - size 1).
#   hops.sh DIR     DIR as hops-prep.sh leaves it, plus stats.wasm.  Needs Node 24.
#                   ARGS='kwemu.seats=12' adds words to the kernel command line. RP=1 adds realbench's Python step (JIT2-RET).
here="$(cd "$(dirname "$0")" && pwd)"
cd "$1" || exit 1
job() { # NAME COMMAND
  printf 'export PATH=/bin:/usr/bin LANG=C.UTF-8 PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1\nmount -t proc p /proc; mount -t tmpfs t /mnt\ntime %s\npoweroff -f\n' "$2" > in.txt
  timeout 280 node npm/package/dist/cli.mjs --kernel stats.wasm --distro none --no-net --mem 1024 --disk "$PWD/d.ext4:ro" \
    --append 'console=hvc0 root=/dev/wda ro init=/bin/sh '"${ARGS:-}" --input "$(cat in.txt)"$'\n' --stats > "out-$1.txt" 2>&1 || echo "$1 failed"
}
for r in a b c; do
  job sh1-$r 'env N=25000 sh /tmp/loop.sh'; job sh3-$r 'env N=75000 sh /tmp/loop.sh'
  job gz1-$r 'sh -c "gzip -6 -n -c /tmp/c4 | cksum"'; job gz3-$r 'sh -c "gzip -6 -n -c /tmp/c4 /tmp/c4 /tmp/c4 | cksum"'
  job py1-$r 'python3 /tmp/w5.py 1'; job py3-$r 'python3 /tmp/w5.py 3'
  job gb1-$r '/tmp/lrhost /usr/lib/libretro/mgba_libretro.so /tmp/gba.rom 400'; job gb3-$r '/tmp/lrhost /usr/lib/libretro/mgba_libretro.so /tmp/gba.rom 1200'
  [ -n "${RP:-}" ] || continue # JIT2-RET: realbench's Python step, 1 and 3 times
  job rp1-$r 'sh -c "cd /mnt && busybox cp /tmp/access.log /tmp/report.py . && python3 report.py"' # /mnt: report.py writes report.json, / is read-only; busybox cp: no cp link
  job rp3-$r 'sh -c "cd /mnt && busybox cp /tmp/access.log /tmp/report.py . && python3 report.py && python3 report.py && python3 report.py"'
done
python3 "$here/hops.py"
