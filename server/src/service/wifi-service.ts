import {
  MAX_MAC_FILTER_RULES,
  MAX_RATE_LIMIT_RULES,
  MAX_URL_FILTER_RULES,
  buildWhitelistForLock,
  kbpsToMbps,
  mbpsToKBps,
  normalizeMac,
  reconcileRateLimits,
  removeFromMacList,
  validateAddBlockedDomain,
  validateBlockDevice,
} from "../domain/rules.js";
import type {
  AclMode,
  ConnectedStation,
  RouterAdapter,
  RouterCapabilities,
  UrlFilterRule,
  WifiConfig,
} from "../domain/types.js";
import type { DeviceStore } from "../db/store.js";

export interface DeviceView {
  mac: string;
  name: string;
  nickname: string | null;
  hostname: string;
  ip: string;
  connection: "wifi" | "lan" | "offline";
  online: boolean;
  known: boolean;
  isAdmin: boolean;
  blocked: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  speedLimit: {
    downloadMbps: number;
    uploadMbps: number;
    downloadKBps: number;
    uploadKBps: number;
    enforced: boolean;
  } | null;
}

export interface DashboardView {
  routerReachable: boolean;
  error: string | null;
  firmware: string;
  capabilities: RouterCapabilities;
  aclMode: AclMode;
  wifiLocked: boolean;
  adminMac: string | null;
  slots: {
    macFilterUsed: number;
    macFilterMax: number;
    rateLimitUsed: number;
    rateLimitMax: number;
    urlFilterUsed: number;
    urlFilterMax: number;
  };
  online: DeviceView[];
  offline: DeviceView[];
  newDeviceCount: number;
  syncedAt: string;
}

export class WifiService {
  private cachedCapabilities: RouterCapabilities | null = null;
  private reconciling = false;

  constructor(
    private readonly router: RouterAdapter,
    private readonly store: DeviceStore,
  ) {}

  async getCapabilities(forceRefresh = false): Promise<RouterCapabilities> {
    if (!this.cachedCapabilities || forceRefresh) {
      this.cachedCapabilities = await this.router.getCapabilities();
    }
    return this.cachedCapabilities;
  }

  async getDashboard(): Promise<DashboardView> {
    const syncedAt = new Date().toISOString();
    try {
      const [capabilities, stations, acl, rateLimits, urlFilters] = await Promise.all([
        this.getCapabilities(),
        this.router.getStations(),
        this.router.getAccessControl(),
        this.router.getRateLimits(),
        this.router.getUrlFilters().catch(() => [] as UrlFilterRule[]),
      ]);

      this.store.upsertSeenStations(stations, acl.adminMac);

      const storedDevices = this.store.listDevices();
      const desiredLimits = this.store.listSpeedLimits();
      const limitByMac = new Map(desiredLimits.map((l) => [l.mac, l]));
      const stationByMac = new Map<string, ConnectedStation>(
        stations.map((s) => [normalizeMac(s.mac), s]),
      );
      const blacklistSet = new Set(acl.blacklist);
      const whitelistSet = new Set(acl.whitelist);
      const activeIpsWithRules = new Set(rateLimits.rules.map((r) => r.ipAddress));

      const online: DeviceView[] = [];
      const offline: DeviceView[] = [];
      let newDeviceCount = 0;

      for (const dev of storedDevices) {
        const station = stationByMac.get(dev.mac);
        const isOnline = Boolean(station);
        const isAdmin = acl.adminMac === dev.mac;
        const blocked =
          acl.mode === "blacklist"
            ? blacklistSet.has(dev.mac)
            : acl.mode === "whitelist"
              ? !whitelistSet.has(dev.mac)
              : false;
        const limit = limitByMac.get(dev.mac);
        const ip = station?.ip || dev.lastIp;
        const enforced = Boolean(limit && isOnline && rateLimits.enabled && activeIpsWithRules.has(ip));

        if (!dev.known && isOnline) {
          newDeviceCount++;
        }

        const view: DeviceView = {
          mac: dev.mac,
          name: dev.nickname || dev.lastHostname || dev.mac,
          nickname: dev.nickname,
          hostname: dev.lastHostname,
          ip,
          connection: station ? station.connection : "offline",
          online: isOnline,
          known: dev.known,
          isAdmin,
          blocked,
          firstSeenAt: dev.firstSeenAt,
          lastSeenAt: dev.lastSeenAt,
          speedLimit: limit
            ? {
                downloadMbps: kbpsToMbps(limit.downloadKBps),
                uploadMbps: kbpsToMbps(limit.uploadKBps),
                downloadKBps: limit.downloadKBps,
                uploadKBps: limit.uploadKBps,
                enforced,
              }
            : null,
        };

        if (isOnline) {
          online.push(view);
        } else {
          offline.push(view);
        }
      }

      // Sort online: unknown new devices first, then admin last or alphabetical by name
      online.sort((a, b) => {
        if (a.known !== b.known) return a.known ? 1 : -1;
        if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

      const macFilterUsed =
        acl.mode === "whitelist" ? acl.whitelist.length : acl.blacklist.length;

      return {
        routerReachable: true,
        error: null,
        firmware: capabilities.firmware,
        capabilities,
        aclMode: acl.mode,
        wifiLocked: acl.mode === "whitelist",
        adminMac: acl.adminMac,
        slots: {
          macFilterUsed,
          macFilterMax: MAX_MAC_FILTER_RULES,
          rateLimitUsed: rateLimits.rules.length,
          rateLimitMax: MAX_RATE_LIMIT_RULES,
          urlFilterUsed: urlFilters.length,
          urlFilterMax: MAX_URL_FILTER_RULES,
        },
        online,
        offline,
        newDeviceCount,
        syncedAt,
      };
    } catch (err) {
      return {
        routerReachable: false,
        error: err instanceof Error ? err.message : "Unable to reach router",
        firmware: this.cachedCapabilities?.firmware ?? "unknown",
        capabilities: this.cachedCapabilities ?? {
          firmware: "unknown",
          macFilter: true,
          maxMacFilterRules: MAX_MAC_FILTER_RULES,
          rateLimit: false,
          maxRateLimitRules: MAX_RATE_LIMIT_RULES,
          rateLimitUnit: "KB/s",
          urlFilter: true,
          maxUrlFilterRules: MAX_URL_FILTER_RULES,
        },
        aclMode: "off",
        wifiLocked: false,
        adminMac: null,
        slots: {
          macFilterUsed: 0,
          macFilterMax: MAX_MAC_FILTER_RULES,
          rateLimitUsed: 0,
          rateLimitMax: MAX_RATE_LIMIT_RULES,
          urlFilterUsed: 0,
          urlFilterMax: MAX_URL_FILTER_RULES,
        },
        online: [],
        offline: [],
        newDeviceCount: 0,
        syncedAt,
      };
    }
  }

  renameDevice(mac: string, nickname: string | null) {
    return this.store.setNickname(mac, nickname);
  }

  acknowledgeDevice(mac: string) {
    this.store.markKnown(mac, true);
  }

  async blockDevice(mac: string): Promise<void> {
    const normalized = normalizeMac(mac);
    const acl = await this.router.getAccessControl();

    if (acl.mode === "whitelist") {
      if (acl.adminMac && normalized === acl.adminMac) {
        throw new Error("Refusing to block your own device so you don't lock yourself out");
      }
      const nextWhitelist = removeFromMacList(normalized, acl.whitelist);
      if (nextWhitelist.length === 0) {
        throw new Error("Cannot leave whitelist empty while Wi-Fi is locked");
      }
      await this.router.setAccessControl("whitelist", nextWhitelist);
      return;
    }

    const nextBlacklist = validateBlockDevice(normalized, acl.blacklist, acl.adminMac);
    await this.router.setAccessControl("blacklist", nextBlacklist);
  }

  async unblockDevice(mac: string): Promise<void> {
    const normalized = normalizeMac(mac);
    const acl = await this.router.getAccessControl();

    if (acl.mode === "whitelist") {
      const nextWhitelist = buildWhitelistForLock(acl.whitelist, [normalized], acl.adminMac);
      await this.router.setAccessControl("whitelist", nextWhitelist);
      this.store.markKnown(normalized, true);
      return;
    }

    const nextBlacklist = removeFromMacList(normalized, acl.blacklist);
    if (nextBlacklist.length === 0) {
      await this.router.setAccessControl("off", []);
    } else {
      await this.router.setAccessControl("blacklist", nextBlacklist);
    }
  }

  async setWifiLock(locked: boolean): Promise<void> {
    const [acl, stations] = await Promise.all([
      this.router.getAccessControl(),
      this.router.getStations(),
    ]);

    if (!locked) {
      if (acl.blacklist.length > 0) {
        await this.router.setAccessControl("blacklist", acl.blacklist);
      } else {
        await this.router.setAccessControl("off", []);
      }
      return;
    }

    const blacklistSet = new Set(acl.blacklist);
    const onlineAllowed = stations
      .map((s) => normalizeMac(s.mac))
      .filter((m) => !blacklistSet.has(m));
    const knownAllowed = this.store
      .listDevices()
      .filter((d) => d.known && !blacklistSet.has(d.mac))
      .map((d) => d.mac);

    const whitelist = buildWhitelistForLock(knownAllowed, onlineAllowed, acl.adminMac);
    await this.router.setAccessControl("whitelist", whitelist);
  }

  async setDeviceSpeedLimit(
    mac: string,
    input: { downloadMbps: number; uploadMbps: number },
  ): Promise<{ overflowMacs: string[] }> {
    const caps = await this.getCapabilities();
    if (!caps.rateLimit) {
      throw new Error("Rate limiting is not supported by your current router firmware or account level");
    }

    const normalized = normalizeMac(mac);
    const downloadKBps = mbpsToKBps(input.downloadMbps);
    const uploadKBps = mbpsToKBps(input.uploadMbps);

    this.store.setSpeedLimit(normalized, downloadKBps, uploadKBps);
    this.store.markKnown(normalized, true);
    return this.reconcileSpeedLimits();
  }

  async clearDeviceSpeedLimit(mac: string): Promise<void> {
    const normalized = normalizeMac(mac);
    this.store.removeSpeedLimit(normalized);
    const caps = await this.getCapabilities();
    if (caps.rateLimit) {
      await this.reconcileSpeedLimits();
    }
  }

  async reconcileSpeedLimits(): Promise<{ overflowMacs: string[] }> {
    if (this.reconciling) return { overflowMacs: [] };
    this.reconciling = true;
    try {
      const caps = await this.getCapabilities();
      if (!caps.rateLimit) return { overflowMacs: [] };

      const [stations, current] = await Promise.all([
        this.router.getStations(),
        this.router.getRateLimits(),
      ]);
      const desired = this.store.listSpeedLimits();
      const plan = reconcileRateLimits(desired, stations, current.rules);

      if (plan.toDeleteIndexes.length > 0) {
        await this.router.deleteRateLimitRules(plan.toDeleteIndexes);
      }
      if (plan.shouldEnable && !current.enabled) {
        await this.router.setRateLimitEnabled(true);
      }
      for (const rule of plan.toAdd) {
        await this.router.addRateLimitRule(rule);
      }
      if (!plan.shouldEnable && current.enabled) {
        await this.router.setRateLimitEnabled(false);
      }

      return { overflowMacs: plan.overflowMacs };
    } finally {
      this.reconciling = false;
    }
  }

  async getWifiSettings(): Promise<Pick<WifiConfig, "ssid" | "password" | "authMode" | "broadcastSsid" | "maxStations">> {
    const cfg = await this.router.getWifiConfig();
    return {
      ssid: cfg.ssid,
      password: cfg.password,
      authMode: cfg.authMode,
      broadcastSsid: cfg.broadcastSsid,
      maxStations: cfg.maxStations,
    };
  }

  async updateWifiPassword(newPassword: string): Promise<void> {
    if (newPassword.length < 8 || newPassword.length > 63) {
      throw new Error("Wi-Fi password must be between 8 and 63 characters");
    }
    await this.router.setWifiPassword(newPassword);
  }

  async listBlockedSites(): Promise<{ sites: UrlFilterRule[]; maxSlots: number }> {
    const sites = await this.router.getUrlFilters();
    return { sites, maxSlots: MAX_URL_FILTER_RULES };
  }

  async addBlockedSite(rawDomain: string): Promise<{ sites: UrlFilterRule[]; maxSlots: number }> {
    const existing = await this.router.getUrlFilters();
    const domain = validateAddBlockedDomain(rawDomain, existing);
    await this.router.addUrlFilter(domain);
    return this.listBlockedSites();
  }

  async removeBlockedSite(index: number): Promise<{ sites: UrlFilterRule[]; maxSlots: number }> {
    if (!Number.isInteger(index) || index < 0 || index >= MAX_URL_FILTER_RULES) {
      throw new Error("Invalid blocked site index");
    }
    await this.router.deleteUrlFilters([index]);
    return this.listBlockedSites();
  }
}
