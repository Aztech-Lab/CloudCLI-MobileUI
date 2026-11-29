#!/usr/bin/env bash
# [local] Render the app's PNG icons from their SVG sources with headless Chrome:
#   public/icons/brand-icon.svg     -> public/icons/brand-icon-<REV>-<size>x<size>.png (home screen, manifest)
#   public/brand-favicon-<REV>.svg  -> public/brand-favicon-<REV>.png                  (browser tab)
#   public/icons/brand-icon.svg     -> public/icons/brand-launch-<REV>-<w>x<h>.png     (iOS launch screens)
# delete the previous revision's renders, write the launch screens'
# <link rel="apple-touch-startup-image"> block into index.html between its launch-images
# markers, and point index.html's icon links and public/manifest.json at this revision.
# Run after editing an SVG or the SCREENS table. The server caches PNGs and SVGs for a year
# as immutable (and iOS keeps home-screen icons and launch images), so changed pixels need new
# file names: bump REV, and `git mv` the favicon SVG, the one source that is served by name.
# Needs google-chrome, and python3 with Pillow for the launch screens' palette PNGs.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PUBLIC="$ROOT/public"
PROFILE="$(mktemp -d)"
trap 'rm -rf "$PROFILE"' EXIT
REV=v3   # v3: soft neon pink on black; v2: hot pink on black; v1 (unnamed): dark ink on a rose tile
rm -f "$PUBLIC"/icons/brand-icon-*.png "$PUBLIC"/icons/brand-launch-*.png "$PUBLIC"/brand-favicon*.png

render() {   # <url> <width> <height> <out.png> [pixel ratio]
  google-chrome --headless=new --disable-gpu --hide-scrollbars --no-first-run \
    --default-background-color=00000000 --force-device-scale-factor="${5:-1}" \
    --user-data-dir="$PROFILE" --window-size="$2,$3" --screenshot="$4" "$1" >/dev/null 2>&1
}

for size in 72 96 128 144 152 180 192 384 512; do
  render "file://$PUBLIC/icons/brand-icon.svg" "$size" "$size" "$PUBLIC/icons/brand-icon-$REV-${size}x${size}.png"
done
render "file://$PUBLIC/brand-favicon-$REV.svg" 64 64 "$PUBLIC/brand-favicon-$REV.png"

# ---- iOS launch screens ---------------------------------------------------------------
# iOS shows an apple-touch-startup-image only when its media query matches the screen
# exactly: device-width/height in CSS px, the pixel ratio and the orientation. Each
# screen gets a portrait and a landscape image: black, with the home-screen icon
# centred at 96pt and its corners masked the way iOS masks the icon.
#   <portrait CSS width> <portrait CSS height> <pixel ratio> <either> <label>
# `either` also matches the swapped width/height: a foldable may report its unfolded
# screen in its natural, landscape posture.
SCREENS=(
  "466 678 3 either foldable, outer screen"
  "626 890 3 either foldable, unfolded"
  "440 956 3 - iPhone 16 Pro Max"
  "430 932 3 - iPhone 14 Pro Max to 16 Plus"
  "402 874 3 - iPhone 16 Pro"
  "393 852 3 - iPhone 14 Pro to 16"
  "428 926 3 - iPhone 12 Pro Max to 14 Plus"
  "390 844 3 - iPhone 12 to 14"
)
ICON_PT=96

LAUNCH_HTML="$PROFILE/launch.html"
cat >"$LAUNCH_HTML" <<HTML
<!doctype html>
<html><body style="margin:0;height:100vh;background:#000;display:grid;place-items:center">
<img src="file://$PUBLIC/icons/brand-icon.svg" style="width:${ICON_PT}px;height:${ICON_PT}px;border-radius:22.37%">
</body></html>
HTML

LINKS="$PROFILE/links.html"
: >"$LINKS"
link() {   # <device-width> <device-height> <pixel ratio> <orientation> <href>
  printf '    <link rel="apple-touch-startup-image" media="(device-width: %spx) and (device-height: %spx) and (-webkit-device-pixel-ratio: %s) and (orientation: %s)" href="%s" />\n' \
    "$1" "$2" "$3" "$4" "$5" >>"$LINKS"
}

for screen in "${SCREENS[@]}"; do
  read -r w h ratio either label <<<"$screen"
  portrait="/icons/brand-launch-$REV-$((w * ratio))x$((h * ratio)).png"
  landscape="/icons/brand-launch-$REV-$((h * ratio))x$((w * ratio)).png"
  render "file://$LAUNCH_HTML" "$w" "$h" "$PUBLIC$portrait" "$ratio"
  render "file://$LAUNCH_HTML" "$h" "$w" "$PUBLIC$landscape" "$ratio"
  printf '    <!-- %s: %sx%s @%sx -->\n' "$label" "$w" "$h" "$ratio" >>"$LINKS"
  link "$w" "$h" "$ratio" portrait "$portrait"
  link "$w" "$h" "$ratio" landscape "$landscape"
  if [ "$either" = either ]; then
    link "$h" "$w" "$ratio" portrait "$portrait"
    link "$h" "$w" "$ratio" landscape "$landscape"
  fi
done

python3 -I - "$PUBLIC/icons" "$ROOT/index.html" "$PUBLIC/manifest.json" "$LINKS" "$REV" <<'PY'
import pathlib, re, sys
from PIL import Image

icons, index_html, manifest, links = map(pathlib.Path, sys.argv[1:5])
rev = sys.argv[5]
# Mostly black: a 128-colour palette keeps the icon's antialiased edges smooth at a few KB a file.
for png in sorted(icons.glob('brand-launch-*.png')):
    Image.open(png).convert('RGB').quantize(colors=128, dither=Image.Dither.NONE).save(png, optimize=True)

start, end = '<!-- launch-images:start -->', '<!-- launch-images:end -->'
html = index_html.read_text()
block = f'{start}\n{links.read_text()}    {end}'
updated, count = re.subn(re.escape(start) + '.*?' + re.escape(end), lambda _: block, html, flags=re.S)
if count != 1:
    sys.exit(f'{index_html}: expected one {start} ... {end} block, found {count}')
index_html.write_text(updated)

# Every link to an icon names this revision (the first one had none in its names).
LINKED = [(r'/icons/brand-icon(?:-v\d+)?-(\d+x\d+)\.png', rf'/icons/brand-icon-{rev}-\1.png'),
          (r'/brand-favicon(?:-v\d+)?\.(svg|png)', rf'/brand-favicon-{rev}.\1')]
for page in (index_html, manifest):
    text = page.read_text()
    for pattern, name in LINKED:
        text = re.sub(pattern, name, text)
    page.write_text(text)
PY
