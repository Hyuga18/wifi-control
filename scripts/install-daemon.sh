#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="$(command -v node)"
PLIST_PATH="$HOME/Library/LaunchAgents/dev.meinard.wifi-control.plist"
LOG_DIR="$ROOT_DIR/data/logs"

if [[ ! -f "$ROOT_DIR/server/dist/index.js" ]]; then
  echo "Build the project first: pnpm build"
  exit 1
fi

if [[ ! -f "$ROOT_DIR/.env" ]]; then
  echo "Create $ROOT_DIR/.env from .env.example before installing the background service."
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>dev.meinard.wifi-control</string>
    <key>ProgramArguments</key>
    <array>
      <string>$NODE_BIN</string>
      <string>--env-file=$ROOT_DIR/.env</string>
      <string>--no-warnings=ExperimentalWarning</string>
      <string>$ROOT_DIR/server/dist/index.js</string>
    </array>
    <key>WorkingDirectory</key>
    <string>$ROOT_DIR</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>$LOG_DIR/stdout.log</string>
    <key>StandardErrorPath</key>
    <string>$LOG_DIR/stderr.log</string>
  </dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)" "$PLIST_PATH" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
echo "Installed and started dev.meinard.wifi-control (http://127.0.0.1:3480)."
