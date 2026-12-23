#!/usr/bin/env bash
# Item JIT2-JUMPS: seconds of four programs in the engine's own Node CLI, today's JIT2 against kwemu words, in turns.
#   time.sh DIR ROUNDS WORDS...   DIR as hops-prep.sh leaves it, plus trial.wasm (artifact unkernel-trial of jit-build.yml).
#   time.sh ~/h 5 kwemu.seats=12 kwemu.edges=1,kwemu.seats=12      KW_JIT_TAIL=0: without tail calls, as on the iPhone
# Needs Node 24. About 25 s per round and engine. Smaller is better.
cd "$1" || exit 1
rounds="$2"; shift 2
one() { # OUT WORDS COMMAND
  { echo 'export PATH=/bin:/usr/bin LANG=C.UTF-8 PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1'
    echo 'mount -t proc p /proc; mount -t tmpfs t /mnt'; echo "time $3"; echo 'poweroff -f'; } > "$1.in"
  timeout 110 node npm/package/dist/cli.mjs --kernel trial.wasm --distro none --no-net --mem 1024 --disk "$PWD/d.ext4:ro" \
    --append "console=hvc0 root=/dev/wda ro init=/bin/sh ${2//,/ }" --input "$(cat "$1.in")"$'\n' --stats > "$1.txt" 2>&1 || echo "failed $1"
}
rm -f T~*.txt
for ((r = 1; r <= rounds; r++)); do
  for w in kwemu.seats=16 "$@"; do
    one "T~sh~$w~$r" "$w" 'env N=75000 sh /tmp/loop.sh'
    one "T~gzip~$w~$r" "$w" 'sh -c "gzip -6 -n -c /tmp/c4 /tmp/c4 /tmp/c4 | cksum"'
    one "T~python3~$w~$r" "$w" 'python3 /tmp/w5.py 3'
    one "T~spawn~$w~$r" "$w" 'sh -c "i=0; while [ \$i -lt 400 ]; do /bin/busybox true; i=\$((i+1)); done"'
  done
done
python3 - "$rounds" kwemu.seats=16 "$@" <<'P'
import re, statistics as st, sys
rounds, words, bad = int(sys.argv[1]), sys.argv[2:], 0
print('=== SUMMARY ===')
print('seconds, median (range); smaller is better')
for p in ('sh', 'gzip', 'python3', 'spawn'):
    for w in words:
        t = [open(f'T~{p}~{w}~{r}.txt', errors='replace').read() for r in range(1, rounds + 1)]
        m = [re.search(r'real\s+(\d+)m\s+([\d.]+)s', x) for x in t]
        x = [60 * int(i[1]) + float(i[2]) for i in m if i]
        bad += len(m) - len(x)
        if x:
            print('%-8s %-32s %6.2f (%.2f-%.2f)' % (p, w, st.median(x), min(x), max(x)))
print('FAIL %d runs without a time' % bad if bad else 'OK')
sys.exit(bad > 0)
P
