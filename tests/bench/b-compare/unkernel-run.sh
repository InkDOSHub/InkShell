#!/bin/sh
# Runs inside the unkernel guest (Alpine 3.24 or Debian 13, aarch64), started by the CLI with --mount DIR:/work.
# usage: sh /work/unkernel-run.sh NAME SCALES BUDGET [BINDIR]    (writes /work/NAME.txt, then powers off)
# BINDIR (the "mixture"): a folder of WASI .wasm tools put first in PATH; the CLI runs with --wasi so kwwasi runs them
NAME=$1; export SCALES=${2:-0.05,0.25,1} BUDGET=${3:-300}; BIN=$4
OUT=/work/$NAME.txt
{
  echo "@@V arch $(uname -m)"
  if command -v apk >/dev/null 2>&1; then sudo apk add -q python3 >/dev/null 2>&1
  else sudo apt-get update -qq >/dev/null 2>&1; sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq python3 >/dev/null 2>&1; fi
  [ -n "$BIN" ] && export PATH="$BIN:$PATH" && echo "@@V wasi $(cat /proc/sys/fs/binfmt_misc/kwwasi 2>/dev/null | head -1 || echo no-binfmt)" && echo "@@V wasmtest $(echo b a | $BIN/sort 2>&1 | tr '\n' ' ')"
  for p in python3 sh sort wc grep awk sed gzip tar find xargs tr sha256sum; do echo "@@V which $p=$(command -v $p 2>/dev/null || echo none)"; done
  echo "@@V python $(python3 -c 'import sys,platform;print(sys.platform, platform.machine(), sys.version.split()[0])' 2>&1 | tail -1)"
  cd /tmp
  python3 /work/b.py
  echo "@@RC b $?"
  echo "@@T done"
} > "$OUT" 2>&1
sync
sudo poweroff
