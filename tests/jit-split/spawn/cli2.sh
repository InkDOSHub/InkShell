#!/usr/bin/env bash
# cli2.sh KERNEL OUT LOOPN SPAWNN WORDS... : busybox sh loop (LOOPN) then busybox sh spawn (SPAWNN) in the Node CLI
S=/tmp/claude-0/s/811604267302/scratchpad/sp; cd $S/h; k=$1; out=$2; ln=$3; sn=$4; shift 4
{ echo 'export PATH=/bin:/usr/bin LANG=C.UTF-8'; echo 'mount -t proc p /proc; mount -t tmpfs t /mnt'
  [ "$ln" != 0 ] && echo "time env N=$ln sh /tmp/loop.sh"
  echo "time sh -c 'i=0; while [ \$i -lt $sn ]; do i=\$((i + 1)); /bin/busybox true; done; echo \$i'"
  echo 'poweroff -f'; } > $out.in
PATH=$S/n24/package/bin:$PATH timeout 600 node npm/package/dist/cli.mjs --kernel $k --distro none --no-net --mem 1024 --disk "$PWD/d.ext4:ro" \
  --append "console=hvc0 root=/dev/wda ro init=/bin/sh $*" --input "$(cat $out.in)"$'\n' --stats > "$out.txt" 2>&1 || echo "$out failed"
