#!/bin/sh
# Item X86-WINE-FEX-CI: fetch the FEX pieces a cell needs, on the Ubuntu arm64 runner (host), into $DL.
#   NEED=ppa   FEX PPA (launchpad fex-emu/fex) fex-emu-wine deb -> $DL/ppa/{libwow64fex,libarm64ecfex}.dll
#   NEED=ho    Hangover (github AndreRH/hangover) latest release, Ubuntu 24.04 arm64 debs -> $DL/ho/*.deb,
#              and every PE dll they carry that is not part of Wine itself (FEX, box64) -> $DL/ho-dll/
# The PE dlls are distro independent (Windows binaries), so an Alpine container can use them as they are.
set -u
DL=${DL:-$PWD/dl}
mkdir -p "$DL"
for n in $NEED; do
case $n in
ppa)
  P=https://ppa.launchpadcontent.net/fex-emu/fex/ubuntu
  curl -sSfL "$P/dists/noble/main/binary-arm64/Packages.gz" | gzip -d > "$DL/ppa-Packages" || { echo "PREP ppa: Packages download failed"; exit 1; }
  F=$(awk '/^Package: fex-emu-wine$/{p=1} p&&/^Filename:/{print $2; exit}' "$DL/ppa-Packages")
  V=$(awk '/^Package: fex-emu-wine$/{p=1} p&&/^Version:/{print $2; exit}' "$DL/ppa-Packages")
  echo "PREP ppa: fex-emu-wine $V ($F)"
  curl -sSfL -o "$DL/fex-emu-wine.deb" "$P/$F" || { echo "PREP ppa: deb download failed"; exit 1; }
  rm -rf "$DL/ppa-x" && dpkg-deb -x "$DL/fex-emu-wine.deb" "$DL/ppa-x" && mkdir -p "$DL/ppa"
  find "$DL/ppa-x" -iname '*.dll' -exec cp {} "$DL/ppa/" \;
  echo "$V" > "$DL/ppa/VERSION"
  ls -l "$DL/ppa" ;;
ho)
  H="Accept: application/vnd.github+json"
  curl -sSfL -H "$H" ${GH_TOKEN:+-H "Authorization: Bearer $GH_TOKEN"} https://api.github.com/repos/AndreRH/hangover/releases/latest > "$DL/ho.json" \
    || { echo "PREP ho: release query failed"; exit 1; }
  TAG=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["tag_name"])' "$DL/ho.json")
  python3 -c 'import json,sys; [print("PREP ho asset:", a["name"], a["size"]) for a in json.load(open(sys.argv[1]))["assets"]]' "$DL/ho.json"
  URL=$(python3 -c '
import json,re,sys
a=json.load(open(sys.argv[1]))["assets"]
pick=[x for x in a if re.search(r"(noble|24\.?04)",x["name"],re.I) and re.search(r"arm64|aarch64",x["name"],re.I)] or \
     [x for x in a if re.search(r"(noble|24\.?04)",x["name"],re.I)]
print(pick[0]["browser_download_url"] if pick else "")' "$DL/ho.json")
  echo "PREP ho: tag $TAG, asset $URL"
  [ -n "$URL" ] || { echo "PREP ho: no Ubuntu 24.04 asset"; exit 1; }
  mkdir -p "$DL/ho" && cd "$DL/ho" && curl -sSfL -o pkg "$URL" || { echo "PREP ho: download failed"; exit 1; }
  case $URL in *.deb) mv pkg a.deb ;; *.zip) unzip -q pkg && rm pkg ;; *) tar xf pkg && rm pkg ;; esac
  find . -name '*.deb' ! -path './*.deb' -exec mv {} . \; 2>/dev/null
  ls -l "$DL/ho"
  rm -rf "$DL/ho-x" && mkdir -p "$DL/ho-x" "$DL/ho-dll"
  for d in "$DL"/ho/*.deb; do case $(basename "$d") in *wine*) ;; *) dpkg-deb -x "$d" "$DL/ho-x" ;; esac; done
  find "$DL/ho-x" -iname '*.dll' -exec cp {} "$DL/ho-dll/" \;
  echo "$TAG" > "$DL/ho-dll/VERSION"
  ls -l "$DL/ho-dll"; cd - > /dev/null ;;
esac
done
