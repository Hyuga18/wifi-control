# Wi-Fi Control — Specification

Personal home Wi-Fi controller for a Globe At Home ZLT S10G (`192.168.254.254`, firmware `ML100_CPE_3W0XX1G_R02B01P14`), running on macOS as a local daemon + Tauri v2 menu-bar app, with a shared mobile-first PWA accessible remotely over Tailscale.

## Confirmed Product Rules

- **Scope:** Personal tool for one admin and one home network.
- **Hardware:** Existing Globe At Home ZLT S10G modem only (no new hardware).
- **Devices & Access:**
  - Live connected device list (Wi-Fi + wired LAN) with custom nicknames saved in local SQLite.
  - Automatic "New" badge for unseen MAC addresses.
  - One-tap Block / Unblock (via `WIFI_MAC_FILTER` blacklist mode `ACL_mode=2`, up to 10 entries).
  - One-tap "Lock Wi-Fi (block new devices)" toggle (via `WIFI_MAC_FILTER` whitelist mode `ACL_mode=1`, including all currently approved devices + admin Mac).
  - Anti-lockout: never allow blocking the admin Mac (`client_mac_address`) or activating whitelist mode without the admin Mac.
- **Per-device Speed Limits:**
  - Configured per device (by MAC address in SQLite) using friendly Mbps presets or custom values, converted to KB/s (`1..1,000,000`) for ZLT S10G `ADD_RATE_LIMIT` / `DEL_RATE_LIMIT` (up to 10 rules).
  - Background MAC-to-IP reconciliation automatically updates the router's IP-based rule if a limited device gets a new DHCP lease IP.
  - If the router login account lacks permission to write rate limits, speed controls degrade cleanly to read-only/disabled without breaking the rest of the app.
- **Wi-Fi Settings:**
  - Read current SSID and WPA2 password (`WPAPSK1_encode`, Base64-decoded).
  - Update Wi-Fi password via `SET_WIFI_SSID1_SETTINGS` (Base64-encoded `passphrase`), showing a disconnect warning before saving and rendering a local Wi-Fi QR code.
- **Website Blocking (network-wide):**
  - Read, add, and delete blocked domains via ZLT S10G `websURLFilters`, `URL_FILTER_ADD`, and `URL_FILTER_DELETE` (up to 10 domains).
  - Normalizes pasted URLs (`https://www.tiktok.com/...` → `tiktok.com`) and validates against duplicates and the 10-site hardware cap.
  - Note: applies to the whole Wi-Fi network; clients using DNS-over-HTTPS or Private Relay may bypass router-level URL filters.
- **Remote Access:**
  - Server binds to `127.0.0.1` only; `tailscale serve` provides private HTTPS inside the tailnet (works as an installable iOS PWA without opening public ports).
  - Optional local `APP_PIN` lock.
