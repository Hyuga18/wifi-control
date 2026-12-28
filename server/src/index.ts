import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "./api/app.js";
import { DeviceStore } from "./db/store.js";
import { MockRouterAdapter } from "./router/mock-router.js";
import { NextDnsClient } from "./router/nextdns.js";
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

const nextDnsApiKey = (process.env.NEXTDNS_API_KEY ?? "").trim();
const nextDnsProfileId = (process.env.NEXTDNS_PROFILE_ID ?? "").trim();
const nextDnsLinkedIpUrl = (process.env.NEXTDNS_LINKED_IP_URL ?? "").trim();
let nextdns: NextDnsClient | null = null;
if (nextDnsApiKey && nextDnsProfileId) {
  try {
    nextdns = new NextDnsClient({
      apiKey: nextDnsApiKey,
      profileId: nextDnsProfileId,
      linkedIpUrl: nextDnsLinkedIpUrl || undefined,
    });
    if (nextDnsLinkedIpUrl && !NextDnsClient.isValidLinkedIpUrl(nextDnsLinkedIpUrl)) {
      console.warn("[wifi-control] Warning: NEXTDNS_LINKED_IP_URL must be an https://link-ip.nextdns.io/... URL; linked-IP sync disabled.");
    }
  } catch (err) {
    console.warn(
      `[wifi-control] Warning: NextDNS disabled due to invalid config (${err instanceof Error ? err.message : "unknown error"}).`,
    );
  }
}

const store = new DeviceStore(dbPath);
const service = new WifiService(router, store, nextdns);
const staticDir = path.resolve(rootDir, "web/dist");
const app = createApp({ service, appPin, staticDir });

const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
  console.log(
    `[wifi-control] Listening on http://${info.address}:${info.port} (mode=${routerMode}, dns=${nextdns ? "nextdns" : "router"})`,
  );
});

// Run timers/schedules first, then reconcile MAC-based speed limits sequentially.
const runBackgroundTick = () => {
  service
    .tickAutomations()
    .catch(() => {})
    .then(() => service.reconcileSpeedLimits().catch(() => {}));
};
runBackgroundTick();
const reconcileTimer = setInterval(runBackgroundTick, 20_000);
reconcileTimer.unref();

// Refresh NextDNS Linked IP on startup and every 15 minutes when configured.
let linkedIpTimer: NodeJS.Timeout | null = null;
if (nextdns && nextDnsLinkedIpUrl) {
  nextdns.refreshLinkedIp().catch(() => {});
  linkedIpTimer = setInterval(() => {
    nextdns.refreshLinkedIp().catch(() => {});
  }, 15 * 60_000);
  linkedIpTimer.unref();
}

async function shutdown(signal: string) {
  console.log(`[wifi-control] Shutting down (${signal})...`);
  clearInterval(reconcileTimer);
  if (linkedIpTimer) clearInterval(linkedIpTimer);
  server.close();
  if (zltAdapter) {
    await zltAdapter.logout().catch(() => {});
  }
  store.close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
