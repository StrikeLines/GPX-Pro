#!/bin/sh
# Makes icon.icns (Mac) and icon.ico (Windows) from icon.svg. Run on a Mac with rsvg-convert
# (brew install librsvg). The Windows icon is cropped closer, since Windows icons have no margin.
set -e
cd "$(dirname "$0")"
T=$(mktemp -d)
mkdir "$T/icon.iconset"
for s in 16 32 128 256 512; do
  rsvg-convert -w $s -h $s icon.svg -o "$T/icon.iconset/icon_${s}x${s}.png"
  rsvg-convert -w $((s*2)) -h $((s*2)) icon.svg -o "$T/icon.iconset/icon_${s}x${s}@2x.png"
done
iconutil -c icns "$T/icon.iconset" -o icon.icns
sed 's/viewBox="0 0 1024 1024"/viewBox="76 76 872 872"/' icon.svg > "$T/win.svg"
for s in 16 24 32 48 64 128 256; do rsvg-convert -w $s -h $s "$T/win.svg" -o "$T/w$s.png"; done
python3 - "$T" <<'PY'
import struct, sys, os
t = sys.argv[1]; sizes = [16, 24, 32, 48, 64, 128, 256]
data = [open(os.path.join(t, 'w%d.png' % s), 'rb').read() for s in sizes]
out = struct.pack('<HHH', 0, 1, len(sizes)); off = 6 + 16 * len(sizes)
for s, d in zip(sizes, data):
    out += struct.pack('<BBBBHHII', s % 256, s % 256, 0, 0, 1, 32, len(d), off); off += len(d)
open('icon.ico', 'wb').write(out + b''.join(data))
PY
rsvg-convert -w 1024 -h 1024 icon.svg -o icon.png
rm -rf "$T"
echo "Made icon.icns, icon.ico and icon.png"
