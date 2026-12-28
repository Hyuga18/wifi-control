#!/usr/bin/env bash
set -euo pipefail

PLIST_PATH="$HOME/Library/LaunchAgents/dev.meinard.wifi-control.plist"
launchctl bootout "gui/$(id -u)/dev.meinard.wifi-control" 2>/dev/null || true
launchctl bootout "gui/$(id -u)" "$PLIST_PATH" 2>/dev/null || true
rm -f "$PLIST_PATH"
echo "Stopped and removed dev.meinard.wifi-control."
