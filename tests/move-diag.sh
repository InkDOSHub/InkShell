cd /root/fill
B=/bin/busybox
find . -type f | sort | tr "\n" "\0" | xargs -0 sha256sum > /tmp/sums
while read -r h f; do grep -qF "$h  $f" /root/fill.sums || echo "$f"; done < /tmp/sums > /tmp/bad
while read -r f; do
  echo "DIFF $f size $(stat -c %s "$f")"
  case $f in
    ./big) seq -w 1 LINES > /tmp/want ;;
    ./etc/*) $B cat "/${f#./}" > /tmp/want ;;
    *) $B cat "/usr/${f#./}" > /tmp/want ;;
  esac
  $B cmp -l /tmp/want "$f" | $B awk '{b=int(($1-1)/4096); if(!n||b!=l){n++; if(n<60)printf "%d ",b; l=b} if($3!=0)z++; c++} END{print "\nblocks " n+0 ", bytes " c+0 ", not zero now " z+0}'
  b=$($B cmp -l /tmp/want "$f" | $B head -n 1 | $B awk '{print int(($1-1)/4096)}')
  [ -n "$b" ] && for w in /tmp/want "$f"; do $B dd if="$w" bs=4096 skip="$b" count=1 2>/dev/null | $B hexdump -C | $B head -n 3; done
done < /tmp/bad
