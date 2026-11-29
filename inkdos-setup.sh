#!/bin/sh
# inkdos-setup: installs the tools the InkDOS Hub terminal commands use (item M7), on demand.
#   python3 + pip + Pillow (menus, PDF/image jobs), ffmpeg (video/audio), ImageMagick with HEIC (images),
#   qpdf (PDF cleaning), 7-Zip (rar/7z scan). Also lets "pip install" work on Alpine (PEP 668).
# Run once; it is safe to run again (apk skips what is installed). unkernel.js puts this file at /usr/local/bin/inkdos-setup.
SU=""
[ "$(id -u)" = 0 ] || SU="sudo"

# the unkernel Alpine image starts with only "main"; ffmpeg, imagemagick, qpdf and 7zip are in "community"
REPO=/etc/apk/repositories
if ! grep -q '/community' "$REPO" 2>/dev/null; then
  m=$(grep -m1 '/main$' "$REPO" 2>/dev/null)
  [ -n "$m" ] && echo "${m%/main}/community" | $SU tee -a "$REPO" >/dev/null
fi

PKGS="python3 py3-pip py3-pillow ffmpeg imagemagick imagemagick-heic imagemagick-jpeg imagemagick-webp imagemagick-tiff qpdf 7zip"
echo "inkdos-setup: installing $PKGS"
$SU apk update -q
if ! $SU apk add --no-progress $PKGS; then
  # one broken name must not block the rest
  for p in $PKGS; do $SU apk add -q --no-progress "$p" || echo "inkdos-setup: could not install $p"; done
fi

# Alpine marks its Python "externally managed": let pip install into it (inkmedia.py installs pypdf with pip)
if [ ! -f /etc/pip.conf ]; then
  printf '[global]\nbreak-system-packages = true\n' | $SU tee /etc/pip.conf >/dev/null
fi

miss=0
for c in python3 ffmpeg magick qpdf 7z; do
  if command -v "$c" >/dev/null 2>&1; then echo "  ok       $c"; else echo "  MISSING  $c"; miss=1; fi
done
python3 -c "import PIL" 2>/dev/null && echo "  ok       Pillow" || { echo "  MISSING  Pillow"; miss=1; }
python3 -m pip --version >/dev/null 2>&1 && echo "  ok       pip" || { echo "  MISSING  pip"; miss=1; }
[ "$miss" = 0 ] && echo "inkdos-setup: done. Now paste a command from the Hub page (apps/comandos)." || echo "inkdos-setup: finished with missing items (see above)."
exit $miss
