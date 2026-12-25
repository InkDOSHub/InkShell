#!/usr/bin/env bash
# Item JIT2-WHERE: where the warm time goes in today's engine (not the counting one): node --cpu-prof of four programs at
# size 1 and size 3, three times; prof.py splits the samples (size 3 - size 1) into compiled guest code / kw_run (with the
# interpreter) / compile / rest.
#   prof.sh DIR     DIR as hops-prep.sh leaves it, plus engine.wasm (vendor/unkernel-jit2/unkernel.wasm).  Needs Node 24.
here="$(cd "$(dirname "$0")" && pwd)"
cd "$1" || exit 1
job() { # NAME COMMAND
  printf 'export PATH=/bin:/usr/bin LANG=C.UTF-8 PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1\n%s\ntime %s\npoweroff -f\n' \
    'mount -t proc p /proc; mount -t tmpfs t /mnt' "$2" > in.txt
  rm -rf "prof-$1"
  timeout 280 node --cpu-prof --cpu-prof-dir="prof-$1" npm/package/dist/cli.mjs --kernel engine.wasm --distro none --no-net --mem 1024 \
    --disk "$PWD/d.ext4:ro" --append 'console=hvc0 root=/dev/wda ro init=/bin/sh' --input "$(cat in.txt)"$'\n' > "prof-$1.txt" 2>&1 || echo "$1 failed"
}
for r in a b c; do
  job sh1-$r 'env N=25000 sh /tmp/loop.sh'; job sh3-$r 'env N=75000 sh /tmp/loop.sh'
  job gz1-$r 'sh -c "gzip -6 -n -c /tmp/c4 | cksum"'; job gz3-$r 'sh -c "gzip -6 -n -c /tmp/c4 /tmp/c4 /tmp/c4 | cksum"'
  job py1-$r 'python3 /tmp/w5.py 1'; job py3-$r 'python3 /tmp/w5.py 3'
  job gb1-$r '/tmp/lrhost /usr/lib/libretro/mgba_libretro.so /tmp/gba.rom 400'; job gb3-$r '/tmp/lrhost /usr/lib/libretro/mgba_libretro.so /tmp/gba.rom 1200'
done
python3 "$here/prof.py"
