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
