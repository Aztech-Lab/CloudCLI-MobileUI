#!/usr/bin/env bash
# [local] Render the app's PNG icons from their SVG sources with headless Chrome:
#   public/icons/brand-icon.svg -> public/icons/brand-icon-<size>x<size>.png (home screen, manifest)
#   public/brand-favicon.svg    -> public/brand-favicon.png                  (browser tab)
# Run after editing an SVG. The server caches PNGs for a year as immutable, so a
# changed icon needs a new file name (and the new name in index.html and
# public/manifest.json), not just new pixels.
set -euo pipefail

PUBLIC="$(cd "$(dirname "$0")/../public" && pwd)"
PROFILE="$(mktemp -d)"
trap 'rm -rf "$PROFILE"' EXIT

render() {   # <svg> <size> <out.png>
  google-chrome --headless=new --disable-gpu --hide-scrollbars --no-first-run \
    --default-background-color=00000000 \
    --user-data-dir="$PROFILE" --window-size="$2,$2" --screenshot="$3" "file://$1" >/dev/null 2>&1
}

for size in 72 96 128 144 152 180 192 384 512; do
  render "$PUBLIC/icons/brand-icon.svg" "$size" "$PUBLIC/icons/brand-icon-${size}x${size}.png"
done
render "$PUBLIC/brand-favicon.svg" 64 "$PUBLIC/brand-favicon.png"
