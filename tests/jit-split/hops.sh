#!/usr/bin/env bash
# Item JIT-HOPS: runs the counting engine (tools/jit2/build.sh stats) in the engine's own Node CLI on three programs at size 1
# and size 3, three times; hops.py then prints jumps per 1000 guest instructions for the warm part (size 3 - size 1).
#   hops.sh DIR     DIR has: cli.mjs's package as npm/ (npm pack unkernel@0.3.0-261211-8c60aa6) patched to print kwemu's words
#                   (in printKwemuStats: `[KWWORDS] ${k.icount} ${k.words.join(" ")}`), stats.wasm, and d.ext4, an Alpine root
#                   with /tmp/loop.sh (raw-set.mjs, 600,000 replaced by $N), /tmp/c4 (4 MB of text) and /tmp/w5.py (words,
#                   queens, float loop, repeated argv[1] times).  Needs Node 24.
cd "$1" || exit 1
job() { # NAME COMMAND
  printf 'export PATH=/bin:/usr/bin LANG=C.UTF-8 PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1\nmount -t proc p /proc; mount -t tmpfs t /mnt\ntime %s\npoweroff -f\n' "$2" > in.txt
  timeout 280 node npm/package/dist/cli.mjs --kernel stats.wasm --distro none --no-net --mem 1024 --disk "$PWD/d.ext4:ro" \
    --append 'console=hvc0 root=/dev/wda ro init=/bin/sh' --input "$(cat in.txt)"$'\n' --stats > "out-$1.txt" 2>&1 || echo "$1 failed"
}
for r in a b c; do
  job sh1-$r 'env N=25000 sh /tmp/loop.sh'; job sh3-$r 'env N=75000 sh /tmp/loop.sh'
  job gz1-$r 'sh -c "gzip -6 -n -c /tmp/c4 | cksum"'; job gz3-$r 'sh -c "gzip -6 -n -c /tmp/c4 /tmp/c4 /tmp/c4 | cksum"'
  job py1-$r 'python3 /tmp/w5.py 1'; job py3-$r 'python3 /tmp/w5.py 3'
done
python3 "$OLDPWD/tests/jit-split/hops.py"
