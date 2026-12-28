import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import { DeviceStore } from "../src/db/store.js";
import { MockRouterAdapter } from "../src/router/mock-router.js";
import { NextDnsClient } from "../src/router/nextdns.js";
import { WifiService } from "../src/service/wifi-service.js";

describe("HTTP API & WifiService integration", () => {
  const stores: DeviceStore[] = [];

  afterEach(() => {
    while (stores.length > 0) stores.pop()?.close();
  });

  function setup(appPin = "") {
    const router = new MockRouterAdapter();
    const store = new DeviceStore(":memory:");
    stores.push(store);
    const service = new WifiService(router, store);
    const app = createApp({ service, appPin });
    return { app, router, store, service };
  }

  it("enforces PIN authentication when APP_PIN is configured", async () => {
    const { app } = setup("4321");

    const unauth = await app.request("/api/dashboard");
    expect(unauth.status).toBe(401);

    const badLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pin: "0000" }),
    });
    expect(badLogin.status).toBe(401);

    const goodHeader = await app.request("/api/dashboard", {
      headers: { "x-app-pin": "4321" },
    });
    expect(goodHeader.status).toBe(200);
  });

  it("lists devices, renames, blocks (with anti-lockout), limits speed, and locks Wi-Fi", async () => {
    const { app } = setup();

    const dash1 = await (await app.request("/api/dashboard")).json();
    expect(dash1.routerReachable).toBe(true);
    expect(dash1.online.length).toBe(4);
    expect(dash1.newDeviceCount).toBe(3); // admin Mac is auto-known

    // Refuses to block admin Mac
    const selfBlock = await app.request("/api/devices/AA%3ABB%3ACC%3ADD%3AEE%3A01/block", {
      method: "POST",
    });
    expect(selfBlock.status).toBe(400);

    // Rename guest device
    const rename = await app.request("/api/devices/AA%3ABB%3ACC%3ADD%3AEE%3A04", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nickname: "Guest Phone" }),
    });
    expect(rename.status).toBe(200);

    // Apply 3 Mbps down / 1 Mbps up speed limit
    const limit = await app.request("/api/devices/AA%3ABB%3ACC%3ADD%3AEE%3A04/speed-limit", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ downloadMbps: 3, uploadMbps: 1 }),
    });
    expect(limit.status).toBe(200);

    const dash2 = await (await app.request("/api/dashboard")).json();
    const guest = dash2.online.find((d: { mac: string }) => d.mac === "AA:BB:CC:DD:EE:04");
    expect(guest.name).toBe("Guest Phone");
    expect(guest.speedLimit.downloadMbps).toBe(3);
    expect(guest.speedLimit.enforced).toBe(true);

    // Apply low KB/s speed limit directly (e.g., 50 KB/s down / 25 KB/s up)
    const kbLimit = await app.request("/api/devices/AA%3ABB%3ACC%3ADD%3AEE%3A04/speed-limit", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ downloadKBps: 50, uploadKBps: 25 }),
    });
    expect(kbLimit.status).toBe(200);
    const dashKb = await (await app.request("/api/dashboard")).json();
    const guestKb = dashKb.online.find((d: { mac: string }) => d.mac === "AA:BB:CC:DD:EE:04");
    expect(guestKb.speedLimit.downloadKBps).toBe(50);
    expect(guestKb.speedLimit.uploadKBps).toBe(25);
    expect(guestKb.speedLimit.enforced).toBe(true);

    // Block guest device
    const block = await app.request("/api/devices/AA%3ABB%3ACC%3ADD%3AEE%3A04/block", {
      method: "POST",
    });
    expect(block.status).toBe(200);

    // Lock Wi-Fi (whitelist mode)
    const lock = await app.request("/api/access-control/lock", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locked: true }),
    });
    expect(lock.status).toBe(200);
    const dash3 = await (await app.request("/api/dashboard")).json();
    expect(dash3.wifiLocked).toBe(true);
  });

  it("validates Wi-Fi password length before updating", async () => {
    const { app } = setup();
    const tooShort = await app.request("/api/wifi/password", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "short" }),
    });
    expect(tooShort.status).toBe(400);

    const ok = await app.request("/api/wifi/password", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "stronger-wifi-pass" }),
    });
    expect(ok.status).toBe(200);

    const wifi = await (await app.request("/api/wifi")).json();
    expect(wifi.password).toBe("stronger-wifi-pass");
  });

  it("adds, lists, normalizes, and removes blocked websites", async () => {
    const { app } = setup();

    const initial = await (await app.request("/api/blocked-sites")).json();
    expect(initial.provider).toBe("router");
    expect(initial.sites).toEqual([{ id: "0", domain: "tiktok.com" }]);

    const added = await app.request("/api/blocked-sites", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ domain: "https://www.Facebook.com/watch" }),
    });
    expect(added.status).toBe(201);
    const afterAdd = await added.json();
    expect(afterAdd.sites.map((s: { domain: string }) => s.domain)).toEqual(["tiktok.com", "facebook.com"]);

    const dup = await app.request("/api/blocked-sites", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ domain: "facebook.com" }),
    });
    expect(dup.status).toBe(400);

    const removed = await app.request("/api/blocked-sites/0", { method: "DELETE" });
    expect(removed.status).toBe(200);
    const afterDel = await removed.json();
    expect(afterDel.sites).toEqual([{ id: "0", domain: "facebook.com" }]);
  });

  it("clears blacklist cleanly when unblocking the last device and preserves blocks across lock toggles", async () => {
    const { app, router } = setup();
    await app.request("/api/dashboard");

    // Block device A, then unblock device A (last blocked device)
    await app.request("/api/devices/AA%3ABB%3ACC%3ADD%3AEE%3A03/block", { method: "POST" });
    await app.request("/api/devices/AA%3ABB%3ACC%3ADD%3AEE%3A03/unblock", { method: "POST" });
    expect((await router.getAccessControl()).blacklist).toEqual([]);

    // Blocking device B must NOT resurrect device A
    await app.request("/api/devices/AA%3ABB%3ACC%3ADD%3AEE%3A04/block", { method: "POST" });
    expect((await router.getAccessControl()).blacklist).toEqual(["AA:BB:CC:DD:EE:04"]);

    // Lock Wi-Fi, block device C while locked, unlock -> both B and C stay blocked
    await app.request("/api/access-control/lock", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locked: true }),
    });
    await app.request("/api/devices/AA%3ABB%3ACC%3ADD%3AEE%3A03/block", { method: "POST" });
    await app.request("/api/access-control/lock", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locked: false }),
    });
    expect((await router.getAccessControl()).blacklist).toEqual([
      "AA:BB:CC:DD:EE:04",
      "AA:BB:CC:DD:EE:03",
    ]);
  });

  it("handles cookie login/logout, non-ASCII wc_pin cookie safely, and blocks cross-site CSRF", async () => {
    const { app } = setup("4321");

    // Non-ASCII cookie must return 401, never throw 500
    const badCookie = await app.request("/api/dashboard", {
      headers: { cookie: `wc_pin=${"é".repeat(64)}` },
    });
    expect(badCookie.status).toBe(401);

    // Cross-site mutating request blocked even before PIN
    const csrf = await app.request("/api/devices/AA%3ABB%3ACC%3ADD%3AEE%3A04/block", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site", origin: "https://evil.example" },
    });
    expect(csrf.status).toBe(403);

    // Cookie login succeeds and authenticates subsequent requests
    const loginRes = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pin: "4321" }),
    });
    expect(loginRes.status).toBe(200);
    const setCookieHeader = loginRes.headers.get("set-cookie") ?? "";
    const cookiePair = setCookieHeader.split(";")[0] ?? "";
    expect(cookiePair).toContain("wc_pin=");

    const authed = await app.request("/api/dashboard", { headers: { cookie: cookiePair } });
    expect(authed.status).toBe(200);
  });

  it("supports NextDNS app blocking and www.* domain removal, and rejects app blocks when NextDNS is off", async () => {
    const { app: routerOnlyApp } = setup();
    const noNextDns = await routerOnlyApp.request("/api/blocked-apps/tiktok", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ blocked: true }),
    });
    expect(noNextDns.status).toBe(400);

    const denylist = new Set<string>(["www.tiktok.com"]);
    const services = new Set<string>();
    const nextdns = new NextDnsClient({
      apiKey: "k",
      profileId: "abc123",
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.endsWith("/denylist") && method === "GET") {
          return new Response(
            JSON.stringify({ data: Array.from(denylist).map((id) => ({ id, active: true })) }),
            { status: 200 },
          );
        }
        if (url.endsWith("/denylist") && method === "POST") {
          denylist.add((JSON.parse(String(init?.body ?? "{}")) as { id: string }).id);
          return new Response(null, { status: 204 });
        }
        if (url.includes("/denylist/") && method === "DELETE") {
          denylist.delete(decodeURIComponent(url.split("/denylist/")[1] ?? ""));
          return new Response(null, { status: 204 });
        }
        if (url.endsWith("/parentalControl/services") && method === "GET") {
          return new Response(
            JSON.stringify({ data: Array.from(services).map((id) => ({ id, active: true })) }),
            { status: 200 },
          );
        }
        if (url.endsWith("/parentalControl/services") && method === "POST") {
          services.add((JSON.parse(String(init?.body ?? "{}")) as { id: string }).id);
          return new Response(null, { status: 204 });
        }
        return new Response(null, { status: 204 });
      }) as typeof fetch,
    });

    const store = new DeviceStore(":memory:");
    stores.push(store);
    const service = new WifiService(new MockRouterAdapter(), store, nextdns);
    const app = createApp({ service });

    const toggle = await app.request("/api/blocked-apps/tiktok", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ blocked: true }),
    });
    expect(toggle.status).toBe(200);
    const toggledBody = await toggle.json();
    expect(toggledBody.provider).toBe("nextdns");
    expect(toggledBody.apps.find((a: { id: string }) => a.id === "tiktok").blocked).toBe(true);

    // Deleting an existing www.* denylist entry must preserve www. and remove it cleanly.
    const delWww = await app.request("/api/blocked-sites/www.tiktok.com", { method: "DELETE" });
    expect(delWww.status).toBe(200);
    expect((await delWww.json()).sites).toEqual([]);
  });

  it("batch blocks/unblocks devices, batch limits speeds, and batch adds/deletes sites", async () => {
    const { app, router } = setup();
    await app.request("/api/dashboard");

    // Batch speed limit on 2 devices at once (100 KB/s down / 50 KB/s up)
    const batchLimit = await app.request("/api/devices/batch/speed-limit", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        macs: ["AA:BB:CC:DD:EE:03", "AA:BB:CC:DD:EE:04"],
        downloadKBps: 100,
        uploadKBps: 50,
      }),
    });
    expect(batchLimit.status).toBe(200);
    expect((await router.getRateLimits()).rules.length).toBe(2);

    // Batch block refuses if adminMac is included
    const badBatchBlock = await app.request("/api/devices/batch/block", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ macs: ["AA:BB:CC:DD:EE:01", "AA:BB:CC:DD:EE:04"] }),
    });
    expect(badBatchBlock.status).toBe(400);

    // Batch block & unblock non-admin devices
    const batchBlock = await app.request("/api/devices/batch/block", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ macs: ["AA:BB:CC:DD:EE:03", "AA:BB:CC:DD:EE:04"] }),
    });
    expect(batchBlock.status).toBe(200);
    expect((await router.getAccessControl()).blacklist).toEqual([
      "AA:BB:CC:DD:EE:03",
      "AA:BB:CC:DD:EE:04",
    ]);

    const batchUnblock = await app.request("/api/devices/batch/unblock", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ macs: ["AA:BB:CC:DD:EE:03", "AA:BB:CC:DD:EE:04"] }),
    });
    expect(batchUnblock.status).toBe(200);
    expect((await router.getAccessControl()).blacklist).toEqual([]);

    // Batch add & delete websites
    const batchSites = await app.request("/api/blocked-sites/batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ domains: ["facebook.com, youtube.com\ntiktok.com"] }),
    });
    expect(batchSites.status).toBe(201);
    const sitesBody = await batchSites.json();
    expect(sitesBody.added).toEqual(["facebook.com", "youtube.com"]);
    expect(sitesBody.skipped).toEqual(["tiktok.com"]);

    const batchDel = await app.request("/api/blocked-sites/batch/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: ["0", "2"] }),
    });
    expect(batchDel.status).toBe(200);
    expect((await batchDel.json()).sites.map((s: { domain: string }) => s.domain)).toEqual(["facebook.com"]);

    // Batch clear speed limits
    const batchClear = await app.request("/api/devices/batch/clear-speed-limit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ macs: ["AA:BB:CC:DD:EE:03", "AA:BB:CC:DD:EE:04"] }),
    });
    expect(batchClear.status).toBe(200);
    expect((await router.getRateLimits()).rules).toEqual([]);

    // Batch add sites rejects cleanly without partial writes when exceeding 10 router slots
    const tooMany = Array.from({ length: 10 }, (_, i) => `overflow${i}.com`).join(",");
    const overflowRes = await app.request("/api/blocked-sites/batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ domains: [tooMany] }),
    });
    expect(overflowRes.status).toBe(400);
    expect((await router.getUrlFilters()).map((r) => r.domain)).toEqual(["facebook.com"]);

    // Batch speed limit with one invalid MAC makes zero partial SQLite writes
    const badMacRes = await app.request("/api/devices/batch/speed-limit", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        macs: ["AA:BB:CC:DD:EE:03", "not-a-mac"],
        downloadKBps: 100,
        uploadKBps: 50,
      }),
    });
    expect(badMacRes.status).toBe(400);
    expect((await router.getRateLimits()).rules).toEqual([]);
  });
});
