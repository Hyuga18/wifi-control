/**
 * Phase 0 live smoke test for Globe At Home ZLT S10G.
 * Reads ROUTER_URL, ROUTER_USERNAME, ROUTER_PASSWORD from ../.env (never logs secrets).
 * Performs READ-ONLY checks by default; pass --test-rate-limit to verify write access safely.
 */
import { ZltS10gAdapter } from "./router/zlt-s10g.js";

const routerUrl = process.env.ROUTER_URL ?? "http://192.168.254.254";
const username = process.env.ROUTER_USERNAME ?? "user";
const password = process.env.ROUTER_PASSWORD ?? "";

if (!password) {
  console.error("Missing ROUTER_PASSWORD in .env (copy .env.example to .env and fill it in).");
  process.exit(1);
}

const adapter = new ZltS10gAdapter({ baseUrl: routerUrl, username, password });

async function main() {
  console.log(`Probing ZLT S10G at ${routerUrl} as "${username}"...`);

  const caps = await adapter.getCapabilities();
  console.log("\n[1] Capabilities:", JSON.stringify(caps, null, 2));

  const stations = await adapter.getStations();
  console.log(`\n[2] Connected stations (${stations.length}):`);
  for (const s of stations) {
    console.log(`  - ${s.hostname || "(unknown)"} | ${s.ip} | ${s.mac} | ${s.connection}`);
  }

  const acl = await adapter.getAccessControl();
  console.log("\n[3] Access control:", JSON.stringify(acl, null, 2));

  const rateLimits = await adapter.getRateLimits();
  console.log("\n[4] Rate limits:", JSON.stringify(rateLimits, null, 2));

  const urlFilters = await adapter.getUrlFilters();
  console.log("\n[5] Blocked sites:", JSON.stringify(urlFilters, null, 2));

  const wifi = await adapter.getWifiConfig();
  console.log("\n[6] Wi-Fi config:", JSON.stringify({
    ...wifi,
    password: wifi.password ? `[present, ${wifi.password.length} chars]` : "[empty]",
  }, null, 2));

  await adapter.logout().catch(() => {});
  console.log("\nProbe complete (read-only).");
}

main().catch((err) => {
  console.error("Probe failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
