#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="$(command -v node)"
PLIST_PATH="$HOME/Library/LaunchAgents/dev.meinard.wifi-control.plist"
LOG_DIR="$ROOT_DIR/data/logs"

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

if ! "$NODE_BIN" -e 'require("node:sqlite")' >/dev/null 2>&1; then
  echo "Node >= 22.5 with node:sqlite is required (found: $("$NODE_BIN" -v))."
  exit 1
fi

if [[ ! -f "$ROOT_DIR/server/dist/index.js" ]]; then
  echo "Build the project first: pnpm build"
  exit 1
fi

if [[ ! -f "$ROOT_DIR/.env" ]]; then
  echo "Create $ROOT_DIR/.env from .env.example before installing the background service."
  exit 1
fi

ENV_PERMS="$(stat -f '%Lp' "$ROOT_DIR/.env" 2>/dev/null || echo '')"
if [[ -n "$ENV_PERMS" && "$ENV_PERMS" != "600" && "$ENV_PERMS" != "400" ]]; then
  echo "Warning: $ROOT_DIR/.env permissions are $ENV_PERMS; recommend running: chmod 600 \"$ROOT_DIR/.env\""
fi

mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"

NODE_XML="$(xml_escape "$NODE_BIN")"
ROOT_XML="$(xml_escape "$ROOT_DIR")"
LOG_XML="$(xml_escape "$LOG_DIR")"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>dev.meinard.wifi-control</string>
    <key>ProgramArguments</key>
    <array>
      <string>$NODE_XML</string>
      <string>--env-file=$ROOT_XML/.env</string>
      <string>--no-warnings=ExperimentalWarning</string>
      <string>$ROOT_XML/server/dist/index.js</string>
    </array>
    <key>WorkingDirectory</key>
    <string>$ROOT_XML</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>$LOG_XML/stdout.log</string>
    <key>StandardErrorPath</key>
    <string>$LOG_XML/stderr.log</string>
  </dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)" "$PLIST_PATH" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
echo "Installed and started dev.meinard.wifi-control (http://127.0.0.1:3480)."
