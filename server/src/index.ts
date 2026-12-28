import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "./api/app.js";
import { DeviceStore } from "./db/store.js";
import { MockRouterAdapter } from "./router/mock-router.js";
import { ZltS10gAdapter } from "./router/zlt-s10g.js";
import { WifiService } from "./service/wifi-service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../..");

const host = process.env.HOST ?? "127.0.0.1";
const port = Number.parseInt(process.env.PORT ?? "3480", 10) || 3480;
const dbPath = path.resolve(rootDir, process.env.DB_PATH ?? "./data/wifi-control.db");
const appPin = process.env.APP_PIN ?? "";
const routerMode = process.env.ROUTER_MODE ?? "zlt";

let zltAdapter: ZltS10gAdapter | null = null;
const router =
  routerMode === "mock"
    ? new MockRouterAdapter()
    : (zltAdapter = new ZltS10gAdapter({
        baseUrl: process.env.ROUTER_URL ?? "http://192.168.254.254",
        username: process.env.ROUTER_USERNAME ?? "user",
        password: process.env.ROUTER_PASSWORD ?? "",
      }));

if (routerMode !== "mock" && !process.env.ROUTER_PASSWORD) {
  console.warn("[wifi-control] Warning: ROUTER_PASSWORD is not set in .env; router calls will fail until configured.");
}

const store = new DeviceStore(dbPath);
const service = new WifiService(router, store);
const staticDir = path.resolve(rootDir, "web/dist");
const app = createApp({ service, appPin, staticDir });

const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
  console.log(`[wifi-control] Listening on http://${info.address}:${info.port} (mode=${routerMode})`);
});

// Periodically reconcile MAC-based speed limits against current DHCP IPs.
const reconcileTimer = setInterval(() => {
  service.reconcileSpeedLimits().catch(() => {
    // Silent retry on next tick if router is temporarily unreachable.
  });
}, 20_000);
reconcileTimer.unref();

async function shutdown(signal: string) {
  console.log(`[wifi-control] Shutting down (${signal})...`);
  clearInterval(reconcileTimer);
  server.close();
  if (zltAdapter) {
    await zltAdapter.logout().catch(() => {});
  }
  store.close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
