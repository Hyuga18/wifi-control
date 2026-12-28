import { describe, expect, it } from "vitest";
import { NextDnsClient } from "../src/router/nextdns.js";

describe("NextDnsClient", () => {
  it("lists, adds, removes denylist domains and toggles blocked apps", async () => {
    const denylist = new Set<string>(["tiktok.com"]);
    const services = new Set<string>(["roblox"]);
    const calls: Array<{ method: string; url: string; apiKey: string | null }> = [];

    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      calls.push({ method, url, apiKey: headers.get("x-api-key") });

      if (url.endsWith("/denylist") && method === "GET") {
        return new Response(
          JSON.stringify({ data: Array.from(denylist).map((id) => ({ id, active: true })) }),
          { status: 200 },
        );
      }
      if (url.endsWith("/denylist") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { id: string };
        denylist.add(body.id);
        return new Response(null, { status: 204 });
      }
      if (url.includes("/denylist/") && method === "DELETE") {
        const domain = decodeURIComponent(url.split("/denylist/")[1] ?? "");
        denylist.delete(domain);
        return new Response(null, { status: 204 });
      }
      if (url.endsWith("/parentalControl/services") && method === "GET") {
        return new Response(
          JSON.stringify({ data: Array.from(services).map((id) => ({ id, active: true })) }),
          { status: 200 },
        );
      }
      if (url.endsWith("/parentalControl/services") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { id: string };
        services.add(body.id);
        return new Response(null, { status: 204 });
      }
      if (url.includes("/parentalControl/services/") && method === "DELETE") {
        const id = decodeURIComponent(url.split("/parentalControl/services/")[1] ?? "");
        services.delete(id);
        return new Response(null, { status: 204 });
      }
      if (url.startsWith("https://link-ip.nextdns.io/")) {
        return new Response("OK", { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const client = new NextDnsClient({
      apiKey: "test-key",
      profileId: "abc123",
      linkedIpUrl: "https://link-ip.nextdns.io/abc123/secret",
      fetchImpl,
    });

    expect(await client.listDenylist()).toEqual(["tiktok.com"]);
    await client.addToDenylist("facebook.com");
    expect(await client.listDenylist()).toEqual(["tiktok.com", "facebook.com"]);
    await client.removeFromDenylist("tiktok.com");
    expect(await client.listDenylist()).toEqual(["facebook.com"]);

    const apps1 = await client.listBlockedApps();
    expect(apps1.find((a) => a.id === "roblox")?.blocked).toBe(true);
    expect(apps1.find((a) => a.id === "tiktok")?.blocked).toBe(false);

    await client.setAppBlocked("tiktok", true);
    await client.setAppBlocked("roblox", false);
    const apps2 = await client.listBlockedApps();
    expect(apps2.find((a) => a.id === "tiktok")?.blocked).toBe(true);
    expect(apps2.find((a) => a.id === "roblox")?.blocked).toBe(false);

    expect(await client.refreshLinkedIp()).toBe(true);
    expect(calls[0]?.apiKey).toBe("test-key");
  });

  it("rejects invalid profile IDs, empty API keys, unsupported app IDs, and SSRF linked-IP URLs", async () => {
    expect(() => new NextDnsClient({ apiKey: "   ", profileId: "abc123" })).toThrow(/NEXTDNS_API_KEY/);
    expect(() => new NextDnsClient({ apiKey: "k", profileId: "../evil" })).toThrow(/Invalid NEXTDNS_PROFILE_ID/);
    const client = new NextDnsClient({ apiKey: "k", profileId: "abc123", fetchImpl: fetch });
    await expect(client.setAppBlocked("unknown-app", true)).rejects.toThrow(/Unsupported app id/);

    const badUrls = [
      "http://link-ip.nextdns.io/abc123/secret",
      "https://link-ip.nextdns.io.evil.com/abc123/secret",
      "https://link-ip.nextdns.io:8443/abc123/secret",
      "https://user:pass@link-ip.nextdns.io/abc123/secret",
      "https://169.254.169.254/latest/meta-data",
    ];
    for (const url of badUrls) {
      let called = false;
      const c = new NextDnsClient({
        apiKey: "k",
        profileId: "abc123",
        linkedIpUrl: url,
        fetchImpl: (async () => {
          called = true;
          return new Response("OK", { status: 200 });
        }) as typeof fetch,
      });
      expect(await c.refreshLinkedIp()).toBe(false);
      expect(called).toBe(false);
    }
  });
});
