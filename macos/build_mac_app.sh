#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="$ROOT/ReelForge Studio.app"
CONTENTS="$APP_DIR/Contents"
MACOS_DIR="$CONTENTS/MacOS"
RES_DIR="$CONTENTS/Resources"

rm -rf "$APP_DIR"
mkdir -p "$MACOS_DIR" "$RES_DIR"

# Generate clean macOS AppIcon.icns using Pillow + iconutil
ICONSET="$ROOT/macos/AppIcon.iconset"
rm -rf "$ICONSET"
mkdir -p "$ICONSET"

"$ROOT/.venv/bin/python" - "$ICONSET" <<'PY'
import sys
from pathlib import Path
from PIL import Image, ImageDraw

out = Path(sys.argv[1])
S = 1024
im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(im)
d.rounded_rectangle([64, 64, S - 64, S - 64], radius=210, fill=(24, 26, 36, 255), outline=(255, 110, 77, 255), width=20)
d.rounded_rectangle([110, 110, S - 110, S - 110], radius=175, fill=(255, 110, 77, 255))
d.polygon([(390, 315), (390, 709), (720, 512)], fill=(18, 19, 24, 255))

for sz in (16, 32, 64, 128, 256, 512):
    im.resize((sz, sz), Image.LANCZOS).save(out / f"icon_{sz}x{sz}.png")
    im.resize((sz * 2, sz * 2), Image.LANCZOS).save(out / f"icon_{sz}x{sz}@2x.png")
PY

iconutil -c icns "$ICONSET" -o "$RES_DIR/AppIcon.icns"
rm -rf "$ICONSET"

cat > "$CONTENTS/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>ReelForge Studio</string>
  <key>CFBundleDisplayName</key>
  <string>ReelForge Studio</string>
  <key>CFBundleIdentifier</key>
  <string>com.reelforge.studio</string>
  <key>CFBundleVersion</key>
  <string>1.0.0</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleExecutable</key>
  <string>ReelForgeStudio</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>ProjectRoot</key>
  <string>$ROOT</string>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
EOF

swiftc -O "$ROOT/macos/ReelForgeLauncher.swift" -o "$MACOS_DIR/ReelForgeStudio" -framework Cocoa -framework WebKit
echo "Built native macOS app: $APP_DIR"
