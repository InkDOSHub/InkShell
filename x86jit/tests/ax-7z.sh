# usage: ax.sh MODE  — 7zzs a -mmt1 / x on in.txt, native vs emulator, compare text and bytes
D=${D:?set D to the folder with 7zzs and ax/in.txt}; R=$(cd "$(dirname "$0")/.." && pwd)/run-node.mjs
cd $D/ax && rm -rf nat emu && mkdir -p nat emu && cp in.txt nat/ && cp in.txt emu/ && touch -r in.txt nat/in.txt emu/in.txt
(cd nat && env -i $D/7zzs a -mmt1 t.7z in.txt > a.out)
(cd emu && MODE=$1 OUTDIR=$D/ax/emu/o timeout 900 node $R $D/7zzs a -mmt1 t.7z in.txt > a.out 2> a.err; tail -c 400 a.err; echo)
cmp nat/t.7z emu/o/t.7z && echo "ARCHIVE BYTES SAME" ; diff nat/a.out emu/a.out > /dev/null && echo "A TEXT SAME" || diff nat/a.out emu/a.out | head
# extract: emulator extracts the NATIVE archive, native extracts the EMULATOR archive
mkdir -p emux natx && cp nat/t.7z emux/ && cp emu/o/t.7z natx/
(cd natx && env -i $D/7zzs x -y -oout t.7z > x.out)
(cd emux && MODE=$1 OUTDIR=$D/ax/emux/o timeout 900 node $R $D/7zzs x -y -oout t.7z > x.out 2> x.err; tail -c 300 x.err; echo)
cmp natx/out/in.txt in.txt && cmp emux/o/out/in.txt in.txt && echo "EXTRACTED BYTES SAME (both ways)"
diff natx/x.out emux/x.out > /dev/null && echo "X TEXT SAME" || diff natx/x.out emux/x.out | head
(cd natx && env -i $D/7zzs t t.7z | grep -i -E "ok|error|crc")
