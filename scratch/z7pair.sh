S=/tmp/claude-0/s/811604267302/scratchpad
for i in 1; do for d in /home/user/InkShell-bs $S/before; do
  r=$(cd $d && PW=/opt/node22/lib/node_modules/playwright X86_7Z=$S/7z/7zzs timeout 1500 node x86jit/m3-7zip.mjs 2>&1 | grep -E "\| b: x86run rating|\| b: qemu rating" | tr '\n' ' ')
  echo "$(basename $d) $r"
done; done
