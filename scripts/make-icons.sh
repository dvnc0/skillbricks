#!/usr/bin/env bash
# Regenerate the PNG icons after editing build/icon.svg. Needs ImageMagick.
set -euo pipefail
cd "$(dirname "$0")/../build"
for size in 16 24 32 48 64 128 256 512; do
  convert -background none -density 384 icon.svg -resize "${size}x${size}" "PNG32:icons/${size}x${size}.png"
done
