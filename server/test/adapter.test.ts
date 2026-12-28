import { describe, expect, it } from "vitest";
import { ZltS10gAdapter } from "../src/router/zlt-s10g.js";

function createFakeRouterFetch() {
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  let loggedIn = false;
  let csrfCounter = 0;

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    calls.push({ method, url, body });

    const respond = (json: unknown, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(json), {
        status: 200,
        headers: { "content-type": "application/json", ...headers },
      });

    if (method === "GET") {
      const parsed = new URL(url);
      const cmd = parsed.searchParams.get("cmd") ?? "";

      if (cmd === "get_csrf_token") {
        csrfCounter++;
        return respond({ token: `tok_${csrfCounter}` });
      }
      if (!loggedIn) {
        return respond({ RateLimitEnable: "", ACL_mode: "", wa_inner_version: "" });
      }
      if (cmd === "station_list") {
        return respond({
          station_list: [
            { mac_addr: "aa:bb:cc:11:22:33", hostname: "Phone", ip_addr: "192.168.254.102" },
          ],
        });
      }
      if (cmd === "lan_station_list") {
        return respond({ lan_station_list: [] });
      }
      if (cmd.includes("RateLimitRules_0")) {
        return respond({
          RateLimitEnable: "1",
          RateLimitRules_0: "192.168.254.102,625,250,wc:AABBCC112233",
          RateLimitRules_1: "",
        });
      }
      if (cmd.includes("websURLFilters")) {
        return respond({
          wa_inner_version: "ML100_CPE_3W0XX1G_R02B01P14",
          websURLFilters: "tiktok.com;facebook.com",
        });
      }
      if (cmd.includes("wa_inner_version")) {
        return respond({
          wa_inner_version: "ML100_CPE_3W0XX1G_R02B01P14",
          RateLimitEnable: "0",
          ACL_mode: "0",
        });
      }
      if (cmd === "loginfo") {
        return respond({ loginfo: loggedIn ? "ok" : "" });
      }
      if (cmd.includes("WPAPSK1_encode")) {
        return respond({
          SSID1: "GlobeTest",
          WPAPSK1_encode: Buffer.from("secret1234").toString("base64"),
          AuthMode: "WPA2PSK",
          EncrypType: "CCMP",
          HideSSID: "0",
          MAX_Access_num: "8",
          NoForwarding: "0",
          show_qrcode_flag: "1",
        });
      }
      return respond({});
    }

    const form = new URLSearchParams(body ?? "");
    const goformId = form.get("goformId");
    if (goformId === "LOGIN") {
      const user = Buffer.from(form.get("username") ?? "", "base64").toString("utf8");
      const pass = Buffer.from(form.get("password") ?? "", "base64").toString("utf8");
      if (user === "user" && pass === "pass123") {
        loggedIn = true;
        return respond({ result: "0" }, { "set-cookie": "zweb_session=abc123; Path=/" });
      }
      return respond({ result: "3" });
    }
    if (goformId === "LOGOUT") {
      loggedIn = false;
      return respond({ result: "success" });
    }
    if (!loggedIn) {
      return respond({ result: "failure" });
    }
    return respond({ result: "success" });
  }) as typeof fetch;

  return { fetchImpl, calls };
}

describe("ZltS10gAdapter", () => {
  it("authenticates with base64 credentials and parses stations, rate limits, and Wi-Fi", async () => {
    const { fetchImpl, calls } = createFakeRouterFetch();
    const adapter = new ZltS10gAdapter({
      baseUrl: "http://192.168.254.254",
      username: "user",
      password: "pass123",
      fetchImpl,
    });

    const caps = await adapter.getCapabilities();
    expect(caps.firmware).toBe("ML100_CPE_3W0XX1G_R02B01P14");
    expect(caps.rateLimit).toBe(true);

    const stations = await adapter.getStations();
    expect(stations).toEqual([
      { mac: "AA:BB:CC:11:22:33", ip: "192.168.254.102", hostname: "Phone", connection: "wifi" },
    ]);

    const limits = await adapter.getRateLimits();
    expect(limits.enabled).toBe(true);
    expect(limits.rules).toEqual([
      {
        index: 0,
        ipAddress: "192.168.254.102",
        downloadKBps: 625,
        uploadKBps: 250,
        comment: "wc:AABBCC112233",
      },
    ]);

    const wifi = await adapter.getWifiConfig();
    expect(wifi.ssid).toBe("GlobeTest");
    expect(wifi.password).toBe("secret1234");

    await adapter.setWifiPassword("newpass5678");
    const wifiPost = calls.find((c) => c.body?.includes("SET_WIFI_SSID1_SETTINGS"));
    expect(wifiPost?.body).toContain(
      `passphrase=${encodeURIComponent(Buffer.from("newpass5678").toString("base64"))}`,
    );

    const sites = await adapter.getUrlFilters();
    expect(sites).toEqual([
      { index: 0, domain: "tiktok.com" },
      { index: 1, domain: "facebook.com" },
    ]);
    await adapter.addUrlFilter("youtube.com");
    expect(calls.some((c) => c.body?.includes("goformId=URL_FILTER_ADD") && c.body?.includes("addURLFilter=youtube.com"))).toBe(true);
    await adapter.deleteUrlFilters([1]);
    expect(calls.some((c) => c.body?.includes("goformId=URL_FILTER_DELETE") && c.body?.includes("url_filter_delete_id=1%3B"))).toBe(true);
  });

  it("surfaces clear errors for wrong passwords", async () => {
    const { fetchImpl } = createFakeRouterFetch();
    const adapter = new ZltS10gAdapter({
      baseUrl: "http://192.168.254.254",
      username: "user",
      password: "wrong",
      fetchImpl,
    });

    await expect(adapter.getCapabilities()).rejects.toThrow(/badPassword/i);
  });

  it("logs in only once on cold getStations() and does not re-login when websURLFilters is empty", async () => {
    let loginCount = 0;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const respond = (json: unknown) =>
        new Response(JSON.stringify(json), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      if (method === "POST") {
        const form = new URLSearchParams(String(init?.body ?? ""));
        if (form.get("goformId") === "LOGIN") {
          loginCount++;
          return respond({ result: "0" });
        }
        return respond({ result: "success" });
      }
      const cmd = new URL(url).searchParams.get("cmd") ?? "";
      if (cmd === "get_csrf_token") return respond({ token: "tok" });
      if (cmd === "station_list") return respond({ station_list: [] });
      if (cmd === "lan_station_list") return respond({ lan_station_list: [] });
      if (cmd.includes("websURLFilters")) {
        return respond({ wa_inner_version: "ML100", websURLFilters: "" });
      }
      return respond({});
    }) as typeof fetch;

    const adapter = new ZltS10gAdapter({
      baseUrl: "http://192.168.254.254",
      username: "user",
      password: "pass123",
      fetchImpl,
    });

    await adapter.getStations();
    const sites = await adapter.getUrlFilters();
    expect(sites).toEqual([]);
    expect(loginCount).toBe(1);
  });
});
