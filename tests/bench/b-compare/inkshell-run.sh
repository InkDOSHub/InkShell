#!/bin/sh
# Runs inside the InkShell VM (Alpine x86-64 on the committed engine.wasm): b.py, the same file as on unkernel.
# usage: sh /root/run.sh SCALES BUDGET
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export SCALES=${1:-0.05,0.25,1} BUDGET=${2:-300}
cd /root
echo "@@V arch $(uname -m)"
for p in python3 sh sort wc grep awk sed gzip tar find xargs tr sha256sum; do echo "@@V which $p=$(command -v $p 2>/dev/null || echo none)"; done
echo "@@V python $(python3 -c 'import sys,platform;print(sys.platform, platform.machine(), sys.version.split()[0])' 2>&1 | tail -1)"
echo "@@T begin:b"
python3 /root/b.py
echo "@@RC b $?"
echo "@@T end:b"
echo "@@T done"
