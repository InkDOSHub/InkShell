#!/bin/sh
# DX9 step 1: winefex-setup's trim keeps the Direct3D 9 / OpenGL files (KEEP, read from the script itself) and trims
# nothing when / has FULL_MB free. No network, no Wine: checks the list and the decision only.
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
echo "=== SUMMARY ==="
[ $fail = 0 ] && echo "OK trim-keep: kept $kept, trimmed $removed of $total; full from $FULL_MB MB free" || echo "FAIL trim-keep: $fail check(s) failed"
[ $fail = 0 ]
