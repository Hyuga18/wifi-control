import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import type { WifiService } from "../service/wifi-service.js";

const PIN_COOKIE = "wc_pin";
const MAX_FAILED_PIN_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 60_000;

function sha256(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

function hmacToken(secret: Buffer, value: string): string {
  return crypto.createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function pinsMatch(expected: string, actual: string): boolean {
  return crypto.timingSafeEqual(sha256(expected), sha256(actual));
}

const renameSchema = z.object({
  nickname: z.string().max(64).nullable().optional(),
  known: z.boolean().optional(),
  isAdmin: z.boolean().optional(),
});

const speedLimitSchema = z.union([
  z.object({
    downloadKBps: z.number().min(1).max(1_000_000),
    uploadKBps: z.number().min(1).max(1_000_000),
  }),
  z.object({
    downloadMbps: z.number().positive().max(1000),
    uploadMbps: z.number().positive().max(1000),
  }),
]);

const lockSchema = z.object({
  locked: z.boolean(),
});

const passwordSchema = z.object({
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(63, "Password must be at most 63 characters")
    .regex(/^[\x20-\x7e]+$/, "Password must contain printable ASCII characters only"),
});

const pinLoginSchema = z.object({
  pin: z.string().min(1),
});

const blockedSiteSchema = z.object({
  domain: z.string().min(1, "Enter a website domain").max(200),
});

const blockedAppSchema = z.object({
  blocked: z.boolean(),
});

const batchMacsSchema = z.object({
  macs: z.array(z.string().min(1)).min(1, "Select at least one device").max(32),
});

const timedBatchMacsSchema = z.object({
  macs: z.array(z.string().min(1)).min(1, "Select at least one device").max(32),
  durationMinutes: z.number().int().min(1).max(1440).optional(),
});

const batchSpeedLimitSchema = z.union([
  z.object({
    macs: z.array(z.string().min(1)).min(1, "Select at least one device").max(32),
    downloadKBps: z.number().min(1).max(1_000_000),
    uploadKBps: z.number().min(1).max(1_000_000),
    durationMinutes: z.number().int().min(1).max(1440).optional(),
  }),
  z.object({
    macs: z.array(z.string().min(1)).min(1, "Select at least one device").max(32),
    downloadMbps: z.number().positive().max(1000),
    uploadMbps: z.number().positive().max(1000),
    durationMinutes: z.number().int().min(1).max(1440).optional(),
  }),
]);

const batchBlockedSitesSchema = z.object({
  domains: z.array(z.string().min(1).max(2000)).min(1).max(50),
});

const batchDeleteSitesSchema = z.object({
  ids: z.array(z.string().min(1).max(253)).min(1).max(50),
});

const modeSchema = z.object({
  mode: z.enum(["normal", "work", "gaming"]),
});

const deviceTimerSchema = z.object({
  kind: z.enum(["block", "limit"]),
  durationMinutes: z.number().int().min(1).max(1440),
  downloadKBps: z.number().min(1).max(1_000_000).optional(),
  uploadKBps: z.number().min(1).max(1_000_000).optional(),
});

const deviceScheduleSchema = z.object({
  kind: z.enum(["block", "limit"]),
  startTime: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Use HH:MM 24-hour format"),
  endTime: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Use HH:MM 24-hour format"),
  downloadKBps: z.number().min(1).max(1_000_000).optional(),
  uploadKBps: z.number().min(1).max(1_000_000).optional(),
  enabled: z.boolean().optional(),
});

export interface AppOptions {
  service: WifiService;
  appPin?: string;
  staticDir?: string;
}

export function createApp({ service, appPin = "", staticDir }: AppOptions): Hono {
  const app = new Hono();
  const normalizedPin = appPin.trim();
  const pinRequired = normalizedPin.length > 0;
  // Per-boot random key so cookies never hold a raw reversible PIN hash.
  const sessionSecret = crypto.randomBytes(32);
  const expectedCookieToken = pinRequired ? hmacToken(sessionSecret, normalizedPin) : "";
  let failedAttempts = 0;
  let lockoutUntil = 0;

  const isLockedOut = () => Date.now() < lockoutUntil;

  const recordPinFailure = () => {
    failedAttempts++;
    if (failedAttempts >= MAX_FAILED_PIN_ATTEMPTS) {
      lockoutUntil = Date.now() + PIN_LOCKOUT_MS;
      failedAttempts = 0;
    }
  };

  const isAuthorized = (headerPin: string | undefined, cookieToken: string | undefined): boolean => {
    if (!pinRequired) return true;
    if (cookieToken && safeEqualString(expectedCookieToken, cookieToken)) return true;
    if (headerPin && !isLockedOut()) {
      if (pinsMatch(normalizedPin, headerPin)) {
        failedAttempts = 0;
        return true;
      }
      recordPinFailure();
    }
    return false;
  };

  // Block cross-site browser requests (CSRF) even when APP_PIN is blank.
  app.use("/api/*", async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      const fetchSite = c.req.header("sec-fetch-site");
      if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
        return c.json({ error: "Cross-site requests are blocked" }, 403);
      }
      const origin = c.req.header("origin");
      const host = c.req.header("host");
      if (origin && host) {
        try {
          if (new URL(origin).host !== host) {
            return c.json({ error: "Cross-origin requests are blocked" }, 403);
          }
        } catch {
          return c.json({ error: "Invalid Origin header" }, 403);
        }
      }
    }
    return next();
  });

  app.get("/api/health", (c) => c.json({ ok: true, pinRequired }));

  app.get("/api/auth/status", (c) => {
    const authorized = isAuthorized(c.req.header("x-app-pin"), getCookie(c, PIN_COOKIE));
    return c.json({ pinRequired, authorized });
  });

  app.post("/api/auth/login", async (c) => {
    if (!pinRequired) return c.json({ ok: true });
    if (isLockedOut()) {
      return c.json({ error: "Too many PIN attempts. Wait 60 seconds and try again." }, 429);
    }
    const parsed = pinLoginSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || !pinsMatch(normalizedPin, parsed.data.pin)) {
      recordPinFailure();
      return c.json({ error: "Invalid PIN" }, 401);
    }
    failedAttempts = 0;
    const isHttps =
      c.req.header("x-forwarded-proto") === "https" || c.req.url.startsWith("https://");
    setCookie(c, PIN_COOKIE, expectedCookieToken, {
      httpOnly: true,
      sameSite: "Strict",
      secure: isHttps,
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    return c.json({ ok: true });
  });

  app.post("/api/auth/logout", (c) => {
    deleteCookie(c, PIN_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  // Protect all remaining /api/* routes when APP_PIN is configured.
  app.use("/api/*", async (c, next) => {
    if (
      c.req.path === "/api/health" ||
      c.req.path.startsWith("/api/auth/")
    ) {
      return next();
    }
    if (!isAuthorized(c.req.header("x-app-pin"), getCookie(c, PIN_COOKIE))) {
      return c.json({ error: "PIN required" }, 401);
    }
    return next();
  });

  app.get("/api/dashboard", async (c) => {
    const data = await service.getDashboard();
    return c.json(data);
  });

  // Register batch device routes before :mac parameterized routes.
  app.post("/api/devices/batch/block", async (c) => {
    const parsed = timedBatchMacsSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid batch request" }, 400);
    }
    try {
      await service.blockDevices(parsed.data.macs, {
        durationMinutes: parsed.data.durationMinutes,
      });
      return c.json({ ok: true, count: parsed.data.macs.length });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to block devices" }, 400);
    }
  });

  app.post("/api/devices/batch/unblock", async (c) => {
    const parsed = batchMacsSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid batch request" }, 400);
    }
    try {
      await service.unblockDevices(parsed.data.macs);
      return c.json({ ok: true, count: parsed.data.macs.length });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to unblock devices" }, 400);
    }
  });

  app.put("/api/devices/batch/speed-limit", async (c) => {
    const parsed = batchSpeedLimitSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid batch speed limit" }, 400);
    }
    try {
      const { macs, durationMinutes, ...speed } = parsed.data;
      const result = await service.setDevicesSpeedLimit(macs, speed, { durationMinutes });
      return c.json({ ok: true, count: macs.length, ...result });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to set batch speed limits" }, 400);
    }
  });

  app.post("/api/devices/batch/clear-speed-limit", async (c) => {
    const parsed = batchMacsSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid batch request" }, 400);
    }
    try {
      await service.clearDevicesSpeedLimit(parsed.data.macs);
      return c.json({ ok: true, count: parsed.data.macs.length });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to clear batch speed limits" }, 400);
    }
  });

  app.patch("/api/devices/:mac", async (c) => {
    const parsed = renameSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, 400);
    }
    try {
      const mac = c.req.param("mac");
      let device = undefined;
      if (parsed.data.isAdmin !== undefined) {
        device = await service.setDeviceAdmin(mac, parsed.data.isAdmin);
      }
      if (parsed.data.nickname !== undefined) {
        device = service.renameDevice(mac, parsed.data.nickname);
      }
      if (parsed.data.known) {
        service.acknowledgeDevice(mac);
      }
      return device ? c.json({ device }) : c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Invalid device" }, 400);
    }
  });

  app.post("/api/devices/:mac/block", async (c) => {
    try {
      await service.blockDevice(c.req.param("mac"));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to block device" }, 400);
    }
  });

  app.post("/api/devices/:mac/unblock", async (c) => {
    try {
      await service.unblockDevice(c.req.param("mac"));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to unblock device" }, 400);
    }
  });

  app.put("/api/devices/:mac/speed-limit", async (c) => {
    const parsed = speedLimitSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid speed limit" }, 400);
    }
    try {
      const result = await service.setDeviceSpeedLimit(c.req.param("mac"), parsed.data);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to set speed limit" }, 400);
    }
  });

  app.delete("/api/devices/:mac/speed-limit", async (c) => {
    try {
      await service.clearDeviceSpeedLimit(c.req.param("mac"));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to remove speed limit" }, 400);
    }
  });

  app.put("/api/devices/:mac/timer", async (c) => {
    const parsed = deviceTimerSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid timer payload" }, 400);
    }
    try {
      const timer = await service.setDeviceTimer(c.req.param("mac"), parsed.data);
      return c.json({ ok: true, timer });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to set timer" }, 400);
    }
  });

  app.delete("/api/devices/:mac/timer", async (c) => {
    try {
      await service.clearDeviceTimer(c.req.param("mac"));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to clear timer" }, 400);
    }
  });

  app.put("/api/devices/:mac/schedule", async (c) => {
    const parsed = deviceScheduleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid schedule payload" }, 400);
    }
    try {
      const schedule = await service.setDeviceSchedule(c.req.param("mac"), parsed.data);
      return c.json({ ok: true, schedule });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to save schedule" }, 400);
    }
  });

  app.delete("/api/devices/:mac/schedule", async (c) => {
    try {
      await service.clearDeviceSchedule(c.req.param("mac"));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to remove schedule" }, 400);
    }
  });

  app.put("/api/mode", async (c) => {
    const parsed = modeSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid mode" }, 400);
    }
    try {
      const result = await service.setControlMode(parsed.data.mode);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to switch mode" }, 400);
    }
  });

  app.get("/api/sms", async (c) => {
    try {
      const rawLimit = c.req.query("limit");
      const limit = rawLimit && /^\d+$/.test(rawLimit) ? Math.min(50, Math.max(1, Number(rawLimit))) : 15;
      const data = await service.getSmsInbox(limit);
      return c.json(data);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to load SMS inbox" }, 502);
    }
  });

  app.post("/api/router/reboot", async (c) => {
    try {
      await service.rebootRouter();
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to reboot router" }, 502);
    }
  });

  app.put("/api/access-control/lock", async (c) => {
    const parsed = lockSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid lock payload" }, 400);
    }
    try {
      await service.setWifiLock(parsed.data.locked);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to toggle Wi-Fi lock" }, 400);
    }
  });

  app.get("/api/wifi", async (c) => {
    try {
      const wifi = await service.getWifiSettings();
      return c.json(wifi);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to load Wi-Fi settings" }, 502);
    }
  });

  app.put("/api/wifi/password", async (c) => {
    const parsed = passwordSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid password" }, 400);
    }
    try {
      await service.updateWifiPassword(parsed.data.password);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to update password" }, 400);
    }
  });

  app.get("/api/blocked-sites", async (c) => {
    try {
      const data = await service.listBlockedSites();
      return c.json(data);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to load blocked sites" }, 502);
    }
  });

  app.post("/api/blocked-sites", async (c) => {
    const parsed = blockedSiteSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid domain" }, 400);
    }
    try {
      const data = await service.addBlockedSite(parsed.data.domain);
      return c.json(data, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to block website" }, 400);
    }
  });

  app.post("/api/blocked-sites/batch", async (c) => {
    const parsed = batchBlockedSitesSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid batch domains" }, 400);
    }
    try {
      const data = await service.addBlockedSites(parsed.data.domains);
      return c.json(data, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to block websites" }, 400);
    }
  });

  app.post("/api/blocked-sites/batch/delete", async (c) => {
    const parsed = batchDeleteSitesSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid batch delete request" }, 400);
    }
    try {
      const data = await service.removeBlockedSites(parsed.data.ids);
      return c.json(data);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to remove websites" }, 400);
    }
  });

  app.delete("/api/blocked-sites/:id", async (c) => {
    const id = c.req.param("id");
    if (!id) {
      return c.json({ error: "Invalid rule identifier" }, 400);
    }
    try {
      const data = await service.removeBlockedSite(id);
      return c.json(data);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to unblock website" }, 400);
    }
  });

  app.put("/api/blocked-apps/:appId", async (c) => {
    const parsed = blockedAppSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid app block payload" }, 400);
    }
    try {
      const data = await service.setBlockedApp(c.req.param("appId"), parsed.data.blocked);
      return c.json(data);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to update app block" }, 400);
    }
  });

  // Serve built PWA static bundle when available.
  if (staticDir && fs.existsSync(staticDir)) {
    const resolvedStatic = path.resolve(staticDir);
    const mimeByExt: Record<string, string> = {
      ".html": "text/html; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".ico": "image/x-icon",
      ".webmanifest": "application/manifest+json; charset=utf-8",
    };

    app.get("*", (c) => {
      if (c.req.path.startsWith("/api/")) {
        return c.json({ error: "Not found" }, 404);
      }
      let reqPath = c.req.path === "/" ? "/index.html" : c.req.path;
      try {
        reqPath = decodeURIComponent(reqPath);
      } catch {
        return c.text("Bad Request", 400);
      }
      if (reqPath.includes("\0")) {
        return c.text("Forbidden", 403);
      }
      const candidate = path.resolve(resolvedStatic, `.${reqPath}`);
      if (candidate !== resolvedStatic && !candidate.startsWith(resolvedStatic + path.sep)) {
        return c.text("Forbidden", 403);
      }
      const target =
        fs.existsSync(candidate) && fs.statSync(candidate).isFile()
          ? candidate
          : path.join(resolvedStatic, "index.html");
      if (!fs.existsSync(target)) {
        return c.text("Not Found", 404);
      }
      const ext = path.extname(target).toLowerCase();
      return c.body(fs.readFileSync(target), 200, {
        "Content-Type": mimeByExt[ext] ?? "application/octet-stream",
      });
    });
  }

  return app;
}
