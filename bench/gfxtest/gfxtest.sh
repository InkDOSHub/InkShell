#!/bin/sh
# SPDX-License-Identifier: MIT
# gfxtest: one command for the ?vkwin and ?jittail tests on a real device (unkernel.js puts it in /run, RAM, with either flag).
#   sh /run/gfxtest
# 1. a Vulkan load like a busy GZDoom frame (gfxload.c): "game" shows each frame before the next, as games do; "free" only submits.
#    The driver changes the window (how much may be on its way to the page) every half second, 256 KiB, 1, 2 and 4 MiB up to
#    ?vkwin, in an order that changes every round, so all meet the same heat and background work
# 2. GZDoom itself the same way, only when it is already installed and ?wl=1 is on; its settings and caches go to /run (RAM)
# 3. with ?jittail: guest CPU work that jumps a lot (shell, awk, grep loops); the same work, 9 times each, median
# Nothing is installed and nothing is written to the disk.
B=/bin/busybox D=/run/inksoc T=/run/gfxtest.d WAD=/usr/share/games/doom/freedoom2.wad
max=$($B sed -n 's/.* kw.vkwin=\([0-9]*\).*/\1/p' /proc/cmdline); wins=256
for w in 1 2 4; do [ "$w" -le "${max:-0}" ] && wins="$wins $((w * 1024))"; done
export PATH="$PATH:/usr/lib/kw/bin" KWVK_STATS=1 KWVK_WIN_AB="$wins"
unset KWVK_WIN; $B rm -rf $T; $B mkdir -p $T; game=
end() { $B pkill gfxload; [ -n "$game" ] && $B pkill gzdoom; $B rm -rf $T; }
trap 'end; exit 1' INT TERM
up() { $B cut -d' ' -f1 /proc/uptime | $B tr -d .; } # hundredths of a second
# turns -> a line per window: medians over its turns (the first round is warm-up; "done after", from the submit to the
# GPU being done, and "in flight", the submits sent in that time, are averages), and the rounds where it beat 256 KiB
turns() {
  $B awk -v name="$1" '
  function med(w, c,  a, i, j, t, m) { m = n[w]; for (i = 1; i <= m; i++) a[i] = v[w, c, i]
    for (i = 2; i <= m; i++) { t = a[i]; for (j = i - 1; j > 0 && a[j] > t; j--) a[j + 1] = a[j]; a[j + 1] = t } return m % 2 ? a[(m + 1) / 2] : (a[m / 2] + a[m / 2 + 1]) / 2 }
  function avg(w, c,  i, s) { for (i = 1; i <= n[w]; i++) s += v[w, c, i]; return s / n[w] }
  /^kwvk turn:/ { k++; if ($19 < 1 && !($19 == -1 && k > 4) || $7 < 1) next; w = $4; f = $7; i = ++n[w]
    v[w, 1, i] = $9 / f; v[w, 2, i] = $13 / f; v[w, 3, i] = $11 / f; v[w, 4, i] = $15 / f; v[w, 5, i] = $21; v[w, 6, i] = $23
    if ($19 > 0) { t[$19, w] = $9 / f; if ($19 > last) last = $19 } }
  END { split("256 1024 2048 4096", o, " "); if (!n[256]) { print name ": FAIL, no frames"; exit }
    base = med(256, 1)
    for (x = 1; x <= 4; x++) { w = o[x]; if (!n[w]) continue; m = med(w, 1); s = ""
      if (w != 256) { p = b = 0; for (r = 1; r <= last; r++) if (t[r, w] && t[r, 256]) { p++; if (t[r, w] < t[r, 256]) b++ }
        s = sprintf("; %+.0f%% time, better in %d of %d", (m / base - 1) * 100, b, p) }
      printf "%s %4d KiB: %.1f ms per frame, send %.1f, blocked %.1f, CPU %.1f, done after %.1f ms, %.1f in flight%s\n", name, w, m, med(w, 2), med(w, 3), med(w, 4), avg(w, 5), avg(w, 6), s } }' "$2"
}
echo "gfxtest: 1 to 3 minutes. Keep this page on the screen and do not touch it."
[ -e /proc/mounts ] && ! $B grep -q " /data " /proc/mounts && echo "(a test Linux in memory: your saved Linux is not used and not changed)"
echo "1/3 graphics load, about 45 s..."
nogpu=$($B cat $D/gfxgpu 2> /dev/null)
if [ -n "$nogpu" ]; then echo "skipped: $nogpu"; else
for i in 1 2; do $D/gfxload 27 present > $T/load 2> $T/game.err && break; $B tail -n 2 $T/load; $B sleep 2; done # once more: the first Vulkan program loads the renderer
$D/gfxload 18 > $T/load2 2> $T/free.err || $B tail -n 2 $T/load2
fi
if [ -n "$nogpu" ] || ! command -v gzdoom > /dev/null || [ ! -f $WAD ] || ! command -v wland > /dev/null || ! $B grep -q kw.wayland=1 /proc/cmdline; then echo "2/3 GZDoom: skipped (it needs the graphics, the game installed and ?wl=1)"
elif $B pidof gzdoom > /dev/null; then echo "2/3 GZDoom: skipped (it is already open: close it and run this again)"
else
  echo "2/3 GZDoom, about 1 minute (a window opens and closes by itself)..."; game=1; H=$T/home; $B mkdir -p $H
  wland env HOME=$H XDG_CONFIG_HOME=$H/.config XDG_DATA_HOME=$H/.local/share XDG_CACHE_HOME=$H/.cache XDG_STATE_HOME=$H/.local/state SDL_VIDEODRIVER=wayland \
    gzdoom -iwad $WAD -config $H/gzdoom.ini -savedir $H/save -width 640 -height 400 -nosound +vid_preferbackend 1 -playdemo demo1 > $T/gz.err 2>&1 &
  i=0; while [ $i -lt 75 ] && [ "$($B grep -ac '^kwvk turn' $T/gz.err)" -lt 56 ]; do $B sleep 1; i=$((i + 1)); done
  $B pkill gzdoom; $B sleep 1; $B pkill -9 gzdoom
fi
if [ -r $D/jittail ]; then
echo "3/3 processor work..."
$B awk 'BEGIN { for (i = 0; i < 6000; i++) print "line " i " foo" i % 7 "bar" i % 13 " x" i * 31 % 97 "yz" }' > $T/text
cpu() { # NAME COMMAND: median of 9
  n=$1; shift; r=; for i in 1 2 3 4 5 6 7 8 9; do s=$(up); "$@" > /dev/null; e=$(up); r="$r $(((e - s) * 10))"; done
  echo "cpu $n: $(echo $r | $B tr ' ' '\n' | $B sort -n | $B sed -n 5p) ms ($(echo $r))"
}
{ cpu shell $B sh -c 'i=0; while [ $i -lt 8000 ]; do i=$((i + 1)); case $i in *7) x=$i ;; esac; done'
  cpu awk $B awk 'BEGIN { for (i = 0; i < 20000; i++) { s = s + (i % 7) * 3; if (i % 100 == 0) a[i] = s } }'
  cpu grep $B grep -cE 'foo[0-3]bar(1|5|9)+ x.*[47]y' $T/text
  cpu sort $B sort -k3 $T/text; } > $T/cpu
else echo "3/3 processor work: not needed here (only with ?jittail=)"; fi
echo; echo "=== SUMMARY ==="
$B sed 's/^/page: /' $D/gfxpage
$B sed -n 's/^gpu /gpu: /p' $T/load 2> /dev/null
[ -r $D/jittail ] && $B cat $D/jittail
if [ -n "$nogpu" ]; then echo "load: did not run: $nogpu"; else turns game $T/game.err; turns free $T/free.err; fi
[ -n "$game" ] && turns gzdoom $T/gz.err
[ "$wins" = 256 ] && [ -z "$nogpu" ] && echo "(only the 256 KiB window: open the page with ?vkwin=4 for the others)"
[ -r $T/cpu ] && $B cat $T/cpu
# what worked, in one line
g=OK; if [ -n "$nogpu" ]; then g="did not run (no usable WebGPU)"; else for f in game free; do $B grep -q '^kwvk turn' $T/$f.err || { g=FAILED; $B cat $T/load $T/load2 $T/$f.err | $B grep -v '^kwvk' | $B tail -n 3; }; done; fi
[ -n "$game" ] && { $B grep -aq '^kwvk turn' $T/gz.err && g="$g, GZDoom OK" || g="$g, GZDoom FAILED"; }
c="not needed"; [ -r $T/cpu ] && { c=OK; [ "$($B grep -c '^cpu .*: [0-9]* ms' $T/cpu)" = 4 ] || c=FAILED; }
r=OK; case "$g $c" in *FAILED*|"did not run"*) r=PARTIAL ;; esac; case "$g $c" in FAILED*FAILED|"did not run"*FAILED|FAILED*needed|"did not run"*needed) r=FAIL ;; esac
echo "RESULT $r: graphics $g, processor $c"
echo "=== END ==="
end
