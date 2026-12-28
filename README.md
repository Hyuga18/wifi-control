# Wi-Fi Control

Personal home Wi-Fi controller for a **Globe At Home ZLT S10G** (`192.168.254.254`, firmware `ML100_CPE_3W0XX1G_R02B01P14`). Runs as a lightweight local daemon on macOS with a shared mobile-first PWA and a Tauri v2 macOS menu-bar wrapper.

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

## 4. Keep running in the background on macOS

```bash
chmod +x scripts/install-daemon.sh scripts/uninstall-daemon.sh
./scripts/install-daemon.sh
```

Remove later with `./scripts/uninstall-daemon.sh`.

## 5. Remote access from your phone (Tailscale HTTPS PWA)

1. Install [Tailscale](https://tailscale.com/download/mac) on your Mac and iPhone/Android, signed into the same account.
2. Expose the local server privately over HTTPS inside your tailnet only:
   ```bash
   tailscale serve --bg 3480
   ```
3. Open the printed `https://<your-mac>.<tailnet>.ts.net` URL on your phone and tap **Share → Add to Home Screen**.

Remote control works whenever your Mac is at home, awake, and connected to the ZLT S10G Wi-Fi.

## 6. Build the native macOS menu-bar app (Tauri v2)

Requires Rust (`curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`) and Tauri CLI (`pnpm add -Dw @tauri-apps/cli`). Make sure the local daemon (`http://127.0.0.1:3480`) is running, then build:

```bash
pnpm build
pnpm tauri build
```

The Tauri window loads `http://127.0.0.1:3480` directly so the same `web/dist` bundle works for both the Mac menu-bar app and the remote Tailscale PWA.
