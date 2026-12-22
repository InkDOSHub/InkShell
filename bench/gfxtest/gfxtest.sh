#!/bin/sh
# SPDX-License-Identifier: MIT
# gfxtest: one command for the ?vkwin and ?jittail tests on a real device (unkernel.js puts it in /run, RAM, with either flag).
#   sh /run/gfxtest
# 1. a Vulkan load like a busy GZDoom frame (gfxload.c), 24 s: the driver takes turns of 1 s with the 256 KiB window and the asked
#    one, so both meet the same heat and background work
# 2. GZDoom itself the same way, when it is already installed (it is never installed here), 30 s
# 3. guest CPU work that jumps a lot (shell, awk, grep loops), for the tail calls; the same work, 9 times each, median
# Nothing is installed and nothing is written to the disk.
B=/bin/busybox D=/run/inksoc T=/run/gfxtest.d WAD=/usr/share/games/doom/freedoom2.wad
export PATH="$PATH:/usr/lib/kw/bin" KWVK_STATS=1 KWVK_WIN_AB=1
unset KWVK_WIN; $B rm -rf $T; $B mkdir -p $T; game=
end() { $B pkill gfxload; [ -n "$game" ] && $B pkill gzdoom; $B rm -rf $T; }
trap 'end; exit 1' INT TERM
up() { $B cut -d' ' -f1 /proc/uptime | $B tr -d .; } # hundredths of a second
# turns -> one line: medians per window over the turns, and how many neighbouring pairs of turns agree. The first 3 are warm-up
turns() {
  $B awk -v name="$1" '
  function med(a, n,  i, j, t) { for (i = 2; i <= n; i++) { t = a[i]; for (j = i - 1; j > 0 && a[j] > t; j--) a[j + 1] = a[j]; a[j + 1] = t } return n ? (n % 2 ? a[(n + 1) / 2] : (a[n / 2] + a[n / 2 + 1]) / 2) : 0 }
  /^kwvk turn:/ { if (++k <= 3 || $7 < 1) next; w = $4; f = $7; m = $9 / f
    if (!(w in n)) n[w] = 0; i = ++n[w]; if (w == 256) { a1[i] = m; b1[i] = $11 / f; c1[i] = $15 / f; s1[i] = $13 / f } else { big = w; a2[i] = m; b2[i] = $11 / f; c2[i] = $15 / f; s2[i] = $13 / f }
    if (pw && pw != w) { pairs++; if ((w == 256) == (m > pm)) better++ } pw = w; pm = m }
  function row(w, x, y, z, v) { printf "%s window %5d KiB: %.1f ms per frame (%.1f fps), send %.1f ms, blocked %.1f ms, CPU %.1f ms, %d turns\n", name, w, x, x ? 1000 / x : 0, v, y, z, n[w] }
  END { if (n[256]) row(256, med(a1, n[256]), med(b1, n[256]), med(c1, n[256]), med(s1, n[256]))
    if (big) { row(big, med(a2, n[big]), med(b2, n[big]), med(c2, n[big]), med(s2, n[big]))
      printf "%s: %d KiB against 256 KiB: %+.1f%% time per frame (less is better), faster in %d of %d pairs of turns\n", name, big, (med(a2, n[big]) / med(a1, n[256]) - 1) * 100, better, pairs }
    else if (n[256]) print name ": only the 256 KiB window (open the page with ?vkwin=4 for the other one)"
    else print name ": FAIL, no frames" }' "$2"
}
echo "gfxtest: 1 to 3 minutes. Keep this page on the screen and do not touch it."
[ -e /proc/mounts ] && ! $B grep -q " /data " /proc/mounts && echo "(a test Linux in memory: your saved Linux is not used and not changed)"
echo "1/3 graphics load, 25 s..."
nogpu=$($B cat $D/gfxgpu 2> /dev/null)
if [ -n "$nogpu" ]; then echo "skipped: $nogpu"; else
for i in 1 2; do $D/gfxload 24 > $T/load 2> $T/load.err && break; $B tail -n 2 $T/load; $B sleep 2; done # once more: the first Vulkan program loads the renderer
fi
if [ -z "$nogpu" ] && command -v gzdoom > /dev/null && [ -f $WAD ] && command -v wland > /dev/null && [ -n "$KW_WAYLAND$WAYLAND_DISPLAY" -o "$($B grep -c kw.wayland=1 /proc/cmdline)" = 1 ]; then
  echo "2/3 GZDoom, about 40 s (a window opens and closes by itself)..."; game=1
  wland env SDL_VIDEODRIVER=wayland gzdoom -iwad $WAD -width 640 -height 400 -nosound +vid_preferbackend 1 -playdemo demo1 > $T/game 2>&1 &
  i=0; while [ $i -lt 60 ] && [ "$($B grep -ac '^kwvk turn' $T/game)" -lt 30 ]; do $B sleep 1; i=$((i + 1)); done
  $B pkill gzdoom; $B sleep 1; $B pkill -9 gzdoom
else echo "2/3 GZDoom: skipped (it needs the graphics, the game installed and ?wl=1)"; fi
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
echo; echo "=== SUMMARY ==="
$B sed 's/^/page: /' $D/gfxpage
$B sed -n 's/^gpu /gpu: /p' $T/load 2> /dev/null
if [ -r $D/jittail ]; then $B cat $D/jittail; else echo "wasm tail calls: not asked (?jittail=)"; fi
if [ -n "$nogpu" ]; then echo "load: did not run: $nogpu"; else turns load $T/load.err; fi
[ -n "$game" ] && turns gzdoom $T/game
$B cat $T/cpu
# what worked, in one line
g=OK; if [ -n "$nogpu" ]; then g="did not run (no usable WebGPU)"; elif ! $B grep -q '^kwvk turn' $T/load.err; then g=FAILED; $B cat $T/load $T/load.err | $B grep -v '^kwvk' | $B tail -n 3; fi
c=OK; [ "$($B grep -c '^cpu .*: [0-9]* ms' $T/cpu)" = 4 ] || c=FAILED
r=PARTIAL; [ "$g$c" = OKOK ] && r=OK; [ "$g" != OK ] && [ "$c" != OK ] && r=FAIL
echo "RESULT $r: graphics $g, processor $c"
echo "=== END ==="
end
