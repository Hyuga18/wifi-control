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

  it("supports modes, timed pause/limit auto-expiry, quiet-hours schedules, SMS inbox, and reboot", async () => {
    const { app, router, service } = setup();
    await app.request("/api/dashboard");

    // Work mode caps all non-admin online devices (3 devices)
    const workRes = await app.request("/api/mode", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "work" }),
    });
    expect(workRes.status).toBe(200);
    expect((await router.getRateLimits()).rules.length).toBe(3);

    // Normal mode lifts those caps
    const normalRes = await app.request("/api/mode", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "normal" }),
    });
    expect(normalRes.status).toBe(200);
    expect((await router.getRateLimits()).rules.length).toBe(0);

    // Timed block expires cleanly on tickAutomations
    const timerRes = await app.request("/api/devices/AA%3ABB%3ACC%3ADD%3AEE%3A04/timer", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "block", durationMinutes: 30 }),
    });
    expect(timerRes.status).toBe(200);
    expect((await router.getAccessControl()).blacklist).toEqual(["AA:BB:CC:DD:EE:04"]);
    await service.tickAutomations(new Date(Date.now() + 31 * 60_000));
    expect((await router.getAccessControl()).blacklist).toEqual([]);

    // Quiet-hours schedule enforces inside window and releases outside window (and refuses admin block)
    const adminSched = await app.request("/api/devices/AA%3ABB%3ACC%3ADD%3AEE%3A01/schedule", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "block", startTime: "23:00", endTime: "06:00" }),
    });
    expect(adminSched.status).toBe(400);

    const schedRes = await app.request("/api/devices/AA%3ABB%3ACC%3ADD%3AEE%3A03/schedule", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "limit",
        startTime: "23:00",
        endTime: "06:00",
        downloadKBps: 50,
        uploadKBps: 25,
      }),
    });
    expect(schedRes.status).toBe(200);
    await service.tickAutomations(new Date(2026, 11, 28, 23, 30));
    expect((await router.getRateLimits()).rules.some((r) => r.downloadKBps === 50)).toBe(true);
    await service.tickAutomations(new Date(2026, 11, 29, 7, 0));
    expect((await router.getRateLimits()).rules.length).toBe(0);

    // Telemetry, SMS inbox, and reboot
    const dash = await (await app.request("/api/dashboard")).json();
    expect(dash.telemetry.networkType).toBe("LTE");
    expect(dash.telemetry.signalBars).toBe(4);

    const sms = await (await app.request("/api/sms")).json();
    expect(sms.messages.length).toBe(2);
    expect(sms.messages[0].sender).toBe("GOMO");

    const reboot = await app.request("/api/router/reboot", { method: "POST" });
    expect(reboot.status).toBe(200);
    expect(router.rebootCount).toBe(1);
  });

  it("persists schedule enforcement across service restarts, reverts overwritten timers, and unblocks Work apps on work->gaming->normal", async () => {
    const router = new MockRouterAdapter();
    const store = new DeviceStore(":memory:");
    stores.push(store);

    const blockedServices = new Set<string>();
    const nextdns = new NextDnsClient({
      apiKey: "k",
      profileId: "abc123",
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.endsWith("/parentalControl/services") && method === "POST") {
          blockedServices.add((JSON.parse(String(init?.body ?? "{}")) as { id: string }).id);
          return new Response(null, { status: 204 });
        }
        if (url.includes("/parentalControl/services/") && method === "DELETE") {
          blockedServices.delete(decodeURIComponent(url.split("/parentalControl/services/")[1] ?? ""));
          return new Response(null, { status: 204 });
        }
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }) as typeof fetch,
    });

    const svc1 = new WifiService(router, store, nextdns);
    // 1. Schedule enforced in svc1, then released by a brand-new svc2 instance (simulating server restart)
    await svc1.setDeviceSchedule("AA:BB:CC:DD:EE:03", {
      kind: "block",
      startTime: "23:00",
      endTime: "06:00",
    });
    await svc1.tickAutomations(new Date(2026, 11, 28, 23, 30));
    expect((await router.getAccessControl()).blacklist).toEqual(["AA:BB:CC:DD:EE:03"]);

    const svc2 = new WifiService(router, store, nextdns);
    await svc2.tickAutomations(new Date(2026, 11, 29, 7, 0));
    expect((await router.getAccessControl()).blacklist).toEqual([]);

    // 2. Overwriting a block timer with a limit timer unblocks first instead of stranding the block
    await svc2.setDeviceTimer("AA:BB:CC:DD:EE:04", { kind: "block", durationMinutes: 30 });
    expect((await router.getAccessControl()).blacklist).toEqual(["AA:BB:CC:DD:EE:04"]);
    await svc2.setDeviceTimer("AA:BB:CC:DD:EE:04", {
      kind: "limit",
      durationMinutes: 30,
      downloadKBps: 100,
      uploadKBps: 50,
    });
    expect((await router.getAccessControl()).blacklist).toEqual([]);
    expect((await router.getRateLimits()).rules.length).toBe(1);

    // 3. work -> gaming -> normal unblocks Work-mode NextDNS apps cleanly
    await svc2.setControlMode("work");
    expect(blockedServices.has("tiktok")).toBe(true);
    await svc2.setControlMode("gaming");
    expect(blockedServices.has("tiktok")).toBe(false);
    await svc2.setControlMode("normal");
    expect(blockedServices.size).toBe(0);
  });

  it("protects extra admin devices from blocks, speed limits, timers, schedules, and modes, and includes them in Wi-Fi lock", async () => {
    const { app, router } = setup();
    await app.request("/api/dashboard");

    const phoneMac = "AA:BB:CC:DD:EE:02";
    const encodedPhone = encodeURIComponent(phoneMac);

    // Pre-apply a speed limit AND block to confirm marking as admin clears both automatically
    const preLimit = await app.request(`/api/devices/${encodedPhone}/speed-limit`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ downloadKBps: 100, uploadKBps: 50 }),
    });
    expect(preLimit.status).toBe(200);
    expect((await router.getRateLimits()).rules.length).toBe(1);
    const preBlock = await app.request(`/api/devices/${encodedPhone}/block`, { method: "POST" });
    expect(preBlock.status).toBe(200);
    expect((await router.getAccessControl()).blacklist).toContain(phoneMac);

    // Mark Meinard's iPhone as Admin -> unblocks and clears speed limit cleanly
    const markAdmin = await app.request(`/api/devices/${encodedPhone}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ isAdmin: true }),
    });
    expect(markAdmin.status).toBe(200);
    expect((await router.getRateLimits()).rules.length).toBe(0);
    expect((await router.getAccessControl()).blacklist).not.toContain(phoneMac);

    const dash = await (await app.request("/api/dashboard")).json();
    const phone = dash.online.find((d: { mac: string }) => d.mac === phoneMac);
    const host = dash.online.find((d: { mac: string }) => d.mac === "AA:BB:CC:DD:EE:01");
    expect(phone.isAdmin).toBe(true);
    expect(phone.isHost).toBe(false);
    expect(host.isAdmin).toBe(true);
    expect(host.isHost).toBe(true);

    // Refuses block, speed limit, timer, and schedule on the admin iPhone
    expect((await app.request(`/api/devices/${encodedPhone}/block`, { method: "POST" })).status).toBe(400);
    expect(
      (
        await app.request(`/api/devices/${encodedPhone}/speed-limit`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ downloadKBps: 100, uploadKBps: 50 }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(`/api/devices/${encodedPhone}/timer`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind: "limit", durationMinutes: 30, downloadKBps: 100, uploadKBps: 50 }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(`/api/devices/${encodedPhone}/schedule`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind: "limit", startTime: "23:00", endTime: "06:00" }),
        })
      ).status,
    ).toBe(400);

    // Batch block and batch speed limit both refuse when an extra admin MAC is included
    expect(
      (
        await app.request("/api/devices/batch/block", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ macs: ["AA:BB:CC:DD:EE:03", phoneMac] }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request("/api/devices/batch/speed-limit", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            macs: ["AA:BB:CC:DD:EE:03", phoneMac],
            downloadKBps: 100,
            uploadKBps: 50,
          }),
        })
      ).status,
    ).toBe(400);

    // Offline extra admin device is always included when locking Wi-Fi
    const offlineAdminMac = "AA:BB:CC:DD:EE:99";
    expect(
      (
        await app.request(`/api/devices/${encodeURIComponent(offlineAdminMac)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ isAdmin: true }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/api/access-control/lock", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ locked: true }),
        })
      ).status,
    ).toBe(200);
    expect((await router.getAccessControl()).whitelist).toContain(offlineAdminMac);
    expect((await router.getAccessControl()).whitelist).toContain(phoneMac);

    // Work mode skips both host Mac AND admin iPhone (only 2 remaining devices capped)
    const work = await app.request("/api/mode", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "work" }),
    });
    expect(work.status).toBe(200);
    const workBody = await work.json();
    expect(workBody.affectedDevices).toBe(2);
    expect((await router.getRateLimits()).rules.length).toBe(2);

    // Refuses to remove admin from the host Mac itself
    const demoteHost = await app.request("/api/devices/AA%3ABB%3ACC%3ADD%3AEE%3A01", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ isAdmin: false }),
    });
    expect(demoteHost.status).toBe(400);

    // Removing admin from the phone works and re-enables limiting
    const unmark = await app.request(`/api/devices/${encodedPhone}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ isAdmin: false }),
    });
    expect(unmark.status).toBe(200);
    const limitAfter = await app.request(`/api/devices/${encodedPhone}/speed-limit`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ downloadKBps: 100, uploadKBps: 50 }),
    });
    expect(limitAfter.status).toBe(200);
  });

  it("supports timed batch speed limits, timed batch blocks, and clears old limit timer on permanent cap", async () => {
    const { app, router, service } = setup();
    await app.request("/api/dashboard");

    const macA = "AA:BB:CC:DD:EE:03";
    const macB = "AA:BB:CC:DD:EE:04";

    // 1. Batch timed speed limit (45 minutes) applies speed caps AND timers, then auto-expires
    const batchTimedLimit = await app.request("/api/devices/batch/speed-limit", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        macs: [macA, macB],
        downloadKBps: 150,
        uploadKBps: 75,
        durationMinutes: 45,
      }),
    });
    expect(batchTimedLimit.status).toBe(200);
    expect((await router.getRateLimits()).rules.length).toBe(2);
    const dashAfterTimed = await (await app.request("/api/dashboard")).json();
    expect(dashAfterTimed.online.find((d: { mac: string }) => d.mac === macA).timer?.kind).toBe("limit");
    expect(dashAfterTimed.online.find((d: { mac: string }) => d.mac === macB).timer?.kind).toBe("limit");

    // 2. Setting a permanent speed limit on macA clears its old limit timer so it survives past 45m
    const permRes = await app.request(`/api/devices/${encodeURIComponent(macA)}/speed-limit`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ downloadKBps: 250, uploadKBps: 100 }),
    });
    expect(permRes.status).toBe(200);

    await service.tickAutomations(new Date(Date.now() + 46 * 60_000));
    const rulesAfterTick = (await router.getRateLimits()).rules;
    expect(rulesAfterTick.length).toBe(1);
    expect(rulesAfterTick[0].downloadKBps).toBe(250);

    // 3. Batch timed block (30 minutes) blocks both devices and auto-unblocks on expiry
    const batchTimedBlock = await app.request("/api/devices/batch/block", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ macs: [macA, macB], durationMinutes: 30 }),
    });
    expect(batchTimedBlock.status).toBe(200);
    expect((await router.getAccessControl()).blacklist).toEqual([macA, macB]);
    await service.tickAutomations(new Date(Date.now() + 31 * 60_000));
    expect((await router.getAccessControl()).blacklist).toEqual([]);

    // 4. Work/Gaming -> Normal preserves active limit timers instead of deleting them
    await app.request(`/api/devices/${encodeURIComponent(macA)}/timer`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "limit", durationMinutes: 60, downloadKBps: 200, uploadKBps: 100 }),
    });
    await app.request("/api/mode", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "work" }),
    });
    await app.request("/api/mode", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "normal" }),
    });
    const dashAfterMode = await (await app.request("/api/dashboard")).json();
    const devA = dashAfterMode.online.find((d: { mac: string }) => d.mac === macA);
    expect(devA.timer?.kind).toBe("limit");
    expect(devA.speedLimit?.downloadKBps).toBe(200);

    // 5. Timed batch block overwrites existing limit timer, and timed batch limit overwrites block timer
    await app.request("/api/devices/batch/block", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ macs: [macA], durationMinutes: 20 }),
    });
    expect((await router.getRateLimits()).rules.length).toBe(0);
    expect((await router.getAccessControl()).blacklist).toEqual([macA]);

    await app.request("/api/devices/batch/speed-limit", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ macs: [macA], downloadKBps: 125, uploadKBps: 63, durationMinutes: 20 }),
    });
    expect((await router.getAccessControl()).blacklist).toEqual([]);
    expect((await router.getRateLimits()).rules.length).toBe(1);

    // 6. Clearing speed limit removes matching limit timer; manual unblock removes matching block timer
    await app.request(`/api/devices/${encodeURIComponent(macA)}/speed-limit`, { method: "DELETE" });
    const dashCleared = await (await app.request("/api/dashboard")).json();
    expect(dashCleared.online.find((d: { mac: string }) => d.mac === macA).timer).toBeNull();

    await app.request(`/api/devices/${encodeURIComponent(macB)}/timer`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "block", durationMinutes: 20 }),
    });
    await app.request(`/api/devices/${encodeURIComponent(macB)}/unblock`, { method: "POST" });
    const dashUnblocked = await (await app.request("/api/dashboard")).json();
    expect(dashUnblocked.online.find((d: { mac: string }) => d.mac === macB).timer).toBeNull();
  });
});
