export interface NextDnsOptions {
  apiKey: string;
  profileId: string;
  linkedIpUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface BlockedAppItem {
  id: string;
  name: string;
  blocked: boolean;
}

export const SUPPORTED_BLOCK_APPS: ReadonlyArray<{ id: string; name: string }> = [
  { id: "tiktok", name: "TikTok" },
  { id: "facebook", name: "Facebook" },
  { id: "instagram", name: "Instagram" },
  { id: "youtube", name: "YouTube" },
  { id: "roblox", name: "Roblox" },
  { id: "netflix", name: "Netflix" },
  { id: "messenger", name: "Messenger" },
  { id: "twitter", name: "X / Twitter" },
  { id: "discord", name: "Discord" },
  { id: "twitch", name: "Twitch" },
  { id: "steam", name: "Steam" },
  { id: "snapchat", name: "Snapchat" },
];

const SUPPORTED_APP_IDS = new Set(SUPPORTED_BLOCK_APPS.map((a) => a.id));
const PROFILE_ID_REGEX = /^[a-zA-Z0-9]{4,16}$/;

export class NextDnsClient {
  readonly profileId: string;
  private readonly apiKey: string;
  private readonly linkedIpUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: NextDnsOptions) {
    const apiKey = options.apiKey.trim();
    if (!apiKey) {
      throw new Error("NEXTDNS_API_KEY cannot be empty");
    }
    const profileId = options.profileId.trim();
    if (!PROFILE_ID_REGEX.test(profileId)) {
      throw new Error("Invalid NEXTDNS_PROFILE_ID format");
    }
    this.profileId = profileId;
    this.apiKey = apiKey;
    this.linkedIpUrl = (options.linkedIpUrl ?? "").trim();
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  static isValidLinkedIpUrl(raw: string): boolean {
    if (!raw.trim()) return false;
    try {
      const parsed = new URL(raw.trim());
      return (
        parsed.protocol === "https:" &&
        parsed.hostname === "link-ip.nextdns.io" &&
        parsed.port === "" &&
        parsed.username === "" &&
        parsed.password === ""
      );
    } catch {
      return false;
    }
  }

  private async request<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const headers: Record<string, string> = {
        "X-Api-Key": this.apiKey,
      };
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
      }
      const res = await this.fetchImpl(`https://api.nextdns.io/profiles/${this.profileId}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      if (res.status === 204) {
        return undefined as T;
      }

      const text = await res.text();
      if (!res.ok) {
        let msg = `NextDNS HTTP ${res.status}`;
        try {
          const errJson = JSON.parse(text) as { errors?: Array<{ detail?: string; code?: string }> };
          const first = errJson.errors?.[0];
          if (first?.detail || first?.code) {
            msg = `NextDNS error: ${first.detail ?? first.code}`;
          }
        } catch {
          // Keep HTTP status message
        }
        throw new Error(msg);
      }

      if (!text.trim()) return undefined as T;
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new Error(`NextDNS returned non-JSON on ${path} (HTTP ${res.status})`);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async listDenylist(): Promise<string[]> {
    const res = await this.request<{ data?: Array<{ id?: string; active?: boolean }> }>(
      "GET",
      "/denylist",
    );
    const items = Array.isArray(res?.data) ? res.data : [];
    return items
      .filter((item) => item.active !== false && typeof item.id === "string" && item.id.trim().length > 0)
      .map((item) => item.id!.trim().toLowerCase());
  }

  async addToDenylist(domain: string): Promise<void> {
    await this.request("POST", "/denylist", { id: domain, active: true });
  }

  async removeFromDenylist(domain: string): Promise<void> {
    await this.request("DELETE", `/denylist/${encodeURIComponent(domain)}`);
  }

  async listBlockedApps(): Promise<BlockedAppItem[]> {
    const res = await this.request<{ data?: Array<{ id?: string; active?: boolean }> }>(
      "GET",
      "/parentalControl/services",
    );
    const activeIds = new Set(
      (Array.isArray(res?.data) ? res.data : [])
        .filter((item) => item.active !== false && typeof item.id === "string")
        .map((item) => item.id!.toLowerCase()),
    );
    return SUPPORTED_BLOCK_APPS.map((app) => ({
      id: app.id,
      name: app.name,
      blocked: activeIds.has(app.id),
    }));
  }

  async setAppBlocked(appId: string, blocked: boolean): Promise<void> {
    const normalized = appId.trim().toLowerCase();
    if (!SUPPORTED_APP_IDS.has(normalized)) {
      throw new Error(`Unsupported app id: "${appId}"`);
    }
    if (blocked) {
      await this.request("POST", "/parentalControl/services", {
        id: normalized,
        active: true,
        recreation: false,
      });
    } else {
      await this.request("DELETE", `/parentalControl/services/${encodeURIComponent(normalized)}`);
    }
  }

  async refreshLinkedIp(): Promise<boolean> {
    if (!NextDnsClient.isValidLinkedIpUrl(this.linkedIpUrl)) return false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(this.linkedIpUrl, {
        method: "GET",
        redirect: "error",
        signal: controller.signal,
      });
      return res.ok;
    } finally {
      clearTimeout(timer);
    }
  }
}
