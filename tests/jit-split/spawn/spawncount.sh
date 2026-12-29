#!/usr/bin/env bash
# spawncount.sh DIR KERNEL N OUT WORDS : N x busybox true under the stats/trial kernel in Node CLI
cd "$1"; k=$2; n=$3; out=$4; shift 4
printf 'export PATH=/bin:/usr/bin LANG=C.UTF-8\nmount -t proc p /proc; mount -t tmpfs t /mnt\ntime sh -c "i=0; while [ \\$i -lt %s ]; do /bin/busybox true; i=\\$((i+1)); done"\npoweroff -f\n' $n > $out.in
timeout 280 node npm/package/dist/cli.mjs --kernel $k --distro none --no-net --mem 1024 --disk "$PWD/d.ext4:ro" \
  --append "console=hvc0 root=/dev/wda ro init=/bin/sh $*" --input "$(cat $out.in)"$'\n' --stats > "$out.txt" 2>&1 || echo "$out failed"
