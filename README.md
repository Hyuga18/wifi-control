# Wi-Fi Control

Personal home Wi-Fi controller for a **Globe At Home ZLT S10G** (`192.168.254.254`, firmware `ML100_CPE_3W0XX1G_R02B01P14`). Runs as a lightweight local daemon on macOS with a shared mobile-first PWA and a native macOS menu-bar `.app`.

## 1. Configure credentials (local only)

```bash
cp .env.example .env
chmod 600 .env
```

Edit `.env` with your modem's `ROUTER_USERNAME` (usually `user` or `admin`) and `ROUTER_PASSWORD`. Optionally set `APP_PIN` to lock the UI. Never commit `.env`.

## 2. Verify live modem access (read-only)

```bash
pnpm probe
```

This checks firmware version, connected devices, MAC filter state, rate-limit support, blocked sites, and Wi-Fi SSID without changing any router settings.

## 3. Build and run locally

```bash
pnpm build
node --env-file=.env --no-warnings=ExperimentalWarning server/dist/index.js
```

Open `http://127.0.0.1:3480`.

To try the UI with mock data before configuring `.env`:

```bash
ROUTER_MODE=mock node --no-warnings=ExperimentalWarning server/dist/index.js
```

## 4. Native macOS Menu-Bar App (recommended — no Rust needed)

Build the native Swift menu-bar `.app` (uses macOS built-in `swiftc`, auto-starts the local server if needed, and appears in the top-right menu bar):

```bash
pnpm build
pnpm build:mac
open "dist/Wi-Fi Control.app"
```

To install permanently in your user Applications folder (so Spotlight finds it and you can add it to **System Settings → General → Login Items**):

```bash
cp -R "dist/Wi-Fi Control.app" ~/Applications/
open ~/Applications/"Wi-Fi Control.app"
```

Left-click the Wi-Fi icon in your menu bar to open the control popover; right-click for **Open in Browser / Reload / Quit**.

## 5. Optional: Background daemon (`launchd`)

```bash
chmod +x scripts/install-daemon.sh scripts/uninstall-daemon.sh
./scripts/install-daemon.sh
```

Remove later with `./scripts/uninstall-daemon.sh`.

## 6. Optional: Real HTTPS Website & Mobile App Blocking (NextDNS, free)

Your ZLT S10G's built-in URL filter only blocks unencrypted HTTP (port 80). To block modern HTTPS websites and mobile apps (TikTok, Facebook, Instagram, YouTube, Roblox, etc.):

1. Create a free account at [my.nextdns.io](https://my.nextdns.io) (300,000 queries/month free).
2. Copy your **Profile ID** (6 chars on the Setup tab) and **API Key** (Account → API) into `.env`:
   ```env
   NEXTDNS_API_KEY=your_api_key
   NEXTDNS_PROFILE_ID=abc123
   NEXTDNS_LINKED_IP_URL=https://link-ip.nextdns.io/...
   ```
3. Restart Wi-Fi Control — the **Sites** tab upgrades automatically to one-tap **Block mobile apps** + unlimited HTTPS **Blocked websites**.
4. Point devices to your NextDNS profile: on iPhone/Mac install the Apple Configuration Profile from your NextDNS Setup tab (`<profileId>.dns.nextdns.io`); on Android set **Settings → Network → Private DNS** to `<profileId>.dns.nextdns.io`.

## 7. Optional: Remote access later (Tailscale HTTPS PWA)

1. Install [Tailscale](https://tailscale.com/download/mac) on your Mac and phone, signed into the same account.
2. Run `tailscale serve --bg 3480`.
3. Open the printed `https://<your-mac>.<tailnet>.ts.net` URL on your phone → **Share → Add to Home Screen**.
