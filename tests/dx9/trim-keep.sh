#!/bin/sh
# DX9 step 1: winefex-setup's trim keeps the Direct3D 9 / OpenGL files (KEEP, read from the script itself) and trims
# nothing when / has FULL_MB free. WINEFEX-RESTORE: an install whose kept files an older setup removed is not "done" and
# --files brings them back with apk fix. KWVK-7C follow-up: an install without libvulkan.so.1 (vulkan-loader, needed by
# DXVK) is not "done" either, and --files adds only that package (apk, df, uname, dl and wine are stubs, the root is a
# temp folder).
# No network, no Wine.
# usage (repository root): sh tests/dx9/trim-keep.sh      Ends with === SUMMARY ===.
S=overlay/usr/local/bin/winefex-setup; T=winefex/trim.txt; fail=0
ok() { if [ "$1" = 0 ]; then echo "OK   $2"; else echo "FAIL $2"; fail=$((fail + 1)); fi; }
KEEP=$(sed -n "s/^KEEP='\(.*\)'.*/\1/p" $S); FULL_MB=$(sed -n 's/^FULL_MB=\([0-9]*\).*/\1/p' $S)
[ -n "$KEEP" ] && [ -n "$FULL_MB" ]; ok $? "KEEP and FULL_MB found in $S (FULL_MB=$FULL_MB)"
total=$(wc -l < $T); kept=$(grep -cE "$KEEP" $T); removed=$(grep -cvE "$KEEP" $T)
want='aarch64-windows/d3d8thk.dll aarch64-windows/d3d9.dll aarch64-windows/ddraw.dll aarch64-windows/dxgi.dll
aarch64-windows/opengl32.dll aarch64-windows/wined3d.dll i386-windows/d3d8.dll i386-windows/d3d8thk.dll
i386-windows/d3d9.dll i386-windows/ddraw.dll i386-windows/dxgi.dll i386-windows/opengl32.dll i386-windows/wined3d.dll
/usr/lib/libLLVM.so.23.1 /usr/lib/libgallium-26.3.3.so'
got=$(grep -E "$KEEP" $T | sed 's|/usr/lib/wine/||' | sort | tr '\n' ' ' | sed 's/ $//')
want=$(echo $want | tr ' ' '\n' | sort | tr '\n' ' ' | sed 's/ $//')
[ "$got" = "$want" ]; ok $? "kept files are exactly the 13 Direct3D 8/9, DirectDraw, DXGI, WineD3D, OpenGL DLLs + libgallium + libLLVM (kept $kept)"
[ $((kept + removed)) = "$total" ] && [ "$removed" -gt 400 ]; ok $? "the rest is still trimmed ($removed of $total)"
grep -qE '^(.*/)?d3dx9_43\.dll$' $T && ! echo /usr/lib/wine/i386-windows/d3dx9_43.dll | grep -qE "$KEEP"; ok $? "d3dx9 stays in the trim on a small disk"
# the decision, copied from the script's case line and run with fake free sizes
dec=$(grep -m1 'case ${WINEFEX_FULL:-} in' $S)
[ -n "$dec" ]; ok $? "decision line found"
for c in '1000::0' '3999::0' '4000::1' '15000::1' '15000:0:0' '2000:1:1'; do
  free=${c%%:*}; r=${c#*:}; w=${r%%:*}; want_full=${r#*:}
  full=$(WINEFEX_FULL=$w free=$free FULL_MB=$FULL_MB sh -c "$dec; echo \$full")
  [ "$full" = "$want_full" ]; ok $? "free=$free MB WINEFEX_FULL='$w' -> full=$full (want $want_full)"
done
# ---- an older setup's install: .sha and the FEX DLLs there, the kept files removed
R=$(mktemp -d); B=$R/stub; L=$R/apk.log; W=$R/usr/lib/wine; D=$R/usr/local/share/winefex
mkdir -p $B $D $R/etc/apk $W/aarch64-windows $W/i386-windows
echo 'https://example.invalid/alpine/v3.24/main' > $R/etc/apk/repositories
cp $T $D/trim.txt
sed -n 's/^SHA=//p' $S > $D/.sha
for f in $W/aarch64-windows/xtajit.dll $W/aarch64-windows/libarm64ecfex.dll; do : > $f; done
kept_files=$(grep -E "$KEEP" $T)
for f in $kept_files; do mkdir -p $R${f%/*}; : > $R$f; done
: > $R/usr/lib/libvulkan.so.1
cat > $B/apk <<'STUB'
#!/bin/sh
echo "$*" >> $STUB_LOG
case "$*" in
  *--who-owns*) for a; do f=$a; done
    case $f in */libgallium*) echo mesa ;; */libLLVM*) echo llvm23-libs ;; *) echo wine ;; esac ;;
  fix*) for f in $(grep -E "$STUB_KEEP" $STUB_ROOT/usr/local/share/winefex/trim.txt); do : > $STUB_ROOT$f; done
        : > $STUB_ROOT/usr/lib/wine/i386-windows/d3dx9_43.dll ;;
  *vulkan-loader*) : > $STUB_ROOT/usr/lib/libvulkan.so.1 ;;
esac
STUB
printf '#!/bin/sh\necho aarch64\n' > $B/uname
printf '#!/bin/sh\necho h; echo "x 9 100 ${STUB_FREE} 1%% /"\n' > $B/df
printf '#!/bin/sh\nexit 0\n' > $B/wine
printf '#!/bin/sh\necho dl >> $STUB_LOG; exit 1\n' > $B/dl
chmod +x $B/*
run() { : > $L; out=$(PATH=$B:$PATH STUB_LOG=$L STUB_ROOT=$R STUB_KEEP="$KEEP" STUB_FREE=$1 WINEFEX_ROOT=$R sh $S --files 2>&1); r=$?; }
gone() { for f in $kept_files; do rm -f "$R$f"; done; }
fn=$(sed -n '/^fex_ok()/,/^files_ok()/p' $S)
files() { PATH=$B:$PATH sh -c "R=$R; W=$W/aarch64-windows; W32=$W/i386-windows; S=$D; SHA=$(cat $D/.sha); $fn; $1"; }
files files_ok; ok $? "complete install: files_ok is true"
run 2000; [ $r = 0 ] && [ -z "$out" ] && [ ! -s $L ]; ok $? "complete install: --files says and runs nothing"
rm "$R/usr/lib/libvulkan.so.1"; ! files files_ok && files fex_ok; ok $? "libvulkan.so.1 missing: files_ok is false"
run 2000
[ $r = 0 ] && grep -qx 'add --no-progress vulkan-loader' $L && ! grep -qE '^(fix|dl)' $L && [ "$(wc -l < $L)" = 1 ]
ok $? "libvulkan.so.1 missing: --files adds only vulkan-loader (exit $r)"
files files_ok; ok $? "libvulkan.so.1 missing: files_ok is true afterwards"
rm "$W/aarch64-windows/d3d9.dll"; ! files files_ok && files fex_ok; ok $? "d3d9.dll removed: files_ok is false (.sha still there)"
E=https://example.invalid/alpine/edge
for free in 2000 5000; do
  gone; run $free; t="free=$free MB"
  [ $r = 0 ] && echo "$out" | grep -q 'restoring Direct3D/OpenGL files removed by an older winefex-setup'; ok $? "$t: restore path chosen (exit $r)"
  grep -qx "fix --no-progress --reinstall --upgrade -X $E/main -X $E/community llvm23-libs mesa wine" $L
  ok $? "$t: apk fix from edge for llvm23-libs, mesa, wine"
  ! grep -qE '^(add|dl)' $L; ok $? "$t: nothing else installed or downloaded"
  files files_ok; ok $? "$t: files_ok is true afterwards"
  left=0; [ -f $W/i386-windows/d3dx9_43.dll ] && left=1
  want_left=0; [ $free -ge $FULL_MB ] && want_left=1
  [ $left = $want_left ]; ok $? "$t: d3dx9_43.dll left=$left (want $want_left)"
  rm -f "$W/i386-windows/d3dx9_43.dll"
done
gone; run 507
[ $r != 0 ] && echo "$out" | grep -q 'apk del wine' && ! grep -q '^fix' $L; ok $? "507 MB free: no apk fix, says what to do (exit $r)"
[ -n "$R" ] && rm -rf "${R:?}"
echo "=== SUMMARY ==="
[ $fail = 0 ] && echo "OK trim-keep: kept $kept, trimmed $removed of $total; full from $FULL_MB MB free" || echo "FAIL trim-keep: $fail check(s) failed"
[ $fail = 0 ]
