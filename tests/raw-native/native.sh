#!/bin/sh
# Item RAW-NATIVE (owner 21/12: "usar o jogo 'cru' para tentar alcançar nível nativo e descobrir o que está falhando").
# Runs inside an Alpine 3.24 aarch64 container on a native arm64 runner: the same gzdoom 4.14.2 and freedoom2 scenes as
# tests/perf-game.mjs (r-corr, r-demo, r-map07: default cvars, -nosound, 640x400, Vulkan), with lavapipe (CPU Vulkan) on Xvfb.
# Per scene, over 30 s after 15 s of warm-up: gzdoom CPU per frame, frames from Mesa's overlay layer (no_display, CSV),
# the CPU split by thread name (lavapipe/llvmpipe threads are the GPU's work here, so they are listed apart).
# Prints NATIVE lines, then -timedemo demo1 (gzdoom's own gametics/realtics/fps), then === SUMMARY ===.
set -u
IWAD=/usr/share/games/doom/freedoom2.wad
apk add -q gzdoom freedoom mesa-vulkan-swrast mesa-vulkan-layers vulkan-loader xvfb > /tmp/apk.txt 2>&1 || { tail -5 /tmp/apk.txt; echo "=== SUMMARY ==="; echo "RAW-NATIVE: FAIL (apk)"; exit 1; }
Xvfb :99 -screen 0 1280x900x24 > /tmp/xvfb.txt 2>&1 &
sleep 2
export DISPLAY=:99 SDL_VIDEODRIVER=x11
HZ=$(getconf CLK_TCK 2>/dev/null || echo 100)
echo "nproc $(nproc), CLK_TCK $HZ, $(uname -m), gzdoom $(apk info -e gzdoom >/dev/null && apk list -I gzdoom 2>/dev/null | cut -d' ' -f1)"
# per thread: comm and utime+stime (ticks)
threads() { for t in /proc/$1/task/*; do printf '%s\t%s\n' "$(cat $t/comm 2>/dev/null | tr ' ' _)" "$(cut -d' ' -f14,15 $t/stat 2>/dev/null | awk '{print $1+$2}')"; done; }
fails=0
for s in r-corr r-demo r-map07; do
  case $s in r-corr) a='-warp 1';; r-demo) a='-playdemo demo1';; r-map07) a='-warp 7';; esac
  rm -f /tmp/ov.csv
  VK_INSTANCE_LAYERS=VK_LAYER_MESA_overlay VK_LAYER_MESA_OVERLAY_CONFIG=no_display,output_file=/tmp/ov.csv,fps \
    gzdoom -iwad $IWAD -width 640 -height 400 -nosound +vid_preferbackend 1 $a > /tmp/gz-$s.log 2>&1 &
  pid=$!
  sleep 15
  r0=$(wc -l < /tmp/ov.csv 2>/dev/null || echo 0); threads $pid > /tmp/t0
  sleep 30
  r1=$(wc -l < /tmp/ov.csv 2>/dev/null || echo 0); threads $pid > /tmp/t1
  alive=$(kill -0 $pid 2>/dev/null && echo yes || echo no)
  kill $pid 2>/dev/null; sleep 2; kill -9 $pid 2>/dev/null
  # frames over the window: mean fps of the overlay rows written in it x 30 s
  fps=$(awk -F, -v a=$r0 -v b=$r1 'NR==1 { for (i = 1; i <= NF; i++) if ($i ~ /fps/) c = i; next } NR > a && NR <= b && c { s += $c; n++ } END { if (n) printf "%.1f", s / n; else print 0 }' /tmp/ov.csv 2>/dev/null)
  # thread deltas, grouped: gpu = lavapipe/llvmpipe workers, game = everything else
  awk -F'\t' -v hz=$HZ -v fps="$fps" -v s=$s -v alive=$alive '
    FNR == NR { b[$1] += $2; next } { e[$1] += $2 }
    END { for (k in e) { d = (e[k] - b[k]) / hz * 1000; if (d <= 0) continue; if (k ~ /llvmpipe|lavapipe|lvp|^lp|queue/) gpu += d; else game += d; list = list sprintf(" %s=%.0f", k, d / 30) }
          fr = fps * 30; printf "NATIVE %s | frames/s %s | game threads CPU %.1f ms/frame (smaller is better) | lavapipe CPU %.1f ms/frame | alive %s | per thread ms/s:%s\n", s, fps, fr ? game / fr : -1, fr ? gpu / fr : -1, alive, list }' /tmp/t0 /tmp/t1 | tee -a /tmp/native.txt
  [ "$fps" = 0 ] && { fails=$((fails + 1)); echo "overlay csv: $(head -3 /tmp/ov.csv 2>/dev/null | tr '\n' ' ')"; tail -5 /tmp/gz-$s.log; }
done
# gzdoom's own benchmark: every gametic rendered once
timeout 900 busybox time -f 'TIME user %U sys %S wall %e' gzdoom -iwad $IWAD -width 640 -height 400 -nosound +vid_preferbackend 1 -timedemo demo1 > /tmp/td.log 2>&1
grep -E 'gametics|TIME' /tmp/td.log | sed 's/^/TIMEDEMO /'
echo "=== SUMMARY ==="
cat /tmp/native.txt 2>/dev/null; grep -E 'gametics' /tmp/td.log | sed 's/^/TIMEDEMO /'
echo "RAW-NATIVE native arm64: $([ $fails = 0 ] && echo OK || echo FAIL) ($fails scenes without frames)"
