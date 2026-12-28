import { describe, expect, it } from "vitest";
import {
  MAX_MAC_FILTER_RULES,
  MAX_RATE_LIMIT_RULES,
  MAX_URL_FILTER_RULES,
  buildWhitelistForLock,
  decodeSmsContent,
  isScheduleActiveAt,
  kbpsToMbps,
  mbpsToKBps,
  normalizeBlockedDomain,
  normalizeMac,
  parseBatchDomains,
  parseMacList,
  parseRateLimitRule,
  parseSmsDate,
  parseUrlFilterList,
  reconcileRateLimits,
  validateAddBlockedDomain,
  validateBlockDevice,
  validateBlockDevices,
  validateSpeedKBps,
} from "../src/domain/rules.js";

describe("MAC utilities", () => {
  it("normalizes valid MAC addresses to uppercase colon format", () => {
    expect(normalizeMac("aa-bb-cc-11-22-33")).toBe("AA:BB:CC:11:22:33");
    expect(normalizeMac(" a1:b2:c3:d4:e5:f6 ")).toBe("A1:B2:C3:D4:E5:F6");
  });

  it("rejects malformed MAC addresses", () => {
    expect(() => normalizeMac("not-a-mac")).toThrow(/Invalid MAC/i);
    expect(() => normalizeMac("AA:BB:CC")).toThrow(/Invalid MAC/i);
  });

  it("parses semicolon-separated MAC lists and deduplicates", () => {
    expect(parseMacList("aa:bb:cc:11:22:33;AA:BB:CC:11:22:33;;00:11:22:33:44:55")).toEqual([
      "AA:BB:CC:11:22:33",
      "00:11:22:33:44:55",
    ]);
    expect(parseMacList("")).toEqual([]);
  });
});

describe("speed conversion (Mbps <-> KB/s)", () => {
  it("converts Mbps to ZLT S10G KB/s cleanly", () => {
    expect(mbpsToKBps(1)).toBe(125);
    expect(mbpsToKBps(5)).toBe(625);
    expect(mbpsToKBps(10)).toBe(1250);
    expect(mbpsToKBps(0.5)).toBe(63);
  });

  it("rejects non-positive or out-of-range speeds", () => {
    expect(() => mbpsToKBps(0)).toThrow(/positive/i);
    expect(() => mbpsToKBps(-2)).toThrow(/positive/i);
  });

  it("converts KB/s back to readable Mbps", () => {
    expect(kbpsToMbps(125)).toBe(1);
    expect(kbpsToMbps(625)).toBe(5);
    expect(kbpsToMbps(63)).toBe(0.5);
  });

  it("validates direct KB/s values from 1 KB/s up to router maximum", () => {
    expect(validateSpeedKBps(1)).toBe(1);
    expect(validateSpeedKBps(50)).toBe(50);
    expect(validateSpeedKBps(125.4)).toBe(125);
    expect(validateSpeedKBps(1_000_000)).toBe(1_000_000);
    expect(() => validateSpeedKBps(0.6)).toThrow(/1 and 1000000/);
    expect(() => validateSpeedKBps(0)).toThrow(/1 and 1000000/);
    expect(() => validateSpeedKBps(1_000_001)).toThrow(/1 and 1000000/);
  });
});

describe("rate limit rule parsing", () => {
  it("parses ZLT S10G comma-separated rule strings", () => {
    expect(parseRateLimitRule(0, "192.168.254.102,625,250,GuestPhone")).toEqual({
      index: 0,
      ipAddress: "192.168.254.102",
      downloadKBps: 625,
      uploadKBps: 250,
      comment: "GuestPhone",
    });
  });

  it("returns null for empty or invalid rule strings", () => {
    expect(parseRateLimitRule(1, "")).toBeNull();
    expect(parseRateLimitRule(2, "bad-data")).toBeNull();
  });
});

describe("anti-lockout & MAC filter validation", () => {
  const adminMac = "AA:AA:AA:AA:AA:AA";

  it("refuses to block the admin device itself or any extra protected admin device", () => {
    expect(() => validateBlockDevice(adminMac, [], adminMac)).toThrow(/admin|own device|lock yourself out/i);
    expect(() =>
      validateBlockDevices(["11:22:33:44:55:66", "BB:BB:BB:BB:BB:BB"], [], [adminMac, "BB:BB:BB:BB:BB:BB"]),
    ).toThrow(/admin|own device|lock yourself out/i);
  });

  it("enforces the 10-entry ZLT S10G blacklist cap", () => {
    const full = Array.from({ length: MAX_MAC_FILTER_RULES }, (_, i) => `00:00:00:00:00:0${i}`);
    expect(() => validateBlockDevice("11:22:33:44:55:66", full, adminMac)).toThrow(/10/);
  });

  it("adds a new MAC without duplicates", () => {
    expect(validateBlockDevice("11:22:33:44:55:66", ["11:22:33:44:55:66"], adminMac)).toEqual([
      "11:22:33:44:55:66",
    ]);
    expect(validateBlockDevice("22:33:44:55:66:77", ["11:22:33:44:55:66"], adminMac)).toEqual([
      "11:22:33:44:55:66",
      "22:33:44:55:66:77",
    ]);
  });

  it("builds a lock-Wi-Fi whitelist that always includes the admin Mac and extra protected admin MACs", () => {
    const list = buildWhitelistForLock(
      ["11:22:33:44:55:66"],
      ["22:33:44:55:66:77"],
      adminMac,
      ["BB:BB:BB:BB:BB:BB"],
    );
    expect(list).toContain(adminMac);
    expect(list).toContain("BB:BB:BB:BB:BB:BB");
    expect(list).toContain("11:22:33:44:55:66");
    expect(list).toContain("22:33:44:55:66:77");
  });

  it("refuses whitelist lock when adminMac is missing so you cannot lock yourself out", () => {
    expect(() => buildWhitelistForLock(["11:22:33:44:55:66"], [], null)).toThrow(/admin device MAC/i);
  });

  it("enforces 10-entry cap on whitelist lock", () => {
    const many = Array.from({ length: 12 }, (_, i) => `00:00:00:00:00:${i.toString(16).padStart(2, "0")}`);
    expect(() => buildWhitelistForLock(many, [], adminMac)).toThrow(/10/);
  });
});

describe("MAC-to-IP rate-limit reconciliation", () => {
  it("adds missing rule when a limited device is online", () => {
    const plan = reconcileRateLimits(
      [{ mac: "11:22:33:44:55:66", downloadKBps: 625, uploadKBps: 250 }],
      [{ mac: "11:22:33:44:55:66", ip: "192.168.254.105", hostname: "tv", connection: "wifi" }],
      [],
    );
    expect(plan.toDeleteIndexes).toEqual([]);
    expect(plan.toAdd).toEqual([
      {
        ipAddress: "192.168.254.105",
        downloadKBps: 625,
        uploadKBps: 250,
        comment: "wc:112233445566",
      },
    ]);
    expect(plan.shouldEnable).toBe(true);
  });

  it("updates rule automatically when a limited device gets a new DHCP IP", () => {
    const plan = reconcileRateLimits(
      [{ mac: "11:22:33:44:55:66", downloadKBps: 625, uploadKBps: 250 }],
      [{ mac: "11:22:33:44:55:66", ip: "192.168.254.120", hostname: "tv", connection: "wifi" }],
      [
        {
          index: 0,
          ipAddress: "192.168.254.105",
          downloadKBps: 625,
          uploadKBps: 250,
          comment: "wc:112233445566",
        },
      ],
    );
    expect(plan.toDeleteIndexes).toEqual([0]);
    expect(plan.toAdd).toEqual([
      {
        ipAddress: "192.168.254.120",
        downloadKBps: 625,
        uploadKBps: 250,
        comment: "wc:112233445566",
      },
    ]);
  });

  it("is a no-op when the router rule already matches IP and speeds", () => {
    const plan = reconcileRateLimits(
      [{ mac: "11:22:33:44:55:66", downloadKBps: 625, uploadKBps: 250 }],
      [{ mac: "11:22:33:44:55:66", ip: "192.168.254.105", hostname: "tv", connection: "wifi" }],
      [
        {
          index: 0,
          ipAddress: "192.168.254.105",
          downloadKBps: 625,
          uploadKBps: 250,
          comment: "wc:112233445566",
        },
      ],
    );
    expect(plan.toDeleteIndexes).toEqual([]);
    expect(plan.toAdd).toEqual([]);
    expect(plan.shouldEnable).toBe(true);
  });

  it("removes orphaned managed rules without touching unmanaged manual router rules", () => {
    const plan = reconcileRateLimits(
      [],
      [],
      [
        { index: 0, ipAddress: "192.168.254.105", downloadKBps: 625, uploadKBps: 250, comment: "wc:112233445566" },
        { index: 1, ipAddress: "192.168.254.110", downloadKBps: 300, uploadKBps: 100, comment: "manual-rule" },
      ],
    );
    expect(plan.toDeleteIndexes).toEqual([0]);
    expect(plan.toAdd).toEqual([]);
    expect(plan.shouldEnable).toBe(true); // manual rule still exists
  });

  it("respects the 10-rule hardware slot cap", () => {
    const desired = Array.from({ length: MAX_RATE_LIMIT_RULES + 1 }, (_, i) => ({
      mac: `00:00:00:00:00:${i.toString(16).padStart(2, "0")}`,
      downloadKBps: 125,
      uploadKBps: 125,
    }));
    const stations = desired.map((d, i) => ({
      mac: d.mac,
      ip: `192.168.254.${100 + i}`,
      hostname: `Dev ${i}`,
      connection: "wifi" as const,
    }));
    const plan = reconcileRateLimits(desired, stations, []);
    expect(plan.toAdd.length).toBe(MAX_RATE_LIMIT_RULES);
    expect(plan.overflowMacs.length).toBe(1);
  });
});

describe("website blocking rules", () => {
  it("normalizes pasted URLs into clean domains", () => {
    expect(normalizeBlockedDomain("https://www.TikTok.com/foryou?lang=en")).toBe("tiktok.com");
    expect(normalizeBlockedDomain("  HTTP://facebook.com:443/feed ")).toBe("facebook.com");
    expect(normalizeBlockedDomain("m.youtube.com")).toBe("m.youtube.com");
  });

  it("rejects malformed domains or delimiter injection", () => {
    expect(() => normalizeBlockedDomain("not a domain")).toThrow(/Invalid website domain/i);
    expect(() => normalizeBlockedDomain("tiktok.com;evil.com")).toThrow(/Invalid website domain/i);
    expect(() => normalizeBlockedDomain("localhost")).toThrow(/Invalid website domain/i);
  });

  it("parses semicolon-delimited router websURLFilters", () => {
    expect(parseUrlFilterList("tiktok.com;facebook.com")).toEqual([
      { index: 0, domain: "tiktok.com" },
      { index: 1, domain: "facebook.com" },
    ]);
    expect(parseUrlFilterList("")).toEqual([]);
  });

  it("prevents duplicates and enforces the 10-site router cap", () => {
    expect(() =>
      validateAddBlockedDomain("https://www.tiktok.com/", [{ index: 0, domain: "tiktok.com" }]),
    ).toThrow(/already blocked/i);

    const full = Array.from({ length: MAX_URL_FILTER_RULES }, (_, i) => ({
      index: i,
      domain: `site${i}.com`,
    }));
    expect(() => validateAddBlockedDomain("extra.com", full)).toThrow(/10/);
  });

  it("parses multi-line/comma-separated batch domains and enforces batch anti-lockout", () => {
    expect(parseBatchDomains(["https://www.TikTok.com/, facebook.com\nYOUTUBE.com tiktok.com"])).toEqual([
      "tiktok.com",
      "facebook.com",
      "youtube.com",
    ]);
    expect(() => parseBatchDomains(["   ,  "])).toThrow(/at least one/i);
    expect(() =>
      validateBlockDevices(["11:22:33:44:55:66", "AA:AA:AA:AA:AA:AA"], [], "AA:AA:AA:AA:AA:AA"),
    ).toThrow(/admin device/i);
  });
});

describe("SMS decoding and quiet-hours schedules", () => {
  it("decodes UTF-16BE hex SMS payloads and router timestamps", () => {
    expect(decodeSmsContent("0047004F004D004F0021")).toBe("GOMO!");
    expect(decodeSmsContent("Plain text fallback")).toBe("Plain text fallback");
    expect(parseSmsDate("26,12,25,21,54,51,+32")).toBe("2026-12-25 21:54:51");
  });

  it("evaluates both daytime and overnight quiet-hours windows accurately", () => {
    // Overnight 23:00 -> 06:00
    expect(isScheduleActiveAt("23:00", "06:00", new Date(2026, 11, 28, 23, 30))).toBe(true);
    expect(isScheduleActiveAt("23:00", "06:00", new Date(2026, 11, 28, 2, 15))).toBe(true);
    expect(isScheduleActiveAt("23:00", "06:00", new Date(2026, 11, 28, 6, 0))).toBe(false);
    expect(isScheduleActiveAt("23:00", "06:00", new Date(2026, 11, 28, 14, 0))).toBe(false);

    // Same-day 09:00 -> 17:00
    expect(isScheduleActiveAt("09:00", "17:00", new Date(2026, 11, 28, 12, 0))).toBe(true);
    expect(isScheduleActiveAt("09:00", "17:00", new Date(2026, 11, 28, 18, 0))).toBe(false);
  });
});
