import {
  MAX_MAC_FILTER_RULES,
  MAX_RATE_LIMIT_RULES,
  MAX_URL_FILTER_RULES,
  normalizeMac,
} from "../domain/rules.js";
import type {
  AccessControlState,
  AclMode,
  ConnectedStation,
  RateLimitState,
  RouterAdapter,
  RouterCapabilities,
  RouterRateLimitRule,
  RouterTelemetry,
  SmsMessage,
  UrlFilterRule,
  WifiConfig,
} from "../domain/types.js";

export class MockRouterAdapter implements RouterAdapter {
  readonly routerHost = "mock-router.local";
  private stations: ConnectedStation[] = [
    { mac: "AA:BB:CC:DD:EE:01", ip: "192.168.254.101", hostname: "Meinard-MacBook", connection: "wifi" },
    { mac: "AA:BB:CC:DD:EE:02", ip: "192.168.254.102", hostname: "iPhone-15", connection: "wifi" },
    { mac: "AA:BB:CC:DD:EE:03", ip: "192.168.254.103", hostname: "Living-Room-TV", connection: "wifi" },
    { mac: "AA:BB:CC:DD:EE:04", ip: "192.168.254.104", hostname: "android-9f2a", connection: "wifi" },
  ];

  private acl: AccessControlState = {
    mode: "off",
    blacklist: [],
    whitelist: [],
    adminMac: "AA:BB:CC:DD:EE:01",
  };

  private rateLimitEnabled = false;
  private rateLimitRules: RouterRateLimitRule[] = [];
  private urlFilters: string[] = ["tiktok.com"];

  private wifi: WifiConfig = {
    ssid: "GlobeAtHome_Mock",
    password: "mock-password-123",
    authMode: "WPA2PSK",
    cipher: "CCMP",
    broadcastSsid: true,
    maxStations: 8,
    noForwarding: "0",
    showQrCode: "1",
  };

  async getCapabilities(): Promise<RouterCapabilities> {
    return {
      firmware: "MOCK_ZLT_S10G_R02B01P14",
      macFilter: true,
      maxMacFilterRules: MAX_MAC_FILTER_RULES,
      rateLimit: true,
      maxRateLimitRules: MAX_RATE_LIMIT_RULES,
      rateLimitUnit: "KB/s",
      urlFilter: true,
      maxUrlFilterRules: MAX_URL_FILTER_RULES,
    };
  }

  async getStations(): Promise<ConnectedStation[]> {
    return this.stations.filter((s) => {
      if (this.acl.mode === "blacklist") return !this.acl.blacklist.includes(s.mac);
      if (this.acl.mode === "whitelist") return this.acl.whitelist.includes(s.mac);
      return true;
    });
  }

  async getAccessControl(): Promise<AccessControlState> {
    return {
      ...this.acl,
      blacklist: [...this.acl.blacklist],
      whitelist: [...this.acl.whitelist],
    };
  }

  async setAccessControl(
    mode: AclMode,
    macs: string[],
    options?: { clearBlacklist?: boolean; clearWhitelist?: boolean },
  ): Promise<void> {
    const normalized = Array.from(new Set(macs.map(normalizeMac)));
    this.acl.mode = mode;
    if (mode === "blacklist") this.acl.blacklist = normalized;
    if (mode === "whitelist") this.acl.whitelist = normalized;
    if (options?.clearBlacklist) this.acl.blacklist = [];
    if (options?.clearWhitelist) this.acl.whitelist = [];
  }

  async getRateLimits(): Promise<RateLimitState> {
    return {
      enabled: this.rateLimitEnabled,
      rules: this.rateLimitRules.map((r) => ({ ...r })),
    };
  }

  async setRateLimitEnabled(enabled: boolean): Promise<void> {
    this.rateLimitEnabled = enabled;
  }

  async addRateLimitRule(rule: {
    ipAddress: string;
    downloadKBps: number;
    uploadKBps: number;
    comment: string;
  }): Promise<void> {
    const used = new Set(this.rateLimitRules.map((r) => r.index));
    let slot = -1;
    for (let i = 0; i < MAX_RATE_LIMIT_RULES; i++) {
      if (!used.has(i)) {
        slot = i;
        break;
      }
    }
    if (slot === -1) throw new Error("Rate limit table full");
    this.rateLimitRules.push({ index: slot, ...rule });
  }

  async deleteRateLimitRules(indexes: number[]): Promise<void> {
    const drop = new Set(indexes);
    this.rateLimitRules = this.rateLimitRules.filter((r) => !drop.has(r.index));
  }

  async getUrlFilters(): Promise<UrlFilterRule[]> {
    return this.urlFilters.map((domain, index) => ({ index, domain }));
  }

  async addUrlFilter(domain: string): Promise<void> {
    if (this.urlFilters.length >= MAX_URL_FILTER_RULES) {
      throw new Error("URL filter table full");
    }
    this.urlFilters.push(domain);
  }

  async deleteUrlFilters(indexes: number[]): Promise<void> {
    const drop = new Set(indexes);
    this.urlFilters = this.urlFilters.filter((_, idx) => !drop.has(idx));
  }

  async getWifiConfig(): Promise<WifiConfig> {
    return { ...this.wifi };
  }

  async setWifiPassword(newPassword: string): Promise<void> {
    this.wifi.password = newPassword;
  }

  async getTelemetry(): Promise<RouterTelemetry> {
    return {
      networkType: "LTE",
      provider: "Globe",
      signalBars: 4,
      rsrpDbm: -92,
      band: "41",
      rxBytesPerSec: 320_000,
      txBytesPerSec: 64_000,
      monthlyRxBytes: 42_500_000_000,
      monthlyTxBytes: 4_800_000_000,
      smsUnread: 2,
    };
  }

  async getSmsInbox(limit = 15): Promise<SmsMessage[]> {
    const sample: SmsMessage[] = [
      {
        id: "101",
        sender: "GOMO",
        body: "You have 24.5 GB of No Expiry Data remaining.",
        date: "2026-12-28 18:00:00",
        unread: true,
      },
      {
        id: "100",
        sender: "Globe",
        body: "Your Globe At Home Prepaid WiFi promo is active.",
        date: "2026-12-25 12:30:00",
        unread: false,
      },
    ];
    return sample.slice(0, limit);
  }

  rebootCount = 0;
  async reboot(): Promise<void> {
    this.rebootCount++;
  }
}
