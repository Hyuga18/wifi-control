#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="$(command -v node)"
APP_NAME="Wi-Fi Control.app"
APP_DIR="$ROOT_DIR/dist/$APP_NAME"
BIN_PATH="$APP_DIR/Contents/MacOS/Wi-Fi Control"
PLIST_PATH="$APP_DIR/Contents/Info.plist"

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

if ! command -v swiftc >/dev/null 2>&1; then
  echo "swiftc not found. Install Xcode Command Line Tools: xcode-select --install"
  exit 1
fi

if ! "$NODE_BIN" -e 'require("node:sqlite")' >/dev/null 2>&1; then
  echo "Node >= 22.5 with node:sqlite is required (found: $("$NODE_BIN" -v))."
  exit 1
fi

if [[ ! -f "$ROOT_DIR/server/dist/index.js" ]]; then
  echo "Build the server and web app first: pnpm build"
  exit 1
fi

mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

ICON_SRC="$ROOT_DIR/macos/AppIcon.png"
ICNS_OUT="$APP_DIR/Contents/Resources/AppIcon.icns"
ICON_PLIST_XML=""
if [[ -f "$ICON_SRC" ]]; then
  ICON_PLIST_XML=$'  <key>CFBundleIconFile</key>\n  <string>AppIcon</string>'
  if [[ ! -f "$ICNS_OUT" || "$ICON_SRC" -nt "$ICNS_OUT" ]]; then
    echo "Generating macOS AppIcon.icns..."
    ICON_TMP="$(mktemp -d /tmp/wifi-control-icon.XXXXXX)"
    trap 'rm -rf "$ICON_TMP"' EXIT
    MASKED_PNG="$ICON_TMP/AppIcon-macos.png"
    ICONSET_DIR="$ICON_TMP/AppIcon.iconset"
    mkdir -p "$ICONSET_DIR"

    # Frame full-bleed artwork into Apple's standard 824x824 rounded macOS icon grid inside 1024x1024.
    MASK_SWIFT="$ICON_TMP/mask.swift"
    cat > "$MASK_SWIFT" <<'SWIFT'
import AppKit
import Foundation

guard CommandLine.arguments.count == 3 else { exit(1) }
let srcPath = CommandLine.arguments[1]
let dstPath = CommandLine.arguments[2]
guard let img = NSImage(contentsOfFile: srcPath) else { exit(1) }

let size = 1024
guard let rep = NSBitmapImageRep(
  bitmapDataPlanes: nil,
  pixelsWide: size,
  pixelsHigh: size,
  bitsPerSample: 8,
  samplesPerPixel: 4,
  hasAlpha: true,
  isPlanar: false,
  colorSpaceName: .deviceRGB,
  bytesPerRow: 0,
  bitsPerPixel: 0
) else { exit(1) }
rep.size = NSSize(width: size, height: size)

NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
NSColor.clear.setFill()
NSRect(x: 0, y: 0, width: size, height: size).fill()

let inset: CGFloat = 100
let tileRect = NSRect(x: inset, y: inset, width: CGFloat(size) - inset * 2, height: CGFloat(size) - inset * 2)
let radius: CGFloat = 185
let path = NSBezierPath(roundedRect: tileRect, xRadius: radius, yRadius: radius)

let shadow = NSShadow()
shadow.shadowColor = NSColor(calibratedWhite: 0, alpha: 0.28)
shadow.shadowOffset = NSSize(width: 0, height: -12)
shadow.shadowBlurRadius = 24
NSGraphicsContext.saveGraphicsState()
shadow.set()
NSColor(calibratedWhite: 0.12, alpha: 1.0).setFill()
path.fill()
NSGraphicsContext.restoreGraphicsState()

NSGraphicsContext.saveGraphicsState()
path.addClip()
img.draw(in: tileRect, from: .zero, operation: .sourceOver, fraction: 1.0)
NSGraphicsContext.restoreGraphicsState()

NSGraphicsContext.restoreGraphicsState()

guard let png = rep.representation(using: .png, properties: [:]) else { exit(1) }
try png.write(to: URL(fileURLWithPath: dstPath))
SWIFT
    swiftc -module-cache-path "$ICON_TMP/modcache" -framework AppKit "$MASK_SWIFT" -o "$ICON_TMP/mask-icon"
    "$ICON_TMP/mask-icon" "$ICON_SRC" "$MASKED_PNG"

    for sz in 16 32 128 256 512; do
      sips -z "$sz" "$sz" "$MASKED_PNG" --out "$ICONSET_DIR/icon_${sz}x${sz}.png" >/dev/null
      sz2=$((sz * 2))
      sips -z "$sz2" "$sz2" "$MASKED_PNG" --out "$ICONSET_DIR/icon_${sz}x${sz}@2x.png" >/dev/null
    done
    iconutil -c icns "$ICONSET_DIR" -o "$ICNS_OUT"
  fi
fi

echo "Compiling native macOS menu-bar app..."
swiftc -O \
  -framework Cocoa \
  -framework WebKit \
  -framework UserNotifications \
  "$ROOT_DIR/macos/MenuBarApp.swift" \
  -o "$BIN_PATH"

ROOT_XML="$(xml_escape "$ROOT_DIR")"
NODE_XML="$(xml_escape "$NODE_BIN")"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Wi-Fi Control</string>
  <key>CFBundleDisplayName</key>
  <string>Wi-Fi Control</string>
  <key>CFBundleIdentifier</key>
  <string>dev.meinard.wifi-control.menubar</string>
  <key>CFBundleVersion</key>
  <string>0.3.0</string>
  <key>CFBundleShortVersionString</key>
  <string>0.3.0</string>
  <key>CFBundleExecutable</key>
  <string>Wi-Fi Control</string>
${ICON_PLIST_XML}
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
  <key>WifiControlProjectDir</key>
  <string>$ROOT_XML</string>
  <key>WifiControlNodePath</key>
  <string>$NODE_XML</string>
</dict>
</plist>
EOF

codesign --force --sign - "$APP_DIR"

echo "Built: $APP_DIR"
echo "Launch now: open \"$APP_DIR\""
