#!/bin/sh
# D1 (measure only): runner curl, direct (no relay, no browser) = upper bound of the network; CORS headers per host.
# Writes d1-curl.txt (one line per file, read by tests/d1-browser-dl.mjs for the SUMMARY) and d1-url.txt (the CORS-open test file).
OUT=d1-curl.txt; : > $OUT
ORIGIN='https://hub.inkdos.workers.dev'
cors() { printf '%s' "$(curl -s -D- -o /dev/null -m 20 -r 0-0 -H "Origin: $ORIGIN" "$1" | tr -d '\r' | grep -i '^access-control-allow-origin' | head -1 | cut -d: -f2- | tr -d ' ')"; }
speed() { # name url [range]  -> line "name | MB | MB/s | s | CORS"
  n=$1; u=$2; r=$3
  R=$(timeout 300 curl -sL -o /dev/null -m 280 ${r:+-r $r} -w '%{size_download} %{time_total}' "$u") || true
  c=$(cors "$u"); [ -n "$c" ] || c=NONE
  echo "$R" | awk -v n="$n" -v c="$c" '{printf "%s: %.1f MB in %.1f s = %.1f MB/s, ACAO=%s\n", n, $1/1048576, $2, ($2>0?$1/1048576/$2:0), c}' | tee -a $OUT
}
# PyPI wheel (CORS-open): a ~35 MB scipy wheel, resolved now
URL=$(timeout 60 curl -s https://pypi.org/pypi/scipy/json | python3 -c "
import json,sys
for f in json.load(sys.stdin)['urls']:
  if 'manylinux_2_27_x86_64' in f['filename'] and f['filename'].endswith('.whl'): print(f['url']); break")
[ -n "$URL" ] || URL=https://registry.npmjs.org/typescript/-/typescript-5.6.3.tgz
echo "$URL" > d1-url.txt
echo "file: $URL"
speed "pypi wheel (files.pythonhosted.org)" "$URL"
NPM=https://registry.npmjs.org/@next/swc-linux-x64-gnu/-/swc-linux-x64-gnu-16.5.0.tgz
echo "$NPM" > d1-url2.txt
speed "npm tarball @next/swc-linux-x64-gnu 16.5.0 (registry.npmjs.org)" "$NPM"
# Alpine apk 20-60 MB (no CORS)
AP=$(timeout 60 curl -sL 'http://dl-cdn.alpinelinux.org/alpine/latest-stable/community/x86_64/' | python3 -c "
import re,sys
for m in re.finditer(r'href=\"([^\"]+\.apk)\"[^\n]*?\s(\d+)M\s*$', sys.stdin.read(), re.M):
  if 20 <= int(m.group(2)) <= 60: print(m.group(1)); break")
[ -n "$AP" ] && echo "http://dl-cdn.alpinelinux.org/alpine/latest-stable/community/x86_64/$AP" > d1-apk-url.txt
[ -n "$AP" ] && speed "alpine apk $AP (dl-cdn.alpinelinux.org)" "https://dl-cdn.alpinelinux.org/alpine/latest-stable/community/x86_64/$AP"
# claude native binary: first 32 MB (Range)
V=$(timeout 30 curl -s https://downloads.claude.ai/claude-code-releases/latest)
[ -n "$V" ] && speed "claude.zst first 32 MB v$V (downloads.claude.ai)" "https://downloads.claude.ai/claude-code-releases/$V/linux-x64/claude.zst" 0-33554431
echo '--- CORS preflight-ish headers (GET Range 0-0, Origin: '$ORIGIN')'
for u in $NPM $URL https://pypi.org/pypi/scipy/json https://dl-cdn.alpinelinux.org/alpine/latest-stable/main/x86_64/APKINDEX.tar.gz https://downloads.claude.ai/claude-code-releases/latest; do
  echo "$u -> ACAO=$(cors $u | sed 's/^$/NONE/')"
done | tee -a $OUT
