#!/bin/sh
# usage: wrun.sh [VAR=val ...] -- args ; runs wine64 under run-node in the chroot
W=/tmp/claude-0/s/811604267302/scratchpad/winesys
exec timeout ${T:-300} chroot $W env -i PATH=/usr/bin:/bin HOME=/tmp GUEST_WINEPREFIX=/tmp/pj GUEST_HOME=/tmp GUEST_PATH=/usr/bin:/bin GUEST_WINEDEBUG=-all GUEST_WINELOADERNOEXEC=1 STREAM=1 "$@"
